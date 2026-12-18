import type { JsEvent } from "../messages";

type Tx = Extract<JsEvent, { kind: "tx" }>;
type Rx = Extract<JsEvent, { kind: "rx" }>;

/// A burst counts as not decoded if no Rx comes within this long after it ends.
const DECODE_WINDOW_S = 0.5;
/// Rx `t` is the start of the step the decode finished in, so it can be one step early.
const STEP_S = 0.01;
/// The axis shows at least this much, and grows once the session is longer.
const MIN_SPAN_S = 5;

const NAMES = ["A", "B"];
const LANE_Y = [16, 70];
const LANE_H = 26;
const LEFT = 24;
const RIGHT = 10;
const AXIS_Y = 122;
const HEIGHT = 140;
const BAD = "#d62728";

const colour = (tx: Tx) => {
  if (tx.burst === "ConnectReq" || tx.burst === "ConnectAck") return "#4c78a8";
  if (tx.burst === "Data") return tx.ncw > 0 ? "#59a14f" : "#bab0ac";
  return "#b07aa1";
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

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");

/// Draws the whole session so far into `svg`, scaled to fit its width.
export function draw(svg: SVGSVGElement, events: JsEvent[], now: number) {
  const width = svg.clientWidth || 800;
  const span = Math.max(now, MIN_SPAN_S);
  const x = (t: number) => LEFT + (t / span) * (width - LEFT - RIGHT);
  const txs = events.filter((e): e is Tx => e.kind === "tx");
  const rxs = events.filter((e): e is Rx => e.kind === "rx");
  const parts: string[] = [];

  for (const i of [0, 1]) {
    parts.push(
      `<text x="4" y="${LANE_Y[i] + 18}" font-weight="bold">${NAMES[i]}</text>`,
      `<line x1="${LEFT}" x2="${width - RIGHT}" y1="${LANE_Y[i] + LANE_H / 2}" y2="${LANE_Y[i] + LANE_H / 2}" stroke="#ddd"/>`,
    );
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
    const stroke = missed
      ? `stroke="${BAD}" stroke-width="2" stroke-dasharray="4 3"`
      : cwFailed
        ? `stroke="${BAD}" stroke-width="2"`
        : "";
    parts.push(
      `<rect x="${x0}" y="${y}" width="${Math.max(x1 - x0, 1)}" height="${LANE_H}" fill="${colour(tx)}" ${stroke}><title>${title}</title></rect>`,
    );
    const text = label(tx);
    if (x1 - x0 > text.length * 7 + 6) {
      parts.push(`<text x="${x0 + 4}" y="${y + 17}" fill="white" pointer-events="none">${esc(text)}</text>`);
    }
    if (rx) {
      const rxX = x(rx.t);
      const ry = LANE_Y[rx.station];
      const fill = rx.ok < rx.ncw ? BAD : "#333";
      // Math.round, not toFixed: toFixed(0) prints -0.3 as "-0".
      const note = `${rx.ok}/${rx.ncw} ${Math.round(rx.snr_db)} dB`;
      // Near the right edge the note goes left of the mark, so it is not cut off.
      const right = rxX + 60 > width;
      const at = right ? `x="${rxX - 6}" text-anchor="end"` : `x="${rxX + 6}"`;
      parts.push(
        `<path d="M${rxX} ${ry + LANE_H + 2} l-4 7 h8 z" fill="${fill}"><title>${esc(rx.text)}</title></path>`,
        `<text ${at} y="${ry + LANE_H + 10}" font-size="10" fill="${fill}">${note}</text>`,
      );
    }
    if (missed) {
      const mx = x(end);
      const my = LANE_Y[1 - tx.station];
      parts.push(
        `<path d="M${mx} ${my + LANE_H + 2} l-4 7 h8 z" fill="white" stroke="${BAD}"><title>missed: not detected or header failed</title></path>`,
        `<text x="${mx + 6}" y="${my + LANE_H + 10}" font-size="10" fill="${BAD}">missed</text>`,
      );
    }
  }

  parts.push(`<line x1="${LEFT}" x2="${width - RIGHT}" y1="${AXIS_Y}" y2="${AXIS_Y}" stroke="#999"/>`);
  const every = span > 30 ? 5 : 1;
  for (let s = 0; s <= span; s += every) {
    parts.push(
      `<line x1="${x(s)}" x2="${x(s)}" y1="${AXIS_Y}" y2="${AXIS_Y + 4}" stroke="#999"/>`,
      `<text x="${x(s)}" y="${AXIS_Y + 15}" font-size="10" text-anchor="middle">${s} s</text>`,
    );
  }

  svg.setAttribute("viewBox", `0 0 ${width} ${HEIGHT}`);
  svg.innerHTML = parts.join("");
}
