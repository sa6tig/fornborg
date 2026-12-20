import { describe, expect, it } from "vitest";
import { axisValues, extent } from "./constellation-draw";

describe("constellation", () => {
  // Cells 0 to 3, I then Q; cell 2 sends no point.
  const points = new Float32Array([-0.3, 0.9, 0.3, 0.9, NaN, NaN, 0.30001, -0.9]);

  it("lists the distinct values of an axis, merging those within the tolerance", () => {
    expect(axisValues(points, [0, 1, 2, 3], 0).map((v) => +v.toFixed(3))).toEqual([-0.3, 0.3]);
    expect(axisValues(points, [0, 1, 3], 1).map((v) => +v.toFixed(3))).toEqual([-0.9, 0.9]);
    expect(axisValues(points, [0], 0).map((v) => +v.toFixed(3))).toEqual([-0.3]);
  });

  it("spans past the farthest coordinate, and never less than the unit square", () => {
    expect(extent([points], [0, 1, 3])).toBeCloseTo(1.1);
    expect(extent([points, new Float32Array([0, 0, 0, 0, 0, 0, 1.5, 0])], [0, 3])).toBeCloseTo(
      1.65,
    );
  });
});
