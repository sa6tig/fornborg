import init, {
  Anatomy,
  levels,
  Probe,
  scenarios,
  Session as WasmSession,
} from "../pkg/fornborg_wasm.js";
import {
  type BurstData,
  type BurstMeta,
  type BurstRequest,
  type Detector,
  type FromWorker,
  type JsEvent,
  type KneeRequest,
  type KneeStep,
  type ProbeRequest,
  type ProbeStep,
  type ScenarioInfo,
  type SessionConfig,
  sendsAudio,
  STEP_S,
  type ToWorker,
} from "./messages";

/// Steps per call into wasm when unpaced: 1 simulated second.
const BATCH = 100;
/// Real milliseconds between catch-ups when paced.
const TICK_MS = 20;
/// Real milliseconds an unpaced run computes before it yields, so a close can get in.
const SLICE_MS = 50;

/// Paced runs aim for `sim0 + (now - wall0) * speed` simulated seconds. A speed
/// change moves the anchor to the present, so the new pace starts from where the run is.
type Session = {
  id: number;
  sim: WasmSession;
  speed: number;
  sound: boolean;
  /// Whether the simulation makes audio: see `sendsAudio`.
  audio: boolean;
  /// Real milliseconds, `performance.now()`.
  wall0: number;
  /// Simulated seconds.
  sim0: number;
  timer?: ReturnType<typeof setTimeout>;
};

let current: Session | undefined;
/// The highest session id the page has closed. Ids only grow, so an open that
/// finds its id at or below this was closed while it waited for the wasm.
let closedUpTo = 0;
/// Speed and sound changes for a session not built yet: the page can change them
/// while the first open waits for the wasm.
let pending: { id: number; speed?: number; sound?: boolean } | undefined;

let ready: Promise<unknown> | undefined;
/// Loads the wasm once. A failed load is forgotten, so the next open tries again.
const load = () =>
  (ready ??= init().catch((err: unknown) => {
    ready = undefined;
    throw err;
  }));

// Nested setTimeout(0) is clamped to about 4 ms, which would show as idle time
// in an unpaced run; a message to ourselves yields without the clamp.
const channel = new MessageChannel();
let resume: (() => void) | undefined;
channel.port1.onmessage = () => resume?.();
const yieldThen = (f: () => void) => {
  resume = f;
  channel.port2.postMessage(null);
};

// Probe runs yield through a channel of their own: sharing `resume` with an unpaced
// session would let one drop the other's continuation. At most one wake-up is in flight,
// so a run that starts while a stopped run's wake-up is pending takes it over rather
// than starting a second chain of slices.
const probeChannel = new MessageChannel();
let probeResume: (() => void) | undefined;
let probeQueued = false;
probeChannel.port1.onmessage = () => {
  probeQueued = false;
  const f = probeResume;
  probeResume = undefined;
  f?.();
};
const probeYieldThen = (f: () => void) => {
  probeResume = f;
  if (probeQueued) return;
  probeQueued = true;
  probeChannel.port2.postMessage(null);
};

const post = (m: FromWorker, transfer: Transferable[] = []) => self.postMessage(m, transfer);

/// The modems of the burst requests, one per mode, built on first use and kept for the life of the worker.
let anatomy: Anatomy | undefined;

/// One burst, built while any session waits: a burst takes a fraction of a second once its mode's modem is built.
const burst = (id: number, r: BurstRequest) => {
  anatomy ??= new Anatomy();
  const t0 = performance.now();
  const built = anatomy.prepare(r.mode);
  const t1 = performance.now();
  const b = anatomy.burst(r.mode, r.level, r.ncw);
  try {
    const data: BurstData = {
      meta: JSON.parse(b.meta()) as BurstMeta,
      roles: b.roles(),
      magnitudeDb: b.magnitude_db(),
      stftDb: b.stft_db(),
      cellBits: b.cell_bits(),
      ideal: b.ideal(),
      equalised: b.equalised(),
      dataBits: b.data_bits(),
      scrambleBits: b.scramble_bits(),
      bitCells: b.bit_cells(),
      buildMs: built ? t1 - t0 : 0,
      ms: performance.now() - t1,
    };
    // A buffer listed twice makes postMessage throw, so arrays that share one list it once.
    const buffers = new Set(
      Object.values(data).flatMap((v) => (ArrayBuffer.isView(v) ? [v.buffer] : [])),
    );
    post({ id, kind: "burst", burst: data }, [...buffers]);
  } finally {
    b.free();
  }
};

const close = () => {
  if (!current) return;
  clearTimeout(current.timer);
  current.sim.free();
  current = undefined;
};

/// Turns the simulation's audio on or off to match the session's speed and sound.
const applyAudio = (s: Session) => {
  const audio = sendsAudio(s.speed, s.sound);
  if (audio !== s.audio) s.sim.set_audio(audio);
  s.audio = audio;
};

/// Runs up to `steps` steps and posts their events with the new simulated time,
/// then their audio if the simulation makes any.
const run = (s: Session, steps: number) => {
  const t = s.sim.now();
  post({
    id: s.id,
    kind: "events",
    events: JSON.parse(s.sim.step(steps)) as JsEvent[],
    now: s.sim.now(),
  });
  if (!s.audio) return;
  const samples = s.sim.take_audio();
  const channels = s.sim.audio_channels();
  if (samples.length > 0) post({ id: s.id, kind: "audio", t, channels, samples }, [samples.buffer]);
};

const open = async (id: number, config: SessionConfig) => {
  await load();
  if (id <= closedUpTo) return;
  // After the await: two opens can wait on the load together, and the later must close the earlier.
  close();
  const t0 = performance.now();
  const sim = new WasmSession(
    config.mode,
    config.seed,
    config.cnrDb,
    config.fading,
    config.detector,
    config.scenario,
  );
  const t1 = performance.now();
  const early = pending?.id === id ? pending : undefined;
  pending = undefined;
  const speed = early?.speed ?? config.speed;
  const sound = early?.sound ?? config.sound;
  const s: Session = { id, sim, speed, sound, audio: false, wall0: t1, sim0: 0 };
  applyAudio(s);
  current = s;
  post({ id, kind: "built", ms: t1 - t0 });

  // Catch the simulation up with the wall clock times the speed. A step that
  // falls behind is caught up on the next tick, so slow decodes only delay output.
  // Each tick schedules the next by the speed it reads, so a speed change between
  // paced and unpaced takes effect at the tick already scheduled.
  const tick = () => {
    if (current !== s) return;
    try {
      if (s.speed <= 0) {
        const until = performance.now() + SLICE_MS;
        while (sim.state() === "running" && performance.now() < until) run(s, BATCH);
      } else {
        const target = s.sim0 + ((performance.now() - s.wall0) / 1000) * s.speed;
        const due = Math.floor((target - sim.now()) / STEP_S);
        // Clamped to u32 in case the page sends an infinite speed, which would make step() throw.
        if (due > 0) run(s, Math.min(due, 0xffffffff));
      }
      if (sim.state() !== "running") {
        post({ id, kind: "end", state: sim.state(), simS: sim.now(), ms: performance.now() - t1 });
        close();
      } else if (s.speed <= 0) {
        yieldThen(tick);
      } else {
        s.timer = setTimeout(tick, TICK_MS);
      }
    } catch (err) {
      post({ id, kind: "error", message: String(err) });
      close();
    }
  };
  tick();
};

/// The modems of the probe runs, one per mode and detector, built on first use and kept for the
/// life of the worker: at most four, each with its own LDPC codes, and wasm memory never
/// shrinks. Keeping them spares a rebuild each time the visitor switches back.
const probes = new Map<string, Probe>();
/// The id of the probe run or knee search that steps; undefined when none does.
let probing: number | undefined;
/// The highest probe or knee id the page has asked for. One that finds a higher one after
/// the wasm load was replaced while it waited.
let newestProbe = 0;
/// The highest probe or knee id the page has stopped, as `closedUpTo` for sessions.
let stoppedUpTo = 0;

const probeFor = (mode: string, detector: Detector) => {
  const key = `${mode} ${detector}`;
  let p = probes.get(key);
  if (!p) {
    p = new Probe(mode, detector);
    probes.set(key, p);
  }
  return p;
};

/// Whether run `id` should start once the wasm has loaded: neither stopped nor replaced.
const starts = (id: number) => id > stoppedUpTo && id >= newestProbe;

/// Makes `id` the run that steps and calls `step` for about `SLICE_MS` at a time, until it
/// returns true for the last step, throws, or the run is stopped or replaced.
const slices = (id: number, step: () => boolean) => {
  probing = id;
  const slice = () => {
    if (probing !== id) return;
    try {
      const until = performance.now() + SLICE_MS;
      do {
        if (step()) {
          probing = undefined;
          return;
        }
      } while (performance.now() < until);
      probeYieldThen(slice);
    } catch (err) {
      probing = undefined;
      post({ id, kind: "error", message: String(err) });
    }
  };
  slice();
};

/// The probe for run or search `id` once the wasm is loaded, with the one before stopped;
/// undefined if `id` is stopped or no longer the newest.
const probeAfterLoad = async (id: number, r: { mode: string; detector: Detector }) => {
  await load();
  if (!starts(id)) return undefined;
  // The run before stops here even if this one is refused: the page has replaced it.
  probing = undefined;
  return probeFor(r.mode, r.detector);
};

/// Runs trials, posting each, until a verdict, an error, a stop or a newer run.
const probe = async (id: number, r: ProbeRequest) => {
  const p = await probeAfterLoad(id, r);
  if (!p) return;
  p.start(r.level, r.cnrDb, r.seed);
  slices(id, () => {
    const step = JSON.parse(p.step()) as ProbeStep;
    post({ id, kind: "trial", step });
    return step.verdict !== null;
  });
};

/// Runs a knee search, posting each trial, until its end, an error, a stop or a newer run.
const knee = async (id: number, r: KneeRequest) => {
  const p = await probeAfterLoad(id, r);
  if (!p) return;
  p.start_knee(r.level, r.aroundDb, r.seed);
  slices(id, () => {
    const step = JSON.parse(p.step_knee()) as KneeStep;
    post({ id, kind: "knee", step });
    return step.end !== null;
  });
};

/// Whether session `id` is neither closed nor older than the open one: one still waiting for the wasm.
const isPending = (id: number) => id > closedUpTo && (current === undefined || id > current.id);

self.onmessage = async (e: MessageEvent<ToWorker>) => {
  const m = e.data;
  try {
    switch (m.kind) {
      case "scenarios":
        await load();
        post({ id: m.id, kind: "scenarios", scenarios: JSON.parse(scenarios()) as ScenarioInfo[] });
        break;
      case "levels":
        await load();
        post({ id: m.id, kind: "levels", names: JSON.parse(levels()) as string[] });
        break;
      case "burst":
        await load();
        burst(m.id, m.request);
        break;
      case "open":
        await open(m.id, m.config);
        break;
      case "probe":
      case "knee":
        newestProbe = Math.max(newestProbe, m.id);
        await (m.kind === "probe" ? probe(m.id, m.request) : knee(m.id, m.request));
        break;
      case "stop":
        stoppedUpTo = Math.max(stoppedUpTo, m.id);
        if (probing === m.id) probing = undefined;
        break;
      case "speed":
        if (current?.id === m.id) {
          current.speed = m.speed;
          current.wall0 = performance.now();
          current.sim0 = current.sim.now();
          applyAudio(current);
        } else if (isPending(m.id)) {
          pending = { ...(pending?.id === m.id ? pending : { id: m.id }), speed: m.speed };
        }
        break;
      case "sound":
        if (current?.id === m.id) {
          current.sound = m.on;
          applyAudio(current);
        } else if (isPending(m.id)) {
          pending = { ...(pending?.id === m.id ? pending : { id: m.id }), sound: m.on };
        }
        break;
      case "close":
        closedUpTo = Math.max(closedUpTo, m.id);
        if (current?.id === m.id) close();
        break;
    }
  } catch (err) {
    post({ id: m.id, kind: "error", message: String(err) });
  }
};
