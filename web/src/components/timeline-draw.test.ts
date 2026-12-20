import { describe, expect, it } from "vitest";
import type { JsEvent, Stations } from "../messages";
import { assign, busySpans, draw, height, outcome } from "./timeline-draw";

const busy = (t: number, station: number, on: boolean): JsEvent => ({
  kind: "host",
  t,
  station,
  text: `${t.toFixed(2).padStart(8)} s ${station === 0 ? "A" : "B"} host  BUSY ${on ? "ON" : "OFF"}`,
});

const tx = (
  t: number,
  station: number,
  seconds: number,
  repeat = false,
): Extract<JsEvent, { kind: "tx" }> => ({
  kind: "tx",
  t,
  station,
  burst: "Data",
  level: 1,
  ncw: 2,
  seconds,
  repeat,
  text: "",
});

const PAIR: Stations = {
  names: ["A", "B"],
  hears: [
    [false, true],
    [true, false],
  ],
  order: [0, 1],
  digi: [null, null],
};

/// A chain A - D - B: D (station 2) hears both ends, which do not hear each other.
const CHAIN: Stations = {
  names: ["A", "B", "D"],
  hears: [
    [false, false, true],
    [false, false, true],
    [true, true, false],
  ],
  order: [0, 2, 1],
  digi: [null, null, "LA3DDD"],
};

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

const rx = (t: number, station: number, ok = 2): Extract<JsEvent, { kind: "rx" }> => ({
  kind: "rx",
  t,
  station,
  burst: "Data",
  ncw: 2,
  ok,
  snr_db: 18,
  text: "",
});

describe("outcome", () => {
  it("matches an Rx exactly one step before the burst ends, despite rounding", () => {
    // Wide mode, level 5, 2 codewords: the Rx falls 10 ms before the end, and in
    // floats 3.2 + 0.42 - 0.01 is above 3.61.
    expect(outcome(tx(3.2, 0, 0.42), [rx(3.61, 1)], PAIR, 4).rxs).toHaveLength(1);
  });

  it("does not match an Rx more than a step early, or at the sending station", () => {
    expect(outcome(tx(3.2, 0, 0.42), [rx(3.6, 1)], PAIR, 3.7).rxs).toEqual([]);
    expect(outcome(tx(3.2, 0, 0.42), [rx(3.62, 0)], PAIR, 3.7).rxs).toEqual([]);
  });

  it("in the pair, marks a burst lost as soon as its one receiver fails a codeword", () => {
    expect(outcome(tx(1, 0, 0.5), [rx(1.5, 1, 1)], PAIR, 1.5).lost).toBe("failed");
    expect(outcome(tx(1, 0, 0.5), [rx(1.5, 1)], PAIR, 1.5).lost).toBeUndefined();
  });

  it("marks a burst missed at each receiver without an Rx once the window has passed", () => {
    expect(outcome(tx(1, 0, 0.5), [], PAIR, 1.9)).toEqual({ rxs: [], missedAt: [] });
    expect(outcome(tx(1, 0, 0.5), [], PAIR, 2.1)).toEqual({
      rxs: [],
      missedAt: [1],
      lost: "missed",
    });
  });

  it("counts only Rxs at stations that hear the sender", () => {
    // B does not hear A: its Rx at the right time is of some other burst.
    const o = outcome(tx(1, 0, 0.5), [rx(1.5, 1)], CHAIN, 2.1);
    expect(o).toEqual({ rxs: [], missedAt: [2], lost: "missed" });
  });

  it("keeps a burst that one station decoded, however the others fared", () => {
    // D's repeat reaches A and B; B decodes it, A misses it.
    const o = outcome(tx(1, 2, 0.5, true), [rx(1.5, 1)], CHAIN, 2.1);
    expect(o).toEqual({ rxs: [rx(1.5, 1)], missedAt: [0], lost: undefined });
    expect(outcome(tx(1, 2, 0.5, true), [rx(1.5, 1, 1), rx(1.5, 0)], CHAIN, 1.5).lost).toBe(
      undefined,
    );
  });

  it("waits for every receiver or the window before calling a burst lost", () => {
    const failed = [rx(1.5, 1, 1)];
    expect(outcome(tx(1, 2, 0.5), failed, CHAIN, 1.6).lost).toBeUndefined();
    expect(outcome(tx(1, 2, 0.5), [...failed, rx(1.5, 0, 0)], CHAIN, 1.6).lost).toBe("failed");
    expect(outcome(tx(1, 2, 0.5), failed, CHAIN, 2.1)).toEqual({
      rxs: failed,
      missedAt: [0],
      lost: "failed",
    });
  });
});

/// One way round, so a transposed `hears` would show: D hears A, B hears D, A hears B.
const ONE_WAY: Stations = {
  names: ["A", "B", "D"],
  hears: [
    [false, true, false],
    [false, false, true],
    [true, false, false],
  ],
  order: [0, 2, 1],
  digi: [null, null, "LA3DDD"],
};

describe("hears", () => {
  it("is read from receiver to sender, not back", () => {
    // A's burst reaches D only; B, which A hears, does not hear A.
    const fromA = tx(1, 0, 0.5);
    const [atB, atD] = [rx(1.5, 1), rx(1.5, 2)];
    const got = assign([fromA], [atB, atD], ONE_WAY);
    expect(got.get(fromA)).toEqual([atD]);
    expect(outcome(fromA, [atB, atD], ONE_WAY, 2.2)).toEqual({ rxs: [atD], missedAt: [] });
    expect(outcome(fromA, [atB], ONE_WAY, 2.2)).toEqual({
      rxs: [],
      missedAt: [2],
      lost: "missed",
    });
  });
});

describe("assign", () => {
  it("gives one Rx to only the burst that ends closest to it", () => {
    // A and B, hidden from each other, both send to D; D decodes one burst.
    const [fromA, fromB] = [tx(1, 0, 0.5), tx(1.1, 1, 0.5)];
    const atD = rx(1.6, 2);
    const got = assign([fromA, fromB], [atD], CHAIN);
    expect(got.get(fromA)).toEqual([]);
    expect(got.get(fromB)).toEqual([atD]);
    expect(outcome(fromA, got.get(fromA)!, CHAIN, 2.2).lost).toBe("missed");
  });

  it("gives the Rx to the earlier burst on a tie", () => {
    const [fromA, fromB] = [tx(1, 0, 0.5), tx(1, 1, 0.5)];
    const got = assign([fromA, fromB], [rx(1.5, 2)], CHAIN);
    expect([got.get(fromA)!.length, got.get(fromB)!.length]).toEqual([1, 0]);
  });

  it("gives no burst an Rx at a station that does not hear its sender", () => {
    const fromA = tx(1, 0, 0.5);
    expect(assign([fromA], [rx(1.5, 1)], CHAIN).get(fromA)).toEqual([]);
  });
});

/// Draws into a stand-in for the SVG element; returns its markup and viewBox.
const drawn = (events: JsEvent[], now: number, stations: Stations) => {
  const attrs = new Map<string, string>();
  const svg = {
    clientWidth: 800,
    innerHTML: "",
    setAttribute: (k: string, v: string) => attrs.set(k, v),
  };
  draw(svg as unknown as SVGSVGElement, events, now, stations);
  return { html: svg.innerHTML, viewBox: attrs.get("viewBox") };
};

/// Each lane's name with the y of its label, top to bottom.
const lanes = (html: string) =>
  [...html.matchAll(/<text class="name" x="4" y="(\d+)">(\w+)<\/text>/g)]
    .map((m) => [m[2], Number(m[1])] as const)
    .sort((a, b) => a[1] - b[1]);

describe("draw", () => {
  it("draws the pair's two lanes at the height it always had", () => {
    const { html, viewBox } = drawn([], 0, PAIR);
    expect(lanes(html)).toEqual([
      ["A", 34],
      ["B", 100],
    ]);
    expect(height(2)).toBe(152);
    expect(viewBox).toBe("0 0 800 152");
  });

  it("draws a lane per station in the given order and grows to fit them", () => {
    const { html, viewBox } = drawn([], 0, CHAIN);
    expect(lanes(html).map(([name]) => name)).toEqual(["A", "D", "B"]);
    expect(viewBox).toBe(`0 0 800 ${height(3)}`);
    expect(height(3)).toBe(height(2) + 66);
  });

  it("gives a repeat burst its own class and draws it in its station's lane", () => {
    const { html } = drawn([tx(1, 2, 0.5, true), tx(2, 0, 0.5)], 3, CHAIN);
    expect(html).toMatch(/<rect class="data repeat" x="[\d.]+" y="82"/);
    expect(html).toMatch(/<rect class="data" x="[\d.]+" y="16"/);
  });

  it("draws a missed mark in the lane of each station that heard nothing", () => {
    const { html } = drawn([tx(1, 2, 0.5, true), rx(1.5, 1)], 3, CHAIN);
    // A's lane is at the top: its mark hangs below it, at 16 + 26 + 2.
    expect(html).toContain('<path class="mark missed" d="M');
    expect(html.match(/class="mark missed" d="M[\d.]+ (\d+)/)?.[1]).toBe("44");
    expect(html).not.toContain('class="lost');
  });
});
