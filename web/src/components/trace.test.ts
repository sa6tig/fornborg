import { describe, expect, it } from "vitest";
import type { BurstData, BurstMeta } from "../messages";
import { bitsByCell, cellsOf, codedBit, codewordBytes, pointBit, tracedBits } from "./trace";

/// A burst of 10 cells: a header codeword of 4 info bits coded to 8, sent one bit per
/// cell on cells 0 to 7, and 2 payload codewords of 16 info bits coded to 24, sent two
/// bits per point on cells 0 to 9 and beyond, as `bitCells` gives.
function burst(): BurstData {
  const meta = {
    numCarriers: 5,
    header: { codewords: 1, infoBits: 4, codeBits: 8, bitsPerPoint: 1 },
    payload: { codewords: 2, infoBits: 16, codeBits: 24, bitsPerPoint: 2 },
  } as unknown as BurstMeta;
  const cells = 40;
  const bitCells = new Uint32Array(8 + 48);
  for (let g = 0; g < 8; g++) bitCells[g] = g * 8;
  // Payload bit i lands on cell 10 + floor(i / 2), bit i % 2, read backwards so the
  // map is not the identity.
  for (let i = 0; i < 48; i++) {
    const slot = 47 - i;
    bitCells[8 + i] = (10 + Math.floor(slot / 2)) * 8 + (slot % 2);
  }
  // Header data 1010, scramble 0110 -> sent 1100. Payload codeword 0 data "A" (0x41)
  // then 0x00; codeword 1 0xff 0x0f; scramble all 1 except bit 0 of codeword 0.
  const dataBits = new Uint8Array([
    1,
    0,
    1,
    0,
    ...bits(0x41),
    ...bits(0),
    ...bits(0xff),
    ...bits(0x0f),
  ]);
  const scrambleBits = new Uint8Array(4 + 32).fill(1);
  scrambleBits.set([0, 1, 1, 0], 0);
  scrambleBits[4] = 0;
  const cellBits = new Uint8Array(cells);
  const sent = (g: number, b: number) => {
    const at = bitCells[g];
    const bps = g < 8 ? 1 : 2;
    cellBits[Math.floor(at / 8)] |= b << (bps - 1 - (at % 8));
  };
  [1, 1, 0, 0, 1, 0, 1, 0].forEach((b, g) => sent(g, b));
  for (let j = 0; j < 2; j++)
    for (let i = 0; i < 24; i++) {
      const info = 4 + j * 16 + i;
      sent(8 + j * 24 + i, i < 16 ? dataBits[info] ^ scrambleBits[info] : i % 2);
    }
  return {
    meta,
    roles: new Uint8Array(cells),
    bitCells,
    dataBits,
    scrambleBits,
    cellBits,
  } as unknown as BurstData;
}

const bits = (v: number) => Array.from({ length: 8 }, (_, i) => (v >> (7 - i)) & 1);

describe("trace", () => {
  it("numbers the header's coded bits first, then each payload codeword's", () => {
    const m = burst().meta;
    expect(tracedBits(m, { kind: "header" })).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
    expect(tracedBits(m, { kind: "codeword", codeword: 1 })).toEqual(
      Array.from({ length: 24 }, (_, i) => 32 + i),
    );
    expect(tracedBits(m, { kind: "byte", codeword: 1, byte: 1 })).toEqual([
      40, 41, 42, 43, 44, 45, 46, 47,
    ]);
  });

  it("shows an information bit's scramble step and its codeword, and a parity bit without one", () => {
    const b = burst();
    expect(codedBit(b, 1)).toEqual({
      part: "header",
      codeword: 0,
      index: 1,
      cell: 1,
      bit: 0,
      sent: 1,
      data: 0,
      scramble: 1,
    });
    // Payload codeword 0, bit 1 of "A" (0x41 = 01000001): data 1, scramble 1, sent 0.
    const c = codedBit(b, 9);
    expect([c.part, c.codeword, c.index, c.data, c.scramble, c.sent]).toEqual([
      "payload",
      0,
      1,
      1,
      1,
      0,
    ]);
    const parity = codedBit(b, 8 + 24 + 17);
    expect([parity.codeword, parity.index, parity.data, parity.scramble, parity.sent]).toEqual([
      1,
      17,
      undefined,
      undefined,
      1,
    ]);
    for (let g = 0; g < 56; g++) {
      const x = codedBit(b, g);
      if (x.data !== undefined) expect(x.sent).toBe(x.data ^ (x.scramble ?? 0));
    }
  });

  it("finds each traced bit's cell once, and every bit of a cell from the cell", () => {
    const b = burst();
    // Payload slots 47 - i: codeword 1's byte 1 (bits 40 to 47) is slots 15 down to 8, cells 14 to 17.
    expect(cellsOf(b, tracedBits(b.meta, { kind: "byte", codeword: 1, byte: 1 }))).toEqual([
      14, 15, 16, 17,
    ]);
    const byCell = bitsByCell(b);
    expect([byCell[14 * 8], byCell[14 * 8 + 1], byCell[14 * 8 + 2]]).toEqual([8 + 39, 8 + 38, -1]);
    for (let g = 0; g < 56; g++) expect(byCell[b.bitCells[g]]).toBe(g);
  });

  it("reads a payload codeword's bytes back from its data bits, before scrambling", () => {
    expect(codewordBytes(burst(), 0)).toEqual([0x41, 0]);
    expect(codewordBytes(burst(), 1)).toEqual([0xff, 0x0f]);
  });

  it("reads a point's bits first bit first", () => {
    expect([0, 1, 2, 3, 4, 5].map((i) => pointBit(0b101100, 6, i))).toEqual([1, 0, 1, 1, 0, 0]);
  });
});
