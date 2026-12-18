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
