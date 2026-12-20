/// Buffered audio before playback starts, and again after an underrun, in real
/// time: covers a slow decode in the worker and a busy main thread relaying the batch.
export const LEAD_S = 0.15;

/// A ring buffer of audio frames placed by simulated time, read at the output's pace.
///
/// Positions are frame indices of simulated time; a frame holds one sample per
/// channel, interleaved. A push lands at its own position: a gap after the
/// buffered end plays as silence, frames before the read position are dropped,
/// and a push that would overfill the ring drops the oldest frames.
///
/// Each output frame takes `rate` simulated frames, averaged: at rate 2 the
/// audio plays at twice the speed and twice the pitch. The average is a weak
/// low-pass filter, but little is left to fold back: the test
/// `pair_average_folds_back_little` in `crates/fornborg-core/tests/fold.rs`
/// measures it and keeps it at least 35 dB below the audio kept.
///
/// The lead counts output frames, so it holds `lead * rate` simulated frames.
/// Reading starts only once that lead is buffered, and waits for it again after
/// an underrun or a change of rate, so a late batch costs one gap rather than a
/// click at every output block. Playing starts one lead behind the newest frame
/// and drops anything older. A drain plays what is buffered without either rule,
/// until it runs out; after that the rules hold again.
export class Ring {
  private readonly buf: Float32Array;
  /// Next frame to play; undefined while empty since the start or a flush.
  private read: number | undefined;
  /// One past the last buffered frame.
  private end = 0;
  private playing = false;
  private draining = false;
  private perFrame = 1;

  /// `capacity` and `lead` count frames. Throws unless `0 < lead <= capacity`,
  /// both whole numbers: a larger lead would never be buffered, and playback
  /// would never start.
  constructor(
    private readonly capacity: number,
    private readonly lead: number,
    readonly channels = 1,
  ) {
    if (!Number.isInteger(capacity) || !Number.isInteger(lead) || lead <= 0 || lead > capacity) {
      throw new Error(
        `ring of ${capacity} frames with a lead of ${lead}: need 0 < lead <= capacity`,
      );
    }
    if (!Number.isInteger(channels) || channels < 1)
      throw new Error(`ring of ${channels} channels`);
    this.buf = new Float32Array(capacity * channels);
  }

  /// Simulated frames per output frame. Throws unless a whole number from 1 up
  /// to what the ring can buffer as a lead.
  get rate(): number {
    return this.perFrame;
  }

  set rate(rate: number) {
    if (!Number.isInteger(rate) || rate < 1 || this.lead * rate > this.capacity) {
      throw new Error(
        `read rate ${rate}: need a whole number from 1 with a lead that fits the ring`,
      );
    }
    if (rate === this.perFrame) return;
    this.perFrame = rate;
    this.playing = false;
  }

  /// `at`: position of the first frame of `samples`, a whole number. Throws
  /// otherwise, or if `samples` is not whole frames: a NaN position would leave
  /// the ring silent until the next flush.
  push(at: number, samples: Float32Array) {
    if (!Number.isSafeInteger(at)) throw new Error(`audio position ${at}: must be a whole number`);
    const ch = this.channels;
    if (samples.length % ch !== 0)
      throw new Error(`${samples.length} samples are not whole frames of ${ch}`);
    const cap = this.capacity;
    const frames = samples.length / ch;
    let from = 0;
    if (this.read === undefined) {
      this.read = at;
      this.end = at;
    }
    const last = at + frames;
    if (last - this.read > cap) {
      this.read = last - cap;
      this.end = Math.max(this.end, this.read);
    }
    if (at < this.read) {
      from = this.read - at;
      at = this.read;
    }
    if (from >= frames) return;
    // Plain loops: this runs on the audio thread, where garbage risks a dropout.
    const buf = this.buf;
    for (let p = this.end; p < at; p++) for (let c = 0; c < ch; c++) buf[(p % cap) * ch + c] = 0;
    for (let i = from; i < frames; i++, at++) {
      for (let c = 0; c < ch; c++) buf[(at % cap) * ch + c] = samples[i * ch + c];
    }
    this.end = Math.max(this.end, last);
  }

  /// Fills one output per channel with the next frames, or silence while
  /// waiting for the lead. Throws unless given `channels` outputs. An array
  /// rather than rest parameters, so the worklet passes its outputs without a copy.
  pull(outs: readonly Float32Array[]) {
    if (outs.length !== this.channels)
      throw new Error(`${outs.length} outputs for ${this.channels} channels`);
    for (const out of outs) out.fill(0);
    if (this.read === undefined) return;
    const need = this.lead * this.perFrame;
    if (!this.playing) {
      if (!this.draining && this.end - this.read < need) return;
      this.playing = true;
      // Start one lead behind the newest frame: audio that piled up during a
      // stall would otherwise stay as added delay for the rest of the run.
      if (!this.draining) this.read = this.end - need;
    }
    const { buf, capacity: cap, channels: ch } = this;
    const len = outs[0].length;
    let i = 0;
    for (; i < len && this.read < this.end; i++) {
      // Only the last frames before an underrun can be fewer than the rate.
      const k = Math.min(this.perFrame, this.end - this.read);
      for (let c = 0; c < ch; c++) {
        let sum = 0;
        for (let j = 0; j < k; j++) sum += buf[((this.read + j) % cap) * ch + c];
        outs[c][i] = sum / k;
      }
      this.read += k;
    }
    if (i < len) {
      this.playing = false;
      this.draining = false;
    }
  }

  /// Position of the next frame to play; undefined while empty.
  get position(): number | undefined {
    return this.read;
  }

  /// Plays what is buffered without waiting for the lead: the end of a run,
  /// whose last frames may be fewer than the lead.
  drain() {
    if (this.read !== undefined) this.draining = true;
  }

  flush() {
    this.read = undefined;
    this.end = 0;
    this.playing = false;
    this.draining = false;
  }
}
