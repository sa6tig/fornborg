/// <reference types="vite/client" />
// `?worker&url` gives the worklet's URL: `npm run dev` serves it as an ES module
// that imports its dependencies, which `addModule` accepts, and `npm run build`
// bundles it into one file. A plain `new URL(..., import.meta.url)` would copy
// the TypeScript source into the build unbuilt.
import { CHANNELS } from "./mix";
import workletUrl from "./player-worklet.ts?worker&url";
import type { AudioBatch, FromPlayer, ToPlayer } from "../messages";

/// The modem's sample rate, Hz. The worker's audio is at this rate and is not resampled.
/// The test `the_page_s_copies_of_the_probe_constants_match_the_core` in
/// `crates/fornborg-wasm/src/lib.rs` pins it against the sensitivity probe's rate.
export const FS = 48000;

/// Plays the worker's audio messages through the speakers.
export class Player {
  private readonly ctx: AudioContext;
  /// Settles once the worklet is loaded; rejects if it fails to load.
  readonly ready: Promise<AudioWorkletNode>;
  /// Called if the worklet throws while it plays, after which it outputs silence
  /// for good, or refuses a message.
  onError: (err: Error) => void = () => {};
  /// Called with the simulated time, seconds, that has been heard so far.
  onPlayed: (t: number) => void = () => {};
  private epoch = 0;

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
      const node = new AudioWorkletNode(this.ctx, "fornborg-player", {
        numberOfInputs: 0,
        outputChannelCount: [CHANNELS],
      });
      node.connect(this.ctx.destination);
      node.onprocessorerror = () =>
        this.onError(new Error("the audio worklet stopped with an error"));
      node.port.onmessage = (e: MessageEvent<FromPlayer>) => {
        // Delayed rather than shifted back by the latency, so the last report of
        // a drained run still reaches the run's end time.
        const m = e.data;
        if (m.kind === "error") {
          this.onError(new Error(`the audio worklet refused a message: ${m.message}`));
          return;
        }
        const { t, epoch } = m;
        setTimeout(() => {
          if (epoch === this.epoch) this.onPlayed(t);
        }, this.latency() * 1000);
      };
      return node;
    });
  }

  /// Takes ownership of `m.samples`: its buffer is transferred to the worklet.
  play(m: AudioBatch) {
    this.send(m, [m.samples.buffer]);
  }

  /// Simulated seconds per real second, 1 or 2. A change waits for a new lead.
  setRate(rate: number) {
    this.send({ kind: "rate", rate });
  }

  /// Plays both channels on both speakers, or each on its own.
  setMono(on: boolean) {
    this.send({ kind: "mono", on });
  }

  /// Plays what is buffered without waiting for the lead: the session has ended.
  drain() {
    this.send({ kind: "drain" });
  }

  /// Drops what is buffered; the next audio starts a new lead.
  flush() {
    this.epoch++;
    this.send({ kind: "flush", epoch: this.epoch });
  }

  /// Resumes playback if the browser suspended the context; settles once it runs.
  resume(): Promise<void> {
    return this.ctx.state === "suspended" ? this.ctx.resume() : Promise.resolve();
  }

  /// Seconds from the worklet handing a sample over to it being heard.
  /// Either part is missing in some browsers; a missing part counts as 0.
  private latency() {
    return (this.ctx.baseLatency || 0) + (this.ctx.outputLatency || 0);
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
