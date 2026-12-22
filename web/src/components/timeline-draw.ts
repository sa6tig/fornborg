import { type JsEvent, type MissStage, STEP_S, type Stations } from "../messages";

type Tx = Extract<JsEvent, { kind: "tx" }>;
type Rx = Extract<JsEvent, { kind: "rx" }>;
type Miss = Extract<JsEvent, { kind: "miss" }>;
type Wait = Extract<JsEvent, { kind: "wait" }>;

/// A burst counts as not decoded if no Rx comes within this long after it ends.
const DECODE_WINDOW_S = 0.5;
/// Rx `t` is the start of the step the decode finished in, so it can be one step
/// early. The Rx can fall exactly one step before the end, and the float sum
/// `t + seconds - STEP_S` can round to just above it.
const ROUNDING_S = 1e-6;
/// The axis shows at least this much, so the first bursts do not fill the whole width.
const MIN_SPAN_S = 4;
/// Past the minimum the axis keeps this much room right of `now`, so it rescales
/// continuously and a quiet stretch still shows the axis moving instead of a frozen one.
const HEADROOM_S = 1;

/// The top of the first lane, and the distance from one lane's top to the next.
const LANE_TOP = 16;
const LANE_PITCH = 66;
const LANE_H = 26;
/// The busy strip sits this far above its lane.
const BUSY_GAP = 2;
const BUSY_H = 4;
const LEFT = 24;
const RIGHT = 10;
/// The top of the lane in row `row`, counting from 0 at the top.
const laneY = (row: number) => LANE_TOP + row * LANE_PITCH;
/// Below the last lane: room for its decode marks and notes.
const axisY = (lanes: number) => laneY(lanes - 1) + LANE_H + 26;
/// The drawing's height for `lanes` lanes: room for the tick labels under the axis.
export const height = (lanes: number) => axisY(lanes) + 18;

/// The CSS class of a burst's kind; `style.css` colours it.
const kind = (tx: Tx) => {
  if (tx.burst === "Data") return tx.ncw > 0 ? "data" : "ack";
  return "control";
};

const label = (tx: Tx) => {
  if (tx.burst !== "Data") return tx.burst;
  return tx.ncw > 0 ? `Data L${tx.level} ×${tx.ncw}` : "Ack";
};

/// Whether the Rx `r` may be the decode of `tx`, by its burst kind and its time.
const matches = (tx: Tx, r: Rx) => {
  const end = tx.t + tx.seconds;
  return r.burst === tx.burst && r.t >= end - STEP_S - ROUNDING_S && r.t <= end + DECODE_WINDOW_S;
};

/// The Rxs that may be the decode of each burst in `txs`. Each Rx goes to one burst
/// only: of the bursts whose sender its station hears and that it `matches`, the one
/// that ends closest to it, the earlier on a tie. When two senders that a station
/// hears send the same kind of burst at once, the station decodes at most one of
/// them, so its one Rx must not mark both as decoded.
export function assign(txs: Tx[], rxs: Rx[], stations: Stations): Map<Tx, Rx[]> {
  const out = new Map<Tx, Rx[]>(txs.map((tx) => [tx, []]));
  for (const r of rxs) {
    let best: Tx | undefined;
    for (const tx of txs) {
      if (!stations.hears[r.station]?.[tx.station] || !matches(tx, r)) continue;
      const off = (t: Tx) => Math.abs(t.t + t.seconds - r.t);
      if (best === undefined || off(tx) < off(best)) best = tx;
    }
    if (best) out.get(best)?.push(r);
  }
  return out;
}

/// How `tx` fared, as far as is known at `now`. `rxs`: the Rxs that `assign` gave
/// `tx`. In the result, `rxs` is the first matching Rx of each station that hears the
/// sender and has one, in station order.
///
/// A burst is judged only at its addressee, the station it is for. `lost`: the
/// addressee decoded not every codeword, once it has reported or the window has passed:
/// "missed" if it reported nothing, "failed" if it decoded the header but not all
/// codewords. `missedAt`: the addressee, if it missed the burst. Other stations that
/// hear the sender are bystanders: their decodes show, their misses do not, and
/// neither changes the verdict. `judged` is false when the burst has no addressee
/// that hears its sender; then it is never lost and nobody missed it.
export type Outcome = {
  rxs: Rx[];
  missedAt: number[];
  judged: boolean;
  lost?: "missed" | "failed";
};

export function outcome(tx: Tx, rxs: Rx[], stations: Stations, now: number): Outcome {
  const hearers = stations.hears.flatMap((row, to) => (row[tx.station] ? [to] : []));
  const found = hearers.flatMap((to) => rxs.find((r) => r.station === to && matches(tx, r)) ?? []);
  const to = tx.addressee;
  if (to === null || !hearers.includes(to)) return { rxs: found, missedAt: [], judged: false };
  const r = found.find((r) => r.station === to);
  if (r)
    return r.ok === r.ncw
      ? { rxs: found, missedAt: [], judged: true }
      : { rxs: found, missedAt: [], judged: true, lost: "failed" };
  if (now <= tx.t + tx.seconds + DECODE_WINDOW_S) return { rxs: found, missedAt: [], judged: true };
  return { rxs: found, missedAt: [to], judged: true, lost: "missed" };
}

type Span = [number, number];

/// The time spans in which `station`'s busy detector reported the channel busy, from
/// its `BUSY ON` / `BUSY OFF` host lines; a span still open ends at `now`. The parts
/// under the station's own bursts are cut out: while it transmits, its receiver does
/// not run and the reported state is only the last one before keying up.
export function busySpans(events: JsEvent[], station: number, now: number): Span[] {
  const busy: Span[] = [];
  const own: Span[] = [];
  let since: number | undefined;
  for (const e of events) {
    if (e.station !== station) continue;
    if (e.kind === "tx") own.push([e.t, e.t + e.seconds]);
    if (e.kind !== "host") continue;
    if (e.text.endsWith(" BUSY ON")) since ??= e.t;
    else if (e.text.endsWith(" BUSY OFF") && since !== undefined) {
      busy.push([since, e.t]);
      since = undefined;
    }
  }
  if (since !== undefined && now > since) busy.push([since, now]);

  // Both lists are in time order and neither overlaps itself, so one sweep cuts them.
  const out: Span[] = [];
  let j = 0;
  for (let [a, b] of busy) {
    while (j < own.length && own[j][1] <= a) j++;
    for (let k = j; k < own.length && own[k][0] < b; k++) {
      if (own[k][0] > a) out.push([a, own[k][0]]);
      a = Math.max(a, own[k][1]);
    }
    if (b > a) out.push([a, b]);
  }
  return out;
}

/// The stage of the first miss at `station` that the detector placed inside `tx`, if any.
/// `tx.t` is the start of a step and `start_s` an estimate, so the window has a step of
/// slack on each side. Bursts that collide can share one miss; it is a fair reason for each.
export function missStage(tx: Tx, misses: Miss[], station: number): MissStage | undefined {
  const [t0, t1] = [tx.t - STEP_S, tx.t + tx.seconds + STEP_S];
  return misses.find((m) => m.station === station && m.start_s >= t0 && m.start_s < t1)?.stage;
}

/// Why the addressee missed `tx`, in words.
const WHY: Record<MissStage | "none", string> = {
  header: "header failed",
  demodulate: "not demodulated",
  none: "not detected",
};

/// A wait drawn from `t0` to `t1`.
export type WaitSpan = { t0: number; t1: number; wait: Wait };

/// The waits of `station`, each cut at the first of: its planned length, the station's
/// next burst or wait, and `now`. A wait for the peer also ends at the station's next
/// decode, since the peer's burst has come in; a busy wait, which has no planned length,
/// ends when the station hears the channel clear (its next `BUSY OFF`), as the burst it
/// held back may never go out. Events come in time order.
export function waitSpans(events: JsEvent[], station: number, now: number): WaitSpan[] {
  const out: WaitSpan[] = [];
  let open: Wait | undefined;
  const close = (t: number) => {
    if (!open) return;
    const t1 = Math.min(t, open.t + (open.seconds ?? Infinity), now);
    if (t1 > open.t) out.push({ t0: open.t, t1, wait: open });
    open = undefined;
  };
  for (const e of events) {
    if (e.station !== station) continue;
    const busy = open?.seconds === null;
    if (e.kind === "tx" || e.kind === "wait") close(e.t);
    else if (e.kind === "rx" && !busy) close(e.t);
    else if (e.kind === "host" && busy && e.text.endsWith(" BUSY OFF")) close(e.t);
    if (e.kind === "wait") open = e;
  }
  close(Infinity);
  return out;
}

/// The hatch patterns that `.timeline .lost` fills with, for any drawing in a `.timeline` svg.
export const HATCH_DEFS =
  `<defs><pattern id="tl-hatch" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect class="hatch-stripe" width="2" height="6"/></pattern>` +
  `<pattern id="tl-hatch-ack" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect class="hatch-stripe on-ack" width="2" height="6"/></pattern></defs>`;

export const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");

/// Draws the whole session so far into `svg`, scaled to fit its width, one lane per
/// station in `stations.order`. Events of a station that `stations` lacks are left out.
export function draw(svg: SVGSVGElement, events: JsEvent[], now: number, stations: Stations) {
  const width = svg.clientWidth || 800;
  const row = new Map(stations.order.map((station, i) => [station, i]));
  const y = (station: number) => laneY(row.get(station) ?? 0);
  const span = Math.max(now + HEADROOM_S, MIN_SPAN_S);
  const x = (t: number) => LEFT + (t / span) * (width - LEFT - RIGHT);
  const known = (e: JsEvent) => row.has(e.station);
  const txs = events.filter((e): e is Tx => e.kind === "tx" && known(e));
  const rxs = assign(
    txs,
    events.filter((e): e is Rx => e.kind === "rx" && known(e)),
    stations,
  );
  const misses = events.filter((e): e is Miss => e.kind === "miss" && known(e));
  const parts: string[] = [HATCH_DEFS];

  for (const i of stations.order) {
    const name = esc(stations.names[i]);
    parts.push(
      `<text class="name" x="4" y="${y(i) + 18}">${name}</text>`,
      `<line class="lane" x1="${LEFT}" x2="${width - RIGHT}" y1="${y(i) + LANE_H / 2}" y2="${y(i) + LANE_H / 2}"/>`,
    );
    const busyY = y(i) - BUSY_GAP - BUSY_H;
    for (const [t0, t1] of busySpans(events, i, now)) {
      parts.push(
        `<rect class="busy" x="${x(t0)}" y="${busyY}" width="${Math.max(x(t1) - x(t0), 1)}" height="${BUSY_H}">` +
          `<title>${name} hears the channel busy</title></rect>`,
      );
    }
    const mid = y(i) + LANE_H / 2;
    for (const { t0, t1, wait } of waitSpans(events, i, now)) {
      const cls = `wait${wait.seconds === null ? " until-clear" : ""}`;
      parts.push(
        `<g class="${cls}"><title>${esc(wait.text)}</title>` +
          `<line x1="${x(t0)}" x2="${Math.max(x(t1), x(t0) + 1)}" y1="${mid}" y2="${mid}"/>` +
          `<line x1="${x(t0)}" x2="${x(t0)}" y1="${mid - 4}" y2="${mid + 4}"/></g>`,
      );
    }
  }

  for (const tx of txs) {
    const end = tx.t + tx.seconds;
    // Two ways to lose a burst: no Rx at its addressee means it missed the burst or its
    // header failed; an Rx with ok < ncw means the header decoded and codewords failed.
    const { rxs: decodes, missedAt, judged, lost } = outcome(tx, rxs.get(tx) ?? [], stations, now);
    const missed = lost === "missed";
    const [x0, x1] = [x(tx.t), x(Math.min(end, now))];
    const ty = y(tx.station);
    const to = tx.addressee === null ? "unknown" : esc(stations.names[tx.addressee] ?? "unknown");
    // A detector miss inside the burst at its addressee says why it was missed.
    const why = WHY[(tx.addressee !== null && missStage(tx, misses, tx.addressee)) || "none"];
    const title =
      esc(tx.text) +
      `\nfor: ${to}${judged ? "" : ", not judged"}` +
      (missed ? `\nmissed: ${why}` : "");
    const box = `x="${x0}" y="${ty}" width="${Math.max(x1 - x0, 1)}" height="${LANE_H}"`;
    const cls = `${kind(tx)}${tx.repeat ? " repeat" : ""}${judged ? "" : " unjudged"}`;
    parts.push(`<rect class="${cls}" ${box}><title>${title}</title></rect>`);
    // A lost burst is hatched as well as outlined, so it does not rely on colour.
    if (lost) {
      const cls = `lost${missed ? " missed" : ""}${kind(tx) === "ack" ? " on-ack" : ""}`;
      parts.push(`<rect class="${cls}" ${box} pointer-events="none"/>`);
    }
    const text = label(tx);
    if (x1 - x0 > text.length * 7 + 6) {
      const on = kind(tx) === "ack" ? " on-ack" : "";
      parts.push(`<text class="label${on}" x="${x0 + 4}" y="${ty + 17}">${esc(text)}</text>`);
    }
    for (const rx of decodes) {
      const rxX = x(rx.t);
      const ry = y(rx.station);
      // A bystander's decode is drawn faded: it does not decide whether the burst arrived.
      const cls =
        (rx.ok < rx.ncw ? " failed" : "") +
        (judged && rx.station !== tx.addressee ? " overheard" : "");
      // Math.round, not toFixed: toFixed(0) prints -0.3 as "-0".
      const note = `${rx.ok}/${rx.ncw} ${Math.round(rx.snr_db)} dB`;
      // Near the right edge the note goes left of the mark, so it is not cut off.
      const right = rxX + 60 > width;
      const at = right ? `x="${rxX - 6}" text-anchor="end"` : `x="${rxX + 6}"`;
      const by = cls.includes("overheard") ? "\noverheard: the burst is not for this station" : "";
      parts.push(
        `<path class="mark${cls}" d="M${rxX} ${ry + LANE_H + 2} l-4 7 h8 z"><title>${esc(rx.text)}${by}</title></path>`,
        `<text class="note${cls}" ${at} y="${ry + LANE_H + 10}">${note}</text>`,
      );
    }
    for (const at of missedAt) {
      const mx = x(end);
      const my = y(at);
      parts.push(
        `<path class="mark missed" d="M${mx} ${my + LANE_H + 2} l-4 7 h8 z"><title>missed: ${why}</title></path>`,
        `<text class="note failed" x="${mx + 6}" y="${my + LANE_H + 10}">${why === WHY.none ? "missed" : why}</text>`,
      );
    }
  }

  // A detection given up: a cross where the detector placed it, low in its station's lane,
  // which is free then: a station does not receive while it transmits. Below the lane it
  // would collide with the decode notes.
  for (const m of misses) {
    const mx = x(m.start_s);
    const my = y(m.station) + LANE_H - 6;
    parts.push(
      `<path class="miss" d="M${mx - 3} ${my - 3} l6 6 m0 -6 l-6 6"><title>${esc(m.text)}</title></path>`,
    );
  }

  const axis = axisY(stations.order.length);
  parts.push(`<line class="axis" x1="${LEFT}" x2="${width - RIGHT}" y1="${axis}" y2="${axis}"/>`);
  const every = span > 30 ? 5 : 1;
  for (let s = 0; s <= span; s += every) {
    parts.push(
      `<line class="axis" x1="${x(s)}" x2="${x(s)}" y1="${axis}" y2="${axis + 4}"/>`,
      `<text class="tick" x="${x(s)}" y="${axis + 15}" text-anchor="middle">${s} s</text>`,
    );
  }

  svg.setAttribute("viewBox", `0 0 ${width} ${height(stations.order.length)}`);
  svg.innerHTML = parts.join("");
}
