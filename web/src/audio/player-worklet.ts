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
/// Share of each channel also played on the other in stereo, so a station
/// heard on headphones is not wholly on one ear. Mono is a share of 1.
const CROSSFEED = 0.2;

class Player extends AudioWorkletProcessor {
  private readonly ring = new Ring(Math.round(CAPACITY_S * sampleRate), Math.round(LEAD_S * sampleRate), CHANNELS);
  private mono = false;
  private frames = 0;
  private reported: number | undefined;
  private epoch = 0;

  constructor() {
    super();
    // An error thrown here would only reach the worklet's console: unlike one
    // from `process`, it fires no `processorerror` on the page.
    this.port.onmessage = (e: MessageEvent<ToPlayer>) => {
      try {
        this.handle(e.data);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        this.port.postMessage({ kind: "error", message } satisfies FromPlayer);
      }
    };
  }

  private handle(m: ToPlayer) {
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
  }

  process(_inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    this.ring.pull(outputs[0]);
    const [left, right] = outputs[0];
    // Added, not averaged: a station heard alone keeps its level on its own side.
    const share = this.mono ? 1 : CROSSFEED;
    for (let i = 0; i < left.length; i++) {
      const l = left[i];
      const r = right[i];
      left[i] = l + share * r;
      right[i] = r + share * l;
    }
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
