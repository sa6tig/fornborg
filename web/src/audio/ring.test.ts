import { describe, expect, it } from "vitest";
import { Ring } from "./ring";

/// `n` samples counting up from `start`, so a test can see which ones played.
const ramp = (start: number, n: number) => Float32Array.from({ length: n }, (_, i) => start + i);

const pull = (ring: Ring, n: number) => {
  const out = new Float32Array(n);
  ring.pull(out);
  return Array.from(out);
};

describe("Ring", () => {
  it("plays silence until the lead is buffered, then the samples in order", () => {
    const ring = new Ring(16, 4);
    ring.push(100, ramp(1, 3));
    expect(pull(ring, 2)).toEqual([0, 0]);
    ring.push(103, ramp(4, 1));
    expect(pull(ring, 4)).toEqual([1, 2, 3, 4]);
    expect(ring.position).toBe(104);
  });

  it("fills a gap before a later push with silence", () => {
    const ring = new Ring(16, 6);
    ring.push(0, ramp(1, 2));
    ring.push(4, ramp(5, 2));
    expect(pull(ring, 6)).toEqual([1, 2, 0, 0, 5, 6]);
  });

  it("drops samples before the read position", () => {
    const ring = new Ring(16, 4);
    ring.push(0, ramp(1, 4));
    expect(pull(ring, 2)).toEqual([1, 2]);
    ring.push(0, ramp(11, 6));
    expect(pull(ring, 4)).toEqual([13, 14, 15, 16]);
  });

  it("drops a push that lies wholly before the read position", () => {
    const ring = new Ring(16, 2);
    ring.push(10, ramp(1, 2));
    ring.push(0, ramp(11, 4));
    expect(pull(ring, 2)).toEqual([1, 2]);
  });

  it("waits for the lead again after an underrun", () => {
    const ring = new Ring(16, 4);
    ring.push(0, ramp(1, 4));
    expect(pull(ring, 6)).toEqual([1, 2, 3, 4, 0, 0]);
    ring.push(4, ramp(5, 2));
    expect(pull(ring, 2)).toEqual([0, 0]);
    ring.push(6, ramp(7, 2));
    expect(pull(ring, 4)).toEqual([5, 6, 7, 8]);
  });

  it("resumes lead behind the newest sample after a stall", () => {
    const ring = new Ring(64, 4);
    ring.push(0, ramp(1, 4));
    expect(pull(ring, 6)).toEqual([1, 2, 3, 4, 0, 0]);
    // The stall's audio arrives at once, far more than the lead.
    ring.push(4, ramp(5, 20));
    expect(pull(ring, 4)).toEqual([21, 22, 23, 24]);
    expect(ring.position).toBe(24);
  });

  it("plays the rest without the lead once drained", () => {
    const ring = new Ring(16, 4);
    ring.push(0, ramp(1, 2));
    expect(pull(ring, 2)).toEqual([0, 0]);
    ring.drain();
    expect(pull(ring, 4)).toEqual([1, 2, 0, 0]);
    expect(ring.position).toBe(2);
  });

  it("drops the oldest samples when a push would overfill it", () => {
    const ring = new Ring(4, 4);
    ring.push(0, ramp(1, 3));
    ring.push(3, ramp(4, 3));
    expect(ring.position).toBe(2);
    expect(pull(ring, 4)).toEqual([3, 4, 5, 6]);
  });

  it("jumps to a push far beyond its end", () => {
    const ring = new Ring(4, 4);
    ring.push(0, ramp(1, 2));
    ring.push(100, ramp(11, 2));
    expect(ring.position).toBe(98);
    expect(pull(ring, 4)).toEqual([0, 0, 11, 12]);
  });

  it("refuses a position that is not a whole number and stays usable", () => {
    const ring = new Ring(16, 2);
    for (const at of [NaN, Infinity, -Infinity, 1.5]) expect(() => ring.push(at, ramp(1, 2))).toThrow();
    expect(ring.position).toBeUndefined();
    ring.push(0, ramp(1, 2));
    expect(pull(ring, 2)).toEqual([1, 2]);
  });

  it("refuses a lead it could never buffer", () => {
    expect(() => new Ring(4, 5)).toThrow();
    expect(() => new Ring(4, 0)).toThrow();
    expect(() => new Ring(4, 4)).not.toThrow();
  });

  it("plays a long run that wraps many times, sample for sample", () => {
    const ring = new Ring(100, 30);
    const played: number[] = [];
    // Equal pushes and pulls: once started it never underruns or overfills, so
    // every sample must come out once, in order, across 350 wraps.
    for (let k = 0; k < 5000; k++) {
      ring.push(k * 7, ramp(k * 7 + 1, 7));
      played.push(...pull(ring, 7));
    }
    const run = played.slice(played.findIndex((x) => x !== 0));
    expect(run.length).toBeGreaterThan(34000);
    expect(run.every((x, i) => i === 0 || x === run[i - 1] + 1)).toBe(true);
  });

  it("starts from the next push after a flush", () => {
    const ring = new Ring(16, 2);
    ring.push(50, ramp(1, 4));
    ring.flush();
    expect(ring.position).toBeUndefined();
    expect(pull(ring, 2)).toEqual([0, 0]);
    ring.push(0, ramp(11, 2));
    expect(pull(ring, 2)).toEqual([11, 12]);
  });
});
