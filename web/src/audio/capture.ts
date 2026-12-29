/// Gathers one channel of the capture worklet's blocks into chunks of a fixed length.
export class Capture {
  private chunk: Float32Array;
  private filled = 0;

  /// `chunkFrames`: frames per chunk; `channel`: which input channel to keep, 0 the
  /// first. Throws unless both are whole numbers, `chunkFrames` at least 1.
  constructor(
    private readonly chunkFrames: number,
    private readonly channel: number,
  ) {
    if (!Number.isInteger(chunkFrames) || chunkFrames < 1)
      throw new Error(`chunks of ${chunkFrames} frames: need a whole number from 1`);
    if (!Number.isInteger(channel) || channel < 0)
      throw new Error(`channel ${channel}: need a whole number from 0`);
    this.chunk = new Float32Array(chunkFrames);
  }

  /// Takes one block, its channels as the worklet gets them, all `frames` long, and
  /// returns the chunks it completed, oldest first. Each returned chunk is a new
  /// array the caller may transfer. A block without the chosen channel counts as
  /// `frames` of silence: an unconnected input gives no channels, and dropping its
  /// frames would shift the time of everything heard after.
  push(block: Float32Array[], frames: number): Float32Array[] {
    const src = block[this.channel];
    const done: Float32Array[] = [];
    let at = 0;
    while (at < frames) {
      const n = Math.min(frames - at, this.chunkFrames - this.filled);
      if (src) this.chunk.set(src.subarray(at, at + n), this.filled);
      else this.chunk.fill(0, this.filled, this.filled + n);
      this.filled += n;
      at += n;
      if (this.filled === this.chunkFrames) {
        done.push(this.chunk);
        this.chunk = new Float32Array(this.chunkFrames);
        this.filled = 0;
      }
    }
    return done;
  }
}

/// Frames per chunk for a context at `rateHz` that sends chunks of `seconds`.
export const chunkFrames = (rateHz: number, seconds: number) =>
  Math.max(1, Math.round(rateHz * seconds));
