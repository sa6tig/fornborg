import { describe, expect, it } from "vitest";
import { baseline, levelCurves } from "./baseline";
import { LEVEL_COUNT } from "./sensitivity";

describe("baseline", () => {
  it("records every level of both modes, in order", () => {
    for (const mode of ["narrow", "wide"]) {
      expect(levelCurves(mode).map((c) => c.level)).toEqual([...Array(LEVEL_COUNT).keys()]);
    }
  });

  it("gives every curve a rate per grid point", () => {
    for (const c of [...baseline.level, ...baseline.header]) {
      expect(c.rate).toHaveLength(c.grid_db.length);
      expect(c.rate.every((r) => r >= 0 && r <= 1)).toBe(true);
    }
  });
});
