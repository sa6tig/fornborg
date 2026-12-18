import init, { Demo } from "../pkg/fornborg_wasm.js";
import type { FromWorker, JsEvent, SessionConfig, ToWorker } from "./messages";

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
  demo: Demo;
  speed: number;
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
/// A speed change for a session not built yet: the page can change the speed
/// while the first open waits for the wasm.
let pendingSpeed: { id: number; speed: number } | undefined;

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

const post = (m: FromWorker) => self.postMessage(m);

const close = () => {
  if (!current) return;
  clearTimeout(current.timer);
  current.demo.free();
  current = undefined;
};

/// Runs up to `steps` steps and posts their events with the new simulated time.
const run = (s: Session, steps: number) =>
  post({ id: s.id, kind: "events", events: JSON.parse(s.demo.step(steps)) as JsEvent[], now: s.demo.now() });

const open = async (id: number, config: SessionConfig) => {
  await load();
  if (id <= closedUpTo) return;
  // After the await: two opens can wait on the load together, and the later must close the earlier.
  close();
  const t0 = performance.now();
  const demo = new Demo(config.mode, config.seed, config.cnrDb, config.detector);
  const t1 = performance.now();
  const speed = pendingSpeed?.id === id ? pendingSpeed.speed : config.speed;
  pendingSpeed = undefined;
  const s: Session = { id, demo, speed, wall0: t1, sim0: 0 };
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
        while (demo.state() === "running" && performance.now() < until) run(s, BATCH);
      } else {
        const target = s.sim0 + ((performance.now() - s.wall0) / 1000) * s.speed;
        const due = Math.floor((target - demo.now()) / STEP_S);
        // Clamped to u32 in case the page sends an infinite speed, which would otherwise pass 0.
        if (due > 0) run(s, Math.min(due, 0xffffffff));
      }
      if (demo.state() !== "running") {
        post({ id, kind: "end", state: demo.state(), simS: demo.now(), ms: performance.now() - t1 });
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

self.onmessage = async (e: MessageEvent<ToWorker>) => {
  const m = e.data;
  try {
    switch (m.kind) {
      case "open":
        await open(m.id, m.config);
        break;
      case "speed":
        if (current?.id === m.id) {
          current.speed = m.speed;
          current.wall0 = performance.now();
          current.sim0 = current.demo.now();
        } else if (m.id > closedUpTo && (current === undefined || m.id > current.id)) {
          pendingSpeed = { id: m.id, speed: m.speed };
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
