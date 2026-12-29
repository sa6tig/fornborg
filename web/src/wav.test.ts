import { describe, expect, it } from "vitest";
import { decodeWav } from "./wav";

type Fmt = { format: number; channels: number; rateHz: number; bits: number; sub?: number };

/// A chunk: id, little-endian size, body, and a pad byte if the body is odd.
function chunk(id: string, body: Uint8Array, size = body.length): Uint8Array {
  const out = new Uint8Array(8 + body.length + (body.length % 2));
  const v = new DataView(out.buffer);
  for (let i = 0; i < 4; i++) out[i] = id.charCodeAt(i);
  v.setUint32(4, size, true);
  out.set(body, 8);
  return out;
}

function fmtBody({ format, channels, rateHz, bits, sub }: Fmt): Uint8Array {
  const extensible = sub !== undefined;
  const out = new Uint8Array(extensible ? 40 : 16);
  const v = new DataView(out.buffer);
  const block = (channels * bits) / 8;
  v.setUint16(0, format, true);
  v.setUint16(2, channels, true);
  v.setUint32(4, rateHz, true);
  v.setUint32(8, rateHz * block, true);
  v.setUint16(12, block, true);
  v.setUint16(14, bits, true);
  if (extensible) {
    v.setUint16(16, 22, true);
    v.setUint16(18, bits, true);
    v.setUint16(24, sub, true);
    out.set([0, 0, 0, 0, 0x10, 0, 0x80, 0, 0, 0xaa, 0, 0x38, 0x9b, 0x71], 26);
  }
  return out;
}

function riff(...chunks: Uint8Array[]): ArrayBuffer {
  const body = chunks.reduce((n, c) => n + c.length, 4);
  const out = new Uint8Array(8 + body);
  const v = new DataView(out.buffer);
  out.set(
    [..."RIFF"].map((c) => c.charCodeAt(0)),
    0,
  );
  v.setUint32(4, body, true);
  out.set(
    [..."WAVE"].map((c) => c.charCodeAt(0)),
    8,
  );
  let at = 12;
  for (const c of chunks) {
    out.set(c, at);
    at += c.length;
  }
  return out.buffer;
}

const int16 = (...xs: number[]) => new Uint8Array(Int16Array.from(xs).buffer);
const float32 = (...xs: number[]) => new Uint8Array(Float32Array.from(xs).buffer);

describe("decodeWav", () => {
  it("decodes 16-bit PCM mono to full scale 1", () => {
    const wav = decodeWav(
      riff(
        chunk("fmt ", fmtBody({ format: 1, channels: 1, rateHz: 44100, bits: 16 })),
        chunk("data", int16(0, 16384, -32768, 32767)),
      ),
      0,
    );
    expect(wav.rateHz).toBe(44100);
    expect(wav.channels).toBe(1);
    expect(Array.from(wav.samples)).toEqual([0, 0.5, -1, 32767 / 32768]);
  });

  it("picks either channel of 16-bit PCM stereo", () => {
    const file = riff(
      chunk("fmt ", fmtBody({ format: 1, channels: 2, rateHz: 48000, bits: 16 })),
      chunk("data", int16(100, -100, 200, -200)),
    );
    expect(Array.from(decodeWav(file, 0).samples)).toEqual([100 / 32768, 200 / 32768]);
    expect(Array.from(decodeWav(file, 1).samples)).toEqual([-100 / 32768, -200 / 32768]);
  });

  it("decodes 32-bit float stereo as it is", () => {
    const wav = decodeWav(
      riff(
        chunk("fmt ", fmtBody({ format: 3, channels: 2, rateHz: 8000, bits: 32 })),
        chunk("data", float32(0.25, -0.5, 1.5, 0)),
      ),
      1,
    );
    expect(wav.rateHz).toBe(8000);
    expect(Array.from(wav.samples)).toEqual([-0.5, 0]);
  });

  it("accepts the extensible format with a PCM or float subformat", () => {
    const pcm = riff(
      chunk("fmt ", fmtBody({ format: 0xfffe, channels: 1, rateHz: 48000, bits: 16, sub: 1 })),
      chunk("data", int16(16384)),
    );
    expect(Array.from(decodeWav(pcm, 0).samples)).toEqual([0.5]);
    const float = riff(
      chunk("fmt ", fmtBody({ format: 0xfffe, channels: 2, rateHz: 48000, bits: 32, sub: 3 })),
      chunk("data", float32(0.25, 0.75)),
    );
    expect(Array.from(decodeWav(float, 1).samples)).toEqual([0.75]);
  });

  it("skips unknown chunks, an odd one's pad byte included", () => {
    const wav = decodeWav(
      riff(
        chunk("LIST", new Uint8Array([1, 2, 3])),
        chunk("fmt ", fmtBody({ format: 1, channels: 1, rateHz: 48000, bits: 16 })),
        chunk("junk", new Uint8Array([9])),
        chunk("data", int16(-16384)),
      ),
      0,
    );
    expect(Array.from(wav.samples)).toEqual([-0.5]);
  });

  it("cuts a data chunk longer than the file to the whole frames present", () => {
    const wav = decodeWav(
      riff(
        chunk("fmt ", fmtBody({ format: 1, channels: 2, rateHz: 48000, bits: 16 })),
        chunk("data", int16(1, 2, 3), 0xffffffff),
      ),
      0,
    );
    expect(Array.from(wav.samples)).toEqual([1 / 32768]);
  });

  it("refuses formats it does not decode, saying which", () => {
    const with_ = (f: Fmt) => riff(chunk("fmt ", fmtBody(f)), chunk("data", int16(0, 0, 0)));
    expect(() => decodeWav(with_({ format: 1, channels: 1, rateHz: 48000, bits: 24 }), 0)).toThrow(
      /24-bit PCM is not supported/,
    );
    expect(() => decodeWav(with_({ format: 3, channels: 1, rateHz: 48000, bits: 64 }), 0)).toThrow(
      /64-bit float is not supported/,
    );
    expect(() => decodeWav(with_({ format: 6, channels: 1, rateHz: 48000, bits: 8 }), 0)).toThrow(
      /format 6 is not supported/,
    );
    expect(() => decodeWav(with_({ format: 1, channels: 3, rateHz: 48000, bits: 16 }), 0)).toThrow(
      /3 channels is not supported/,
    );
    expect(() =>
      decodeWav(with_({ format: 0xfffe, channels: 1, rateHz: 48000, bits: 16, sub: 2 }), 0),
    ).toThrow(/format 2 is not supported/);
  });

  it("refuses an extensible format whose subformat is not a standard one", () => {
    const body = fmtBody({ format: 0xfffe, channels: 1, rateHz: 48000, bits: 16, sub: 1 });
    body[39] = 0;
    expect(() => decodeWav(riff(chunk("fmt ", body), chunk("data", int16(0))), 0)).toThrow(
      /extensible subformat/,
    );
  });

  it("refuses a channel the file does not have", () => {
    const file = riff(
      chunk("fmt ", fmtBody({ format: 1, channels: 1, rateHz: 48000, bits: 16 })),
      chunk("data", int16(0)),
    );
    expect(() => decodeWav(file, 1)).toThrow(/1 channel\(s\); channel 2/);
  });

  it("refuses files that are not WAV, or lack a format or data chunk", () => {
    expect(() => decodeWav(new ArrayBuffer(4), 0)).toThrow(/not a WAV file/);
    expect(() => decodeWav(riff(chunk("data", int16(0))), 0)).toThrow(/no format chunk/);
    expect(() =>
      decodeWav(riff(chunk("fmt ", fmtBody({ format: 1, channels: 1, rateHz: 1, bits: 16 }))), 0),
    ).toThrow(/no data chunk/);
  });
});
