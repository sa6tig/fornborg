import { describe, expect, it } from "vitest";
import {
  CAP,
  CONFIDENCE,
  ferText,
  kneeText,
  nextLook,
  offsetText,
  progressText,
  runsText,
  verdictText,
} from "./sensitivity";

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

describe("knee text", () => {
  it("names the crossing and the runs on either side of it", () => {
    expect(kneeText({ end: "crossing", kneeDb: 6.125, loDb: 6, hiDb: 6.25 }, undefined)).toBe(
      "knee at 6.13 dB: FER > 10 % at 6.00 dB, < 10 % at 6.25 dB",
    );
  });

  it("names an undecided run as near the knee, not pinned, with its rate", () => {
    const k = { end: "undecided", kneeDb: 6.5, loDb: 6.5, hiDb: 6.5 } as const;
    expect(kneeText(k, { lost: 48, trials: 400 })).toBe(
      "knee near 6.50 dB, not pinned: FER there 12.0 %, not told apart from 10 % in 400 trials",
    );
    expect(kneeText(k, undefined)).toBe(
      "knee near 6.50 dB, not pinned: FER there not told apart from 10 % in 400 trials",
    );
  });

  it("says which way a knee out of reach lies", () => {
    expect(kneeText({ end: "beyond", kneeDb: null, loDb: 25, hiDb: null }, undefined)).toBe(
      "no knee found: FER > 10 % up to 25.00 dB",
    );
    expect(kneeText({ end: "beyond", kneeDb: null, loDb: null, hiDb: -15 }, undefined)).toBe(
      "no knee found: FER < 10 % down to -15.00 dB",
    );
  });

  it("places the knee right or left of the recorded point", () => {
    expect(offsetText(6.25, 5.42)).toBe("0.83 dB right of the recorded point (5.42 dB)");
    expect(offsetText(5, 5.42)).toBe("0.42 dB left of the recorded point (5.42 dB)");
  });

  it("numbers the runs with their CNR and verdict, the running one open", () => {
    const run = (cnrDb: number, verdict: "below" | "above" | "undecided" | null) => ({
      cnrDb,
      step: { verdict },
    });
    expect(runsText([run(7.5, "below"), run(5.5, "above"), run(6.5, null)])).toBe(
      "1: 7.50 dB < 10 %, 2: 5.50 dB > 10 %, 3: 6.50 dB ...",
    );
    expect(runsText([run(6.5, "undecided")])).toBe("1: 6.50 dB undecided");
  });
});
