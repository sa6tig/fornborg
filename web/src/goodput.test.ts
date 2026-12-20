import { describe, expect, it } from "vitest";
import { goodput, goodputLines } from "./goodput";
import type { JsEvent } from "./messages";

const tx = (t: number, station: number, burst: string, ncw: number, repeat = false): JsEvent => ({
  kind: "tx",
  t,
  station,
  burst,
  level: 0,
  ncw,
  seconds: 0.5,
  repeat,
  addressee: null,
  text: "",
});
const NAMES = ["A", "B", "D"];
const data = (t: number, station: number, bytes: number): JsEvent => ({
  kind: "data",
  t,
  station,
  bytes,
  text: "",
});

describe("goodput", () => {
  it("counts payload bytes from the first codeword-carrying burst of the sender to the last delivery", () => {
    const events = [
      tx(0, 0, "ConnectReq", 1),
      tx(1, 1, "ConnectAck", 1),
      // An ack-only data burst from the receiver does not start the phase.
      tx(1.5, 1, "Data", 0),
      tx(2, 0, "Data", 4),
      data(3, 1, 100),
      tx(3.5, 0, "Data", 2),
      data(6, 1, 25),
      tx(7, 0, "Disc", 0),
    ];
    expect(goodput(events, 10)).toEqual([{ station: 1, bytes: 125, dataS: 4, runS: 10 }]);
    expect(goodputLines(events, 10, NAMES)).toEqual([
      "goodput to B: 125 bytes, 250 bit/s over the 4.00 s data phase, 100 bit/s over the 10.00 s run",
    ]);
  });

  it("reports each receiving station on its own line", () => {
    const events = [tx(0, 0, "Data", 1), tx(0, 1, "Data", 1), data(1, 1, 1), data(2, 0, 2)];
    expect(goodput(events, 4).map((g) => [g.station, g.bytes, g.dataS])).toEqual([
      [0, 2, 2],
      [1, 1, 1],
    ]);
  });

  it("measures A to B end to end through a digipeater, its repeats adding nothing", () => {
    // D (station 2) repeats each of A's bursts to B. A repeat does not start the data
    // phase, not even one keyed before the sender's own first data burst.
    const events = [
      tx(0, 0, "ConnectReq", 1),
      tx(0.6, 2, "ConnectReq", 1, true),
      tx(1.2, 1, "ConnectAck", 1),
      tx(1.8, 2, "ConnectAck", 1, true),
      tx(1.9, 2, "Data", 3, true),
      tx(2, 0, "Data", 4),
      tx(2.6, 2, "Data", 4, true),
      data(3.2, 1, 100),
      tx(4, 0, "Data", 2),
      tx(4.6, 2, "Data", 2, true),
      data(5.2, 1, 50),
    ];
    expect(goodput(events, 8)).toEqual([{ station: 1, bytes: 150, dataS: 3.2, runS: 8 }]);
    expect(goodputLines(events, 8, NAMES)[0]).toMatch(/^goodput to B: 150 bytes, 375 bit\/s /);
  });

  it("names a third station by its own name", () => {
    expect(goodputLines([tx(0, 0, "Data", 1), data(1, 2, 8)], 2, NAMES)).toEqual([
      "goodput to D: 8 bytes, 64 bit/s over the 1.00 s data phase, 32 bit/s over the 2.00 s run",
    ]);
  });

  it("says so when no payload arrived", () => {
    expect(goodputLines([tx(0, 0, "ConnectReq", 1)], 5, NAMES)).toEqual([
      "goodput: no payload delivered",
    ]);
  });

  it("gives no rate over a span of zero", () => {
    expect(goodputLines([tx(1, 0, "Data", 1), data(1, 1, 2)], 0, NAMES)).toEqual([
      "goodput to B: 2 bytes, no rate over the 0.00 s data phase, no rate over the 0.00 s run",
    ]);
  });
});
