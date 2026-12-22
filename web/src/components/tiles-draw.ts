import type { ProbeTrial } from "../messages";
import { CAP } from "../sensitivity";

/// Tiles per row; the cap fills whole rows.
export const COLUMNS = 40;
/// Side of a tile and the gap between tiles, in SVG user units.
export const TILE = 14;
export const GAP = 4;
/// The outline width of a lost tile; must match `stroke-width` of `.tiles .lost` in style.css.
const STROKE = 2;

/// The top-left corner of tile `i`, filling rows left to right, top to bottom.
export function tileAt(i: number): { x: number; y: number } {
  return { x: (i % COLUMNS) * (TILE + GAP), y: Math.floor(i / COLUMNS) * (TILE + GAP) };
}

/// The drawing's size: room for every tile up to the cap, so it never grows during a run.
export const WIDTH = COLUMNS * (TILE + GAP) - GAP;
export const HEIGHT = Math.ceil(CAP / COLUMNS) * (TILE + GAP) - GAP;

/// The classes of a trial's tile. A lost burst is hatched and outlined, dashed when the
/// receiver returned no burst, so it does not rely on colour.
export function tileClass(t: ProbeTrial): string {
  if (t.outcome === "received") return "tile received";
  return t.outcome === "missed" ? "tile lost missed" : "tile lost";
}

/// The tooltip of trial `i`, counted from 0, shown from 1.
export function tileTitle(i: number, t: ProbeTrial): string {
  const snr = t.snrDb === null ? "" : `, SNR ${t.snrDb.toFixed(1)} dB`;
  switch (t.outcome) {
    case "received":
      return `trial ${i + 1}: received${snr}`;
    case "missed":
      return `trial ${i + 1}: missed (no burst returned)`;
    case "wrong-header":
      return `trial ${i + 1}: lost, wrong header${snr}`;
    case "codewords":
      return `trial ${i + 1}: lost, ${t.failed} codeword${t.failed === 1 ? "" : "s"} failed${snr}`;
  }
}

const DEFS = `<defs><pattern id="tile-hatch" width="4" height="4" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect class="tile-stripe" width="1.5" height="4"/></pattern></defs>`;

/// The markup of trial `i`'s tile.
function tile(i: number, t: ProbeTrial): string {
  const { x, y } = tileAt(i);
  // A lost tile's outline is centred on its edge, so the tile is inset by half the
  // stroke width (`.tiles .lost` in style.css) to end where a received tile does.
  const inset = t.outcome === "received" ? 1 : 1 + STROKE / 2;
  const side = TILE - 2 * inset;
  return (
    `<rect class="${tileClass(t)}" x="${x + inset}" y="${y + inset}" width="${side}" height="${side}">` +
    `<title>${tileTitle(i, t)}</title></rect>`
  );
}

/// What each drawing holds: the first trial it drew, which tells one run from the next
/// (every trial arrives as a new object), and how many tiles.
const drawn = new WeakMap<SVGSVGElement, { first: ProbeTrial | undefined; count: number }>();

/// Draws one tile per trial, in order, into `svg`. Trials only ever grow within a run, so
/// only the new ones are added; a different run, or fewer trials, starts the drawing over.
export function draw(svg: SVGSVGElement, trials: ProbeTrial[]) {
  const had = drawn.get(svg);
  const from = had && had.first === trials[0] && had.count <= trials.length ? had.count : 0;
  const tiles = trials.slice(from).map((t, k) => tile(from + k, t));
  if (from === 0) svg.innerHTML = DEFS + tiles.join("");
  else svg.insertAdjacentHTML("beforeend", tiles.join(""));
  drawn.set(svg, { first: trials[0], count: trials.length });
}
