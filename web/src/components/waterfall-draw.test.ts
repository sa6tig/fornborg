import { describe, expect, it } from "vitest";
import type { Curve } from "../baseline";
import type { ProbeStep } from "../messages";
import {
  curvePoints,
  draw,
  FLOOR,
  HEIGHT,
  liveClass,
  MARGIN,
  rateText,
  WIDTH,
  xDomain,
  xOf,
  xTicks,
  yOf,
} from "./waterfall-draw";

const curve = (level: number, drive: number, cnr_db: number, rate: number[]): Curve => ({
  mode: "narrow",
  level,
  name: `L${level}`,
  drive,
  cnr_db,
  grid_db: rate.map((_, i) => cnr_db - 0.5 + i * 0.25),
  rate,
});

const step = (over: Partial<ProbeStep> = {}): ProbeStep => ({
  trial: { outcome: "received", failed: 0, snrDb: 5 },
  trials: 100,
  lost: 30,
  lo: 0.2,
  hi: 0.4,
  verdict: "above",
  ...over,
});

describe("waterfall scales", () => {
  it("spans whole dB around every CNR", () => {
    expect(xDomain([2.5, 17.5])).toEqual([2, 18]);
    expect(xDomain([4, 6, 30])).toEqual([4, 30]);
  });

  it("maps the domain's ends to the plot's edges", () => {
    expect(xOf([2, 18], 2)).toBe(MARGIN.left);
    expect(xOf([2, 18], 18)).toBe(WIDTH - MARGIN.right);
    expect(xOf([2, 18], 10)).toBe((MARGIN.left + WIDTH - MARGIN.right) / 2);
  });

  it("puts 1 at the top, the floor at the bottom and each decade a third apart", () => {
    const top = MARGIN.top;
    const bottom = HEIGHT - MARGIN.bottom;
    expect(yOf(1)).toBe(top);
    expect(yOf(FLOOR)).toBeCloseTo(bottom, 9);
    expect(yOf(0.1) - yOf(1)).toBeCloseTo((bottom - top) / 3, 9);
  });

  it("draws a rate outside the axis at the nearer end", () => {
    expect(yOf(0)).toBe(yOf(FLOOR));
    expect(yOf(1.5)).toBe(yOf(1));
  });

  it("ticks CNR every 1, 2 or 5 dB, at most 12 intervals", () => {
    expect(xTicks([2, 10])).toEqual([2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(xTicks([2, 18])).toEqual([2, 4, 6, 8, 10, 12, 14, 16, 18]);
    expect(xTicks([3, 26])).toEqual([4, 6, 8, 10, 12, 14, 16, 18, 20, 22, 24, 26]);
    expect(xTicks([0, 30])).toEqual([0, 5, 10, 15, 20, 25, 30]);
  });

  it("writes rates in percent without trailing zeros", () => {
    expect([1, 0.1, 0.01, 0.001].map(rateText)).toEqual(["100 %", "10 %", "1 %", "0.1 %"]);
  });
});

describe("recorded curves", () => {
  it("end at their first point on the floor", () => {
    const c = curve(0, 0.3, 3, [0.9, 0.2, 0.0025, 0, 0.005, 0]);
    expect(curvePoints(c).map((p) => p.rate)).toEqual([0.9, 0.2, 0.0025, 0]);
  });

  it("keep every point when none reaches the floor", () => {
    const c = curve(0, 0.3, 3, [0.6, 0.1, 0.02]);
    expect(curvePoints(c)).toHaveLength(3);
  });
});

describe("live point", () => {
  it("is hatched above the target and hollow until decided", () => {
    expect(liveClass({ verdict: "above" })).toBe("live above");
    expect(liveClass({ verdict: "below" })).toBe("live below");
    expect(liveClass({ verdict: "undecided" })).toBe("live undecided");
    expect(liveClass({ verdict: null })).toBe("live running");
  });
});

describe("draw", () => {
  const levels = [curve(0, 0.3, 3, [0.9, 0.1, 0]), curve(5, 0.25, 12.5, [0.9, 0.1, 0])];
  const headers = [curve(0, 0.3, 3.7, [0.5, 0.1, 0.02]), curve(5, 0.25, 4.2, [0.3, 0.05])];
  const chart = { levels, headers, gateMarginDb: 0.25, headerMarginDb: 0.35 };

  it("draws every curve, dashes the headers, and marks the picked level and its drive", () => {
    const svg = { innerHTML: "" };
    draw(svg as unknown as SVGSVGElement, { ...chart, level: 5 });
    const lines = [...svg.innerHTML.matchAll(/<polyline class="([^"]*)"/g)].map((m) => m[1]);
    expect(lines).toEqual(["curve header", "curve header selected", "curve", "curve selected"]);
    expect(svg.innerHTML).not.toContain("<circle");
  });

  it("draws one gate band per recorded point, as wide as its margin", () => {
    const svg = { innerHTML: "" };
    draw(svg as unknown as SVGSVGElement, { ...chart, level: 0 });
    const widths = [
      ...svg.innerHTML.matchAll(/<rect class="band[^"]*" x="[^"]*" y="[^"]*" width="([^"]*)"/g),
    ].map((m) => Number(m[1]));
    const d = xDomain([...levels, ...headers].flatMap((c) => c.grid_db));
    const px = (db: number) => xOf(d, db) - xOf(d, 0);
    expect(widths).toHaveLength(4);
    expect(widths[0]).toBeCloseTo(px(0.7), 0);
    expect(widths[2]).toBeCloseTo(px(0.5), 0);
  });

  it("draws the live point at its CNR and rate, with its interval as the bar", () => {
    const svg = { innerHTML: "" };
    draw(svg as unknown as SVGSVGElement, {
      ...chart,
      level: 0,
      live: { cnrDb: 20, step: step() },
    });
    const d = xDomain([...[...levels, ...headers].flatMap((c) => c.grid_db), 20]);
    const m = /<circle class="live above" cx="([^"]*)" cy="([^"]*)"/.exec(svg.innerHTML);
    expect(Number(m?.[1])).toBeCloseTo(xOf(d, 20), 1);
    expect(Number(m?.[2])).toBeCloseTo(yOf(0.3), 1);
    const bar = /<path class="errbar" d="M[^,]*,([^V]*)V([^M]*)M/.exec(svg.innerHTML);
    expect(Number(bar?.[1])).toBeCloseTo(yOf(0.4), 1);
    expect(Number(bar?.[2])).toBeCloseTo(yOf(0.2), 1);
  });
});
