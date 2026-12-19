import type { BurstData } from "../messages";
import type { Palette } from "./burst-draw";

/// The distinct values of axis `axis` (0 for I, 1 for Q) among `points`, two values per
/// cell, at `cells`, ascending. Values within `tol` of each other count as one.
export function axisValues(points: Float32Array, cells: number[], axis: 0 | 1, tol = 1e-4): number[] {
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
  for (const p of points) for (const c of cells) {
    const [i, q] = [Math.abs(p[2 * c]), Math.abs(p[2 * c + 1])];
    if (i > e) e = i;
    if (q > e) e = q;
  }
  return e * 1.1;
}

/// The size of a point that stands out, CSS pixels; others are drawn smaller.
const BIG = 5;
const SMALL = 3;

/// Draws the equalised points of `cells` over the grid of the points they send, as
/// a square scatter in `canvas`, I across and Q up. `marked` cells are drawn larger in
/// the trace colour, outlined, and last; `hover` is ringed. Draws nothing without a palette.
export function drawConstellation(
  canvas: HTMLCanvasElement,
  data: BurstData,
  cells: number[],
  marked: number[],
  hover: number | undefined,
  pal: Palette | undefined,
) {
  const size = canvas.clientWidth || 280;
  const dpr = window.devicePixelRatio || 1;
  canvas.width = canvas.height = Math.round(size * dpr);
  const ctx = canvas.getContext("2d");
  if (!ctx || !pal) return;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const pad = 8;
  const e = extent([data.ideal, data.equalised], cells);
  const x = (v: number) => pad + ((v + e) / (2 * e)) * (size - 2 * pad);
  const y = (v: number) => size - pad - ((v + e) / (2 * e)) * (size - 2 * pad);

  ctx.fillStyle = pal.plot;
  ctx.fillRect(0, 0, size, size);
  ctx.strokeStyle = pal.axis;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(x(-e), y(0));
  ctx.lineTo(x(e), y(0));
  ctx.moveTo(x(0), y(-e));
  ctx.lineTo(x(0), y(e));
  ctx.stroke();

  // The ideal grid, as crosses: every I value sent with every Q value sent.
  ctx.strokeStyle = pal.text;
  for (const i of axisValues(data.ideal, cells, 0)) for (const q of axisValues(data.ideal, cells, 1)) {
    ctx.beginPath();
    ctx.moveTo(x(i) - 4, y(q));
    ctx.lineTo(x(i) + 4, y(q));
    ctx.moveTo(x(i), y(q) - 4);
    ctx.lineTo(x(i), y(q) + 4);
    ctx.stroke();
  }

  const dot = (c: number, s: number) => {
    const [i, q] = [data.equalised[2 * c], data.equalised[2 * c + 1]];
    ctx.fillRect(x(i) - s / 2, y(q) - s / 2, s, s);
  };
  ctx.fillStyle = pal.roles.payload;
  for (const c of cells) dot(c, SMALL);
  ctx.fillStyle = pal.trace;
  ctx.strokeStyle = pal.outline;
  for (const c of marked) {
    dot(c, BIG);
    const [i, q] = [data.equalised[2 * c], data.equalised[2 * c + 1]];
    ctx.strokeRect(x(i) - BIG / 2, y(q) - BIG / 2, BIG, BIG);
  }
  if (hover !== undefined && !Number.isNaN(data.equalised[2 * hover])) {
    ctx.strokeStyle = pal.outline;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(x(data.equalised[2 * hover]), y(data.equalised[2 * hover + 1]), 7, 0, 2 * Math.PI);
    ctx.stroke();
  }
}
