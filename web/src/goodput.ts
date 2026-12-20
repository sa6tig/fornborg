import type { JsEvent } from "./messages";

type Data = Extract<JsEvent, { kind: "data" }>;

/// Payload that reached one station's host in a run. `dataS` is the data phase:
/// from the first burst carrying codewords that another station keyed up, to the
/// last payload reaching this host. It leaves out the connect and disconnect
/// handshakes; `runS` is the whole run, with them. A run holds one connection:
/// were a scenario to connect twice, the data phase would span the gap between them.
/// Only payload a host got counts, so a digipeater's repeats add nothing, and a
/// repeat does not start the data phase: the phase runs from the sender's first burst.
export type Goodput = { station: number; bytes: number; dataS: number; runS: number };

/// One `Goodput` per station whose host got payload, in station order.
/// `runS`: simulated length of the whole run, seconds.
export function goodput(events: JsEvent[], runS: number): Goodput[] {
  const out: Goodput[] = [];
  const stations = [...new Set(events.flatMap((e) => (e.kind === "data" ? [e.station] : [])))];
  for (const station of stations.sort((a, b) => a - b)) {
    const data = events.filter((e): e is Data => e.kind === "data" && e.station === station);
    const bytes = data.reduce((sum, e) => sum + e.bytes, 0);
    const first = events.find(
      (e) =>
        e.kind === "tx" && e.station !== station && !e.repeat && e.burst === "Data" && e.ncw > 0,
    );
    const dataS = data[data.length - 1].t - (first?.t ?? 0);
    out.push({ station, bytes, dataS, runS });
  }
  return out;
}

const rate = (bytes: number, s: number) =>
  s > 0 ? `${((8 * bytes) / s).toFixed(0)} bit/s` : "no rate";

/// The log lines that sum up a run's goodput. `names`: station names by index.
export function goodputLines(events: JsEvent[], runS: number, names: string[]): string[] {
  const all = goodput(events, runS);
  if (all.length === 0) return ["goodput: no payload delivered"];
  return all.map(
    (g) =>
      `goodput to ${names[g.station]}: ${g.bytes} bytes, ` +
      `${rate(g.bytes, g.dataS)} over the ${g.dataS.toFixed(2)} s data phase, ` +
      `${rate(g.bytes, g.runS)} over the ${g.runS.toFixed(2)} s run`,
  );
}
