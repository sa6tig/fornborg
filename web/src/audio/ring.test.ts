import { describe, expect, it } from "vitest";
import { Ring } from "./ring";

/// `n` samples counting up from `start`, so a test can see which ones played.
const ramp = (start: number, n: number) => Float32Array.from({ length: n }, (_, i) => start + i);

const pull = (ring: Ring, n: number) => {
  const out = new Float32Array(n);
  ring.pull([out]);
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
    for (const at of [NaN, Infinity, -Infinity, 1.5])
      expect(() => ring.push(at, ramp(1, 2))).toThrow();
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

  it("averages each pair of frames at rate 2", () => {
    const ring = new Ring(64, 2);
    ring.rate = 2;
    ring.push(0, ramp(1, 4));
    expect(pull(ring, 2)).toEqual([1.5, 3.5]);
    expect(ring.position).toBe(4);
  });

  it("counts the lead in output frames, so at rate 2 it waits for twice the frames", () => {
    const ring = new Ring(64, 4);
    ring.rate = 2;
    ring.push(0, ramp(1, 6));
    expect(pull(ring, 2)).toEqual([0, 0]);
    ring.push(6, ramp(7, 2));
    expect(pull(ring, 4)).toEqual([1.5, 3.5, 5.5, 7.5]);
  });

  it("waits for the lead again after a change of rate", () => {
    const ring = new Ring(64, 2);
    ring.push(0, ramp(1, 4));
    expect(pull(ring, 2)).toEqual([3, 4]);
    ring.push(4, ramp(5, 2));
    ring.rate = 2;
    expect(pull(ring, 2)).toEqual([0, 0]);
    ring.push(6, ramp(7, 2));
    expect(pull(ring, 2)).toEqual([5.5, 7.5]);
  });

  it("drops what exceeds the smaller lead when the rate goes back to 1", () => {
    const ring = new Ring(64, 2);
    ring.rate = 2;
    ring.push(0, ramp(1, 8));
    expect(pull(ring, 1)).toEqual([5.5]);
    ring.push(8, ramp(9, 4));
    ring.rate = 1;
    expect(pull(ring, 2)).toEqual([11, 12]);
    expect(ring.position).toBe(12);
  });

  it("plays a last frame fewer than the rate on its own when drained", () => {
    const ring = new Ring(16, 4);
    ring.rate = 2;
    ring.push(0, ramp(1, 3));
    ring.drain();
    expect(pull(ring, 3)).toEqual([1.5, 3, 0]);
    expect(ring.position).toBe(3);
  });

  it("refuses a rate that is not a whole number from 1 or whose lead would not fit", () => {
    const ring = new Ring(8, 4);
    for (const rate of [0, 1.5, NaN, 3]) expect(() => (ring.rate = rate)).toThrow();
    expect(ring.rate).toBe(1);
    ring.rate = 2;
    expect(ring.rate).toBe(2);
  });

  it("keeps the channels of interleaved frames apart", () => {
    const ring = new Ring(16, 2, 2);
    ring.push(0, Float32Array.of(1, -1, 2, -2));
    const [left, right] = [new Float32Array(3), new Float32Array(3)];
    ring.pull([left, right]);
    expect(Array.from(left)).toEqual([1, 2, 0]);
    expect(Array.from(right)).toEqual([-1, -2, 0]);
  });

  it("averages each channel on its own at rate 2", () => {
    const ring = new Ring(16, 2, 2);
    ring.rate = 2;
    ring.push(0, Float32Array.of(1, 10, 3, 30, 5, 50, 7, 70));
    const [left, right] = [new Float32Array(2), new Float32Array(2)];
    ring.pull([left, right]);
    expect(Array.from(left)).toEqual([2, 6]);
    expect(Array.from(right)).toEqual([20, 60]);
  });

  it("plays a long stereo run at rate 2 that wraps many times, frame for frame", () => {
    const ring = new Ring(100, 15, 2);
    ring.rate = 2;
    const left: number[] = [];
    const right: number[] = [];
    // 14 frames in, 7 out: once started it never underruns or overfills.
    for (let k = 0; k < 5000; k++) {
      const frames = Float32Array.from(
        { length: 28 },
        (_, i) => (i % 2 ? -1 : 1) * (k * 14 + (i >> 1) + 1),
      );
      ring.push(k * 14, frames);
      const [l, r] = [new Float32Array(7), new Float32Array(7)];
      ring.pull([l, r]);
      left.push(...l);
      right.push(...r);
    }
    const start = left.findIndex((x) => x !== 0);
    const run = left.slice(start);
    expect(run.length).toBeGreaterThan(34000);
    // Each output frame is the mean of two consecutive frames, so the run counts up by 2.
    expect(run.every((x, i) => i === 0 || x === run[i - 1] + 2)).toBe(true);
    expect(right.slice(start).every((x, i) => x === -run[i])).toBe(true);
  });

  it("refuses samples that are not whole frames and outputs that do not match its channels", () => {
    const ring = new Ring(16, 2, 2);
    expect(() => ring.push(0, ramp(1, 3))).toThrow();
    expect(ring.position).toBeUndefined();
    expect(() => ring.pull([new Float32Array(2)])).toThrow();
  });

  it("waits for the lead again once a drain has run out", () => {
    const ring = new Ring(16, 4);
    ring.push(0, ramp(1, 2));
    ring.drain();
    expect(pull(ring, 4)).toEqual([1, 2, 0, 0]);
    ring.push(2, ramp(3, 2));
    expect(pull(ring, 2)).toEqual([0, 0]);
    ring.push(4, ramp(5, 2));
    expect(pull(ring, 4)).toEqual([3, 4, 5, 6]);
  });

  it("keeps a NaN sample to the output frame it falls in", () => {
    const ring = new Ring(16, 2);
    ring.rate = 2;
    ring.push(0, Float32Array.of(1, NaN, 3, 4));
    expect(pull(ring, 2)).toEqual([NaN, 3.5]);
    ring.push(4, ramp(5, 4));
    expect(pull(ring, 2)).toEqual([5.5, 7.5]);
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
