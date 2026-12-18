import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FromWorker, ScenarioInfo, SessionConfig, ToWorker } from "./messages";

/// Stands in for the Web Worker: records what the page sends, and lets a test reply.
class FakeWorker {
  sent: ToWorker[] = [];
  terminated = false;
  onmessage: ((e: { data: FromWorker }) => void) | null = null;
  onerror: ((e: { message: string }) => void) | null = null;
  constructor() {
    workers.push(this);
  }
  postMessage(m: ToWorker) {
    this.sent.push(m);
  }
  terminate() {
    this.terminated = true;
  }
  reply(m: FromWorker) {
    this.onmessage?.({ data: m });
  }
}

let workers: FakeWorker[];
let engine: typeof import("./engine");

const config: SessionConfig = {
  scenario: "clean",
  mode: "narrow",
  seed: 1,
  speed: 1,
  cnrDb: 10,
  fading: null,
  detector: "sc",
  sound: false,
};

const list: ScenarioInfo[] = [
  { name: "clean", description: "Calls.", defaults: { mode: "narrow", seed: 1, cnrDb: 20, fading: null, detector: "sc" } },
];

beforeEach(async () => {
  workers = [];
  vi.stubGlobal("Worker", FakeWorker);
  // Each test gets a fresh engine: no worker, ids from 1.
  vi.resetModules();
  engine = await import("./engine");
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("engine", () => {
  it("starts one worker and sends it each open", () => {
    const a = engine.open(config, () => {});
    const b = engine.open(config, () => {});

    expect(workers.length).toBe(1);
    expect(workers[0].sent).toEqual([
      { kind: "open", id: a, config },
      { kind: "open", id: b, config },
    ]);
    expect(b).toBeGreaterThan(a);
  });

  it("asks the worker for the scenarios once and keeps the answer", async () => {
    const first = engine.scenarios();
    expect(workers[0].sent).toEqual([{ kind: "scenarios", id: 1 }]);
    workers[0].reply({ id: 1, kind: "scenarios", scenarios: list });

    expect(await first).toEqual(list);
    expect(await engine.scenarios()).toEqual(list);
    expect(workers[0].sent.length).toBe(1);
  });

  it("gives sessions ids after that of the scenarios request", () => {
    void engine.scenarios();
    expect(engine.open(config, () => {})).toBe(2);
  });

  it("resolves the scenarios while a session is open", async () => {
    const listed = engine.scenarios();
    engine.open(config, () => {});
    workers[0].reply({ id: 1, kind: "scenarios", scenarios: list });

    expect(await listed).toEqual(list);
  });

  it("rejects the scenarios when the worker does not answer in time, and asks again on the next call", async () => {
    vi.useFakeTimers();
    const listed = engine.scenarios();
    const failed = expect(listed).rejects.toThrow("did not list the scenarios");
    vi.advanceTimersByTime(engine.LIST_TIMEOUT_MS);
    await failed;

    // A late answer is dropped.
    workers[0].reply({ id: 1, kind: "scenarios", scenarios: list });
    void engine.scenarios();
    expect(workers[0].sent.map((m) => m.kind)).toEqual(["scenarios", "scenarios"]);
  });

  it("keeps an answered list past the timeout", async () => {
    vi.useFakeTimers();
    const listed = engine.scenarios();
    workers[0].reply({ id: 1, kind: "scenarios", scenarios: list });
    vi.advanceTimersByTime(engine.LIST_TIMEOUT_MS);

    expect(await listed).toEqual(list);
    expect(await engine.scenarios()).toEqual(list);
    expect(workers[0].sent.length).toBe(1);
  });

  it("rejects the scenarios on an error and asks again on the next call", async () => {
    const first = engine.scenarios();
    workers[0].reply({ id: 1, kind: "error", message: "no wasm" });
    await expect(first).rejects.toThrow("no wasm");

    void engine.scenarios();
    expect(workers[0].sent).toEqual([
      { kind: "scenarios", id: 1 },
      { kind: "scenarios", id: 2 },
    ]);
  });

  it("rejects the scenarios when the worker fails to load", async () => {
    const listed = engine.scenarios();
    workers[0].onerror?.({ message: "SyntaxError: bad module" });
    await expect(listed).rejects.toThrow("SyntaxError: bad module");
  });

  it("passes a session only its own messages", () => {
    const seen: FromWorker[] = [];
    const id = engine.open(config, (m) => seen.push(m));
    workers[0].reply({ id: id + 1, kind: "built", ms: 1 });
    workers[0].reply({ id, kind: "built", ms: 2 });

    expect(seen).toEqual([{ id, kind: "built", ms: 2 }]);
  });

  it("tells a replaced session it was closed, then drops its stragglers", () => {
    const old: FromWorker[] = [];
    const a = engine.open(config, (m) => old.push(m));
    engine.open(config, () => {});
    workers[0].reply({ id: a, kind: "events", events: [], now: 1 });

    expect(old).toEqual([{ id: a, kind: "error", message: "closed by a newer session" }]);
  });

  it("ignores a close or speed change the replaced session makes from its last message", () => {
    const old: FromWorker[] = [];
    const a = engine.open(config, (m) => {
      old.push(m);
      engine.close(m.id);
      engine.setSpeed(m.id, 0);
    });
    const b = engine.open(config, () => {});
    engine.setSpeed(b, 10);

    expect(old).toEqual([{ id: a, kind: "error", message: "closed by a newer session" }]);
    expect(workers[0].sent.map((m) => m.kind)).toEqual(["open", "open", "speed"]);
  });

  it("sends nothing more to a session that already ended when the next opens", () => {
    const old: FromWorker[] = [];
    const a = engine.open(config, (m) => old.push(m));
    workers[0].reply({ id: a, kind: "end", state: "done", simS: 1, ms: 1 });
    engine.open(config, () => {});

    expect(old.map((m) => m.kind)).toEqual(["end"]);
  });

  it("drops the stragglers of a closed session", () => {
    const seen: FromWorker[] = [];
    const id = engine.open(config, (m) => seen.push(m));
    engine.close(id);
    workers[0].reply({ id, kind: "events", events: [], now: 1 });

    expect(workers[0].sent.at(-1)).toEqual({ kind: "close", id });
    expect(seen).toEqual([]);
  });

  it.each<FromWorker["kind"]>(["end", "error"])("drops messages and sends no close after a session's %s", (kind) => {
    const seen: FromWorker[] = [];
    const id = engine.open(config, (m) => seen.push(m));
    const last: FromWorker =
      kind === "end" ? { id, kind, state: "done", simS: 1, ms: 1 } : { id, kind: "error", message: "failed" };
    workers[0].reply(last);
    workers[0].reply({ id, kind: "events", events: [], now: 2 });
    engine.close(id);

    expect(seen).toEqual([last]);
    expect(workers[0].sent.map((m) => m.kind)).toEqual(["open"]);
  });

  it("sends no close or speed for a session that is no longer open", () => {
    const a = engine.open(config, () => {});
    engine.open(config, () => {});
    engine.setSpeed(a, 0);
    engine.close(a);

    expect(workers[0].sent.map((m) => m.kind)).toEqual(["open", "open"]);
  });

  it("sends a speed change for the open session", () => {
    const id = engine.open(config, () => {});
    engine.setSpeed(id, 10);

    expect(workers[0].sent.at(-1)).toEqual({ kind: "speed", id, speed: 10 });
  });

  it("sends a sound change for the open session", () => {
    const id = engine.open(config, () => {});
    engine.setSound(id, true);

    expect(workers[0].sent.at(-1)).toEqual({ kind: "sound", id, on: true });
  });

  it("sends no sound change for a session that is no longer open", () => {
    const a = engine.open(config, () => {});
    engine.open(config, () => {});
    engine.setSound(a, true);

    expect(workers[0].sent.map((m) => m.kind)).toEqual(["open", "open"]);
  });

  it("reports a worker load failure and starts a new worker on the next open", () => {
    const seen: FromWorker[] = [];
    const id = engine.open(config, (m) => seen.push(m));
    workers[0].onerror?.({ message: "" });

    expect(seen).toEqual([{ id, kind: "error", message: "the worker failed to load; has npm run wasm been run?" }]);
    expect(workers[0].terminated).toBe(true);

    engine.open(config, () => {});
    expect(workers.length).toBe(2);
  });

  it("passes on the browser's message for a worker load failure", () => {
    const seen: FromWorker[] = [];
    const id = engine.open(config, (m) => seen.push(m));
    workers[0].onerror?.({ message: "SyntaxError: bad module" });

    expect(seen).toEqual([{ id, kind: "error", message: "SyntaxError: bad module" }]);
  });
});
