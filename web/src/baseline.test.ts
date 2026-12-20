import { describe, expect, it } from "vitest";
import { baseline, headerCurves, levelCurves } from "./baseline";
import { LEVEL_COUNT } from "./sensitivity";

describe("baseline", () => {
  it("records every level of both modes, in order", () => {
    for (const mode of ["narrow", "wide"]) {
      expect(levelCurves(mode).map((c) => c.level)).toEqual([...Array(LEVEL_COUNT).keys()]);
    }
  });

  it("has a header curve for every drive a level is sent at, which the chart picks by drive", () => {
    for (const mode of ["narrow", "wide"]) {
      const drives = new Set(levelCurves(mode).map((c) => c.drive));
      const headers = headerCurves(mode).map((c) => c.drive);
      expect(new Set(headers)).toEqual(drives);
      expect(headers).toHaveLength(drives.size);
    }
  });

  it("gives every curve a rate per grid point", () => {
    for (const c of [...baseline.level, ...baseline.header]) {
      expect(c.rate).toHaveLength(c.grid_db.length);
      expect(c.rate.every((r) => r >= 0 && r <= 1)).toBe(true);
    }
  });
});
