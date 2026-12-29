import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  BurstData,
  BurstRequest,
  FromWorker,
  KneeRequest,
  KneeStep,
  MonitorConfig,
  MonitorEvent,
  ProbeRequest,
  ProbeStep,
  ScenarioInfo,
  SessionConfig,
  ToWorker,
} from "./messages";

/// Stands in for the Web Worker: records what the page sends, and lets a test reply.
class FakeWorker {
  sent: ToWorker[] = [];
  /// The transfer list of each sent message, by index into `sent`.
  transfers: Transferable[][] = [];
  terminated = false;
  onmessage: ((e: { data: FromWorker }) => void) | null = null;
  onerror: ((e: { message: string }) => void) | null = null;
  constructor() {
    workers.push(this);
  }
  postMessage(m: ToWorker, transfer: Transferable[] = []) {
    this.sent.push(m);
    this.transfers.push(transfer);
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
  {
    name: "clean",
    description: "Calls.",
    defaults: { mode: "narrow", seed: 1, cnrDb: 20, fading: null, detector: "sc" },
    stations: {
      names: ["A", "B"],
      hears: [
        [false, true],
        [true, false],
      ],
      order: [0, 1],
      digi: [null, null],
    },
  },
];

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

  it("resolves the level names with the reply to its own request", async () => {
    const asked = engine.levels();
    expect(workers[0].sent).toEqual([{ kind: "levels", id: 1 }]);
    workers[0].reply({ id: 1, kind: "levels", names: ["BPSK 1/2"] });
    expect(await asked).toEqual(["BPSK 1/2"]);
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

  it("passes session messages to the session after the scenarios are listed", async () => {
    const listed = engine.scenarios();
    workers[0].reply({ id: 1, kind: "scenarios", scenarios: list });
    await listed;
    const seen: FromWorker[] = [];
    const id = engine.open(config, (m) => seen.push(m));
    workers[0].reply({ id, kind: "built", ms: 1 });

    expect(seen).toEqual([{ id, kind: "built", ms: 1 }]);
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

  it.each<FromWorker["kind"]>(["end", "error"])(
    "drops messages and sends no close after a session's %s",
    (kind) => {
      const seen: FromWorker[] = [];
      const id = engine.open(config, (m) => seen.push(m));
      const last: FromWorker =
        kind === "end"
          ? { id, kind, state: "done", simS: 1, ms: 1 }
          : { id, kind: "error", message: "failed" };
      workers[0].reply(last);
      workers[0].reply({ id, kind: "events", events: [], now: 2 });
      engine.close(id);

      expect(seen).toEqual([last]);
      expect(workers[0].sent.map((m) => m.kind)).toEqual(["open"]);
    },
  );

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

    expect(seen).toEqual([
      { id, kind: "error", message: "the worker failed to load; has npm run wasm been run?" },
    ]);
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
  const request: BurstRequest = { mode: "wide", level: 2, ncw: 3 };
  /// Only the parts of a burst these tests look at; the engine passes it on untouched.
  const data = (ncw: number) => ({ meta: { ncw }, buildMs: 0, ms: 1 }) as unknown as BurstData;

  it("sends a burst request and resolves it with the reply of its id", async () => {
    const asked = engine.burst(request);
    expect(workers[0].sent).toEqual([{ kind: "burst", id: 1, request }]);
    workers[0].reply({ id: 1, kind: "burst", burst: data(3) });

    expect(await asked).toEqual(data(3));
  });

  it("passes a burst's typed arrays on as they came", async () => {
    const asked = engine.burst(request);
    const bitCells = new Uint32Array([8, 17]);
    const ideal = new Float32Array([1, 0, NaN, NaN]);
    workers[0].reply({ id: 1, kind: "burst", burst: { ...data(3), bitCells, ideal } });

    const got = await asked;
    expect(got.bitCells).toBe(bitCells);
    expect(got.ideal).toBe(ideal);
  });

  it("resolves each of two burst requests with its own reply, in any order", async () => {
    const first = engine.burst(request);
    const second = engine.burst({ ...request, ncw: 1 });
    workers[0].reply({ id: 2, kind: "burst", burst: data(1) });
    workers[0].reply({ id: 1, kind: "burst", burst: data(3) });

    expect(await first).toEqual(data(3));
    expect(await second).toEqual(data(1));
  });

  it("rejects a burst on an error reply", async () => {
    const asked = engine.burst(request);
    workers[0].reply({ id: 1, kind: "error", message: "Error: no level 9" });
    await expect(asked).rejects.toThrow("no level 9");
  });

  it("rejects a burst on a reply of another kind", async () => {
    const asked = engine.burst(request);
    workers[0].reply({ id: 1, kind: "scenarios", scenarios: [] });
    await expect(asked).rejects.toThrow("a scenarios reply to a burst request");
  });

  it("rejects every waiting burst when the worker fails to load", async () => {
    const first = engine.burst(request);
    const second = engine.burst(request);
    workers[0].onerror?.({ message: "SyntaxError: bad module" });

    await expect(first).rejects.toThrow("SyntaxError: bad module");
    await expect(second).rejects.toThrow("SyntaxError: bad module");
  });

  it("keeps a session's messages apart from a burst's", async () => {
    const seen: FromWorker[] = [];
    const id = engine.open(config, (m) => seen.push(m));
    const asked = engine.burst(request);
    workers[0].reply({ id: id + 1, kind: "burst", burst: data(3) });
    workers[0].reply({ id, kind: "built", ms: 2 });

    expect(await asked).toEqual(data(3));
    expect(seen).toEqual([{ id, kind: "built", ms: 2 }]);
  });

  const monitorConfig: MonitorConfig = { mode: "narrow", detector: "sc", inputHz: 44100 };
  const burstEvent: MonitorEvent = {
    kind: "burst",
    t: 1.5,
    burst: "ConnectReq",
    session: 3,
    level: 0,
    level_name: "BPSK 1/2",
    ncw: 1,
    ok: 1,
    req_level: 0,
    burst_id: 0,
    ack_burst: 0,
    ack_offset: 0,
    bitmap: 0,
    flags: 0,
    snr_db: 12,
    rms_dbfs: -30,
    peak_dbfs: -20,
    calls: { src: "LA1AAA", dst: "LA2BBB", digis: [] },
    preview: { hex: "56", text: "V", bytes: 1 },
  };

  it("opens a monitor fed by messages and passes it its events and levels", () => {
    const seen: FromWorker[] = [];
    const id = engine.openMonitor(monitorConfig, { kind: "audio" }, (m) => seen.push(m));
    expect(workers[0].sent).toEqual([
      { kind: "monitorOpen", id, source: { kind: "audio" }, ...monitorConfig },
    ]);
    expect(workers[0].transfers[0]).toEqual([]);
    workers[0].reply({ id, kind: "monitor", events: [burstEvent] });
    workers[0].reply({ id, kind: "level", rmsDbfs: -30, peakDbfs: -20, seconds: 0.02 });

    expect(seen).toEqual([
      { id, kind: "monitor", events: [burstEvent] },
      { id, kind: "level", rmsDbfs: -30, peakDbfs: -20, seconds: 0.02 },
    ]);
  });

  it("pushes audio into the open monitor with its buffer transferred", () => {
    const id = engine.openMonitor(monitorConfig, { kind: "audio" }, () => {});
    const samples = new Float32Array(882);
    engine.pushMonitor(id, samples);

    expect(workers[0].sent.at(-1)).toEqual({ kind: "monitorAudio", id, samples });
    expect(workers[0].transfers.at(-1)).toEqual([samples.buffer]);
  });

  it("transfers a monitor's port or file with its open", () => {
    const { port1 } = new MessageChannel();
    engine.openMonitor(monitorConfig, { kind: "port", port: port1 }, () => {});
    const samples = new Float32Array(10);
    engine.openMonitor(monitorConfig, { kind: "file", samples }, () => {});
    port1.close();

    expect(workers[0].transfers).toEqual([[port1], [samples.buffer]]);
  });

  it("closes a monitor, then sends it no audio and drops its stragglers", () => {
    const seen: FromWorker[] = [];
    const id = engine.openMonitor(monitorConfig, { kind: "audio" }, (m) => seen.push(m));
    engine.closeMonitor(id);
    engine.pushMonitor(id, new Float32Array(4));
    engine.closeMonitor(id);
    workers[0].reply({ id, kind: "level", rmsDbfs: -30, peakDbfs: -20, seconds: 0.02 });

    expect(workers[0].sent.map((m) => m.kind)).toEqual(["monitorOpen", "monitorClose"]);
    expect(seen).toEqual([]);
  });

  it("tells a replaced monitor it was closed and sends it no more audio", () => {
    const old: FromWorker[] = [];
    const a = engine.openMonitor(monitorConfig, { kind: "audio" }, (m) => old.push(m));
    engine.openMonitor(monitorConfig, { kind: "audio" }, () => {});
    engine.pushMonitor(a, new Float32Array(4));
    workers[0].reply({ id: a, kind: "level", rmsDbfs: -30, peakDbfs: -20, seconds: 0.02 });

    expect(old).toEqual([{ id: a, kind: "error", message: "closed by a newer monitor" }]);
    expect(workers[0].sent.map((m) => m.kind)).toEqual(["monitorOpen", "monitorOpen"]);
  });

  it("keeps a monitor and a session apart", () => {
    const session: FromWorker[] = [];
    const heard: FromWorker[] = [];
    const s = engine.open(config, (m) => session.push(m));
    const m = engine.openMonitor(monitorConfig, { kind: "audio" }, (x) => heard.push(x));
    workers[0].reply({ id: s, kind: "built", ms: 1 });
    workers[0].reply({ id: m, kind: "built", ms: 2 });
    engine.close(s);
    workers[0].reply({ id: m, kind: "monitorDone", seconds: 3 });

    expect(session).toEqual([{ id: s, kind: "built", ms: 1 }]);
    expect(heard).toEqual([
      { id: m, kind: "built", ms: 2 },
      { id: m, kind: "monitorDone", seconds: 3 },
    ]);
  });

  it("drops a monitor's messages and sends no close after its error", () => {
    const seen: FromWorker[] = [];
    const id = engine.openMonitor(monitorConfig, { kind: "audio" }, (m) => seen.push(m));
    workers[0].reply({ id, kind: "error", message: "Error: input rate 4000 Hz" });
    workers[0].reply({ id, kind: "level", rmsDbfs: -30, peakDbfs: -20, seconds: 0.02 });
    engine.closeMonitor(id);

    expect(seen).toEqual([{ id, kind: "error", message: "Error: input rate 4000 Hz" }]);
    expect(workers[0].sent.map((m) => m.kind)).toEqual(["monitorOpen"]);
  });

  it("reports a worker load failure to the open monitor", () => {
    const seen: FromWorker[] = [];
    const id = engine.openMonitor(monitorConfig, { kind: "audio" }, (m) => seen.push(m));
    workers[0].onerror?.({ message: "SyntaxError: bad module" });

    expect(seen).toEqual([{ id, kind: "error", message: "SyntaxError: bad module" }]);
  });

  const probeRequest: ProbeRequest = {
    mode: "narrow",
    detector: "sc",
    level: 2,
    cnrDb: 6.25,
    seed: 1,
  };
  const step = (trials: number, verdict: ProbeStep["verdict"] = null): ProbeStep => ({
    trial: { outcome: "received", failed: 0, snrDb: 9 },
    trials,
    lost: 0,
    lo: 0,
    hi: 0.5,
    verdict,
  });

  it("sends a probe and passes its trials to its handler in order, ending at the verdict", () => {
    const seen: FromWorker[] = [];
    const id = engine.probe(probeRequest, (m) => seen.push(m));
    expect(workers[0].sent).toEqual([{ kind: "probe", id, request: probeRequest }]);
    workers[0].reply({ id, kind: "trial", step: step(1) });
    workers[0].reply({ id, kind: "trial", step: step(2, "below") });
    workers[0].reply({ id, kind: "trial", step: step(3) });
    engine.stopProbe(id);

    expect(seen.map((m) => m.kind === "trial" && m.step.trials)).toEqual([1, 2]);
    // The run ended with its verdict, so there is nothing to stop.
    expect(workers[0].sent.map((m) => m.kind)).toEqual(["probe"]);
  });

  it("stops a probe and drops its stragglers", () => {
    const seen: FromWorker[] = [];
    const id = engine.probe(probeRequest, (m) => seen.push(m));
    engine.stopProbe(id);
    workers[0].reply({ id, kind: "trial", step: step(1) });

    expect(workers[0].sent.at(-1)).toEqual({ kind: "stop", id });
    expect(seen).toEqual([]);
  });

  it("tells a replaced probe so, then drops its stragglers and ignores its stop", () => {
    const old: FromWorker[] = [];
    const a = engine.probe(probeRequest, (m) => old.push(m));
    const b = engine.probe(probeRequest, () => {});
    workers[0].reply({ id: a, kind: "trial", step: step(1) });
    engine.stopProbe(a);

    expect(old).toEqual([{ id: a, kind: "error", message: "replaced by a newer run" }]);
    expect(workers[0].sent).toEqual([
      { kind: "probe", id: a, request: probeRequest },
      { kind: "probe", id: b, request: probeRequest },
    ]);
  });

  it("passes a probe's error to its handler with its id and ends the run", () => {
    const seen: FromWorker[] = [];
    const id = engine.probe(probeRequest, (m) => seen.push(m));
    workers[0].reply({ id, kind: "error", message: "Error: no level 9" });
    workers[0].reply({ id, kind: "trial", step: step(1) });
    engine.stopProbe(id);

    expect(seen).toEqual([{ id, kind: "error", message: "Error: no level 9" }]);
    expect(workers[0].sent.map((m) => m.kind)).toEqual(["probe"]);
  });

  it("keeps a probe and a session apart: each gets its own messages and neither closes the other", () => {
    const session: FromWorker[] = [];
    const run: FromWorker[] = [];
    const s = engine.open(config, (m) => session.push(m));
    const p = engine.probe(probeRequest, (m) => run.push(m));
    const t = engine.open(config, (m) => session.push(m));
    workers[0].reply({ id: p, kind: "trial", step: step(1) });
    workers[0].reply({ id: t, kind: "built", ms: 1 });
    engine.close(t);
    workers[0].reply({ id: p, kind: "trial", step: step(2) });

    expect(session).toEqual([
      { id: s, kind: "error", message: "closed by a newer session" },
      { id: t, kind: "built", ms: 1 },
    ]);
    expect(run.map((m) => m.kind === "trial" && m.step.trials)).toEqual([1, 2]);
  });

  it("tells the probe when the worker fails to load", () => {
    const seen: FromWorker[] = [];
    const id = engine.probe(probeRequest, (m) => seen.push(m));
    workers[0].onerror?.({ message: "SyntaxError: bad module" });

    expect(seen).toEqual([{ id, kind: "error", message: "SyntaxError: bad module" }]);
    engine.stopProbe(id);
    engine.probe(probeRequest, () => {});
    expect(seen).toHaveLength(1);
    expect(workers[1].sent.map((m) => m.kind)).toEqual(["probe"]);
  });

  const kneeRequest: KneeRequest = {
    mode: "wide",
    detector: "mf",
    level: 1,
    aroundDb: 6.15,
    seed: 2,
  };
  const kneeStep = (cnrDb: number, last = false): KneeStep => ({
    cnrDb,
    step: step(100, "below"),
    end: last ? { end: "crossing", kneeDb: 6.875, loDb: 6.75, hiDb: 7 } : null,
  });

  it("sends a knee search and passes its trials to its handler in order, ending at the end", () => {
    const seen: FromWorker[] = [];
    const id = engine.findKnee(kneeRequest, (m) => seen.push(m));
    expect(workers[0].sent).toEqual([{ kind: "knee", id, request: kneeRequest }]);
    workers[0].reply({ id, kind: "knee", step: kneeStep(8) });
    workers[0].reply({ id, kind: "knee", step: kneeStep(7, true) });
    workers[0].reply({ id, kind: "knee", step: kneeStep(6) });
    engine.stopProbe(id);

    expect(seen.map((m) => m.kind === "knee" && m.step.cnrDb)).toEqual([8, 7]);
    expect(workers[0].sent.map((m) => m.kind)).toEqual(["knee"]);
  });

  it("stops a knee search and drops its stragglers", () => {
    const seen: FromWorker[] = [];
    const id = engine.findKnee(kneeRequest, (m) => seen.push(m));
    engine.stopProbe(id);
    workers[0].reply({ id, kind: "knee", step: kneeStep(8) });

    expect(workers[0].sent.at(-1)).toEqual({ kind: "stop", id });
    expect(seen).toEqual([]);
  });

  it("replaces a run with a knee search and a knee search with a run, telling the replaced one", () => {
    const run: FromWorker[] = [];
    const search: FromWorker[] = [];
    const a = engine.probe(probeRequest, (m) => run.push(m));
    const b = engine.findKnee(kneeRequest, (m) => search.push(m));
    workers[0].reply({ id: a, kind: "trial", step: step(1) });
    workers[0].reply({ id: b, kind: "knee", step: kneeStep(8) });
    const c = engine.probe(probeRequest, () => {});

    expect(run).toEqual([{ id: a, kind: "error", message: "replaced by a newer run" }]);
    expect(search).toEqual([
      { id: b, kind: "knee", step: kneeStep(8) },
      { id: b, kind: "error", message: "replaced by a newer run" },
    ]);
    expect(workers[0].sent.map((m) => [m.kind, m.id])).toEqual([
      ["probe", a],
      ["knee", b],
      ["probe", c],
    ]);
  });
});
