import type { AudioBatch } from "../messages";
import { CHANNELS } from "./mix";

/// Seconds of a clip handed to the player ahead of the time played. The player starts one lead
/// (`LEAD_S`, 0.15 s) behind the newest frame it holds, so a whole clip pushed at once would play
/// only its last lead; and it buffers 2 s, so a longer clip would also lose the frames past that.
/// Fed this far ahead, a clip loses only part of the silence that leads every heard burst.
export const AHEAD_S = 0.3;

/// Both channels of the player from one: the same sample on each, interleaved.
export function stereo(mono: Float32Array): Float32Array {
  const out = new Float32Array(mono.length * CHANNELS);
  for (let i = 0; i < mono.length; i++)
    for (let c = 0; c < CHANNELS; c++) out[i * CHANNELS + c] = mono[i];
  return out;
}

/// One recorded clip, fed to the player as a session feeds it: in batches placed by time, no
/// further ahead than `AHEAD_S`.
export class Clip {
  private sent = 0;
  private readonly frames: number;

  /// `samples`: interleaved frames of `CHANNELS` samples at `fsHz`.
  constructor(
    private readonly samples: Float32Array,
    private readonly fsHz: number,
  ) {
    this.frames = samples.length / CHANNELS;
  }

  /// The batch due `elapsedS` real seconds after the first: every frame not yet sent up to
  /// `AHEAD_S` past that time; undefined when none is due. Its samples are a copy, so the
  /// player may take them.
  next(elapsedS: number): AudioBatch | undefined {
    const until = Math.min(this.frames, Math.floor((elapsedS + AHEAD_S) * this.fsHz));
    if (until <= this.sent) return undefined;
    const from = this.sent;
    this.sent = until;
    return {
      kind: "audio",
      t: from / this.fsHz,
      channels: CHANNELS,
      samples: this.samples.slice(from * CHANNELS, until * CHANNELS),
    };
  }

  /// Whether every frame has been sent.
  get done(): boolean {
    return this.sent >= this.frames;
  }

  /// The clip's length, seconds.
  get seconds(): number {
    return this.frames / this.fsHz;
  }
}
