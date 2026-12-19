import { type BurstData, type BurstMeta, ROLES, type Role } from "../messages";

/// What the grid shows: each cell's role, each cell's measured magnitude, or the spectrogram.
export type Layer = "roles" | "magnitude" | "spectrogram";

/// The colour map's range, dB, the same in both modes. A burst's loudest cells reach
/// about +3 dB and the spectrogram about +11 dB; wide mode's lowest carriers sit about
/// 12 dB down by its tilt, and 64QAM's inner points about 17 dB below its outer ones.
/// The empty bins of preamble A, near -50 dB in wide mode and below -90 dB in narrow,
/// fall below the range.
export const DB_RANGE: [number, number] = [-36, 6];

const MARGIN = { left: 44, right: 8, top: 18, bottom: 22 };
/// Width of the leader when it is collapsed into one column, CSS pixels.
const STUB_PX = 18;
/// Gap between the collapsed leader and the rest, CSS pixels.
const STUB_GAP = 4;

/// Where everything lands on the canvas, in CSS pixels.
export type Geometry = {
  width: number;
  height: number;
  /// Plot area.
  left: number;
  top: number;
  right: number;
  bottom: number;
  /// Whether the leader is drawn collapsed, as one narrow column left of the rest.
  collapsed: boolean;
  /// The first sample drawn to scale, and where it lands.
  sample0: number;
  x0: number;
  pxPerSample: number;
  /// Frequency range of the vertical axis, Hz: from below bin 0 to the top of the spectrogram's last bin.
  fLow: number;
  fHigh: number;
};

export function geometry(meta: BurstMeta, width: number, height: number, showLeader: boolean): Geometry {
  const collapsed = !showLeader && meta.leaderSymbols > 0;
  const left = MARGIN.left;
  const right = width - MARGIN.right;
  const x0 = collapsed ? left + STUB_PX + STUB_GAP : left;
  const sample0 = collapsed ? meta.leaderSymbols * meta.symbolLen : 0;
  return {
    width,
    height,
    left,
    top: MARGIN.top,
    right,
    bottom: height - MARGIN.bottom,
    collapsed,
    sample0,
    x0,
    pxPerSample: Math.max(right - x0, 1) / (meta.samples - sample0),
    fLow: -0.5 * meta.binHz,
    fHigh: (meta.stft.bins - 0.5) * meta.binHz,
  };
}

const xOf = (g: Geometry, sample: number) => g.x0 + (sample - g.sample0) * g.pxPerSample;
const yOf = (g: Geometry, hz: number) => g.bottom - ((hz - g.fLow) / (g.fHigh - g.fLow)) * (g.bottom - g.top);

/// Horizontal extent of symbol `s`: the collapsed leader shares one column.
function symbolX(g: Geometry, meta: BurstMeta, s: number): [number, number] {
  if (g.collapsed && s < meta.leaderSymbols) return [g.left, g.left + STUB_PX];
  return [xOf(g, s * meta.symbolLen), xOf(g, (s + 1) * meta.symbolLen)];
}

/// Vertical extent of carrier `k`, top first.
function carrierY(g: Geometry, meta: BurstMeta, k: number): [number, number] {
  const bin = meta.firstBin + k;
  return [yOf(g, (bin + 0.5) * meta.binHz), yOf(g, (bin - 0.5) * meta.binHz)];
}

export const symbolCount = (m: BurstMeta) => m.leaderSymbols + 2 + m.headerSymbols + m.payloadSymbols;

/// The cell under canvas point (`x`, `y`), CSS pixels; in the collapsed leader, its first symbol.
export function cellAt(g: Geometry, meta: BurstMeta, x: number, y: number): { symbol: number; carrier: number } | undefined {
  if (y < g.top || y > g.bottom || x < g.left || x > g.right) return undefined;
  const hz = g.fLow + ((g.bottom - y) / (g.bottom - g.top)) * (g.fHigh - g.fLow);
  const carrier = Math.round(hz / meta.binHz) - meta.firstBin;
  if (carrier < 0 || carrier >= meta.numCarriers) return undefined;
  if (g.collapsed && x <= g.left + STUB_PX) return { symbol: 0, carrier };
  const symbol = Math.floor((g.sample0 + (x - g.x0) / g.pxPerSample) / meta.symbolLen);
  if (symbol < (g.collapsed ? meta.leaderSymbols : 0) || symbol >= symbolCount(meta)) return undefined;
  return { symbol, carrier };
}

/// The burst's parts as runs of symbols, in the order sent.
export function regions(meta: BurstMeta): { name: string; label: string; from: number; to: number }[] {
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

/// The canvas colours, read from `style.css`: a canvas cannot use the stylesheet's classes.
type Palette = {
  roles: Record<Role, string>;
  plot: string;
  outline: string;
  hatch: string;
  axis: string;
  text: string;
  font: string;
  /// Colour-map stops, low to high, as RGB.
  cmap: [number, number, number][];
};

/// Parses `#rrggbb`, the form every colour-map stop in `style.css` takes.
function rgb(hex: string): [number, number, number] {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex.trim());
  if (!m) return [255, 0, 255];
  return [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)];
}

export function readPalette(el: Element): Palette {
  const css = getComputedStyle(el);
  const v = (name: string) => css.getPropertyValue(name).trim();
  const roles = Object.fromEntries(ROLES.map((r) => [r, v(`--burst-${r}`)])) as Record<Role, string>;
  const cmap: [number, number, number][] = [];
  for (let i = 0; v(`--cmap-${i}`) !== ""; i++) cmap.push(rgb(v(`--cmap-${i}`)));
  return {
    roles,
    plot: v("--burst-plot"),
    outline: v("--burst-outline"),
    hatch: v("--burst-hatch"),
    axis: v("--tl-axis"),
    text: v("--text-muted"),
    font: `${v("--fs-chart")} ${v("--font")}`,
    cmap,
  };
}

/// The colour map at `db`, as RGB.
export function colourAt(cmap: [number, number, number][], db: number): [number, number, number] {
  if (cmap.length === 0) return [0, 0, 0];
  const t = Math.min(Math.max((db - DB_RANGE[0]) / (DB_RANGE[1] - DB_RANGE[0]), 0), 1) * (cmap.length - 1);
  const i = Math.min(Math.floor(t), cmap.length - 2);
  const f = t - i;
  const [a, b] = [cmap[i], cmap[Math.min(i + 1, cmap.length - 1)]];
  return [0, 1, 2].map((c) => Math.round(a[c] + (b[c] - a[c]) * f)) as [number, number, number];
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

/// Draws the whole burst into `canvas`, sized to its CSS box.
export function draw(canvas: HTMLCanvasElement, data: BurstData, layer: Layer, showLeader: boolean, pal: Palette) {
  const { meta } = data;
  const width = canvas.clientWidth || 800;
  const height = canvas.clientHeight || 360;
  const dpr = window.devicePixelRatio || 1;
  canvas.width = Math.round(width * dpr);
  canvas.height = Math.round(height * dpr);
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, width, height);
  const g = geometry(meta, width, height, showLeader);
  const nc = meta.numCarriers;
  const symbols = symbolCount(meta);

  ctx.fillStyle = pal.plot;
  ctx.fillRect(g.left, g.top, g.right - g.left, g.bottom - g.top);

  if (layer === "spectrogram") drawStft(ctx, g, data, pal);

  // Cell edges are rounded outwards, so 3 px wide cells leave no seams between them.
  const cell = (s: number, k: number, fill: string) => {
    const [x0, x1] = symbolX(g, meta, s);
    const [y0, y1] = carrierY(g, meta, k);
    ctx.fillStyle = fill;
    ctx.fillRect(Math.floor(x0), Math.floor(y0), Math.ceil(x1) - Math.floor(x0), Math.ceil(y1) - Math.floor(y0));
  };
  const first = g.collapsed ? meta.leaderSymbols : 0;
  if (layer === "roles") {
    if (g.collapsed) for (let k = 0; k < nc; k++) cell(0, k, pal.roles.leader);
    for (let s = first; s < symbols; s++) {
      for (let k = 0; k < nc; k++) {
        const role = ROLES[data.roles[s * nc + k]];
        if (role !== "preamble-a-empty") cell(s, k, pal.roles[role]);
      }
    }
  } else {
    if (g.collapsed) for (let k = 0; k < nc; k++) cell(0, k, pal.roles.leader);
    if (layer === "magnitude") for (let s = first; s < symbols; s++) {
      for (let k = 0; k < nc; k++) cell(s, k, css(colourAt(pal.cmap, data.magnitudeDb[s * nc + k])));
    }
  }

  const [bandTop] = carrierY(g, meta, nc - 1);
  const [, bandBottom] = carrierY(g, meta, 0);
  const span = (from: number, to: number): [number, number] => [symbolX(g, meta, from)[0], symbolX(g, meta, to - 1)[1]];

  // Roles never rest on hue alone: the leader is cross-hatched and the header hatched,
  // preamble A shows its empty carriers, and every part is outlined and named.
  if (layer === "roles") {
    for (const r of regions(meta)) {
      const angle = r.name === "leader" ? -45 : r.name === "header" ? 45 : undefined;
      const pattern = angle === undefined ? null : stripes(ctx, pal.hatch, angle);
      if (!pattern) continue;
      const [x0, x1] = span(r.from, r.to);
      ctx.fillStyle = pattern;
      ctx.fillRect(x0, bandTop, x1 - x0, bandBottom - bandTop);
    }
    // Pilot rows stay solid through the header's hatching.
    const h = regions(meta).find((r) => r.name === "header");
    if (h) for (let s = h.from; s < h.to; s++) for (let k = 0; k < nc; k++) {
      if (ROLES[data.roles[s * nc + k]] === "pilot") cell(s, k, pal.roles.pilot);
    }
  }

  ctx.font = pal.font;
  ctx.textBaseline = "alphabetic";
  ctx.textAlign = "center";
  // A name may overhang its part, as long as it clears the name before it.
  let named = -Infinity;
  for (const r of regions(meta)) {
    const [x0, x1] = span(r.from, r.to);
    ctx.strokeStyle = pal.outline;
    ctx.lineWidth = 1.5;
    ctx.setLineDash(r.name === "leader" ? [4, 3] : []);
    ctx.strokeRect(x0, bandTop, x1 - x0, bandBottom - bandTop);
    ctx.setLineDash([]);
    const label = r.name === "leader" && g.collapsed ? "L" : r.label;
    const half = ctx.measureText(label).width / 2;
    const at = Math.max((x0 + x1) / 2, named + 3 + half);
    if (at + half <= g.right) {
      ctx.fillStyle = pal.text;
      ctx.fillText(label, at, g.top - 5);
      named = at + half;
    }
  }

  drawAxes(ctx, g, meta, pal);
}

function drawStft(ctx: CanvasRenderingContext2D, g: Geometry, data: BurstData, pal: Palette) {
  const { stft } = data.meta;
  // Frames centred before the first sample drawn to scale belong to the collapsed leader.
  const f0 = Math.max(0, Math.ceil((g.sample0 - stft.window / 2) / stft.hop));
  const frames = stft.frames - f0;
  if (frames <= 0 || stft.bins === 0) return;
  const img = new ImageData(frames, stft.bins);
  for (let f = 0; f < frames; f++) {
    for (let b = 0; b < stft.bins; b++) {
      const [r, gr, bl] = colourAt(pal.cmap, data.stftDb[(f0 + f) * stft.bins + b]);
      const i = ((stft.bins - 1 - b) * frames + f) * 4;
      img.data[i] = r;
      img.data[i + 1] = gr;
      img.data[i + 2] = bl;
      img.data[i + 3] = 255;
    }
  }
  const tile = document.createElement("canvas");
  tile.width = frames;
  tile.height = stft.bins;
  tile.getContext("2d")?.putImageData(img, 0, 0);
  const centre = (f: number) => f * stft.hop + stft.window / 2;
  const x0 = Math.max(xOf(g, centre(f0) - stft.hop / 2), g.x0);
  const x1 = Math.min(xOf(g, centre(stft.frames - 1) + stft.hop / 2), g.right);
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(tile, x0, g.top, x1 - x0, g.bottom - g.top);
}

function drawAxes(ctx: CanvasRenderingContext2D, g: Geometry, meta: BurstMeta, pal: Palette) {
  ctx.strokeStyle = pal.axis;
  ctx.fillStyle = pal.text;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(g.left, g.top);
  ctx.lineTo(g.left, g.bottom);
  ctx.lineTo(g.right, g.bottom);
  ctx.stroke();

  ctx.textAlign = "right";
  ctx.textBaseline = "middle";
  for (let hz = 0; hz <= g.fHigh; hz += 500) {
    const y = yOf(g, hz);
    ctx.beginPath();
    ctx.moveTo(g.left - 4, y);
    ctx.lineTo(g.left, y);
    ctx.stroke();
    ctx.fillText(`${(hz / 1000).toFixed(1)}k`, g.left - 6, y);
  }

  // Time from the start of the burst; ticks every 100 ms, or 500 ms on a long burst.
  ctx.textAlign = "center";
  ctx.textBaseline = "top";
  const t0 = g.sample0 / meta.fs;
  const t1 = meta.samples / meta.fs;
  const every = t1 - t0 > 2 ? 0.5 : t1 - t0 > 0.6 ? 0.2 : 0.1;
  for (let t = Math.ceil(t0 / every) * every; t <= t1 + 1e-9; t += every) {
    const x = xOf(g, t * meta.fs);
    ctx.beginPath();
    ctx.moveTo(x, g.bottom);
    ctx.lineTo(x, g.bottom + 4);
    ctx.stroke();
    ctx.fillText(`${t.toFixed(1)} s`, x, g.bottom + 6);
  }
  if (g.collapsed) ctx.fillText("leader", g.left + STUB_PX / 2, g.bottom + 6);
}

/// Outlines the cell at (`symbol`, `carrier`) on the overlay `canvas`, clearing what was there.
export function drawHover(
  canvas: HTMLCanvasElement,
  meta: BurstMeta,
  showLeader: boolean,
  pal: Palette,
  at: { symbol: number; carrier: number } | undefined,
) {
  const width = canvas.clientWidth || 800;
  const height = canvas.clientHeight || 360;
  const dpr = window.devicePixelRatio || 1;
  canvas.width = Math.round(width * dpr);
  canvas.height = Math.round(height * dpr);
  const ctx = canvas.getContext("2d");
  if (!ctx || !at) return;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const g = geometry(meta, width, height, showLeader);
  const [x0, x1] = symbolX(g, meta, at.symbol);
  const [y0, y1] = carrierY(g, meta, at.carrier);
  ctx.strokeStyle = pal.outline;
  ctx.lineWidth = 2;
  ctx.strokeRect(x0 - 1, y0 - 1, x1 - x0 + 2, y1 - y0 + 2);
}
