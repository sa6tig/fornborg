import { describe, expect, it } from "vitest";
import type { JsEvent } from "../messages";
import { busySpans, decodeOf } from "./timeline-draw";

const busy = (t: number, station: number, on: boolean): JsEvent => ({
  kind: "host",
  t,
  station,
  text: `${t.toFixed(2).padStart(8)} s ${station === 0 ? "A" : "B"} host  BUSY ${on ? "ON" : "OFF"}`,
});

const tx = (t: number, station: number, seconds: number): Extract<JsEvent, { kind: "tx" }> => ({
  kind: "tx",
  t,
  station,
  burst: "Data",
  level: 1,
  ncw: 2,
  seconds,
  text: "",
});

describe("busySpans", () => {
  it("pairs each BUSY ON with the next BUSY OFF of the same station", () => {
    const events = [busy(1, 1, true), busy(2, 0, true), busy(3, 1, false), busy(4, 0, false)];
    expect(busySpans(events, 1, 10)).toEqual([[1, 3]]);
    expect(busySpans(events, 0, 10)).toEqual([[2, 4]]);
  });

  it("runs a span that is still busy up to now", () => {
    expect(busySpans([busy(1, 0, true)], 0, 5)).toEqual([[1, 5]]);
  });

  it("ignores other host lines and a BUSY OFF without a BUSY ON", () => {
    const other: JsEvent = {
      kind: "host",
      t: 1,
      station: 0,
      text: "    1.00 s A host  CONNECTED B",
    };
    expect(busySpans([other, busy(2, 0, false)], 0, 5)).toEqual([]);
  });

  it("cuts out the station's own bursts but not the other station's", () => {
    const events = [busy(1, 0, true), tx(2, 0, 1), tx(4, 1, 1), tx(5.5, 0, 1), busy(6, 0, false)];
    expect(busySpans(events, 0, 10)).toEqual([
      [1, 2],
      [3, 5.5],
    ]);
  });

  it("drops every span that one of the station's own bursts covers", () => {
    const events = [
      busy(1, 0, true),
      tx(1.5, 0, 3),
      busy(2, 0, false),
      busy(3, 0, true),
      busy(4, 0, false),
      busy(5, 0, true),
    ];
    expect(busySpans(events, 0, 6)).toEqual([
      [1, 1.5],
      [5, 6],
    ]);
  });
});

const rx = (t: number, station: number): Extract<JsEvent, { kind: "rx" }> => ({
  kind: "rx",
  t,
  station,
  burst: "Data",
  ncw: 2,
  ok: 2,
  snr_db: 18,
  text: "",
});

describe("decodeOf", () => {
  it("matches an Rx exactly one step before the burst ends, despite rounding", () => {
    // Wide mode, level 5, 2 codewords: the Rx falls 10 ms before the end, and in
    // floats 3.2 + 0.42 - 0.01 is above 3.61.
    expect(decodeOf(tx(3.2, 0, 0.42), [rx(3.61, 1)])).toBeDefined();
  });

  it("does not match an Rx more than a step early, or at the sending station", () => {
    expect(decodeOf(tx(3.2, 0, 0.42), [rx(3.6, 1)])).toBeUndefined();
    expect(decodeOf(tx(3.2, 0, 0.42), [rx(3.62, 0)])).toBeUndefined();
  });
});
