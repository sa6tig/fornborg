import init, { Anatomy, scenarios, Session as WasmSession } from "../pkg/fornborg_wasm.js";
import {
  type BurstData,
  type BurstMeta,
  type BurstRequest,
  type FromWorker,
  type JsEvent,
  type ScenarioInfo,
  type SessionConfig,
  sendsAudio,
  type ToWorker,
} from "./messages";

/// Simulated seconds per step.
const STEP_S = 0.01;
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
    const arrays = [
      data.roles,
      data.magnitudeDb,
      data.stftDb,
      data.cellBits,
      data.ideal,
      data.equalised,
      data.dataBits,
      data.scrambleBits,
      data.bitCells,
    ];
    post(
      { id, kind: "burst", burst: data },
      arrays.map((a) => a.buffer),
    );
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
      case "burst":
        await load();
        burst(m.id, m.request);
        break;
      case "open":
        await open(m.id, m.config);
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
