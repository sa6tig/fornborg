/// A decoded WAV file. `rateHz`: its sample rate; `channels`: how many it has;
/// `samples`: the chosen channel, full scale 1.
export type Wav = { rateHz: number; channels: number; samples: Float32Array };

const PCM = 1;
const FLOAT = 3;
const EXTENSIBLE = 0xfffe;
/// The last 14 bytes of every `KSDATAFORMAT_SUBTYPE_*` GUID; the first two hold the
/// format tag.
const SUBTYPE_TAIL = [0, 0, 0, 0, 0x10, 0, 0x80, 0, 0, 0xaa, 0, 0x38, 0x9b, 0x71];

const tag = (v: DataView, at: number) =>
  String.fromCharCode(v.getUint8(at), v.getUint8(at + 1), v.getUint8(at + 2), v.getUint8(at + 3));

/// Decodes `channel` (0 the first) of a RIFF/WAVE file: 16-bit integer PCM or 32-bit
/// float, mono or stereo, any rate, also when the format chunk is
/// `WAVE_FORMAT_EXTENSIBLE`. Chunks other than `fmt ` and `data` are skipped. Decoded
/// here, not with `decodeAudioData`, which resamples to the context's rate in a
/// browser-dependent way; this gives the same samples every time. A `data` chunk longer
/// than the file, as a recorder that stopped early leaves, is cut to the whole frames
/// present. Throws on anything else, saying what it found.
export function decodeWav(file: ArrayBuffer, channel: number): Wav {
  const v = new DataView(file);
  if (v.byteLength < 12 || tag(v, 0) !== "RIFF" || tag(v, 8) !== "WAVE")
    throw new Error("not a WAV file: no RIFF/WAVE header");
  let fmt: { format: number; channels: number; rateHz: number; bits: number } | undefined;
  let data: { at: number; bytes: number } | undefined;
  let at = 12;
  while (at + 8 <= v.byteLength && data === undefined) {
    const id = tag(v, at);
    const size = v.getUint32(at + 4, true);
    const body = at + 8;
    if (id === "fmt ") fmt = readFmt(v, body, size);
    else if (id === "data") data = { at: body, bytes: Math.min(size, v.byteLength - body) };
    // A chunk of odd size is followed by one pad byte.
    at = body + size + (size % 2);
  }
  if (!fmt) throw new Error("not a usable WAV file: no format chunk before the audio");
  if (!data) throw new Error("not a usable WAV file: no data chunk");
  const { format, channels, rateHz, bits } = fmt;
  if (channel < 0 || channel >= channels || !Number.isInteger(channel))
    throw new Error(`the file has ${channels} channel(s); channel ${channel + 1} was asked for`);
  const frameBytes = (channels * bits) / 8;
  const frames = Math.floor(data.bytes / frameBytes);
  const samples = new Float32Array(frames);
  const sampleBytes = bits / 8;
  for (let i = 0, p = data.at + channel * sampleBytes; i < frames; i++, p += frameBytes) {
    samples[i] = format === PCM ? v.getInt16(p, true) / 32768 : v.getFloat32(p, true);
  }
  return { rateHz, channels, samples };
}

function readFmt(v: DataView, at: number, size: number) {
  if (size < 16 || at + 16 > v.byteLength) throw new Error("WAV format chunk too short");
  let format = v.getUint16(at, true);
  const channels = v.getUint16(at + 2, true);
  const rateHz = v.getUint32(at + 4, true);
  const blockAlign = v.getUint16(at + 12, true);
  const bits = v.getUint16(at + 14, true);
  if (format === EXTENSIBLE) {
    if (size < 40 || at + 40 > v.byteLength)
      throw new Error("WAV extensible format chunk too short");
    const sub = at + 24;
    const tail = SUBTYPE_TAIL.every((b, i) => v.getUint8(sub + 2 + i) === b);
    if (!tail) throw new Error("WAV extensible subformat is not supported: need PCM or float");
    format = v.getUint16(sub, true);
  }
  if (!((format === PCM && bits === 16) || (format === FLOAT && bits === 32))) {
    const what =
      format === PCM
        ? `${bits}-bit PCM`
        : format === FLOAT
          ? `${bits}-bit float`
          : `format ${format}`;
    throw new Error(`WAV ${what} is not supported: need 16-bit PCM or 32-bit float`);
  }
  if (channels !== 1 && channels !== 2)
    throw new Error(`WAV of ${channels} channels is not supported: need mono or stereo`);
  if (rateHz === 0) throw new Error("WAV sample rate of 0 Hz");
  if (blockAlign !== (channels * bits) / 8)
    throw new Error(`WAV block of ${blockAlign} bytes does not fit ${channels} x ${bits} bits`);
  return { format, channels, rateHz, bits };
}
