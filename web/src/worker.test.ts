import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FromWorker, ScenarioInfo, SessionConfig, ToWorker } from "./messages";

/// Frames per 10 ms step at 48 kHz.
const STEP = 480;
/// Samples per frame.
const CHANNELS = 2;

/// Stands in for the wasm `Session`: with a scenario it runs for `wasm.steps` steps,
/// then reports "done"; without one it runs on.
class FakeSession {
  steps = 0;
  freed = false;
  /// Every `set_audio` call, in order.
  audioCalls: boolean[] = [];
  /// Steps run with audio on, not yet taken.
  untaken = 0;
  scenario: string | null;
  fading: string | null;
  constructor(
    _mode: string,
    _seed: number,
    _cnrDb: number,
    fading: string | null,
    _detector: string,
    scenario: string | null,
  ) {
    if (scenario === "bogus") throw new Error('unknown scenario "bogus"');
    this.scenario = scenario;
    this.fading = fading;
    wasm.sessions.push(this);
  }
  step(n: number): string {
    if (wasm.stepThrows) throw new Error("decode failed");
    // wasm-bindgen passes `steps: u32` as `n >>> 0`, which turns Infinity into 0.
    const k = this.scenario === null ? n >>> 0 : Math.min(n >>> 0, wasm.steps - this.steps);
    this.steps += k;
    if (this.audioCalls.at(-1)) this.untaken += k;
    return "[]";
  }
  set_audio(on: boolean) {
    // As the real one: only a change drops what was not taken.
    if (on !== (this.audioCalls.at(-1) ?? false)) this.untaken = 0;
    this.audioCalls.push(on);
  }
  take_audio(): Float32Array {
    const samples = new Float32Array(this.untaken * STEP * CHANNELS);
    this.untaken = 0;
    return samples;
  }
  audio_channels(): number {
    return CHANNELS;
  }
  now(): number {
    return this.steps * 0.01;
  }
  state(): string {
    return this.scenario === null || this.steps < wasm.steps ? "running" : "done";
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
  listThrows: false,
  sessions: [] as FakeSession[],
}));

vi.mock("../pkg/fornborg_wasm.js", () => ({
  default: () => {
    wasm.loads++;
    return wasm.load();
  },
  Session: FakeSession,
  scenarios: () => {
    if (wasm.listThrows) throw new Error('scenario "quiet": its default channel is noiseless');
    return JSON.stringify(SCENARIOS);
  },
}));

const SCENARIOS: ScenarioInfo[] = [
  {
    name: "fast-car",
    description: "Fades.",
    defaults: { mode: "narrow", seed: 1, cnrDb: 10, fading: "rayleigh:10", detector: "sc" },
  },
];

type Scope = {
  postMessage: (m: FromWorker, transfer: Transferable[]) => void;
  onmessage: ((e: { data: ToWorker }) => Promise<void>) | null;
};

let scope: Scope;
let posted: FromWorker[];
/// The transfer list of each posted message, by index into `posted`.
let transfers: Transferable[][];

/// Three of the worker's 20 ms pacing ticks: long enough that a session left
/// running after a close would post again.
const QUIET_MS = 60;
const quiet = () => new Promise((r) => setTimeout(r, QUIET_MS));

const config = (speed: number, sound = false, scenario: string | null = "clean"): SessionConfig => ({
  scenario,
  mode: "narrow",
  seed: 1,
  speed,
  cnrDb: 10,
  fading: null,
  detector: "sc",
  sound,
});

const audio = () => posted.flatMap((m) => (m.kind === "audio" ? [m] : []));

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
  wasm.listThrows = false;
  wasm.sessions = [];
  posted = [];
  transfers = [];
  opened = [];
  scope = {
    postMessage: (m, transfer) => {
      posted.push(m);
      transfers.push(transfer);
    },
    onmessage: null,
  };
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
  it("builds the session with the scenario it names", async () => {
    await send({ kind: "open", id: 1, config: config(0) });
    expect(wasm.sessions[0].scenario).toBe("clean");
  });

  it("builds the session with the fading it names", async () => {
    await send({ kind: "open", id: 1, config: { ...config(0), fading: "rayleigh:10" } });
    expect(wasm.sessions[0].fading).toBe("rayleigh:10");
  });

  it("lists the scenarios under the id of the request", async () => {
    await send({ kind: "scenarios", id: 1 });
    expect(posted).toEqual([{ id: 1, kind: "scenarios", scenarios: SCENARIOS }]);
    expect(wasm.sessions).toEqual([]);
  });

  it("reports a failed wasm load to a scenarios request, and loads again on the next", async () => {
    wasm.load = () => Promise.reject(new Error("no wasm"));
    await send({ kind: "scenarios", id: 1 });
    expect(posted).toEqual([{ id: 1, kind: "error", message: "Error: no wasm" }]);

    wasm.load = () => Promise.resolve();
    await send({ kind: "scenarios", id: 2 });
    expect(posted[1]).toEqual({ id: 2, kind: "scenarios", scenarios: SCENARIOS });
  });

  it("reports a scenario list the wasm refuses", async () => {
    wasm.listThrows = true;
    await send({ kind: "scenarios", id: 1 });
    expect(posted).toEqual([
      { id: 1, kind: "error", message: 'Error: scenario "quiet": its default channel is noiseless' },
    ]);
  });

  it("lists the scenarios without disturbing a running session", async () => {
    wasm.steps = Infinity;
    await send({ kind: "open", id: 1, config: config(1) });
    await send({ kind: "scenarios", id: 2 });
    const count = posted.length;

    await vi.waitFor(() => expect(posted.slice(count).some((m) => m.kind === "events" && m.id === 1)).toBe(true));
    expect(wasm.sessions[0].freed).toBe(false);
  });

  it("runs a session without a scenario until it is closed", async () => {
    await send({ kind: "open", id: 1, config: config(0, false, null) });
    const s = wasm.sessions[0];
    expect(s.scenario).toBeNull();
    await vi.waitFor(() => expect(s.steps).toBeGreaterThan(wasm.steps));
    expect(posted.some((m) => m.kind === "end")).toBe(false);
    await send({ kind: "close", id: 1 });
    expect(s.freed).toBe(true);
  });

  it("reports a scenario the wasm refuses", async () => {
    await send({ kind: "open", id: 1, config: config(0, false, "bogus") });
    expect(posted).toEqual([{ id: 1, kind: "error", message: 'Error: unknown scenario "bogus"' }]);
  });

  it("runs an opened session to its end and frees the session", async () => {
    await send({ kind: "open", id: 1, config: config(0) });
    await vi.waitFor(() => expect(posted.at(-1)?.kind).toBe("end"));

    expect(posted[0]).toMatchObject({ id: 1, kind: "built" });
    expect(posted.every((m) => m.id === 1)).toBe(true);
    expect(posted.at(-1)).toMatchObject({ id: 1, kind: "end", state: "done", simS: 3 });
    expect(wasm.sessions[0].freed).toBe(true);
  });

  it("runs a paced session at unbounded speed to its end", async () => {
    await send({ kind: "open", id: 1, config: config(Infinity) });
    await vi.waitFor(() => expect(posted.at(-1)?.kind).toBe("end"));

    expect(posted.at(-1)).toMatchObject({ id: 1, kind: "end", state: "done", simS: 3 });
    expect(wasm.sessions[0].freed).toBe(true);
  });

  it("reports an error from a step and frees the session", async () => {
    wasm.stepThrows = true;
    await send({ kind: "open", id: 1, config: config(0) });

    expect(posted.map((m) => m.kind)).toEqual(["built", "error"]);
    expect(posted[1]).toEqual({ id: 1, kind: "error", message: "Error: decode failed" });
    expect(wasm.sessions[0].freed).toBe(true);
  });

  it("stops posting once a running session is closed", async () => {
    wasm.steps = Infinity;
    await send({ kind: "open", id: 1, config: config(1) });
    await vi.waitFor(() => expect(posted.some((m) => m.kind === "events")).toBe(true));
    await send({ kind: "close", id: 1 });
    const count = posted.length;

    await quiet();
    expect(posted.length).toBe(count);
    expect(wasm.sessions[0].freed).toBe(true);
  });

  it("builds nothing and posts nothing for a session closed during the wasm load", async () => {
    const load = deferred();
    wasm.load = () => load.promise;
    const opened = send({ kind: "open", id: 1, config: config(0) });
    await send({ kind: "close", id: 1 });
    load.resolve();
    await opened;

    expect(posted).toEqual([]);
    expect(wasm.sessions).toEqual([]);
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
    expect(wasm.sessions.map((d) => d.freed)).toEqual([true, false]);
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
    await vi.waitFor(() => expect(wasm.sessions[0].steps).toBeGreaterThan(1000));
    await send({ kind: "speed", id: 1, speed: 1 });
    const at = wasm.sessions[0].steps;

    await quiet();
    // At real time, 60 ms is 6 steps; allow for timer slack, not a catch-up to the wall clock.
    expect(wasm.sessions[0].steps - at).toBeLessThan(30);
  });

  it("ignores a speed change for a session that is no longer open", async () => {
    wasm.steps = Infinity;
    await send({ kind: "open", id: 2, config: config(1) });
    await send({ kind: "speed", id: 1, speed: 0 });

    await quiet();
    expect(wasm.sessions[0].steps).toBeLessThan(30);
  });

  it("ignores a close for a session that is no longer open", async () => {
    wasm.steps = Infinity;
    await send({ kind: "open", id: 2, config: config(1) });
    await send({ kind: "close", id: 1 });
    expect(wasm.sessions[0].freed).toBe(false);
  });

  it.each([1, 2])("sends audio after each batch's events at speed %d with sound on", async (speed) => {
    wasm.steps = Infinity;
    await send({ kind: "open", id: 1, config: config(speed, true) });
    await vi.waitFor(() => expect(audio().length).toBeGreaterThan(2));

    posted.forEach((m, i) => {
      if (m.kind !== "audio") return;
      const before = posted[i - 1];
      expect(before.kind).toBe("events");
      if (before.kind !== "events") return;
      expect(m.channels).toBe(CHANNELS);
      // The audio covers exactly the steps of the events before it.
      expect(m.t + m.samples.length / CHANNELS / 48000).toBeCloseTo(before.now, 9);
      expect(transfers[i]).toEqual([m.samples.buffer]);
    });
    const runs = audio();
    runs.slice(1).forEach((m, i) => expect(m.t).toBeCloseTo(runs[i].t + runs[i].samples.length / CHANNELS / 48000, 9));
    expect(runs[0].t).toBe(0);
  });

  it("sends no audio at speed 5 with sound on", async () => {
    wasm.steps = Infinity;
    await send({ kind: "open", id: 1, config: config(5, true) });
    await vi.waitFor(() => expect(posted.some((m) => m.kind === "events")).toBe(true));

    await quiet();
    expect(audio()).toEqual([]);
    expect(wasm.sessions[0].audioCalls).toEqual([]);
  });

  it("sends no audio at speed 1 with sound off", async () => {
    wasm.steps = Infinity;
    await send({ kind: "open", id: 1, config: config(1) });
    await vi.waitFor(() => expect(posted.some((m) => m.kind === "events")).toBe(true));

    await quiet();
    expect(audio()).toEqual([]);
    expect(wasm.sessions[0].audioCalls).toEqual([]);
  });

  it("sends audio only while sound is on and the speed is 1 or 2", async () => {
    wasm.steps = Infinity;
    await send({ kind: "open", id: 1, config: config(1) });
    const demo = wasm.sessions[0];

    await send({ kind: "sound", id: 1, on: true });
    await vi.waitFor(() => expect(audio().length).toBeGreaterThan(0));
    // Speed 2 keeps the audio on: the demo is not told twice.
    await send({ kind: "speed", id: 1, speed: 2 });
    let count = posted.length;
    await vi.waitFor(() => expect(posted.slice(count).some((m) => m.kind === "audio")).toBe(true));
    await send({ kind: "speed", id: 1, speed: 5 });
    count = posted.length;
    await vi.waitFor(() => expect(posted.slice(count).some((m) => m.kind === "events")).toBe(true));
    expect(posted.slice(count).some((m) => m.kind === "audio")).toBe(false);

    await send({ kind: "speed", id: 1, speed: 1 });
    await vi.waitFor(() => expect(posted.slice(count).some((m) => m.kind === "audio")).toBe(true));
    await send({ kind: "sound", id: 1, on: false });
    count = posted.length;
    await quiet();
    expect(posted.slice(count).some((m) => m.kind === "audio")).toBe(false);

    expect(demo.audioCalls).toEqual([true, false, true, false]);
  });

  it("applies a sound change sent while the wasm loads", async () => {
    wasm.steps = Infinity;
    const load = deferred();
    wasm.load = () => load.promise;
    const opened = send({ kind: "open", id: 1, config: config(0) });
    await send({ kind: "speed", id: 1, speed: 1 });
    await send({ kind: "sound", id: 1, on: true });
    load.resolve();
    await opened;

    await vi.waitFor(() => expect(audio().length).toBeGreaterThan(0));
    expect(wasm.sessions[0].audioCalls).toEqual([true]);
  });
});
