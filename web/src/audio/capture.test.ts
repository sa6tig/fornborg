import { describe, expect, it } from "vitest";
import { Capture, chunkFrames } from "./capture";

/// `n` samples counting up from `start`, so a test can see which ones arrived.
const ramp = (start: number, n: number) => Float32Array.from({ length: n }, (_, i) => start + i);

describe("Capture", () => {
  it("returns nothing until a chunk is full, then the chunk", () => {
    const c = new Capture(6, 0);
    expect(c.push([ramp(1, 4)], 4)).toEqual([]);
    const done = c.push([ramp(5, 4)], 4);
    expect(done.map((d) => Array.from(d))).toEqual([[1, 2, 3, 4, 5, 6]]);
  });

  it("splits a block over chunk ends and keeps the rest for the next chunk", () => {
    const c = new Capture(3, 0);
    const done = c.push([ramp(1, 8)], 8);
    expect(done.map((d) => Array.from(d))).toEqual([
      [1, 2, 3],
      [4, 5, 6],
    ]);
    expect(Array.from(c.push([ramp(9, 1)], 1)[0])).toEqual([7, 8, 9]);
  });

  it("keeps only the chosen channel", () => {
    const c = new Capture(2, 1);
    const done = c.push([ramp(1, 2), ramp(10, 2)], 2);
    expect(Array.from(done[0])).toEqual([10, 11]);
  });

  it("counts a block without the chosen channel as silence of its length", () => {
    const c = new Capture(4, 1);
    c.push([ramp(1, 2), ramp(10, 2)], 2);
    const done = c.push([ramp(3, 2)], 2);
    expect(Array.from(done[0])).toEqual([10, 11, 0, 0]);
    expect(Array.from(c.push([], 4)[0])).toEqual([0, 0, 0, 0]);
  });

  it("returns a new array for each chunk, so a transferred one is never reused", () => {
    const c = new Capture(2, 0);
    const [a, b] = c.push([ramp(1, 4)], 4);
    expect(a).not.toBe(b);
    expect(a.buffer).not.toBe(b.buffer);
    expect(Array.from(a)).toEqual([1, 2]);
  });

  it("refuses chunk lengths and channels that are not whole numbers", () => {
    expect(() => new Capture(0, 0)).toThrow(/chunks of 0 frames/);
    expect(() => new Capture(2.5, 0)).toThrow(/chunks of 2.5 frames/);
    expect(() => new Capture(2, -1)).toThrow(/channel -1/);
  });
});

describe("chunkFrames", () => {
  it("rounds a chunk's length to whole frames at the context's rate", () => {
    expect(chunkFrames(48000, 0.02)).toBe(960);
    expect(chunkFrames(44100, 0.02)).toBe(882);
    expect(chunkFrames(8000, 0)).toBe(1);
  });
});
