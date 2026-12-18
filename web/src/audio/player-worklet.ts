import type { ToPlayer } from "../messages";
import { Ring } from "./ring";

// The AudioWorklet global scope. TypeScript has no lib for it, and its DOM lib
// does not declare these names.
declare const sampleRate: number;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
}
declare function registerProcessor(name: string, processor: new () => AudioWorkletProcessor): void;

/// About 2 s: far more than the worker sends ahead at speed 1.
const CAPACITY_S = 2;
/// Buffered audio before playback starts, and again after an underrun: covers a
/// slow decode in the worker and a busy main thread relaying the batch.
const LEAD_S = 0.15;

class Player extends AudioWorkletProcessor {
  private readonly ring = new Ring(Math.round(CAPACITY_S * sampleRate), Math.round(LEAD_S * sampleRate));

  constructor() {
    super();
    this.port.onmessage = (e: MessageEvent<ToPlayer>) => {
      const m = e.data;
      if (m.kind === "audio") this.ring.push(Math.round(m.t * sampleRate), m.samples);
      else this.ring.flush();
    };
  }

  process(_inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    this.ring.pull(outputs[0][0]);
    return true;
  }
}

registerProcessor("fornborg-player", Player);
