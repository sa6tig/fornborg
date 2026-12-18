/// <reference types="vite/client" />
// `?worker&url` gives the worklet's URL: `npm run dev` serves it as an ES module
// that imports its dependencies, which `addModule` accepts, and `npm run build`
// bundles it into one file. A plain `new URL(..., import.meta.url)` would copy
// the TypeScript source into the build unbuilt.
import workletUrl from "./player-worklet.ts?worker&url";
import type { ToPlayer } from "../messages";

/// The modem's sample rate, Hz. The worker's audio is at this rate and is not resampled.
const FS = 48000;

/// Plays the worker's audio messages through the speakers.
export class Player {
  private readonly ctx: AudioContext;
  /// Settles once the worklet is loaded; rejects if it fails to load.
  readonly ready: Promise<AudioWorkletNode>;
  /// Called if the worklet throws while it plays. It then outputs silence for good.
  onError: (err: Error) => void = () => {};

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
      node.onprocessorerror = () => this.onError(new Error("the audio worklet stopped with an error"));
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
