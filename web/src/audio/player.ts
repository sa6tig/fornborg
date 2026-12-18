/// <reference types="vite/client" />
// `?worker&url` bundles the worklet with its imports into one module and gives
// its URL, in `npm run dev` and `npm run build` alike; a plain
// `new URL(..., import.meta.url)` would serve the TypeScript source unbuilt.
import workletUrl from "./player-worklet.ts?worker&url";
import type { ToPlayer } from "../messages";

/// The modem's sample rate, Hz. The worker's audio is at this rate and is not resampled.
const FS = 48000;

/// Plays the worker's audio messages through the speakers.
export class Player {
  private readonly ctx: AudioContext;
  /// Settles once the worklet is loaded; rejects if it fails to load.
  readonly ready: Promise<AudioWorkletNode>;

  /// Create it in a click handler: browsers start an `AudioContext` made
  /// outside a user gesture suspended. Throws if the browser will not run at `FS`.
  constructor() {
    this.ctx = new AudioContext({ sampleRate: FS });
    if (this.ctx.sampleRate !== FS) {
      const rate = this.ctx.sampleRate;
      void this.ctx.close();
      throw new Error(`the browser plays audio at ${rate} Hz, not ${FS} Hz`);
    }
    this.ready = this.ctx.audioWorklet.addModule(workletUrl).then(() => {
      const node = new AudioWorkletNode(this.ctx, "fornborg-player", { numberOfInputs: 0, outputChannelCount: [1] });
      node.connect(this.ctx.destination);
      return node;
    });
  }

  /// Takes ownership of `samples`: its buffer is transferred to the worklet.
  play(t: number, samples: Float32Array) {
    this.send({ kind: "audio", t, samples }, [samples.buffer]);
  }

  /// Drops what is buffered; the next audio starts a new lead.
  flush() {
    this.send({ kind: "flush" });
  }

  /// Resumes playback if the browser suspended the context.
  resume() {
    if (this.ctx.state === "suspended") void this.ctx.resume();
  }

  close() {
    void this.ctx.close();
  }

  // Messages wait for the worklet in the order they were sent. A load failure
  // is reported once, through `ready`, so the sends ignore it.
  private send(m: ToPlayer, transfer: Transferable[] = []) {
    this.ready.then(
      (node) => node.port.postMessage(m, transfer),
      () => {},
    );
  }
}
