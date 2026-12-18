import type { FromPlayer, ToPlayer } from "../messages";
import { LEAD_S, Ring } from "./ring";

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
/// About 2 s: far more than the worker sends ahead at speed 1 or 2.
const CAPACITY_S = 2;
/// Channels of the worker's audio, and of the output.
const CHANNELS = 2;

class Player extends AudioWorkletProcessor {
  private readonly ring = new Ring(Math.round(CAPACITY_S * sampleRate), Math.round(LEAD_S * sampleRate), CHANNELS);
  private mono = false;
  private frames = 0;
  private reported: number | undefined;
  private epoch = 0;

  constructor() {
    super();
    this.port.onmessage = (e: MessageEvent<ToPlayer>) => {
      const m = e.data;
      switch (m.kind) {
        case "audio":
          if (m.channels !== CHANNELS) throw new Error(`audio of ${m.channels} channels; the player has ${CHANNELS}`);
          this.ring.push(Math.round(m.t * sampleRate), m.samples);
          break;
        case "drain":
          this.ring.drain();
          break;
        case "flush":
          this.ring.flush();
          this.epoch = m.epoch;
          this.reported = undefined;
          break;
        case "rate":
          this.ring.rate = m.rate;
          break;
        case "mono":
          this.mono = m.on;
          break;
      }
    };
  }

  process(_inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    const [left, right] = outputs[0];
    this.ring.pull(left, right);
    // The sum, not the mean: at the level of one station heard alone, as in stereo.
    if (this.mono) for (let i = 0; i < left.length; i++) left[i] = right[i] = left[i] + right[i];
    this.frames += left.length;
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
