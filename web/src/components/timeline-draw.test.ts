import { describe, expect, it } from "vitest";
import type { JsEvent, MissStage, Stations } from "../messages";
import { assign, busySpans, draw, height, missStage, outcome, waitSpans } from "./timeline-draw";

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
  addressee: number | null = null,
): Extract<JsEvent, { kind: "tx" }> => ({
  kind: "tx",
  t,
  station,
  burst: "Data",
  level: 1,
  ncw: 2,
  seconds,
  repeat,
  addressee,
  text: "",
});

const wait = (t: number, station: number, seconds: number | null): JsEvent => ({
  kind: "wait",
  t,
  station,
  seconds,
  text: `wait at ${t}`,
});

const miss = (
  t: number,
  station: number,
  start_s: number,
  stage: MissStage = "header",
): Extract<JsEvent, { kind: "miss" }> => ({
  kind: "miss",
  t,
  station,
  start_s,
  stage,
  snr_db: 1,
  text: `miss from ${start_s}`,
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

/// A, B and the bystander C (station 2), each hearing both others.
const MESH: Stations = {
  names: ["A", "B", "C"],
  hears: [
    [false, true, true],
    [true, false, true],
    [true, true, false],
  ],
  order: [0, 1, 2],
  digi: [null, null, null],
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

describe("waitSpans", () => {
  it("runs a wait its planned length when nothing comes after it", () => {
    const spans = waitSpans([wait(1, 0, 1.2)], 0, 5);
    expect(spans.map(({ t0, t1 }) => [t0, t1])).toEqual([[1, 2.2]]);
  });

  it("cuts a wait at the station's next burst or wait, and at now", () => {
    const events = [wait(1, 0, 1.2), tx(1.5, 0, 0.4), wait(2, 0, 1.2), wait(3, 0, 1.2)];
    const spans = waitSpans(events, 0, 3.5);
    expect(spans.map(({ t0, t1 }) => [t0, t1])).toEqual([
      [1, 1.5],
      [2, 3],
      [3, 3.5],
    ]);
  });

  it("runs a busy wait until the next burst, and ignores other stations", () => {
    const events = [wait(1, 0, null), tx(1.2, 1, 0.5), wait(1.3, 1, 1), tx(2.5, 0, 0.4)];
    expect(waitSpans(events, 0, 9).map(({ t0, t1 }) => [t0, t1])).toEqual([[1, 2.5]]);
  });

  it("ends a busy wait when the station hears the channel clear, though no burst follows", () => {
    const events = [busy(0.5, 0, true), wait(1, 0, null), busy(1.8, 0, false), busy(1.9, 1, false)];
    expect(waitSpans(events, 0, 9).map(({ t0, t1 }) => [t0, t1])).toEqual([[1, 1.8]]);
  });

  it("ends a wait for the peer at the station's next decode, and not at another's", () => {
    const events = [wait(1, 0, 1.2), rx(1.4, 1), rx(1.6, 0)];
    expect(waitSpans(events, 0, 9).map(({ t0, t1 }) => [t0, t1])).toEqual([[1, 1.6]]);
  });

  it("cuts a busy wait at neither a decode nor a timed wait at a BUSY OFF", () => {
    const busyWait = [wait(1, 0, null), rx(1.4, 0), tx(2, 0, 0.4)];
    expect(waitSpans(busyWait, 0, 9).map(({ t0, t1 }) => [t0, t1])).toEqual([[1, 2]]);
    const timed = [wait(1, 0, 1.2), busy(1.5, 0, false)];
    expect(waitSpans(timed, 0, 9).map(({ t0, t1 }) => [t0, t1])).toEqual([[1, 2.2]]);
  });
});

describe("missStage", () => {
  it("finds a miss placed inside the burst at the given station only", () => {
    const burst = tx(1, 0, 0.5, false, 1);
    expect(missStage(burst, [miss(1.6, 1, 1.1)], 1)).toBe("header");
    expect(missStage(burst, [miss(1.6, 1, 1.1)], 0)).toBeUndefined();
    expect(missStage(burst, [miss(1.6, 1, 0.98), miss(2.2, 1, 1.52)], 1)).toBeUndefined();
  });

  it("takes a miss placed up to a step outside the burst", () => {
    const burst = tx(1, 0, 0.5, false, 1);
    expect(missStage(burst, [miss(1.6, 1, 0.995, "demodulate")], 1)).toBe("demodulate");
    expect(missStage(burst, [miss(1.6, 1, 1.505)], 1)).toBe("header");
  });
});

describe("outcome", () => {
  /// A burst from A for B, as in the pair or the mesh.
  const toB = (t = 1) => tx(t, 0, 0.5, false, 1);

  it("matches an Rx exactly one step before the burst ends, despite rounding", () => {
    // Wide mode, level 5, 2 codewords: the Rx falls 10 ms before the end, and in
    // floats 3.2 + 0.42 - 0.01 is above 3.61.
    expect(outcome(tx(3.2, 0, 0.42, false, 1), [rx(3.61, 1)], PAIR, 4).rxs).toHaveLength(1);
  });

  it("does not match an Rx more than a step early, or at the sending station", () => {
    expect(outcome(tx(3.2, 0, 0.42, false, 1), [rx(3.6, 1)], PAIR, 3.7).rxs).toEqual([]);
    expect(outcome(tx(3.2, 0, 0.42, false, 1), [rx(3.62, 0)], PAIR, 3.7).rxs).toEqual([]);
  });

  it("marks a burst lost as soon as its addressee fails a codeword", () => {
    expect(outcome(toB(), [rx(1.5, 1, 1)], PAIR, 1.5).lost).toBe("failed");
    expect(outcome(toB(), [rx(1.5, 1)], PAIR, 1.5).lost).toBeUndefined();
  });

  it("marks a burst missed at its addressee once the window has passed without an Rx", () => {
    expect(outcome(toB(), [], PAIR, 1.9)).toEqual({ rxs: [], missedAt: [], judged: true });
    expect(outcome(toB(), [], PAIR, 2.1)).toEqual({
      rxs: [],
      missedAt: [1],
      judged: true,
      lost: "missed",
    });
  });

  it("in a mesh, marks a burst the addressee missed lost even when the bystander decoded it", () => {
    const atC = rx(1.5, 2);
    expect(outcome(toB(), [atC], MESH, 2.1)).toEqual({
      rxs: [atC],
      missedAt: [1],
      judged: true,
      lost: "missed",
    });
    expect(outcome(toB(), [atC, rx(1.5, 1, 0)], MESH, 1.6).lost).toBe("failed");
  });

  it("in a mesh, keeps a burst the addressee decoded and marks no miss at the bystander", () => {
    expect(outcome(toB(), [rx(1.5, 1)], MESH, 2.1)).toEqual({
      rxs: [rx(1.5, 1)],
      missedAt: [],
      judged: true,
    });
    expect(outcome(toB(), [rx(1.5, 1), rx(1.5, 2, 0)], MESH, 2.1).lost).toBeUndefined();
  });

  it("marks a repeat lost when the far end missed it, though the station that sent it heard it", () => {
    // D repeats A's burst for B; A decodes the repeat, B misses it.
    const repeat = tx(1, 2, 0.5, true, 1);
    expect(outcome(repeat, [rx(1.5, 0)], CHAIN, 2.1)).toEqual({
      rxs: [rx(1.5, 0)],
      missedAt: [1],
      judged: true,
      lost: "missed",
    });
  });

  it("counts only Rxs at stations that hear the sender", () => {
    // B does not hear A: its Rx at the right time is of some other burst.
    const o = outcome(tx(1, 0, 0.5, false, 2), [rx(1.5, 1)], CHAIN, 2.1);
    expect(o).toEqual({ rxs: [], missedAt: [2], judged: true, lost: "missed" });
  });

  it("never judges a burst without an addressee, or with one that does not hear its sender", () => {
    const unknown = tx(1, 0, 0.5);
    expect(outcome(unknown, [], MESH, 2.1)).toEqual({ rxs: [], missedAt: [], judged: false });
    expect(outcome(unknown, [rx(1.5, 1, 0)], MESH, 2.1)).toEqual({
      rxs: [rx(1.5, 1, 0)],
      missedAt: [],
      judged: false,
    });
    // In the chain B does not hear A.
    expect(outcome(tx(1, 0, 0.5, false, 1), [], CHAIN, 2.1).judged).toBe(false);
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
    const fromA = tx(1, 0, 0.5, false, 2);
    const [atB, atD] = [rx(1.5, 1), rx(1.5, 2)];
    const got = assign([fromA], [atB, atD], ONE_WAY);
    expect(got.get(fromA)).toEqual([atD]);
    expect(outcome(fromA, [atB, atD], ONE_WAY, 2.2)).toEqual({
      rxs: [atD],
      missedAt: [],
      judged: true,
    });
    expect(outcome(fromA, [atB], ONE_WAY, 2.2)).toEqual({
      rxs: [],
      missedAt: [2],
      judged: true,
      lost: "missed",
    });
  });
});

describe("assign", () => {
  it("gives one Rx to only the burst that ends closest to it", () => {
    // A and B, hidden from each other, both send to D; D decodes one burst.
    const [fromA, fromB] = [tx(1, 0, 0.5, false, 2), tx(1.1, 1, 0.5, false, 2)];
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
    const { html } = drawn([tx(1, 2, 0.5, true, 1), tx(2, 0, 0.5, false, 2)], 3, CHAIN);
    expect(html).toMatch(/<rect class="data repeat" x="[\d.]+" y="82"/);
    expect(html).toMatch(/<rect class="data" x="[\d.]+" y="16"/);
  });

  it("draws a missed mark in the addressee's lane only, and the bystander's decode faded", () => {
    // D repeats for B; A decodes the repeat, B hears nothing.
    const { html } = drawn([tx(1, 2, 0.5, true, 1), rx(1.5, 0)], 3, CHAIN);
    // B's lane is at the bottom: its mark hangs below it, at 148 + 26 + 2.
    expect(html.match(/class="mark missed" d="M[\d.]+ (\d+)/g)).toHaveLength(1);
    expect(html.match(/class="mark missed" d="M[\d.]+ (\d+)/)?.[1]).toBe("176");
    expect(html).toContain('<path class="mark overheard" d="M');
    expect(html).toContain('class="lost missed"');
  });

  it("draws a burst without an addressee faded, with no missed mark and no verdict", () => {
    const { html } = drawn([tx(1, 0, 0.5)], 3, MESH);
    expect(html).toMatch(/<rect class="data unjudged" [^>]*><title>[^<]*for: unknown, not judged/);
    expect(html).not.toContain("missed");
    expect(html).not.toContain('class="lost');
  });

  it("names a known addressee that does not hear the sender, and leaves the burst unjudged", () => {
    // In the chain B does not hear A.
    const { html } = drawn([tx(1, 0, 0.5, false, 1)], 3, CHAIN);
    expect(html).toMatch(/<rect class="data unjudged" [^>]*><title>[^<]*for: B, not judged/);
  });

  it("draws each wait on its station's lane, and a busy one apart", () => {
    const { html } = drawn([wait(1, 0, 1.2), wait(2, 1, null)], 3, PAIR);
    expect(html).toContain('<g class="wait"><title>wait at 1</title><line x1="');
    expect(html).toMatch(/<g class="wait until-clear"><title>wait at 2<\/title><line [^>]*y1="95"/);
  });

  it("crosses each miss low in its lane and says the header failed at the addressee", () => {
    const { html } = drawn([tx(1, 0, 0.5, false, 1), miss(1.4, 1, 1.1)], 3, PAIR);
    expect(html.match(/<path class="miss" d="M[\d.]+ (\d+)/)?.[1]).toBe("99");
    expect(html).toContain("<title>missed: header failed</title>");
    expect(html).toContain(">header failed</text>");
  });

  it("says not demodulated when the addressee gave up before the header", () => {
    const { html } = drawn([tx(1, 0, 0.5, false, 1), miss(1.4, 1, 1.1, "demodulate")], 3, PAIR);
    expect(html).toContain("<title>missed: not demodulated</title>");
    expect(html).toContain(">not demodulated</text>");
  });

  it("calls a miss with no detection at the addressee not detected", () => {
    const { html } = drawn([tx(1, 0, 0.5, false, 1)], 3, PAIR);
    expect(html).toContain("<title>missed: not detected</title>");
    expect(html).not.toContain('class="miss"');
  });
});
