import init, { Demo } from "../pkg/fornborg_wasm.js";
import type { FromWorker, JsEvent, Start } from "./messages";

/// Simulated seconds per step.
const STEP_S = 0.01;
/// Steps per call into wasm when unpaced: 1 simulated second.
const BATCH = 100;
/// Real milliseconds between catch-ups when paced.
const TICK_MS = 20;

const post = (m: FromWorker) => self.postMessage(m);

/// Runs up to `steps` steps and posts their events with the new simulated time.
const run = (demo: Demo, steps: number) =>
  post({ kind: "events", events: JSON.parse(demo.step(steps)) as JsEvent[], now: demo.now() });

self.onmessage = async (e: MessageEvent<Start>) => {
  try {
    await init();
    const t0 = performance.now();
    const demo = new Demo(e.data.mode, e.data.seed, e.data.cnrDb, e.data.detector);
    const t1 = performance.now();
    post({ kind: "built", ms: t1 - t0 });
    const speed = e.data.speed;

    const finish = () => {
      post({ kind: "end", state: demo.state(), simS: demo.now(), ms: performance.now() - t1 });
      demo.free();
    };

    if (speed <= 0) {
      while (demo.state() === "running") {
        run(demo, BATCH);
      }
      finish();
      return;
    }

    // Catch the simulation up with the wall clock times the speed. A step that
    // falls behind is caught up on the next tick, so slow decodes only delay output.
    const tick = () => {
      try {
        const target = ((performance.now() - t1) / 1000) * speed;
        const due = Math.floor((target - demo.now()) / STEP_S);
        if (due > 0) {
          // Clamped to u32, so ?speed=Infinity runs to the end instead of passing 0.
          run(demo, Math.min(due, 0xffffffff));
        }
        if (demo.state() === "running") setTimeout(tick, TICK_MS);
        else finish();
      } catch (err) {
        post({ kind: "error", message: String(err) });
      }
    };
    tick();
  } catch (err) {
    post({ kind: "error", message: String(err) });
  }
};
