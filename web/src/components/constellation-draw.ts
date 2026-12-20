import type { BurstData } from "../messages";
import type { Palette } from "./burst-draw";

/// The distinct values of axis `axis` (0 for I, 1 for Q) among `points`, two values per
/// cell, at `cells`, ascending. Values within `tol` of each other count as one.
export function axisValues(
  points: Float32Array,
  cells: number[],
  axis: 0 | 1,
  tol = 1e-4,
): number[] {
  const out: number[] = [];
  for (const v of cells.map((c) => points[2 * c + axis]).sort((a, b) => a - b)) {
    if (Number.isNaN(v)) continue;
    if (out.length === 0 || v - out[out.length - 1] > tol) out.push(v);
  }
  return out;
}

/// Half the width of the square the scatter spans: a margin past the farthest coordinate
/// of `points` at `cells`, never below 1.
export function extent(points: Float32Array[], cells: number[]): number {
  let e = 1;
  for (const p of points)
    for (const c of cells) {
      const [i, q] = [Math.abs(p[2 * c]), Math.abs(p[2 * c + 1])];
      if (i > e) e = i;
      if (q > e) e = q;
    }
  return e * 1.1;
}

/// The size of a point that stands out, CSS pixels; others are drawn smaller.
const BIG = 5;
const SMALL = 3;
/// Space between the square's edge and the scatter, CSS pixels.
const PAD = 8;

/// Sizes the square `canvas` to its CSS width, which clears it, and returns its
/// context scaled to CSS pixels with the map from (I, Q) to canvas pixels for a
/// scatter of half-width `e`; undefined without a context.
function sized(canvas: HTMLCanvasElement, e: number) {
  const size = canvas.clientWidth || 280;
  const dpr = window.devicePixelRatio || 1;
  canvas.width = canvas.height = Math.round(size * dpr);
  const ctx = canvas.getContext("2d");
  if (!ctx) return undefined;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const at = (v: number) => PAD + ((v + e) / (2 * e)) * (size - 2 * PAD);
  const xy = (i: number, q: number): [number, number] => [at(i), size - at(q)];
  return { ctx, size, xy };
}

/// Draws the equalised points of `cells` over the grid of the points they send, as
/// a square scatter in `canvas` of half-width `e`, I across and Q up. `marked` cells
/// are drawn larger in the trace colour, outlined, and last. Draws nothing without a palette.
export function drawConstellation(
  canvas: HTMLCanvasElement,
  data: BurstData,
  cells: number[],
  marked: number[],
  e: number,
  pal: Palette | undefined,
) {
  const c = sized(canvas, e);
  if (!c || !pal) return;
  const { ctx, size, xy } = c;
  ctx.fillStyle = pal.plot;
  ctx.fillRect(0, 0, size, size);
  ctx.strokeStyle = pal.axis;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(...xy(-e, 0));
  ctx.lineTo(...xy(e, 0));
  ctx.moveTo(...xy(0, -e));
  ctx.lineTo(...xy(0, e));
  ctx.stroke();

  // The ideal grid, as crosses: every I value sent with every Q value sent.
  ctx.strokeStyle = pal.text;
  const qs = axisValues(data.ideal, cells, 1);
  for (const i of axisValues(data.ideal, cells, 0))
    for (const q of qs) {
      const [x, y] = xy(i, q);
      ctx.beginPath();
      ctx.moveTo(x - 4, y);
      ctx.lineTo(x + 4, y);
      ctx.moveTo(x, y - 4);
      ctx.lineTo(x, y + 4);
      ctx.stroke();
    }

  /// The square of side `s` at cell `c`'s point, left and top first.
  const square = (c: number, s: number): [number, number, number, number] => {
    const [x, y] = xy(data.equalised[2 * c], data.equalised[2 * c + 1]);
    return [x - s / 2, y - s / 2, s, s];
  };
  ctx.fillStyle = pal.roles.payload;
  for (const c of cells) ctx.fillRect(...square(c, SMALL));
  ctx.fillStyle = pal.trace;
  ctx.strokeStyle = pal.outline;
  for (const c of marked) {
    ctx.fillRect(...square(c, BIG));
    ctx.strokeRect(...square(c, BIG));
  }
}

/// Rings cell `hover`'s equalised point on the overlay `canvas`, laid out as
/// [`drawConstellation`] lays out a scatter of half-width `e`, clearing what was there.
export function drawConstellationHover(
  canvas: HTMLCanvasElement,
  data: BurstData,
  hover: number | undefined,
  e: number,
  pal: Palette | undefined,
) {
  const c = sized(canvas, e);
  if (!c || !pal || hover === undefined || Number.isNaN(data.equalised[2 * hover])) return;
  const { ctx, xy } = c;
  ctx.strokeStyle = pal.outline;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.arc(...xy(data.equalised[2 * hover], data.equalised[2 * hover + 1]), 7, 0, 2 * Math.PI);
  ctx.stroke();
}
