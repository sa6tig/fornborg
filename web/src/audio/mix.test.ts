import { describe, expect, it } from "vitest";
import { CROSSFEED, crossfeed } from "./mix";

const mixed = (left: number[], right: number[], share: number) => {
  const [l, r] = [Float32Array.from(left), Float32Array.from(right)];
  crossfeed(l, r, share);
  return [Array.from(l), Array.from(r)];
};

describe("crossfeed", () => {
  it("plays the sum on both channels at a share of 1", () => {
    expect(mixed([0.5, -0.25], [0.25, 0.5], 1)).toEqual([
      [0.75, 0.25],
      [0.75, 0.25],
    ]);
  });

  it("leaves the channels apart at a share of 0", () => {
    expect(mixed([0.5, -0.25], [0.25, 0.5], 0)).toEqual([
      [0.5, -0.25],
      [0.25, 0.5],
    ]);
  });

  it("keeps a station heard alone at its level on its side, and a share of it on the other", () => {
    const [left, right] = mixed([0.5, -0.5], [0, 0], CROSSFEED);
    expect(left).toEqual([0.5, -0.5]);
    expect(right[0]).toBeCloseTo(0.5 * CROSSFEED, 6);
    expect(right[1]).toBeCloseTo(-0.5 * CROSSFEED, 6);
  });

  it("refuses a share outside 0 to 1 and channels of different lengths", () => {
    for (const share of [-0.1, 1.1, NaN]) expect(() => mixed([0], [0], share)).toThrow();
    expect(() => crossfeed(new Float32Array(2), new Float32Array(3), 0)).toThrow();
  });
});
