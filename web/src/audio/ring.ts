/// Buffered audio before playback starts, and again after an underrun: covers a
/// slow decode in the worker and a busy main thread relaying the batch.
export const LEAD_S = 0.15;

/// A ring buffer of audio placed by simulated time, read at the output's pace.
///
/// Positions are sample indices of simulated time. A push lands at its own
/// position: a gap after the buffered end plays as silence, samples before the
/// read position are dropped, and a push that would overfill the ring drops the
/// oldest samples. Reading starts only once `lead` samples are buffered, and
/// waits for that lead again after an underrun, so a late batch costs one gap
/// rather than a click at every output block. Playing starts `lead` behind the
/// newest sample and drops anything older.
export class Ring {
  private readonly buf: Float32Array;
  /// Next sample to play; undefined while empty since the start or a flush.
  private read: number | undefined;
  /// One past the last buffered sample.
  private end = 0;
  private playing = false;

  /// Throws unless `0 < lead <= capacity`, both whole numbers: a larger lead
  /// would never be buffered, and playback would never start.
  constructor(
    capacity: number,
    private readonly lead: number,
  ) {
    if (!Number.isInteger(capacity) || !Number.isInteger(lead) || lead <= 0 || lead > capacity) {
      throw new Error(`ring of ${capacity} samples with a lead of ${lead}: need 0 < lead <= capacity`);
    }
    this.buf = new Float32Array(capacity);
  }

  /// `at`: position of `samples[0]`, a whole number. Throws otherwise: a NaN
  /// position would leave the ring silent until the next flush.
  push(at: number, samples: Float32Array) {
    if (!Number.isSafeInteger(at)) throw new Error(`audio position ${at}: must be a whole number`);
    const cap = this.buf.length;
    let from = 0;
    if (this.read === undefined) {
      this.read = at;
      this.end = at;
    }
    const last = at + samples.length;
    if (last - this.read > cap) {
      this.read = last - cap;
      this.end = Math.max(this.end, this.read);
    }
    if (at < this.read) {
      from = this.read - at;
      at = this.read;
    }
    if (from >= samples.length) return;
    for (let p = this.end; p < at; p++) this.buf[p % cap] = 0;
    for (let i = from; i < samples.length; i++, at++) this.buf[at % cap] = samples[i];
    this.end = Math.max(this.end, last);
  }

  /// Fills `out` with the next samples, or silence while waiting for the lead.
  pull(out: Float32Array) {
    out.fill(0);
    if (this.read === undefined) return;
    if (!this.playing) {
      if (this.end - this.read < this.lead) return;
      this.playing = true;
      // Start `lead` behind the newest sample: audio that piled up during a
      // stall would otherwise stay as added delay for the rest of the run.
      this.read = this.end - this.lead;
    }
    const n = Math.min(out.length, this.end - this.read);
    const cap = this.buf.length;
    for (let i = 0; i < n; i++) out[i] = this.buf[(this.read + i) % cap];
    this.read += n;
    if (n < out.length) this.playing = false;
  }

  /// Position of the next sample to play; undefined while empty.
  get position(): number | undefined {
    return this.read;
  }

  /// Plays what is buffered without waiting for the lead: the end of a run,
  /// whose last samples may be fewer than the lead.
  drain() {
    if (this.read !== undefined) this.playing = true;
  }

  flush() {
    this.read = undefined;
    this.end = 0;
    this.playing = false;
  }
}
