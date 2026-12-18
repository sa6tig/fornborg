import init, { Demo } from "../pkg/fornborg_wasm.js";
import type { FromWorker, Start } from "./messages";

/// Steps per call into wasm: 1 simulated second.
const BATCH = 100;

const post = (m: FromWorker) => self.postMessage(m);

self.onmessage = async (e: MessageEvent<Start>) => {
  try {
    await init();
    const t0 = performance.now();
    const demo = new Demo(e.data.mode, e.data.seed);
    const t1 = performance.now();
    post({ kind: "built", ms: t1 - t0 });
    while (demo.state() === "running") {
      const lines = demo.step(BATCH);
      if (lines.length > 0) post({ kind: "lines", lines });
    }
    post({ kind: "end", state: demo.state(), simS: demo.now(), ms: performance.now() - t1 });
    demo.free();
  } catch (err) {
    post({ kind: "error", message: String(err) });
  }
};
