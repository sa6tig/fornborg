import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  BurstRequest,
  Detector,
  FromWorker,
  JsEvent,
  KneeRequest,
  KneeStep,
  MonitorEvent,
  ProbeRequest,
  ProbeStep,
  ScenarioInfo,
  SessionConfig,
  ToWorker,
} from "./messages";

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
    const events = wasm.events;
    wasm.events = [];
    return JSON.stringify(events);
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

/// Stands in for the wasm `Anatomy`: a burst of `ncw` symbols of 2 carriers, no leader.
class FakeAnatomy {
  /// Modes built so far, in order.
  built: string[] = [];
  constructor() {
    wasm.anatomies.push(this);
  }
  prepare(mode: string): boolean {
    if (mode === "bogus") throw new Error('unknown mode "bogus": must be narrow or wide');
    if (this.built.includes(mode)) return false;
    this.built.push(mode);
    return true;
  }
  burst(mode: string, level: number, ncw: number): FakeBurst {
    this.prepare(mode);
    if (ncw < 1) throw new Error(`${ncw} codewords at level ${level}: must be 1 to 2`);
    return new FakeBurst(mode, level, ncw);
  }
}

class FakeBurst {
  freed = false;
  constructor(
    readonly mode: string,
    readonly level: number,
    readonly ncw: number,
  ) {
    wasm.bursts.push(this);
  }
  meta(): string {
    return JSON.stringify({ mode: this.mode, level: this.level, ncw: this.ncw });
  }
  roles(): Uint8Array {
    return new Uint8Array(this.ncw * 2).fill(6);
  }
  magnitude_db(): Float32Array {
    return new Float32Array(this.ncw * 2);
  }
  stft_db(): Float32Array {
    return new Float32Array(3);
  }
  cell_bits(): Uint8Array {
    return new Uint8Array(this.ncw * 2).fill(1);
  }
  ideal(): Float32Array {
    return new Float32Array(this.ncw * 4).fill(-1);
  }
  equalised(): Float32Array {
    return new Float32Array(this.ncw * 4).fill(-0.9);
  }
  data_bits(): Uint8Array {
    return new Uint8Array(5);
  }
  scramble_bits(): Uint8Array {
    return new Uint8Array(5).fill(1);
  }
  bit_cells(): Uint32Array {
    return new Uint32Array(7).map((_, i) => i * 8);
  }
  free() {
    this.freed = true;
  }
}

/// Stands in for the wasm `RxMon`: hears `wasm.heard` on the next push, and reads each
/// push's level as its first sample, in dBFS.
class FakeRxMon {
  freed = false;
  /// The samples of every push, in order.
  pushes: number[][] = [];
  constructor(
    readonly mode: string,
    readonly detector: string,
    readonly inputHz: number,
  ) {
    if (inputHz < 8000) throw new Error(`input rate ${inputHz} Hz: must be 8000 Hz to 192000 Hz`);
    wasm.monitors.push(this);
  }
  push(samples: Float32Array): string {
    if (wasm.pushThrows) throw new Error("unreachable");
    this.pushes.push([...samples]);
    const events = wasm.heard;
    wasm.heard = [];
    const db = samples[0] ?? -120;
    return JSON.stringify({ events, input: { rms_dbfs: db - 3, peak_dbfs: db } });
  }
  now(): number {
    return this.pushes.flat().length / this.inputHz;
  }
  free() {
    this.freed = true;
  }
}

/// Stands in for the wasm `Probe`: a run ends below the target after `wasm.probeTrials` trials.
class FakeProbe {
  /// Every run started, in order.
  starts: { level: number; cnrDb: number; seed: number }[] = [];
  trials = 0;
  constructor(
    readonly mode: string,
    readonly detector: string,
  ) {
    if (mode === "bogus") throw new Error('unknown mode "bogus": must be narrow or wide');
    wasm.probes.push(this);
  }
  start(level: number, cnrDb: number, seed: number) {
    if (level > 6) throw new Error(`no level ${level}: must be 0 to 6`);
    this.starts.push({ level, cnrDb, seed });
    this.trials = 0;
  }
  step(): string {
    if (wasm.probeThrows) throw new Error("the run has its verdict already");
    this.trials++;
    const step: ProbeStep = {
      trial: { outcome: "received", failed: 0, snrDb: 10 },
      trials: this.trials,
      lost: 0,
      lo: 0,
      hi: 1 / this.trials,
      verdict: this.trials >= wasm.probeTrials ? "below" : null,
    };
    return JSON.stringify(step);
  }
  /// Every knee search started, in order.
  knees: { level: number; aroundDb: number; seed: number }[] = [];
  kneeTrials = 0;
  start_knee(level: number, aroundDb: number, seed: number) {
    if (level > 6) throw new Error(`no level ${level}: must be 0 to 6`);
    this.knees.push({ level, aroundDb, seed });
    this.kneeTrials = 0;
  }
  /// A search whose every trial is a run's last, one CNR per trial, ending after
  /// `wasm.probeTrials` trials.
  step_knee(): string {
    if (wasm.probeThrows) throw new Error("the run has its verdict already");
    const n = ++this.kneeTrials;
    const step: KneeStep = {
      cnrDb: 4 + n,
      step: {
        trial: { outcome: "missed", failed: 0, snrDb: null },
        trials: 1,
        lost: 1,
        lo: 0.5,
        hi: 1,
        verdict: "above",
      },
      end: n >= wasm.probeTrials ? { end: "crossing", kneeDb: 5.125, loDb: 5, hiDb: 5.25 } : null,
    };
    return JSON.stringify(step);
  }
}

const wasm = vi.hoisted(() => ({
  /// What the next `init()` call returns.
  load: (): Promise<unknown> => Promise.resolve(),
  loads: 0,
  steps: 0,
  stepThrows: false,
  listThrows: false,
  /// What the next `step` call returns.
  events: [] as JsEvent[],
  sessions: [] as FakeSession[],
  anatomies: [] as FakeAnatomy[],
  bursts: [] as FakeBurst[],
  monitors: [] as FakeRxMon[],
  /// What the next monitor push hears.
  heard: [] as MonitorEvent[],
  pushThrows: false,
  probes: [] as FakeProbe[],
  probeTrials: 0,
  probeThrows: false,
}));

vi.mock("../pkg/fornborg_wasm.js", () => ({
  default: () => {
    wasm.loads++;
    return wasm.load();
  },
  Session: FakeSession,
  Anatomy: FakeAnatomy,
  RxMon: FakeRxMon,
  Probe: FakeProbe,
  levels: () => JSON.stringify(LEVEL_NAMES),
  scenarios: () => {
    if (wasm.listThrows) throw new Error('scenario "quiet": its default channel is noiseless');
    return JSON.stringify(SCENARIOS);
  },
}));

const LEVEL_NAMES = ["BPSK 1/2", "QPSK 1/2"];

const SCENARIOS: ScenarioInfo[] = [
  {
    name: "fast-car",
    description: "Fades.",
    defaults: { mode: "narrow", seed: 1, cnrDb: 10, fading: "rayleigh:10", detector: "sc" },
    // A chain A - D - B, listed along the chain.
    stations: {
      names: ["A", "B", "D"],
      hears: [
        [false, false, true],
        [false, false, true],
        [true, true, false],
      ],
      order: [0, 2, 1],
      digi: [null, null, "LA3DDD"],
    },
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

const config = (
  speed: number,
  sound = false,
  scenario: string | null = "clean",
): SessionConfig => ({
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
/// Ports this test made, closed after it: an open port keeps Node running.
let ports: MessagePort[];
/// Probe runs this test started, stopped after it.
let probed: number[];

/// Delivers `m` to the worker; resolves once the worker has handled it.
const send = (m: ToWorker) => {
  if (m.kind === "open" || m.kind === "monitorOpen") opened.push(m.id);
  if (m.kind === "probe" || m.kind === "knee") probed.push(m.id);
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
  wasm.events = [];
  wasm.sessions = [];
  wasm.anatomies = [];
  wasm.bursts = [];
  wasm.monitors = [];
  wasm.heard = [];
  wasm.pushThrows = false;
  wasm.probes = [];
  wasm.probeTrials = 5;
  wasm.probeThrows = false;
  posted = [];
  transfers = [];
  opened = [];
  ports = [];
  probed = [];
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
  for (const id of opened) {
    await send({ kind: "close", id });
    await send({ kind: "monitorClose", id });
  }
  for (const p of ports) p.close();
  for (const id of probed) await send({ kind: "stop", id });
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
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

  it("passes a repeat burst on as the wasm reports it", async () => {
    const repeat: JsEvent = {
      kind: "tx",
      t: 1,
      station: 2,
      burst: "Data",
      level: 0,
      ncw: 1,
      seconds: 0.5,
      repeat: true,
      addressee: 1,
      text: "    1.00 s D tx    Data       level 0 cw  1 air 0.50 s repeat",
    };
    wasm.events = [repeat];
    await send({ kind: "open", id: 1, config: config(0) });
    await vi.waitFor(() =>
      expect(posted.flatMap((m) => (m.kind === "events" ? m.events : []))).toEqual([repeat]),
    );
  });

  it("names the levels under the id of the request, building no modem", async () => {
    await send({ kind: "levels", id: 1 });
    expect(posted).toEqual([{ id: 1, kind: "levels", names: LEVEL_NAMES }]);
    expect(wasm.probes).toEqual([]);
    expect(wasm.bursts).toEqual([]);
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
      {
        id: 1,
        kind: "error",
        message: 'Error: scenario "quiet": its default channel is noiseless',
      },
    ]);
  });

  it("lists the scenarios without disturbing a running session", async () => {
    wasm.steps = Infinity;
    await send({ kind: "open", id: 1, config: config(1) });
    await send({ kind: "scenarios", id: 2 });
    const count = posted.length;

    await vi.waitFor(() =>
      expect(posted.slice(count).some((m) => m.kind === "events" && m.id === 1)).toBe(true),
    );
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

  it.each([1, 2])(
    "sends audio after each batch's events at speed %d with sound on",
    async (speed) => {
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
      runs
        .slice(1)
        .forEach((m, i) =>
          expect(m.t).toBeCloseTo(runs[i].t + runs[i].samples.length / CHANNELS / 48000, 9),
        );
      expect(runs[0].t).toBe(0);
    },
  );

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
    const session = wasm.sessions[0];

    await send({ kind: "sound", id: 1, on: true });
    await vi.waitFor(() => expect(audio().length).toBeGreaterThan(0));
    // Speed 2 keeps the audio on: the session is not told twice.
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

    expect(session.audioCalls).toEqual([true, false, true, false]);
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
  const request = (mode = "narrow", ncw = 2): BurstRequest => ({ mode, level: 3, ncw });
  const bursts = () => posted.flatMap((m) => (m.kind === "burst" ? [m] : []));

  it("transfers a buffer that two of a burst's arrays share once", async () => {
    const shared = new ArrayBuffer(10);
    const data = vi
      .spyOn(FakeBurst.prototype, "data_bits")
      .mockReturnValue(new Uint8Array(shared, 0, 5));
    const scramble = vi
      .spyOn(FakeBurst.prototype, "scramble_bits")
      .mockReturnValue(new Uint8Array(shared, 5, 5));
    try {
      await send({ kind: "burst", id: 1, request: request() });
      expect(bursts()).toHaveLength(1);
      expect(transfers[0].filter((t) => t === shared)).toHaveLength(1);
      expect(transfers[0]).toHaveLength(8);
    } finally {
      data.mockRestore();
      scramble.mockRestore();
    }
  });

  it("answers a burst request under its id, with its arrays transferred", async () => {
    await send({ kind: "burst", id: 1, request: request() });

    const [reply] = bursts();
    expect(posted.length).toBe(1);
    expect(reply.id).toBe(1);
    expect(reply.burst.meta).toEqual({ mode: "narrow", level: 3, ncw: 2 });
    expect(reply.burst.roles).toEqual(new Uint8Array(4).fill(6));
    expect(reply.burst.magnitudeDb.length).toBe(4);
    expect(reply.burst.stftDb.length).toBe(3);
    expect(reply.burst.cellBits).toEqual(new Uint8Array(4).fill(1));
    expect(reply.burst.ideal).toEqual(new Float32Array(8).fill(-1));
    expect(reply.burst.equalised).toEqual(new Float32Array(8).fill(-0.9));
    expect(reply.burst.dataBits).toEqual(new Uint8Array(5));
    expect(reply.burst.scrambleBits).toEqual(new Uint8Array(5).fill(1));
    expect(reply.burst.bitCells).toEqual(new Uint32Array([0, 8, 16, 24, 32, 40, 48]));
    const b = reply.burst;
    const arrays = [
      b.roles,
      b.magnitudeDb,
      b.stftDb,
      b.cellBits,
      b.ideal,
      b.equalised,
      b.dataBits,
      b.scrambleBits,
      b.bitCells,
    ];
    expect(transfers[0]).toEqual(arrays.map((a) => a.buffer));
    expect(wasm.bursts[0].freed).toBe(true);
    expect(wasm.sessions).toEqual([]);
  });

  it("builds each mode's modem once, for the first burst of that mode", async () => {
    // Every reading of the clock is 1 ms after the last, so even a cached modem takes time to prepare.
    let now = 0;
    vi.spyOn(performance, "now").mockImplementation(() => ++now);
    await send({ kind: "burst", id: 1, request: request("narrow") });
    await send({ kind: "burst", id: 2, request: request("narrow", 1) });
    await send({ kind: "burst", id: 3, request: request("wide") });

    expect(wasm.anatomies.length).toBe(1);
    expect(wasm.anatomies[0].built).toEqual(["narrow", "wide"]);
    expect(bursts().map((m) => m.id)).toEqual([1, 2, 3]);
    // Only the burst that built its mode's modem reports a build time.
    expect(bursts().map((m) => m.burst.buildMs)).toEqual([1, 0, 1]);
  });

  it("reports a burst the wasm refuses, and answers the next", async () => {
    await send({ kind: "burst", id: 1, request: request("narrow", 0) });
    await send({ kind: "burst", id: 2, request: request("bogus") });
    await send({ kind: "burst", id: 3, request: request() });

    expect(posted.slice(0, 2)).toEqual([
      { id: 1, kind: "error", message: "Error: 0 codewords at level 3: must be 1 to 2" },
      { id: 2, kind: "error", message: 'Error: unknown mode "bogus": must be narrow or wide' },
    ]);
    expect(bursts().map((m) => m.id)).toEqual([3]);
  });

  it("reports a failed wasm load to a burst request", async () => {
    wasm.load = () => Promise.reject(new Error("no wasm"));
    await send({ kind: "burst", id: 1, request: request() });
    expect(posted).toEqual([{ id: 1, kind: "error", message: "Error: no wasm" }]);
  });

  it("answers a burst request without disturbing a running session", async () => {
    wasm.steps = Infinity;
    await send({ kind: "open", id: 1, config: config(1) });
    await send({ kind: "burst", id: 2, request: request() });
    const count = posted.length;

    expect(bursts().map((m) => m.id)).toEqual([2]);
    await vi.waitFor(() =>
      expect(posted.slice(count).some((m) => m.kind === "events" && m.id === 1)).toBe(true),
    );
    expect(wasm.sessions[0].freed).toBe(false);
  });

  const miss: MonitorEvent = {
    kind: "miss",
    t: 0.5,
    stage: "header",
    snr_db: null,
    rms_dbfs: -40,
    peak_dbfs: -30,
  };
  const monitorOpen = (
    id: number,
    source: Extract<ToWorker, { kind: "monitorOpen" }>["source"] = { kind: "audio" },
    inputHz = 48000,
  ): ToWorker => ({ kind: "monitorOpen", id, source, mode: "narrow", detector: "sc", inputHz });
  const monitorAudio = (id: number, ...samples: number[]): ToWorker => ({
    kind: "monitorAudio",
    id,
    samples: new Float32Array(samples),
  });
  const ofMonitor = () => posted.filter((m) => m.kind !== "built");

  it("builds a monitor with what its open names and reports it built", async () => {
    await send(monitorOpen(1, { kind: "audio" }, 44100));
    expect(wasm.monitors.map((m) => [m.mode, m.detector, m.inputHz])).toEqual([
      ["narrow", "sc", 44100],
    ]);
    expect(posted).toEqual([{ id: 1, kind: "built", ms: expect.any(Number) as number }]);
  });

  it("reports a monitor the wasm refuses", async () => {
    await send(monitorOpen(1, { kind: "audio" }, 4000));
    expect(posted).toEqual([
      { id: 1, kind: "error", message: "Error: input rate 4000 Hz: must be 8000 Hz to 192000 Hz" },
    ]);
  });

  it("pushes audio into the monitor and posts what it heard and the level", async () => {
    await send(monitorOpen(1));
    await send(monitorAudio(1, -20, 0));
    wasm.heard = [miss];
    await send(monitorAudio(1, -10));

    expect(wasm.monitors[0].pushes).toEqual([[-20, 0], [-10]]);
    expect(ofMonitor()).toEqual([
      { id: 1, kind: "level", rmsDbfs: -23, peakDbfs: -20, seconds: 2 / 48000 },
      { id: 1, kind: "monitor", events: [miss] },
      { id: 1, kind: "level", rmsDbfs: -13, peakDbfs: -10, seconds: 3 / 48000 },
    ]);
  });

  it("ignores audio for a monitor once it is closed, and frees it", async () => {
    await send(monitorOpen(1));
    await send({ kind: "monitorClose", id: 1 });
    await send(monitorAudio(1, -20));

    expect(wasm.monitors[0].freed).toBe(true);
    expect(wasm.monitors[0].pushes).toEqual([]);
    expect(ofMonitor()).toEqual([]);
  });

  it("pushes audio sent while the monitor is built, in order, once it is", async () => {
    const load = deferred();
    wasm.load = () => load.promise;
    const opening = send(monitorOpen(1));
    await send(monitorAudio(1, -20));
    await send(monitorAudio(1, -10));
    load.resolve();
    await opening;

    expect(wasm.monitors[0].pushes).toEqual([[-20], [-10]]);
    expect(ofMonitor()).toEqual([
      { id: 1, kind: "level", rmsDbfs: -13, peakDbfs: -10, seconds: 2 / 48000 },
    ]);
  });

  it("builds nothing for a monitor closed while the wasm loads", async () => {
    const load = deferred();
    wasm.load = () => load.promise;
    const opening = send(monitorOpen(1));
    await send(monitorAudio(1, -20));
    await send({ kind: "monitorClose", id: 1 });
    load.resolve();
    await opening;

    expect(wasm.monitors).toEqual([]);
    expect(posted).toEqual([]);
  });

  it("closes the monitor before when another opens, and ignores the old one's audio", async () => {
    await send(monitorOpen(1));
    await send(monitorOpen(2));
    await send(monitorAudio(1, -20));
    await send(monitorAudio(2, -10));

    expect(wasm.monitors.map((m) => m.freed)).toEqual([true, false]);
    expect(wasm.monitors.map((m) => m.pushes)).toEqual([[], [[-10]]]);
  });

  it("runs a monitor beside a session without closing either", async () => {
    wasm.steps = Infinity;
    await send({ kind: "open", id: 1, config: config(1) });
    await send(monitorOpen(2));
    await send({ kind: "monitorClose", id: 2 });
    const count = posted.length;

    await vi.waitFor(() =>
      expect(posted.slice(count).some((m) => m.kind === "events" && m.id === 1)).toBe(true),
    );
    expect(wasm.sessions[0].freed).toBe(false);
    expect(wasm.monitors[0].freed).toBe(true);
  });

  it("reports a push that fails and closes the monitor", async () => {
    await send(monitorOpen(1));
    wasm.pushThrows = true;
    await send(monitorAudio(1, -20));
    await send(monitorAudio(1, -20));

    expect(ofMonitor()).toEqual([{ id: 1, kind: "error", message: "Error: unreachable" }]);
    expect(wasm.monitors[0].freed).toBe(true);
  });

  it("pushes audio from the port its open carries, until it is closed", async () => {
    const { port1, port2 } = new MessageChannel();
    ports.push(port1, port2);
    await send(monitorOpen(1, { kind: "port", port: port1 }));
    port2.postMessage(new Float32Array([-20]));
    port2.postMessage(new Float32Array([-10]));
    await vi.waitFor(() => expect(wasm.monitors[0].pushes).toEqual([[-20], [-10]]));
    expect(ofMonitor().at(-1)).toEqual({
      id: 1,
      kind: "level",
      rmsDbfs: -13,
      peakDbfs: -10,
      seconds: 2 / 48000,
    });

    await send({ kind: "monitorClose", id: 1 });
    port2.postMessage(new Float32Array([-5]));
    await quiet();
    expect(wasm.monitors[0].pushes).toEqual([[-20], [-10]]);
  });

  it("pushes audio sent on the port while the monitor is built", async () => {
    const load = deferred();
    wasm.load = () => load.promise;
    const { port1, port2 } = new MessageChannel();
    ports.push(port1, port2);
    const opening = send(monitorOpen(1, { kind: "port", port: port1 }));
    port2.postMessage(new Float32Array([-20]));
    load.resolve();
    await opening;

    await vi.waitFor(() => expect(wasm.monitors[0].pushes).toEqual([[-20]]));
  });

  it("feeds a file in chunks of 20 ms, then reports it done", async () => {
    // 8 kHz, so a chunk is 160 samples; 360 samples make two whole chunks and a part.
    const samples = new Float32Array(360).map((_, i) => -i);
    await send(monitorOpen(1, { kind: "file", samples }, 8000));
    await vi.waitFor(() => expect(posted.at(-1)?.kind).toBe("monitorDone"));

    const m = wasm.monitors[0];
    expect(m.pushes.map((p) => p.length)).toEqual([160, 160, 40]);
    expect(m.pushes.flat()).toEqual([...samples]);
    expect(posted.at(-1)).toEqual({ id: 1, kind: "monitorDone", seconds: 0.045 });
    // One level per batch of chunks: that of the last chunk in it.
    expect(ofMonitor().at(-2)).toEqual({
      id: 1,
      kind: "level",
      rmsDbfs: -323,
      peakDbfs: -320,
      seconds: 0.045,
    });
  });

  it("stops feeding a file once its monitor is closed", async () => {
    // The fake clock moves 1 s per reading, so each slice pushes one chunk and yields.
    let now = 0;
    vi.spyOn(performance, "now").mockImplementation(() => (now += 1000));
    await send(monitorOpen(1, { kind: "file", samples: new Float32Array(48000 * 10) }));
    await send({ kind: "monitorClose", id: 1 });
    await quiet();

    expect(wasm.monitors[0].pushes.length).toBeLessThan(5);
    expect(posted.some((m) => m.kind === "monitorDone")).toBe(false);
  });

  it("feeds a file to the end beside an unpaced session, and the session keeps running", async () => {
    // The fake clock moves 30 ms per reading against a 50 ms slice, so the session runs
    // one batch and the file two chunks before each yields: both wait at once many times.
    let now = 0;
    vi.spyOn(performance, "now").mockImplementation(() => (now += 30));
    wasm.steps = Infinity;
    await send({ kind: "open", id: 1, config: config(0) });
    await send(monitorOpen(2, { kind: "file", samples: new Float32Array(160 * 20) }, 8000));

    await vi.waitFor(() => expect(posted.some((m) => m.kind === "monitorDone")).toBe(true));
    expect(wasm.monitors[0].pushes.length).toBe(20);
    const done = posted.findIndex((m) => m.kind === "monitorDone");
    await vi.waitFor(() =>
      expect(posted.slice(done).some((m) => m.kind === "events" && m.id === 1)).toBe(true),
    );
    expect(wasm.sessions[0].freed).toBe(false);
  });

  const probeRequest = (mode = "narrow", level = 2, detector: Detector = "sc"): ProbeRequest => ({
    mode,
    detector,
    level,
    cnrDb: 6.25,
    seed: 3,
  });
  const steps = (id?: number) =>
    posted.flatMap((m) =>
      m.kind === "trial" && (id === undefined || m.id === id) ? [m.step] : [],
    );
  /// Every reading of the clock is 10 ms after the last, so a slice of 50 ms holds a few trials.
  const tickingClock = () => {
    let now = 0;
    vi.spyOn(performance, "now").mockImplementation(() => (now += 10));
  };

  it("posts a run's trials in order under its id, the last with the verdict", async () => {
    await send({ kind: "probe", id: 1, request: probeRequest() });
    await vi.waitFor(() => expect(steps().at(-1)?.verdict).toBe("below"));
    await quiet();

    expect(posted.every((m) => m.kind === "trial" && m.id === 1)).toBe(true);
    expect(steps().map((s) => s.trials)).toEqual([1, 2, 3, 4, 5]);
    expect(steps().map((s) => s.verdict)).toEqual([null, null, null, null, "below"]);
    expect(wasm.probes[0].starts).toEqual([{ level: 2, cnrDb: 6.25, seed: 3 }]);
  });

  it("yields between slices of a long run, and stops posting once it is stopped", async () => {
    tickingClock();
    wasm.probeTrials = Infinity;
    await send({ kind: "probe", id: 1, request: probeRequest() });
    // The first slice runs before the message is handled; the rest come after yields.
    const first = steps().length;
    expect(first).toBeGreaterThan(0);
    expect(first).toBeLessThan(10);
    await vi.waitFor(() => expect(steps().length).toBeGreaterThan(first));
    await send({ kind: "stop", id: 1 });
    const count = posted.length;

    await quiet();
    expect(posted.length).toBe(count);
  });

  it("replaces a running run with a newer one on the same modem", async () => {
    tickingClock();
    wasm.probeTrials = Infinity;
    await send({ kind: "probe", id: 1, request: probeRequest() });
    await send({ kind: "probe", id: 2, request: probeRequest("narrow", 4) });
    const count = posted.length;

    await vi.waitFor(() => expect(steps(2).length).toBeGreaterThan(10));
    expect(posted.slice(count).every((m) => m.id === 2)).toBe(true);
    expect(steps(2)[0].trials).toBe(1);
    expect(wasm.probes.length).toBe(1);
    expect(wasm.probes[0].starts.map((s) => s.level)).toEqual([2, 4]);
  });

  it("builds each mode and detector's probe once", async () => {
    await send({ kind: "probe", id: 1, request: probeRequest("narrow") });
    await send({ kind: "probe", id: 2, request: probeRequest("wide") });
    await send({ kind: "probe", id: 3, request: probeRequest("narrow", 2, "mf") });
    await send({ kind: "probe", id: 4, request: probeRequest("narrow") });
    await vi.waitFor(() => expect(steps(4).at(-1)?.verdict).toBe("below"));

    expect(wasm.probes.map((p) => `${p.mode} ${p.detector}`)).toEqual([
      "narrow sc",
      "wide sc",
      "narrow mf",
    ]);
  });

  it("reports a run the wasm refuses under its id, and stops the run before it", async () => {
    tickingClock();
    wasm.probeTrials = Infinity;
    await send({ kind: "probe", id: 1, request: probeRequest() });
    await send({ kind: "probe", id: 2, request: probeRequest("bogus") });
    let count = posted.length;
    await quiet();
    expect(posted.length).toBe(count);

    await send({ kind: "probe", id: 3, request: probeRequest("narrow", 9) });
    count = posted.length;
    await quiet();
    expect(posted.length).toBe(count);
    expect(posted.filter((m) => m.kind === "error")).toEqual([
      { id: 2, kind: "error", message: 'Error: unknown mode "bogus": must be narrow or wide' },
      { id: 3, kind: "error", message: "Error: no level 9: must be 0 to 6" },
    ]);
  });

  it("reports an error from a trial under the run's id and posts no more", async () => {
    wasm.probeThrows = true;
    await send({ kind: "probe", id: 1, request: probeRequest() });
    await quiet();

    expect(posted).toEqual([
      { id: 1, kind: "error", message: "Error: the run has its verdict already" },
    ]);
  });

  it("starts nothing for a run stopped during the wasm load", async () => {
    const load = deferred();
    wasm.load = () => load.promise;
    const started = send({ kind: "probe", id: 1, request: probeRequest() });
    await send({ kind: "stop", id: 1 });
    load.resolve();
    await started;

    expect(posted).toEqual([]);
    expect(wasm.probes).toEqual([]);
  });

  it("starts only the newest of runs that wait for the wasm load together", async () => {
    const load = deferred();
    wasm.load = () => load.promise;
    const first = send({ kind: "probe", id: 1, request: probeRequest() });
    const second = send({ kind: "probe", id: 2, request: probeRequest("narrow", 4) });
    load.resolve();
    await Promise.all([first, second]);
    await vi.waitFor(() => expect(steps(2).at(-1)?.verdict).toBe("below"));

    expect(posted.every((m) => m.id === 2)).toBe(true);
    expect(wasm.probes[0].starts).toEqual([{ level: 4, cnrDb: 6.25, seed: 3 }]);
  });

  it("runs a probe and an unpaced session side by side", async () => {
    tickingClock();
    wasm.probeTrials = Infinity;
    await send({ kind: "open", id: 1, config: config(0, false, null) });
    await send({ kind: "probe", id: 2, request: probeRequest() });
    const count = posted.length;

    await vi.waitFor(() => {
      const later = posted.slice(count);
      expect(later.filter((m) => m.kind === "events" && m.id === 1).length).toBeGreaterThan(2);
      expect(later.filter((m) => m.kind === "trial" && m.id === 2).length).toBeGreaterThan(2);
    });
    await send({ kind: "stop", id: 2 });
    expect(wasm.sessions[0].freed).toBe(false);
    await send({ kind: "close", id: 1 });
    expect(wasm.sessions[0].freed).toBe(true);
  });

  const kneeRequest = (level = 2, detector: Detector = "sc"): KneeRequest => ({
    mode: "narrow",
    detector,
    level,
    aroundDb: 5.42,
    seed: 3,
  });
  const kneeSteps = (id?: number) =>
    posted.flatMap((m) => (m.kind === "knee" && (id === undefined || m.id === id) ? [m.step] : []));

  it("posts a knee search's trials in order under its id, the last with the end", async () => {
    await send({ kind: "knee", id: 1, request: kneeRequest(2, "mf") });
    await vi.waitFor(() => expect(kneeSteps().at(-1)?.end).not.toBeNull());
    await quiet();

    expect(posted.every((m) => m.kind === "knee" && m.id === 1)).toBe(true);
    expect(kneeSteps().map((s) => s.cnrDb)).toEqual([5, 6, 7, 8, 9]);
    expect(kneeSteps().map((s) => s.end?.kneeDb ?? null)).toEqual([null, null, null, null, 5.125]);
    expect(wasm.probes[0].knees).toEqual([{ level: 2, aroundDb: 5.42, seed: 3 }]);
    expect(wasm.probes[0].detector).toBe("mf");
  });

  it("yields between slices of a knee search, and stops posting once it is stopped", async () => {
    tickingClock();
    wasm.probeTrials = Infinity;
    await send({ kind: "knee", id: 1, request: kneeRequest() });
    const first = kneeSteps().length;
    expect(first).toBeGreaterThan(0);
    expect(first).toBeLessThan(10);
    await vi.waitFor(() => expect(kneeSteps().length).toBeGreaterThan(first));
    await send({ kind: "stop", id: 1 });
    const count = posted.length;

    await quiet();
    expect(posted.length).toBe(count);
  });

  it("replaces a run with a knee search on the same modem, and a knee search with a run", async () => {
    tickingClock();
    wasm.probeTrials = Infinity;
    await send({ kind: "probe", id: 1, request: probeRequest() });
    await send({ kind: "knee", id: 2, request: kneeRequest(4) });
    let count = posted.length;
    await vi.waitFor(() => expect(kneeSteps(2).length).toBeGreaterThan(10));
    expect(posted.slice(count).every((m) => m.id === 2)).toBe(true);

    await send({ kind: "probe", id: 3, request: probeRequest() });
    count = posted.length;
    await vi.waitFor(() => expect(steps(3).length).toBeGreaterThan(10));
    expect(posted.slice(count).every((m) => m.id === 3)).toBe(true);
    expect(wasm.probes.length).toBe(1);
  });

  it("reports a knee search the wasm refuses, or a trial of it that fails, under its id", async () => {
    await send({ kind: "knee", id: 1, request: kneeRequest(9) });
    wasm.probeThrows = true;
    await send({ kind: "knee", id: 2, request: kneeRequest() });
    await quiet();

    expect(posted).toEqual([
      { id: 1, kind: "error", message: "Error: no level 9: must be 0 to 6" },
      { id: 2, kind: "error", message: "Error: the run has its verdict already" },
    ]);
  });

  it("starts nothing for a knee search stopped during the wasm load", async () => {
    const load = deferred();
    wasm.load = () => load.promise;
    const started = send({ kind: "knee", id: 1, request: kneeRequest() });
    await send({ kind: "stop", id: 1 });
    load.resolve();
    await started;

    expect(posted).toEqual([]);
  });
});
