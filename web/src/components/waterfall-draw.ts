import type { Curve } from "../baseline";
import type { ProbeStep } from "../messages";
import { ferText, TARGET_FER } from "../sensitivity";

/// The drawing's size and the plot's margins inside it, in SVG user units.
export const WIDTH = 760;
export const HEIGHT = 320;
export const MARGIN = { left: 52, right: 64, top: 24, bottom: 36 };
/// The lowest error rate on the axis. A rate at or below it sits on the axis, and a curve
/// ends there: a recorded rate of 0 means no error among the trials, not a rate of 0.
export const FLOOR = 1e-3;
/// Half the height of a gate-margin band, and of the tick at its recorded point.
const BAND = 5;
const POINT = 8;
/// Radius of the live point and half the width of its error bar's caps.
const LIVE_R = 4.5;
const CAP_W = 4;

/// The CNR range shown, dB: whole dB around every value in `cnrs`.
export function xDomain(cnrs: number[]): [number, number] {
  return [Math.floor(Math.min(...cnrs)), Math.ceil(Math.max(...cnrs))];
}

/// The x of CNR `db` in a plot showing `domain`.
export function xOf(domain: [number, number], db: number): number {
  const [lo, hi] = domain;
  return MARGIN.left + ((db - lo) / (hi - lo)) * (WIDTH - MARGIN.left - MARGIN.right);
}

/// The y of error rate `rate` on a log axis from `FLOOR` at the bottom to 1 at the top.
/// Rates outside are drawn at the nearer end.
export function yOf(rate: number): number {
  const decades = -Math.log10(FLOOR);
  const r = Math.min(1, Math.max(FLOOR, rate));
  const below = -Math.log10(r) / decades;
  return MARGIN.top + below * (HEIGHT - MARGIN.top - MARGIN.bottom);
}

/// The CNR ticks, dB: multiples of the smallest step of 1, 2 or 5 dB that gives at most
/// 12 intervals.
export function xTicks(domain: [number, number]): number[] {
  const [lo, hi] = domain;
  const step = [1, 2, 5].find((s) => (hi - lo) / s <= 12) ?? 10;
  const ticks = [];
  for (let t = Math.ceil(lo / step) * step; t <= hi; t += step) ticks.push(t);
  return ticks;
}

/// The rate ticks: one per decade, top down.
export const Y_TICKS = [1, 0.1, 0.01, 0.001];

/// A rate as the axis writes it: "10 %", "0.1 %".
export function rateText(rate: number): string {
  return `${Number((rate * 100).toPrecision(3))} %`;
}

/// The points of a recorded curve that the plot draws, in order: every point up to and
/// including the first at or below `FLOOR`.
export function curvePoints(c: Pick<Curve, "grid_db" | "rate">): { db: number; rate: number }[] {
  const points = c.grid_db.map((db, i) => ({ db, rate: c.rate[i] }));
  const end = points.findIndex((p) => p.rate <= FLOOR);
  return end < 0 ? points : points.slice(0, end + 1);
}

/// The live run at one CNR: its last step.
export type Live = { cnrDb: number; step: ProbeStep };

/// The classes of the live point. A rate above the target is hatched as well as coloured;
/// a run still going, or undecided, is hollow.
export function liveClass(step: Pick<ProbeStep, "verdict">): string {
  if (step.verdict === null) return "live running";
  return `live ${step.verdict}`;
}

/// What the chart draws for one mode.
export type Chart = {
  levels: Curve[];
  headers: Curve[];
  /// The level the picker names; its curve, and the header curve of its drive, stand out.
  level: number;
  gateMarginDb: number;
  headerMarginDb: number;
  live?: Live;
};

/// The levels sent at `drive`, as "levels 0-4" or "level 5".
function levelsAt(levels: Curve[], drive: number): string {
  const at = levels.filter((c) => c.drive === drive).map((c) => c.level);
  if (at.length === 1) return `level ${at[0]}`;
  return `levels ${at[0]}-${at[at.length - 1]}`;
}

const DEFS =
  `<defs><pattern id="live-hatch" width="3" height="3" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">` +
  `<rect class="live-stripe" width="1.2" height="3"/></pattern></defs>`;

const f = (v: number) => v.toFixed(1);

function polyline(cls: string, d: [number, number], c: Curve, title: string): string {
  const pts = curvePoints(c)
    .map((p) => `${f(xOf(d, p.db))},${f(yOf(p.rate))}`)
    .join(" ");
  return `<polyline class="${cls}" points="${pts}"><title>${title}</title></polyline>`;
}

function band(cls: string, d: [number, number], cnrDb: number, marginDb: number): string {
  const y = yOf(TARGET_FER);
  const x0 = xOf(d, cnrDb - marginDb);
  const x1 = xOf(d, cnrDb + marginDb);
  const x = xOf(d, cnrDb);
  const tail = cls ? ` ${cls}` : "";
  return (
    `<rect class="band${tail}" x="${f(x0)}" y="${f(y - BAND)}" width="${f(x1 - x0)}" height="${2 * BAND}"/>` +
    `<line class="point${tail}" x1="${f(x)}" x2="${f(x)}" y1="${f(y - POINT)}" y2="${f(y + POINT)}"/>`
  );
}

/// Draws the recorded curves of one mode, the target line, each recorded point with its
/// gate margin, and the live point with its interval, into `svg`.
export function draw(svg: SVGSVGElement, chart: Chart) {
  const { levels, headers, level, live } = chart;
  const cnrs = [...levels, ...headers].flatMap((c) => c.grid_db);
  if (live) cnrs.push(live.cnrDb);
  const d = xDomain(cnrs);
  const left = MARGIN.left;
  const right = WIDTH - MARGIN.right;
  const top = MARGIN.top;
  const bottom = HEIGHT - MARGIN.bottom;
  const parts = [DEFS];

  for (const r of Y_TICKS) {
    const y = f(yOf(r));
    parts.push(`<line class="grid" x1="${left}" x2="${right}" y1="${y}" y2="${y}"/>`);
    parts.push(
      `<text class="tick" x="${left - 6}" y="${y}" text-anchor="end" dominant-baseline="middle">${rateText(r)}</text>`,
    );
  }
  for (const t of xTicks(d)) {
    const x = f(xOf(d, t));
    parts.push(`<line class="grid" x1="${x}" x2="${x}" y1="${top}" y2="${bottom}"/>`);
    parts.push(`<text class="tick" x="${x}" y="${bottom + 14}" text-anchor="middle">${t}</text>`);
  }
  parts.push(
    `<rect class="frame" x="${left}" y="${top}" width="${right - left}" height="${bottom - top}"/>`,
    `<text class="axis-title" x="${right}" y="${bottom + 30}" text-anchor="end">CNR, dB</text>`,
    `<text class="axis-title" x="${left - 6}" y="${top - 10}" text-anchor="end">error rate</text>`,
  );
  const ty = f(yOf(TARGET_FER));
  parts.push(
    `<line class="target" x1="${left}" x2="${right}" y1="${ty}" y2="${ty}"/>`,
    `<text class="target-label" x="${right + 6}" y="${ty}" dominant-baseline="middle">target</text>`,
  );

  const drive = levels.find((c) => c.level === level)?.drive;
  for (const c of headers) {
    const sel = c.drive === drive ? " selected" : "";
    const title = `header, drive ${c.drive} (${levelsAt(levels, c.drive)}): 10 % at ${c.cnr_db} dB`;
    parts.push(polyline(`curve header${sel}`, d, c, title));
    parts.push(band(`header${sel}`, d, c.cnr_db, chart.headerMarginDb));
  }
  for (const c of levels) {
    const sel = c.level === level ? " selected" : "";
    const title = `level ${c.level}, ${c.name}: codewords, 10 % at ${c.cnr_db} dB`;
    parts.push(polyline(`curve${sel}`, d, c, title));
    parts.push(band(sel.trim(), d, c.cnr_db, chart.gateMarginDb));
    parts.push(
      `<text class="curve-label${sel}" x="${f(xOf(d, c.cnr_db))}" y="${top - 6}" text-anchor="middle">${c.level}</text>`,
    );
  }

  if (live) {
    const { step } = live;
    const x = xOf(d, live.cnrDb);
    const fer = step.trials > 0 ? step.lost / step.trials : 0;
    const [y, hi, lo] = [yOf(fer), yOf(step.hi), yOf(step.lo)];
    const title = `this run at ${live.cnrDb.toFixed(2)} dB: ${ferText(step)}`;
    parts.push(
      `<g class="live-group"><title>${title}</title>` +
        `<path class="errbar" d="M${f(x)},${f(hi)}V${f(lo)}M${f(x - CAP_W)},${f(hi)}H${f(x + CAP_W)}M${f(x - CAP_W)},${f(lo)}H${f(x + CAP_W)}"/>` +
        `<circle class="${liveClass(step)}" cx="${f(x)}" cy="${f(y)}" r="${LIVE_R}"/></g>`,
    );
  }
  svg.innerHTML = parts.join("");
}
