import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FromWorker, SessionConfig, ToWorker } from "./messages";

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

const config: SessionConfig = { mode: "narrow", seed: 1, speed: 1, cnrDb: 10, detector: "sc" };

beforeEach(async () => {
  workers = [];
  vi.stubGlobal("Worker", FakeWorker);
  // Each test gets a fresh engine: no worker, ids from 1.
  vi.resetModules();
  engine = await import("./engine");
});

afterEach(() => {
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

  it("passes a session only its own messages", () => {
    const seen: FromWorker[] = [];
    const id = engine.open(config, (m) => seen.push(m));
    workers[0].reply({ id: id + 1, kind: "built", ms: 1 });
    workers[0].reply({ id, kind: "built", ms: 2 });

    expect(seen).toEqual([{ id, kind: "built", ms: 2 }]);
  });

  it("drops the stragglers of a replaced session", () => {
    const old: FromWorker[] = [];
    const a = engine.open(config, (m) => old.push(m));
    engine.open(config, () => {});
    workers[0].reply({ id: a, kind: "events", events: [], now: 1 });

    expect(old).toEqual([]);
  });

  it("drops the stragglers of a closed session", () => {
    const seen: FromWorker[] = [];
    const id = engine.open(config, (m) => seen.push(m));
    engine.close(id);
    workers[0].reply({ id, kind: "events", events: [], now: 1 });

    expect(workers[0].sent.at(-1)).toEqual({ kind: "close", id });
    expect(seen).toEqual([]);
  });

  it("drops messages after a session's end", () => {
    const seen: FromWorker[] = [];
    const id = engine.open(config, (m) => seen.push(m));
    workers[0].reply({ id, kind: "end", state: "done", simS: 1, ms: 1 });
    workers[0].reply({ id, kind: "events", events: [], now: 2 });

    expect(seen.map((m) => m.kind)).toEqual(["end"]);
  });

  it("sends no close for a session that is no longer open", () => {
    const a = engine.open(config, () => {});
    engine.open(config, () => {});
    engine.close(a);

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
});
