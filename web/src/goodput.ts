import { type JsEvent, STATION_NAMES } from "./messages";

type Data = Extract<JsEvent, { kind: "data" }>;

/// Payload that reached one station's host in a run. `dataS` is the data phase:
/// from the first burst carrying codewords that the other station keyed up, to the
/// last payload reaching this host. It leaves out the connect and disconnect
/// handshakes; `runS` is the whole run, with them. A run holds one connection:
/// were a scenario to connect twice, the data phase would span the gap between them.
export type Goodput = { station: number; bytes: number; dataS: number; runS: number };

/// One `Goodput` per station whose host got payload, in station order.
/// `runS`: simulated length of the whole run, seconds.
export function goodput(events: JsEvent[], runS: number): Goodput[] {
  const out: Goodput[] = [];
  for (const station of [0, 1]) {
    const data = events.filter((e): e is Data => e.kind === "data" && e.station === station);
    if (data.length === 0) continue;
    const bytes = data.reduce((sum, e) => sum + e.bytes, 0);
    const first = events.find(
      (e) => e.kind === "tx" && e.station !== station && e.burst === "Data" && e.ncw > 0,
    );
    const dataS = data[data.length - 1].t - (first?.t ?? 0);
    out.push({ station, bytes, dataS, runS });
  }
  return out;
}

const rate = (bytes: number, s: number) =>
  s > 0 ? `${((8 * bytes) / s).toFixed(0)} bit/s` : "no rate";

/// The log lines that sum up a run's goodput.
export function goodputLines(events: JsEvent[], runS: number): string[] {
  const all = goodput(events, runS);
  if (all.length === 0) return ["goodput: no payload delivered"];
  return all.map(
    (g) =>
      `goodput to ${STATION_NAMES[g.station]}: ${g.bytes} bytes, ` +
      `${rate(g.bytes, g.dataS)} over the ${g.dataS.toFixed(2)} s data phase, ` +
      `${rate(g.bytes, g.runS)} over the ${g.runS.toFixed(2)} s run`,
  );
}
