import type { BurstData, BurstMeta, Role } from "../messages";

/// What the grid shows: each cell's role, each cell's measured magnitude, or the spectrogram.
export type Layer = "roles" | "magnitude" | "spectrogram";

/// The colour map's range, dB, the same in both modes. A burst's loudest cells reach
/// about +6 dB and the spectrogram's loudest pixels +5 to +11 dB; wide mode's lowest carriers sit about
/// 12 dB down by its tilt, and 64QAM's inner points about 17 dB below its outer ones.
/// The empty bins of preamble A, near -50 dB in wide mode and below -90 dB in narrow,
/// fall below the range.
export const DB_RANGE: [number, number] = [-36, 6];

const MARGIN = { left: 56, right: 44, top: 8, bottom: 22 };
/// Height of the leader when it is collapsed into one row, CSS pixels.
const STUB_PX = 14;
/// Gap between the collapsed leader and the rest, CSS pixels.
const STUB_GAP = 4;
/// Height per symbol the canvas aims for, CSS pixels, within the bounds below.
const SYMBOL_PX = 3;
const MIN_PLOT_PX = 300;
const MAX_PLOT_PX = 900;

export const symbolCount = (m: BurstMeta) =>
  m.leaderSymbols + 2 + m.headerSymbols + m.payloadSymbols;

const collapsedFor = (meta: BurstMeta, showLeader: boolean) =>
  !showLeader && meta.leaderSymbols > 0;

/// The canvas height for `meta`, CSS pixels: the burst grows downwards with its symbols.
export function canvasHeight(meta: BurstMeta, showLeader: boolean): number {
  const rows = symbolCount(meta) - (collapsedFor(meta, showLeader) ? meta.leaderSymbols : 0);
  const plot = Math.min(Math.max(rows * SYMBOL_PX, MIN_PLOT_PX), MAX_PLOT_PX);
  return MARGIN.top + MARGIN.bottom + plot;
}

/// Where everything lands on the canvas, in CSS pixels. Frequency runs across, time down.
export type Geometry = {
  width: number;
  height: number;
  /// Plot area.
  left: number;
  top: number;
  right: number;
  bottom: number;
  /// Whether the leader is drawn collapsed, as one short row above the rest.
  collapsed: boolean;
  /// The first sample drawn to scale, and where it lands.
  sample0: number;
  y0: number;
  pxPerSample: number;
  /// Frequency range of the horizontal axis, Hz: exactly the spectrogram's bins, from the
  /// bottom of bin 0 to the top of the last, so its image stretched across the axis puts
  /// every bin over its own frequency.
  fLow: number;
  fHigh: number;
};

export function geometry(
  meta: BurstMeta,
  width: number,
  height: number,
  showLeader: boolean,
): Geometry {
  const collapsed = collapsedFor(meta, showLeader);
  const top = MARGIN.top;
  const bottom = height - MARGIN.bottom;
  const y0 = collapsed ? top + STUB_PX + STUB_GAP : top;
  const sample0 = collapsed ? meta.leaderSymbols * meta.symbolLen : 0;
  return {
    width,
    height,
    left: MARGIN.left,
    top,
    right: width - MARGIN.right,
    bottom,
    collapsed,
    sample0,
    y0,
    pxPerSample: Math.max(bottom - y0, 1) / (meta.samples - sample0),
    fLow: -0.5 * meta.stft.binHz,
    fHigh: (meta.stft.bins - 0.5) * meta.stft.binHz,
  };
}

const yOf = (g: Geometry, sample: number) => g.y0 + (sample - g.sample0) * g.pxPerSample;
const xOf = (g: Geometry, hz: number) =>
  g.left + ((hz - g.fLow) / (g.fHigh - g.fLow)) * (g.right - g.left);

/// Vertical extent of symbol `s`, top first: the collapsed leader shares one row.
function symbolY(g: Geometry, meta: BurstMeta, s: number): [number, number] {
  if (g.collapsed && s < meta.leaderSymbols) return [g.top, g.top + STUB_PX];
  return [yOf(g, s * meta.symbolLen), yOf(g, (s + 1) * meta.symbolLen)];
}

/// Horizontal extent of carrier `k`, left first.
function carrierX(g: Geometry, meta: BurstMeta, k: number): [number, number] {
  const bin = meta.firstBin + k;
  return [xOf(g, (bin - 0.5) * meta.binHz), xOf(g, (bin + 0.5) * meta.binHz)];
}

/// The cell under canvas point (`x`, `y`), CSS pixels; in the collapsed leader, its first symbol.
export function cellAt(
  g: Geometry,
  meta: BurstMeta,
  x: number,
  y: number,
): { symbol: number; carrier: number } | undefined {
  if (y < g.top || y > g.bottom || x < g.left || x > g.right) return undefined;
  const hz = g.fLow + ((x - g.left) / (g.right - g.left)) * (g.fHigh - g.fLow);
  const carrier = Math.round(hz / meta.binHz) - meta.firstBin;
  if (carrier < 0 || carrier >= meta.numCarriers) return undefined;
  if (g.collapsed && y <= g.top + STUB_PX) return { symbol: 0, carrier };
  const symbol = Math.floor((g.sample0 + (y - g.y0) / g.pxPerSample) / meta.symbolLen);
  if (symbol < (g.collapsed ? meta.leaderSymbols : 0) || symbol >= symbolCount(meta))
    return undefined;
  return { symbol, carrier };
}

/// The burst's parts as runs of symbols, in the order sent.
export function regions(
  meta: BurstMeta,
): { name: string; label: string; from: number; to: number }[] {
  const a = meta.leaderSymbols;
  const h = a + 2 + meta.headerSymbols;
  return [
    { name: "leader", label: "leader", from: 0, to: a },
    { name: "preamble-a", label: "A", from: a, to: a + 1 },
    { name: "preamble-b", label: "B", from: a + 1, to: a + 2 },
    { name: "header", label: "header", from: a + 2, to: h },
    { name: "payload", label: "payload", from: h, to: h + meta.payloadSymbols },
  ].filter((r) => r.to > r.from);
}

/// The roles the canvas fills; preamble A's empty carriers stay unpainted.
type FilledRole = Exclude<Role, "preamble-a-empty">;
/// The custom property of each filled role. A `Record` so a role added to `Role`
/// fails to compile here until it has a colour.
const ROLE_VARS: Record<FilledRole, string> = {
  leader: "--burst-leader",
  "preamble-a": "--burst-preamble-a",
  "preamble-b": "--burst-preamble-b",
  pilot: "--burst-pilot",
  header: "--burst-header",
  payload: "--burst-payload",
};

/// The single colours the canvas reads, by the custom property each comes from.
const COLOURS = {
  plot: "--burst-plot",
  outline: "--burst-outline",
  hatch: "--burst-hatch",
  /// Traced cells and points.
  trace: "--burst-trace",
  axis: "--tl-axis",
  text: "--text-muted",
} as const;

/// The canvas colours, read from `style.css`: a canvas cannot use the stylesheet's classes.
export type Palette = Record<keyof typeof COLOURS, string> & {
  roles: Record<FilledRole, string>;
  font: string;
  /// Colour-map stops, low to high, as RGB.
  cmap: [number, number, number][];
};

/// Parses `#rrggbb`, the form every colour-map stop in `style.css` takes; undefined for any other.
function rgb(hex: string): [number, number, number] | undefined {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex.trim());
  if (!m) return undefined;
  return [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)];
}

/// The palette from `v`, which reads a custom property; or what is wrong with the
/// properties, naming the first that is missing or unreadable. A canvas ignores an
/// empty colour and keeps drawing in the one before, so no palette is better than
/// one with a gap.
export function parsePalette(v: (name: string) => string): Palette | string {
  for (const name of [
    ...Object.values(COLOURS),
    ...Object.values(ROLE_VARS),
    "--fs-chart",
    "--font",
  ]) {
    if (v(name) === "") return `the canvas colour ${name} is not set in style.css`;
  }
  const cmap: [number, number, number][] = [];
  for (let i = 0; v(`--cmap-${i}`) !== ""; i++) {
    const stop = rgb(v(`--cmap-${i}`));
    if (!stop) return `the colour-map stop --cmap-${i} in style.css is not #rrggbb`;
    cmap.push(stop);
  }
  if (cmap.length < 2)
    return "style.css sets fewer than two colour-map stops (--cmap-0, --cmap-1, ...)";
  const colours = Object.fromEntries(
    Object.entries(COLOURS).map(([k, name]) => [k, v(name)]),
  ) as Record<keyof typeof COLOURS, string>;
  return {
    ...colours,
    roles: Object.fromEntries(Object.entries(ROLE_VARS).map(([r, name]) => [r, v(name)])) as Record<
      FilledRole,
      string
    >,
    font: `${v("--fs-chart")} ${v("--font")}`,
    cmap,
  };
}

/// Problems already logged, so a redraw does not repeat them.
const logged = new Set<string>();

/// The palette, read from the page's custom properties; undefined, and the problem
/// logged once, if any is missing or unreadable.
export function readPalette(): Palette | undefined {
  const css = getComputedStyle(document.documentElement);
  const p = parsePalette((name) => css.getPropertyValue(name).trim());
  if (typeof p !== "string") return p;
  if (!logged.has(p)) {
    logged.add(p);
    console.error(p);
  }
  return undefined;
}

/// Writes the colour map at `db`, as RGB, into `out` from index `at`. Needs at least two
/// stops. Allocates nothing: the spectrogram calls it for every cell of its tile.
function colourInto(
  cmap: [number, number, number][],
  db: number,
  out: Uint8ClampedArray | number[],
  at: number,
) {
  const t =
    Math.min(Math.max((db - DB_RANGE[0]) / (DB_RANGE[1] - DB_RANGE[0]), 0), 1) * (cmap.length - 1);
  const i = Math.min(Math.floor(t), cmap.length - 2);
  const f = t - i;
  const a = cmap[i];
  const b = cmap[i + 1];
  for (let c = 0; c < 3; c++) out[at + c] = Math.round(a[c] + (b[c] - a[c]) * f);
}

/// The colour map at `db`, as RGB. Needs at least two stops.
export function colourAt(cmap: [number, number, number][], db: number): [number, number, number] {
  const out: [number, number, number] = [0, 0, 0];
  colourInto(cmap, db, out, 0);
  return out;
}

const css = ([r, g, b]: [number, number, number]) => `rgb(${r} ${g} ${b})`;

/// A stripe pattern for `ctx`, `angle` degrees from horizontal.
function stripes(ctx: CanvasRenderingContext2D, ink: string, angle: number): CanvasPattern | null {
  const tile = document.createElement("canvas");
  tile.width = tile.height = 6;
  const t = tile.getContext("2d");
  if (!t) return null;
  t.fillStyle = ink;
  t.fillRect(0, 0, 2, 6);
  const p = ctx.createPattern(tile, "repeat");
  p?.setTransform(new DOMMatrix().rotate(angle));
  return p;
}

/// Cell (`s`, `k`) as `[x, y, width, height]`, CSS pixels. Edges are rounded outwards,
/// so 2 px tall cells leave no seams between them.
function cellRect(
  g: Geometry,
  meta: BurstMeta,
  s: number,
  k: number,
): [number, number, number, number] {
  const [x0, x1] = carrierX(g, meta, k);
  const [y0, y1] = symbolY(g, meta, s);
  return [
    Math.floor(x0),
    Math.floor(y0),
    Math.ceil(x1) - Math.floor(x0),
    Math.ceil(y1) - Math.floor(y0),
  ];
}

/// Draws the whole burst into `canvas`, sized to its CSS box; nothing without a palette.
export function draw(
  canvas: HTMLCanvasElement,
  data: BurstData,
  layer: Layer,
  showLeader: boolean,
  pal: Palette | undefined,
) {
  const { meta } = data;
  const c = sized(canvas, meta, showLeader);
  if (!c || !pal) return;
  const { ctx, g } = c;
  const nc = meta.numCarriers;
  const symbols = symbolCount(meta);

  ctx.fillStyle = pal.plot;
  ctx.fillRect(g.left, g.top, g.right - g.left, g.bottom - g.top);

  if (layer === "spectrogram") drawStft(ctx, g, data, pal);

  const cell = (s: number, k: number, fill: string) => {
    ctx.fillStyle = fill;
    ctx.fillRect(...cellRect(g, meta, s, k));
  };
  const first = g.collapsed ? meta.leaderSymbols : 0;
  if (g.collapsed) for (let k = 0; k < nc; k++) cell(0, k, pal.roles.leader);
  if (layer === "roles") {
    for (let s = first; s < symbols; s++) {
      for (let k = 0; k < nc; k++) {
        const role = meta.roles[data.roles[s * nc + k]];
        if (role !== "preamble-a-empty") cell(s, k, pal.roles[role]);
      }
    }
  } else if (layer === "magnitude") {
    for (let s = first; s < symbols; s++) {
      for (let k = 0; k < nc; k++)
        cell(s, k, css(colourAt(pal.cmap, data.magnitudeDb[s * nc + k])));
    }
  }

  const [bandLeft] = carrierX(g, meta, 0);
  const [, bandRight] = carrierX(g, meta, nc - 1);
  const span = (from: number, to: number): [number, number] => [
    symbolY(g, meta, from)[0],
    symbolY(g, meta, to - 1)[1],
  ];

  // Roles never rest on hue alone: the leader and the header are hatched in opposite
  // directions, the leader's outline is dashed, preamble A shows its empty carriers, and
  // every part is outlined and named.
  const parts = regions(meta);
  if (layer === "roles") {
    for (const r of parts) {
      const angle = r.name === "leader" ? -45 : r.name === "header" ? 45 : undefined;
      const pattern = angle === undefined ? null : stripes(ctx, pal.hatch, angle);
      if (!pattern) continue;
      const [y0, y1] = span(r.from, r.to);
      ctx.fillStyle = pattern;
      ctx.fillRect(bandLeft, y0, bandRight - bandLeft, y1 - y0);
      // Pilot columns stay solid through the header's hatching.
      if (r.name === "header")
        for (let s = r.from; s < r.to; s++)
          for (let k = 0; k < nc; k++) {
            if (meta.roles[data.roles[s * nc + k]] === "pilot") cell(s, k, pal.roles.pilot);
          }
    }
  }

  ctx.font = pal.font;
  ctx.textBaseline = "middle";
  ctx.textAlign = "right";
  // A name may hang below its part, as long as it clears the name above it.
  const lineH = 12;
  let named = -Infinity;
  for (const r of parts) {
    const [y0, y1] = span(r.from, r.to);
    ctx.strokeStyle = pal.outline;
    ctx.lineWidth = 1.5;
    ctx.setLineDash(r.name === "leader" ? [4, 3] : []);
    ctx.strokeRect(bandLeft, y0, bandRight - bandLeft, y1 - y0);
    ctx.setLineDash([]);
    const at = Math.max((y0 + y1) / 2, named + lineH);
    if (at <= g.bottom) {
      ctx.fillStyle = pal.text;
      ctx.fillText(r.label, g.left - 6, at);
      named = at;
    }
  }

  drawAxes(ctx, g, meta, pal);
}

/// Where the spectrogram lands: frames `f0` onwards stretched evenly from `y0` to `y1`,
/// and its bins, one column each, across the whole axis. Undefined when no frame is drawn.
export function stftRect(
  g: Geometry,
  meta: BurstMeta,
): { f0: number; y0: number; y1: number } | undefined {
  const { stft } = meta;
  // Frames centred before the first sample drawn to scale belong to the collapsed leader.
  const f0 = Math.max(0, Math.ceil((g.sample0 - stft.window / 2) / stft.hop));
  if (stft.frames - f0 <= 0 || stft.bins === 0) return undefined;
  const centre = (f: number) => f * stft.hop + stft.window / 2;
  const y0 = Math.max(yOf(g, centre(f0) - stft.hop / 2), g.y0);
  const y1 = Math.min(yOf(g, centre(stft.frames - 1) + stft.hop / 2), g.bottom);
  return y1 > y0 ? { f0, y0, y1 } : undefined;
}

/// The spectrogram frame drawn at canvas height `y`, CSS pixels; undefined where none is drawn.
export function frameAt(g: Geometry, meta: BurstMeta, y: number): number | undefined {
  const r = stftRect(g, meta);
  if (!r || y < r.y0 || y >= r.y1) return undefined;
  return r.f0 + Math.floor(((y - r.y0) / (r.y1 - r.y0)) * (meta.stft.frames - r.f0));
}

/// The spectrogram bin at carrier `carrier`'s centre.
export function stftBin(meta: BurstMeta, carrier: number): number {
  return Math.round(((meta.firstBin + carrier) * meta.binHz) / meta.stft.binHz);
}

/// Frames `f0` to `total` of `db` (`bins` per frame, dB), fitted to at most `rows` rows:
/// each row is the mean power of the frames that fall on it. With no more frames than
/// rows, the frames come back as they are.
export function fitRows(
  db: Float32Array,
  bins: number,
  total: number,
  f0: number,
  rows: number,
): { rows: number; db: Float32Array } {
  const frames = total - f0;
  if (frames <= rows) return { rows: frames, db: db.subarray(f0 * bins, total * bins) };
  const out = new Float32Array(rows * bins);
  const power = new Float64Array(bins);
  for (let row = 0; row < rows; row++) {
    const from = f0 + Math.floor((row * frames) / rows);
    const to = f0 + Math.floor(((row + 1) * frames) / rows);
    power.fill(0);
    for (let f = from; f < to; f++) {
      for (let b = 0; b < bins; b++) power[b] += 10 ** (db[f * bins + b] / 10);
    }
    for (let b = 0; b < bins; b++) out[row * bins + b] = 10 * Math.log10(power[b] / (to - from));
  }
  return { rows, db: out };
}

function drawStft(ctx: CanvasRenderingContext2D, g: Geometry, data: BurstData, pal: Palette) {
  const { stft } = data.meta;
  const r = stftRect(g, data.meta);
  if (!r) return;
  // Without smoothing, drawImage would drop the frames between device pixel rows,
  // and the ones it keeps alias into streaks.
  const deviceRows = Math.max(1, Math.round((r.y1 - r.y0) * ctx.getTransform().d));
  const fit = fitRows(data.stftDb, stft.bins, stft.frames, r.f0, deviceRows);
  const frames = fit.rows;
  // One image row per fitted row, one column per bin: time down, frequency across.
  const img = new ImageData(stft.bins, frames);
  for (let f = 0; f < frames; f++) {
    for (let b = 0; b < stft.bins; b++) {
      const i = (f * stft.bins + b) * 4;
      colourInto(pal.cmap, fit.db[f * stft.bins + b], img.data, i);
      img.data[i + 3] = 255;
    }
  }
  const tile = document.createElement("canvas");
  tile.width = stft.bins;
  tile.height = frames;
  tile.getContext("2d")?.putImageData(img, 0, 0);
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(tile, g.left, r.y0, g.right - g.left, r.y1 - r.y0);
}

function drawAxes(ctx: CanvasRenderingContext2D, g: Geometry, meta: BurstMeta, pal: Palette) {
  ctx.strokeStyle = pal.axis;
  ctx.fillStyle = pal.text;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(g.left, g.bottom);
  ctx.lineTo(g.right, g.bottom);
  ctx.lineTo(g.right, g.top);
  ctx.stroke();

  ctx.textAlign = "center";
  ctx.textBaseline = "top";
  const step = g.fHigh > 4000 ? 1000 : 500;
  for (let hz = 0; hz <= g.fHigh; hz += step) {
    const x = xOf(g, hz);
    ctx.beginPath();
    ctx.moveTo(x, g.bottom);
    ctx.lineTo(x, g.bottom + 4);
    ctx.stroke();
    ctx.fillText(`${(hz / 1000).toFixed(1)} kHz`, x, g.bottom + 6);
  }

  // Time from the start of the burst, down the right edge.
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  const t0 = g.sample0 / meta.fsHz;
  const t1 = meta.samples / meta.fsHz;
  const every = t1 - t0 > 2 ? 0.5 : t1 - t0 > 0.6 ? 0.2 : 0.1;
  for (let t = Math.ceil(t0 / every) * every; t <= t1 + 1e-9; t += every) {
    const y = yOf(g, t * meta.fsHz);
    ctx.beginPath();
    ctx.moveTo(g.right, y);
    ctx.lineTo(g.right + 4, y);
    ctx.stroke();
    ctx.fillText(`${t.toFixed(1)} s`, g.right + 6, y);
  }
}

/// Up to this many traced cells are also outlined one by one, so a byte's 8 cells,
/// about 3 px each, can be found.
const OUTLINED = 64;

/// Sizes `canvas` to its CSS box, which clears it, and returns its context scaled to
/// CSS pixels with the burst's geometry; undefined without a context.
function sized(canvas: HTMLCanvasElement, meta: BurstMeta, showLeader: boolean) {
  const width = canvas.clientWidth || 800;
  const height = canvas.clientHeight || canvasHeight(meta, showLeader);
  const dpr = window.devicePixelRatio || 1;
  canvas.width = Math.round(width * dpr);
  canvas.height = Math.round(height * dpr);
  const ctx = canvas.getContext("2d");
  if (!ctx) return undefined;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { ctx, g: geometry(meta, width, height, showLeader) };
}

/// Dims every cell but the `traced` ones (indexes into the grid) on `canvas`, and
/// outlines the traced ones if they are few. Clears it when nothing is traced.
export function drawTrace(
  canvas: HTMLCanvasElement,
  meta: BurstMeta,
  showLeader: boolean,
  pal: Palette | undefined,
  traced: number[],
) {
  const c = sized(canvas, meta, showLeader);
  if (!c || !pal || traced.length === 0) return;
  const { ctx, g } = c;
  const nc = meta.numCarriers;
  const [bandLeft] = carrierX(g, meta, 0);
  const [, bandRight] = carrierX(g, meta, nc - 1);
  ctx.globalAlpha = 0.75;
  ctx.fillStyle = pal.plot;
  ctx.fillRect(bandLeft, g.top, bandRight - bandLeft, g.bottom - g.top);
  ctx.globalAlpha = 1;
  const rect = (cell: number) => cellRect(g, meta, Math.floor(cell / nc), cell % nc);
  for (const cell of traced) ctx.clearRect(...rect(cell));
  if (traced.length > OUTLINED) return;
  ctx.strokeStyle = pal.trace;
  ctx.lineWidth = 2;
  for (const cell of traced) {
    const [x, y, w, h] = rect(cell);
    ctx.strokeRect(x - 2, y - 2, w + 4, h + 4);
  }
}

/// Outlines the cell at `at` on `canvas`, clearing what was there.
export function drawHover(
  canvas: HTMLCanvasElement,
  meta: BurstMeta,
  showLeader: boolean,
  pal: Palette | undefined,
  at: { symbol: number; carrier: number } | undefined,
) {
  const c = sized(canvas, meta, showLeader);
  if (!c || !pal || !at) return;
  const { ctx, g } = c;
  const [x0, x1] = carrierX(g, meta, at.carrier);
  const [y0, y1] = symbolY(g, meta, at.symbol);
  ctx.strokeStyle = pal.outline;
  ctx.lineWidth = 2;
  ctx.strokeRect(x0 - 1, y0 - 1, x1 - x0 + 2, y1 - y0 + 2);
}
