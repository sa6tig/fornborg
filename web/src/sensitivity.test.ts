import { describe, expect, it } from "vitest";
import { CAP, CONFIDENCE, ferText, nextLook, progressText, verdictText } from "./sensitivity";

describe("sensitivity text", () => {
  it("writes the rate and its interval in percent with the trial count", () => {
    expect(ferText({ trials: 240, lost: 19, lo: 0.0501, hi: 0.1213 })).toBe(
      "FER 7.9 %, 98.75 % interval [5.0, 12.1], n = 240",
    );
    expect(ferText({ trials: 0, lost: 0, lo: 0, hi: 1 })).toBe(
      "FER 0.0 %, 98.75 % interval [0.0, 100.0], n = 0",
    );
  });

  it("names the verdict with the run's CNR, or the trials for an undecided one", () => {
    expect(verdictText("below", 4.5, 100)).toBe("FER < 10 % at 4.50 dB");
    expect(verdictText("above", 12.25, 50)).toBe("FER > 10 % at 12.25 dB");
    expect(verdictText("undecided", 4.5, 400)).toBe("undecided at 400 trials");
  });

  it("names the next look until the cap", () => {
    expect([0, 49, 50, 99, 100, 399, 400].map(nextLook)).toEqual([
      50,
      50,
      100,
      100,
      200,
      400,
      undefined,
    ]);
    expect(progressText(120)).toBe("no verdict yet: next check at n = 200");
    expect(progressText(CAP)).toBe("no verdict");
  });

  it("says how sure a verdict is and where it is checked", () => {
    expect(CONFIDENCE).toBe("95 % confidence overall (checked at n = 50, 100, 200, 400)");
  });
});
