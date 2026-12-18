import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FromWorker, SessionConfig, ToWorker } from "./messages";

/// Stands in for the wasm `Demo`: it runs for `wasm.steps` steps, then reports "done".
class FakeDemo {
  steps = 0;
  freed = false;
  constructor() {
    wasm.demos.push(this);
  }
  step(n: number): string {
    if (wasm.stepThrows) throw new Error("decode failed");
    // wasm-bindgen passes `steps: u32` as `n >>> 0`, which turns Infinity into 0.
    const k = Math.min(n >>> 0, wasm.steps - this.steps);
    this.steps += k;
    return "[]";
  }
  now(): number {
    return this.steps * 0.01;
  }
  state(): string {
    return this.steps < wasm.steps ? "running" : "done";
  }
  free() {
    this.freed = true;
  }
}

const wasm = vi.hoisted(() => ({
  /// What the next `init()` call returns.
  load: (): Promise<unknown> => Promise.resolve(),
  loads: 0,
  steps: 0,
  stepThrows: false,
  demos: [] as FakeDemo[],
}));

vi.mock("../pkg/fornborg_wasm.js", () => ({
  default: () => {
    wasm.loads++;
    return wasm.load();
  },
  Demo: FakeDemo,
}));

type Scope = { postMessage: (m: FromWorker) => void; onmessage: ((e: { data: ToWorker }) => Promise<void>) | null };

let scope: Scope;
let posted: FromWorker[];

/// Three of the worker's 20 ms pacing ticks: long enough that a session left
/// running after a close would post again.
const QUIET_MS = 60;
const quiet = () => new Promise((r) => setTimeout(r, QUIET_MS));

const config = (speed: number): SessionConfig => ({ mode: "narrow", seed: 1, speed, cnrDb: 10, detector: "sc" });

/// Ids this test opened, closed after it.
let opened: number[];

/// Delivers `m` to the worker; resolves once the worker has handled it.
const send = (m: ToWorker) => {
  if (m.kind === "open") opened.push(m.id);
  return scope.onmessage!({ data: m });
};

const deferred = () => {
  let resolve!: () => void;
  let reject!: (err: Error) => void;
  const promise = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};

beforeEach(async () => {
  wasm.load = () => Promise.resolve();
  wasm.loads = 0;
  wasm.steps = 300;
  wasm.stepThrows = false;
  wasm.demos = [];
  posted = [];
  opened = [];
  scope = { postMessage: (m) => posted.push(m), onmessage: null };
  vi.stubGlobal("self", scope);
  // Each test gets a fresh worker: no loaded wasm, no session, no closed ids.
  vi.resetModules();
  await import("./worker");
});

afterEach(async () => {
  // The worker posts through the global `self`, so a session left running
  // would post into the next test's scope.
  for (const id of opened) await send({ kind: "close", id });
  vi.unstubAllGlobals();
});

describe("worker", () => {
  it("runs an opened session to its end and frees the demo", async () => {
    await send({ kind: "open", id: 1, config: config(0) });
    await vi.waitFor(() => expect(posted.at(-1)?.kind).toBe("end"));

    expect(posted[0]).toMatchObject({ id: 1, kind: "built" });
    expect(posted.every((m) => m.id === 1)).toBe(true);
    expect(posted.at(-1)).toMatchObject({ id: 1, kind: "end", state: "done", simS: 3 });
    expect(wasm.demos[0].freed).toBe(true);
  });

  it("runs a paced session at unbounded speed to its end", async () => {
    await send({ kind: "open", id: 1, config: config(Infinity) });
    await vi.waitFor(() => expect(posted.at(-1)?.kind).toBe("end"));

    expect(posted.at(-1)).toMatchObject({ id: 1, kind: "end", state: "done", simS: 3 });
    expect(wasm.demos[0].freed).toBe(true);
  });

  it("reports an error from a step and frees the demo", async () => {
    wasm.stepThrows = true;
    await send({ kind: "open", id: 1, config: config(0) });

    expect(posted.map((m) => m.kind)).toEqual(["built", "error"]);
    expect(posted[1]).toEqual({ id: 1, kind: "error", message: "Error: decode failed" });
    expect(wasm.demos[0].freed).toBe(true);
  });

  it("stops posting once a running session is closed", async () => {
    wasm.steps = Infinity;
    await send({ kind: "open", id: 1, config: config(1) });
    await vi.waitFor(() => expect(posted.some((m) => m.kind === "events")).toBe(true));
    await send({ kind: "close", id: 1 });
    const count = posted.length;

    await quiet();
    expect(posted.length).toBe(count);
    expect(wasm.demos[0].freed).toBe(true);
  });

  it("builds nothing and posts nothing for a session closed during the wasm load", async () => {
    const load = deferred();
    wasm.load = () => load.promise;
    const opened = send({ kind: "open", id: 1, config: config(0) });
    await send({ kind: "close", id: 1 });
    load.resolve();
    await opened;

    expect(posted).toEqual([]);
    expect(wasm.demos).toEqual([]);
  });

  it("reports a failed wasm load and loads again on the next open", async () => {
    wasm.load = () => Promise.reject(new Error("no wasm"));
    await send({ kind: "open", id: 1, config: config(0) });
    expect(posted).toEqual([{ id: 1, kind: "error", message: "Error: no wasm" }]);

    wasm.load = () => Promise.resolve();
    await send({ kind: "open", id: 2, config: config(0) });
    await vi.waitFor(() => expect(posted.at(-1)?.kind).toBe("end"));

    expect(wasm.loads).toBe(2);
    expect(posted[1]).toMatchObject({ id: 2, kind: "built" });
  });

  it("loads the wasm once for every later open", async () => {
    await send({ kind: "open", id: 1, config: config(0) });
    await send({ kind: "open", id: 2, config: config(0) });
    expect(wasm.loads).toBe(1);
  });

  it("closes the earlier of two sessions that waited on the load together", async () => {
    wasm.steps = Infinity;
    const load = deferred();
    wasm.load = () => load.promise;
    const first = send({ kind: "open", id: 1, config: config(1) });
    const second = send({ kind: "open", id: 2, config: config(1) });
    load.resolve();
    await Promise.all([first, second]);
    const count = posted.length;

    await vi.waitFor(() => expect(posted.slice(count).some((m) => m.kind === "events")).toBe(true));
    await quiet();
    expect(wasm.demos.map((d) => d.freed)).toEqual([true, false]);
    expect(posted.slice(count).every((m) => m.id === 2)).toBe(true);
  });

  it("runs a paced session to its end once its speed is set to unpaced", async () => {
    // 3 simulated seconds: at speed 1 the run would outlast the wait below.
    await send({ kind: "open", id: 1, config: config(1) });
    await send({ kind: "speed", id: 1, speed: 0 });
    await vi.waitFor(() => expect(posted.at(-1)?.kind).toBe("end"), { timeout: 1000 });

    expect(posted.at(-1)).toMatchObject({ id: 1, kind: "end", state: "done", simS: 3 });
  });

  it("applies a speed change sent while the wasm loads", async () => {
    const load = deferred();
    wasm.load = () => load.promise;
    const opened = send({ kind: "open", id: 1, config: config(1) });
    await send({ kind: "speed", id: 1, speed: 0 });
    load.resolve();
    await opened;
    // 3 simulated seconds: at speed 1 the run would outlast the wait below.
    await vi.waitFor(() => expect(posted.at(-1)?.kind).toBe("end"), { timeout: 1000 });

    expect(posted.at(-1)).toMatchObject({ id: 1, kind: "end", state: "done", simS: 3 });
  });

  it("paces an unpaced session from where it is once its speed is set", async () => {
    wasm.steps = Infinity;
    await send({ kind: "open", id: 1, config: config(0) });
    await vi.waitFor(() => expect(wasm.demos[0].steps).toBeGreaterThan(1000));
    await send({ kind: "speed", id: 1, speed: 1 });
    const at = wasm.demos[0].steps;

    await quiet();
    // At real time, 60 ms is 6 steps; allow for timer slack, not a catch-up to the wall clock.
    expect(wasm.demos[0].steps - at).toBeLessThan(30);
  });

  it("ignores a speed change for a session that is no longer open", async () => {
    wasm.steps = Infinity;
    await send({ kind: "open", id: 2, config: config(1) });
    await send({ kind: "speed", id: 1, speed: 0 });

    await quiet();
    expect(wasm.demos[0].steps).toBeLessThan(30);
  });

  it("ignores a close for a session that is no longer open", async () => {
    wasm.steps = Infinity;
    await send({ kind: "open", id: 2, config: config(1) });
    await send({ kind: "close", id: 1 });
    expect(wasm.demos[0].freed).toBe(false);
  });
});
