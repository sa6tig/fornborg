import type { FromPlayer, ToPlayer } from "../messages";
import { Ring } from "./ring";

// The AudioWorklet global scope. TypeScript has no lib for it, and its DOM lib
// does not declare these names.
declare const sampleRate: number;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
}
declare function registerProcessor(name: string, processor: new () => AudioWorkletProcessor): void;

/// Output frames between played-time reports: about 21 ms, so the page's
/// cursor and held events move at about the worker's own 20 ms pace.
const REPORT_FRAMES = 1024;
/// About 2 s: far more than the worker sends ahead at speed 1.
const CAPACITY_S = 2;
/// Buffered audio before playback starts, and again after an underrun: covers a
/// slow decode in the worker and a busy main thread relaying the batch.
const LEAD_S = 0.15;

class Player extends AudioWorkletProcessor {
  private readonly ring = new Ring(Math.round(CAPACITY_S * sampleRate), Math.round(LEAD_S * sampleRate));
  private frames = 0;
  private reported: number | undefined;
  private epoch = 0;

  constructor() {
    super();
    this.port.onmessage = (e: MessageEvent<ToPlayer>) => {
      const m = e.data;
      if (m.kind === "audio") this.ring.push(Math.round(m.t * sampleRate), m.samples);
      else if (m.kind === "drain") this.ring.drain();
      else {
        this.ring.flush();
        this.epoch = m.epoch;
        this.reported = undefined;
      }
    };
  }

  process(_inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    const out = outputs[0][0];
    this.ring.pull(out);
    this.frames += out.length;
    const position = this.ring.position;
    if (this.frames >= REPORT_FRAMES && position !== undefined && position !== this.reported) {
      this.frames = 0;
      this.reported = position;
      this.port.postMessage({ kind: "played", t: position / sampleRate, epoch: this.epoch } satisfies FromPlayer);
    }
    return true;
  }
}

registerProcessor("fornborg-player", Player);
