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
    const k = Math.min(n, wasm.steps - this.steps);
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
  demos: [] as { freed: boolean }[],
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

const config = (speed: number): SessionConfig => ({ mode: "narrow", seed: 1, speed, cnrDb: 10, detector: "sc" });

/// Delivers `m` to the worker; resolves once the worker has handled it.
const send = (m: ToWorker) => scope.onmessage!({ data: m });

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
  wasm.demos = [];
  posted = [];
  scope = { postMessage: (m) => posted.push(m), onmessage: null };
  vi.stubGlobal("self", scope);
  // Each test gets a fresh worker: no loaded wasm, no session, no closed ids.
  vi.resetModules();
  await import("./worker");
});

afterEach(() => {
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

  it("stops posting once a running session is closed", async () => {
    wasm.steps = Infinity;
    await send({ kind: "open", id: 1, config: config(1) });
    await send({ kind: "close", id: 1 });
    const count = posted.length;

    await new Promise((r) => setTimeout(r, 50));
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

    await new Promise((r) => setTimeout(r, 50));
    expect(wasm.demos.map((d) => d.freed)).toEqual([true, false]);
    expect(posted.slice(count).every((m) => m.id === 2)).toBe(true);
    await send({ kind: "close", id: 2 });
  });

  it("ignores a close for a session that is no longer open", async () => {
    wasm.steps = Infinity;
    await send({ kind: "open", id: 2, config: config(1) });
    await send({ kind: "close", id: 1 });
    expect(wasm.demos[0].freed).toBe(false);
    await send({ kind: "close", id: 2 });
  });
});
