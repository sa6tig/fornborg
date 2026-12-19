import { type JsEvent, STATION_NAMES } from "../messages";

type Tx = Extract<JsEvent, { kind: "tx" }>;
type Rx = Extract<JsEvent, { kind: "rx" }>;

/// A burst counts as not decoded if no Rx comes within this long after it ends.
const DECODE_WINDOW_S = 0.5;
/// Rx `t` is the start of the step the decode finished in, so it can be one step early.
const STEP_S = 0.01;
/// The axis shows at least this much, and grows once the session is longer.
const MIN_SPAN_S = 5;

const LANE_Y = [16, 82];
const LANE_H = 26;
/// The busy strip sits this far above its lane.
const BUSY_GAP = 2;
const BUSY_H = 4;
const LEFT = 24;
const RIGHT = 10;
const AXIS_Y = 134;
export const HEIGHT = 152;

/// The CSS class of a burst's bar; `style.css` colours it.
const kind = (tx: Tx) => {
  if (tx.burst === "Data") return tx.ncw > 0 ? "data" : "ack";
  return "control";
};

const label = (tx: Tx) => {
  if (tx.burst !== "Data") return tx.burst;
  return tx.ncw > 0 ? `Data L${tx.level} ×${tx.ncw}` : "Ack";
};

/// The Rx of `tx` at the other station, if there is one.
const decodeOf = (tx: Tx, rxs: Rx[]) => {
  const end = tx.t + tx.seconds;
  return rxs.find(
    (r) => r.station !== tx.station && r.burst === tx.burst && r.t >= end - STEP_S && r.t <= end + DECODE_WINDOW_S,
  );
};

/// Matches the end of a host log line that reports the busy detector's state.
const BUSY_LINE = / BUSY (ON|OFF)$/;

/// The time spans in which `station`'s busy detector reported the channel busy, from
/// its `BUSY ON` / `BUSY OFF` host lines; a span still open ends at `now`. The parts
/// under the station's own bursts are cut out: while it transmits, its receiver does
/// not run and the reported state is only the last one before keying up.
export function busySpans(events: JsEvent[], station: number, now: number): [number, number][] {
  const raw: [number, number][] = [];
  let since: number | undefined;
  for (const e of events) {
    if (e.kind !== "host" || e.station !== station) continue;
    const m = BUSY_LINE.exec(e.text);
    if (!m) continue;
    if (m[1] === "ON") since ??= e.t;
    else if (since !== undefined) {
      raw.push([since, e.t]);
      since = undefined;
    }
  }
  if (since !== undefined && now > since) raw.push([since, now]);
  let spans = raw;
  for (const e of events) {
    if (e.kind !== "tx" || e.station !== station) continue;
    const [t0, t1] = [e.t, e.t + e.seconds];
    spans = spans.flatMap(([a, b]): [number, number][] => {
      if (t1 <= a || t0 >= b) return [[a, b]];
      const cut: [number, number][] = [];
      if (t0 > a) cut.push([a, t0]);
      if (t1 < b) cut.push([t1, b]);
      return cut;
    });
  }
  return spans;
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");

/// Draws the whole session so far into `svg`, scaled to fit its width.
export function draw(svg: SVGSVGElement, events: JsEvent[], now: number) {
  const width = svg.clientWidth || 800;
  const span = Math.max(now, MIN_SPAN_S);
  const x = (t: number) => LEFT + (t / span) * (width - LEFT - RIGHT);
  const txs = events.filter((e): e is Tx => e.kind === "tx");
  const rxs = events.filter((e): e is Rx => e.kind === "rx");
  const parts: string[] = [
    `<defs><pattern id="tl-hatch" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect class="hatch-stripe" width="2" height="6"/></pattern>` +
      `<pattern id="tl-hatch-ack" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect class="hatch-stripe on-ack" width="2" height="6"/></pattern></defs>`,
  ];

  for (const i of [0, 1]) {
    parts.push(
      `<text class="name" x="4" y="${LANE_Y[i] + 18}">${STATION_NAMES[i]}</text>`,
      `<line class="lane" x1="${LEFT}" x2="${width - RIGHT}" y1="${LANE_Y[i] + LANE_H / 2}" y2="${LANE_Y[i] + LANE_H / 2}"/>`,
    );
    for (const [t0, t1] of busySpans(events, i, now)) {
      const box = `x="${x(t0)}" y="${LANE_Y[i] - BUSY_GAP - BUSY_H}" width="${Math.max(x(t1) - x(t0), 1)}" height="${BUSY_H}"`;
      parts.push(`<rect class="busy" ${box}><title>${STATION_NAMES[i]} hears the channel busy</title></rect>`);
    }
  }

  for (const tx of txs) {
    const end = tx.t + tx.seconds;
    const rx = decodeOf(tx, rxs);
    // Two ways to lose a burst: no Rx at all means the receiver missed it or its
    // header failed; an Rx with ok < ncw means the header decoded and codewords failed.
    const missed = !rx && now > end + DECODE_WINDOW_S;
    const cwFailed = rx !== undefined && rx.ok < rx.ncw;
    const [x0, x1] = [x(tx.t), x(Math.min(end, now))];
    const y = LANE_Y[tx.station];
    const title = esc(tx.text) + (missed ? "\nmissed: not detected or header failed" : "");
    const box = `x="${x0}" y="${y}" width="${Math.max(x1 - x0, 1)}" height="${LANE_H}"`;
    parts.push(`<rect class="${kind(tx)}" ${box}><title>${title}</title></rect>`);
    // A lost burst is hatched as well as outlined, so it does not rely on colour.
    if (missed || cwFailed) {
      const cls = `lost${missed ? " missed" : ""}${kind(tx) === "ack" ? " on-ack" : ""}`;
      parts.push(`<rect class="${cls}" ${box} pointer-events="none"/>`);
    }
    const text = label(tx);
    if (x1 - x0 > text.length * 7 + 6) {
      const on = kind(tx) === "ack" ? " on-ack" : "";
      parts.push(`<text class="label${on}" x="${x0 + 4}" y="${y + 17}">${esc(text)}</text>`);
    }
    if (rx) {
      const rxX = x(rx.t);
      const ry = LANE_Y[rx.station];
      const failed = rx.ok < rx.ncw ? " failed" : "";
      // Math.round, not toFixed: toFixed(0) prints -0.3 as "-0".
      const note = `${rx.ok}/${rx.ncw} ${Math.round(rx.snr_db)} dB`;
      // Near the right edge the note goes left of the mark, so it is not cut off.
      const right = rxX + 60 > width;
      const at = right ? `x="${rxX - 6}" text-anchor="end"` : `x="${rxX + 6}"`;
      parts.push(
        `<path class="mark${failed}" d="M${rxX} ${ry + LANE_H + 2} l-4 7 h8 z"><title>${esc(rx.text)}</title></path>`,
        `<text class="note${failed}" ${at} y="${ry + LANE_H + 10}">${note}</text>`,
      );
    }
    if (missed) {
      const mx = x(end);
      const my = LANE_Y[1 - tx.station];
      parts.push(
        `<path class="mark missed" d="M${mx} ${my + LANE_H + 2} l-4 7 h8 z"><title>missed: not detected or header failed</title></path>`,
        `<text class="note failed" x="${mx + 6}" y="${my + LANE_H + 10}">missed</text>`,
      );
    }
  }

  parts.push(`<line class="axis" x1="${LEFT}" x2="${width - RIGHT}" y1="${AXIS_Y}" y2="${AXIS_Y}"/>`);
  const every = span > 30 ? 5 : 1;
  for (let s = 0; s <= span; s += every) {
    parts.push(
      `<line class="axis" x1="${x(s)}" x2="${x(s)}" y1="${AXIS_Y}" y2="${AXIS_Y + 4}"/>`,
      `<text class="tick" x="${x(s)}" y="${AXIS_Y + 15}" text-anchor="middle">${s} s</text>`,
    );
  }

  svg.setAttribute("viewBox", `0 0 ${width} ${HEIGHT}`);
  svg.innerHTML = parts.join("");
}
