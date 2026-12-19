import type { BurstData, BurstMeta, CodingInfo } from "../messages";

/// What the page traces to its cells: the header's codeword, one payload codeword, or
/// one byte of a payload codeword (its CRC bytes included).
export type Trace = { kind: "header" } | { kind: "codeword"; codeword: number } | { kind: "byte"; codeword: number; byte: number };

/// One coded bit of a burst. `index` counts from the start of its codeword; an
/// information bit (`index < infoBits`) also has the bit before scrambling, `data`,
/// and the bit scrambling XORs onto it, `scramble`, and then `data ^ scramble` is `sent`.
export type CodedBit = {
  part: "header" | "payload";
  codeword: number;
  index: number;
  cell: number;
  /// The bit of the cell's point, from its first.
  bit: number;
  sent: number;
  data?: number;
  scramble?: number;
};

/// Coded bits of the header; the payload's are numbered after them.
const headerBits = (m: BurstMeta) => m.header.codewords * m.header.codeBits;

/// The bit at `place` of `bits`, a point of `bps` bits, its first bit highest.
export const pointBit = (bits: number, bps: number, place: number) => (bits >> (bps - 1 - place)) & 1;

/// Coded bit `g` of `data`, numbered as `BurstData.bitCells` lists them.
export function codedBit(data: BurstData, g: number): CodedBit {
  const m = data.meta;
  const header = g < headerBits(m);
  const c: CodingInfo = header ? m.header : m.payload;
  const r = header ? g : g - headerBits(m);
  const codeword = Math.floor(r / c.codeBits);
  const index = r % c.codeBits;
  const at = data.bitCells[g];
  const cell = Math.floor(at / 8);
  const bit = at % 8;
  const out: CodedBit = { part: header ? "header" : "payload", codeword, index, cell, bit, sent: pointBit(data.cellBits[cell], c.bitsPerPoint, bit) };
  if (index < c.infoBits) {
    const i = (header ? 0 : m.header.codewords * m.header.infoBits) + codeword * c.infoBits + index;
    out.data = data.dataBits[i];
    out.scramble = data.scrambleBits[i];
  }
  return out;
}

/// The coded bits `trace` covers, in codeword order. A byte is 8 information bits,
/// which are also its codeword's coded bits of the same index: the code is systematic.
export function tracedBits(m: BurstMeta, trace: Trace): number[] {
  const range = (from: number, n: number) => Array.from({ length: n }, (_, i) => from + i);
  if (trace.kind === "header") return range(0, headerBits(m));
  const start = headerBits(m) + trace.codeword * m.payload.codeBits;
  if (trace.kind === "codeword") return range(start, m.payload.codeBits);
  return range(start + 8 * trace.byte, 8);
}

/// The cells that send any of `bits`, ascending, each once.
export function cellsOf(data: BurstData, bits: number[]): number[] {
  return [...new Set(bits.map((g) => Math.floor(data.bitCells[g] / 8)))].sort((a, b) => a - b);
}

/// For each cell and each bit of its point, the coded bit sent there, at
/// `cell * 8 + bit`; -1 where none is.
export function bitsByCell(data: BurstData): Int32Array {
  const out = new Int32Array(data.roles.length * 8).fill(-1);
  data.bitCells.forEach((at, g) => (out[at] = g));
  return out;
}

/// The bytes of text in each payload codeword: its information bytes less the CRC-32.
export const textBytes = (m: BurstMeta) => m.payload.infoBits / 8 - 4;

/// The information bytes of payload codeword `j`, before scrambling: its data, then its CRC-32.
export function codewordBytes(data: BurstData, j: number): number[] {
  const m = data.meta;
  const from = m.header.codewords * m.header.infoBits + j * m.payload.infoBits;
  const bytes: number[] = [];
  for (let b = 0; b < m.payload.infoBits / 8; b++) {
    let v = 0;
    for (let i = 0; i < 8; i++) v = (v << 1) | data.dataBits[from + 8 * b + i];
    bytes.push(v);
  }
  return bytes;
}
