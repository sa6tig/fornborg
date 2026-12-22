import type { MissStage, MonitorCalls, MonitorEvent } from "./messages";

type Burst = Extract<MonitorEvent, { kind: "burst" }>;
type Miss = Extract<MonitorEvent, { kind: "miss" }>;

/// Why a detection did not become a burst, in words.
export const MISS_WHY: Record<MissStage, string> = {
  header: "header failed",
  demodulate: "not demodulated",
};

/// `SRC>DST`, with ` via D1,D2` when the session runs through digipeaters.
export const callsText = (c: MonitorCalls) =>
  `${c.src}>${c.dst}${c.digis.length > 0 ? ` via ${c.digis.join(",")}` : ""}`;

/// Seconds, right-aligned to a fixed width so the log's columns line up.
const time = (t: number) => `${t.toFixed(2).padStart(8)} s`;

const burstLine = (e: Burst) => {
  const parts = [
    time(e.t),
    e.burst.padEnd(10),
    `session ${e.session}`,
    e.level_name ?? `level ${e.level}`,
    `${e.ok}/${e.ncw} cw`,
    `SNR ${e.snr_db.toFixed(1)} dB`,
  ];
  if (e.calls) parts.push(callsText(e.calls));
  if (e.preview.bytes > 0) {
    const more = e.preview.bytes > e.preview.hex.split(" ").length ? " ..." : "";
    parts.push(`${e.preview.bytes} B: ${e.preview.hex}${more} |${e.preview.text}|`);
  }
  return parts.join("  ");
};

const missLine = (e: Miss) =>
  `${time(e.t)}  miss: ${MISS_WHY[e.stage]}` +
  (e.snr_db === null ? "" : `, SNR ${e.snr_db.toFixed(1)} dB`) +
  `, ${e.rms_dbfs.toFixed(1)} dBFS`;

/// The log line of a monitor event; undefined for a busy edge, which the log leaves out
/// (the busy light and the timeline show it).
export function eventLine(e: MonitorEvent): string | undefined {
  switch (e.kind) {
    case "burst":
      return burstLine(e);
    case "miss":
      return missLine(e);
    case "busy":
      return undefined;
  }
}
