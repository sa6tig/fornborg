import type { MonitorEvent } from "../messages";
import { MISS_WHY, eventLine } from "../monitor-lines";
import { esc, HATCH_DEFS } from "./timeline-draw";

type Burst = Extract<MonitorEvent, { kind: "burst" }>;

/// The busy lane's top and height; session lanes follow it, one per pitch.
const BUSY_TOP = 8;
const BUSY_H = 10;
const LANE_TOP = BUSY_TOP + BUSY_H + 12;
const LANE_PITCH = 30;
const LANE_H = 20;
/// A burst is drawn this wide, ending at its end: the monitor learns only where a burst
/// ends. The busy lane above shows how long the channel was taken.
const BURST_W = 8;
/// Room for the lane names, such as "session 65535".
const LEFT = 96;
const RIGHT = 10;
/// The axis shows at least this much, so the first bursts do not fill the whole width.
const MIN_SPAN_S = 10;

const laneY = (row: number) => LANE_TOP + row * LANE_PITCH;
const axisY = (sessions: number) => laneY(sessions) + 4;
/// The drawing's height with `sessions` session lanes: room for the tick labels.
export const monitorHeight = (sessions: number) => axisY(sessions) + 18;

type Span = [number, number];

/// The session ids of the bursts in `events`, in the order they were first heard.
export function sessionsSeen(events: MonitorEvent[]): number[] {
  const seen = new Set<number>();
  for (const e of events) if (e.kind === "burst") seen.add(e.session);
  return [...seen];
}

/// The spans in which the monitor heard the channel busy, from its busy edges; a span
/// still open ends at `now`.
export function busySpans(events: MonitorEvent[], now: number): Span[] {
  const out: Span[] = [];
  let since: number | undefined;
  for (const e of events) {
    if (e.kind !== "busy") continue;
    if (e.on) since ??= e.t;
    else if (since !== undefined) {
      out.push([since, e.t]);
      since = undefined;
    }
  }
  if (since !== undefined && now > since) out.push([since, now]);
  return out;
}

/// The events of `events` from `from` on, for a live run that draws only its last
/// seconds. A busy span open at `from` keeps the edge that opened it, so it is still drawn.
export function eventsSince(events: MonitorEvent[], from: number): MonitorEvent[] {
  const first = events.findIndex((e) => e.t >= from);
  const kept = first < 0 ? [] : events.slice(first);
  const before = first < 0 ? events : events.slice(0, first);
  for (let i = before.length - 1; i >= 0; i--) {
    const e = before[i];
    if (e?.kind !== "busy") continue;
    if (e.on) kept.unshift(e);
    break;
  }
  return kept;
}

/// The CSS class of a burst's kind, as the net simulator's timeline colours it.
export const burstClass = (b: Burst) => {
  if (b.burst === "Data") return b.ncw > 0 ? "data" : "ack";
  return "control";
};

/// A step between ticks that gives at most about ten of them over `span` seconds.
export function tickStep(span: number): number {
  for (const step of [1, 2, 5, 10, 30, 60, 120, 300, 600, 1800, 3600]) {
    if (span / step <= 10) return step;
  }
  return 3600 * Math.ceil(span / 36000);
}

/// Draws what the monitor heard from `from` to `now` into `svg`, scaled to its width:
/// the busy lane with each miss on it, then one lane per session in `sessions`. Bursts
/// of other sessions are left out.
export function drawMonitor(
  svg: SVGSVGElement,
  events: MonitorEvent[],
  sessions: number[],
  from: number,
  now: number,
) {
  const width = svg.clientWidth || 800;
  const row = new Map(sessions.map((s, i) => [s, i]));
  const span = Math.max(now - from, MIN_SPAN_S);
  const x = (t: number) => LEFT + ((t - from) / span) * (width - LEFT - RIGHT);
  const seen = (t: number) => t >= from && t <= from + span;
  const parts: string[] = [HATCH_DEFS];

  parts.push(
    `<text class="name" x="4" y="${BUSY_TOP + BUSY_H}">busy</text>`,
    `<line class="lane" x1="${LEFT}" x2="${width - RIGHT}" y1="${BUSY_TOP + BUSY_H / 2}" y2="${BUSY_TOP + BUSY_H / 2}"/>`,
  );
  for (const [t0, t1] of busySpans(events, now)) {
    if (t1 < from) continue;
    const a = x(Math.max(t0, from));
    parts.push(
      `<rect class="busy" x="${a}" y="${BUSY_TOP + 3}" width="${Math.max(x(t1) - a, 1)}" height="${BUSY_H - 6}">` +
        `<title>channel busy</title></rect>`,
    );
  }

  sessions.forEach((s, i) => {
    const y = laneY(i);
    parts.push(
      `<text class="name" x="4" y="${y + 15}">session ${s}</text>`,
      `<line class="lane" x1="${LEFT}" x2="${width - RIGHT}" y1="${y + LANE_H / 2}" y2="${y + LANE_H / 2}"/>`,
    );
  });

  for (const e of events) {
    if (!seen(e.t)) continue;
    if (e.kind === "miss") {
      const mx = x(e.t);
      const my = BUSY_TOP + BUSY_H / 2;
      parts.push(
        `<path class="miss" d="M${mx - 3} ${my - 3} l6 6 m0 -6 l-6 6"><title>${esc(eventLine(e) ?? MISS_WHY[e.stage])}</title></path>`,
      );
    }
    if (e.kind !== "burst") continue;
    const r = row.get(e.session);
    if (r === undefined) continue;
    const x1 = x(e.t);
    const box = `x="${Math.max(x1 - BURST_W, LEFT)}" y="${laneY(r)}" width="${BURST_W}" height="${LANE_H}"`;
    const cls = burstClass(e);
    parts.push(`<rect class="${cls}" ${box}><title>${esc(eventLine(e) ?? "")}</title></rect>`);
    // A burst with failed codewords is hatched and outlined as well as coloured.
    if (e.ok < e.ncw) {
      parts.push(
        `<rect class="lost${cls === "ack" ? " on-ack" : ""}" ${box} pointer-events="none"/>`,
      );
    }
  }

  const axis = axisY(sessions.length);
  parts.push(`<line class="axis" x1="${LEFT}" x2="${width - RIGHT}" y1="${axis}" y2="${axis}"/>`);
  const every = tickStep(span);
  for (let s = Math.ceil(from / every) * every; s <= from + span; s += every) {
    parts.push(
      `<line class="axis" x1="${x(s)}" x2="${x(s)}" y1="${axis}" y2="${axis + 4}"/>`,
      `<text class="tick" x="${x(s)}" y="${axis + 15}" text-anchor="middle">${s} s</text>`,
    );
  }

  svg.setAttribute("viewBox", `0 0 ${width} ${monitorHeight(sessions.length)}`);
  svg.innerHTML = parts.join("");
}
