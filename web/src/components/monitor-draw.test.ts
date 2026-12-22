import { describe, expect, it } from "vitest";
import type { MonitorEvent } from "../messages";
import {
  busySpans,
  drawMonitor,
  eventsSince,
  monitorHeight,
  sessionsSeen,
  tickStep,
} from "./monitor-draw";

type Burst = Extract<MonitorEvent, { kind: "burst" }>;

const burst = (t: number, session: number, over: Partial<Burst> = {}): Burst => ({
  kind: "burst",
  t,
  burst: "Data",
  session,
  level: 1,
  level_name: "QPSK 1/2",
  ncw: 2,
  ok: 2,
  req_level: 1,
  burst_id: 0,
  ack_burst: 0,
  ack_offset: 0,
  bitmap: 0,
  flags: 0,
  snr_db: 12,
  rms_dbfs: -20,
  peak_dbfs: -10,
  calls: null,
  preview: { hex: "", text: "", bytes: 0 },
  ...over,
});
const busy = (t: number, on: boolean): MonitorEvent => ({ kind: "busy", t, on });
const miss = (t: number): MonitorEvent => ({
  kind: "miss",
  t,
  stage: "header",
  snr_db: 2,
  rms_dbfs: -30,
  peak_dbfs: -20,
});

const drawn = (events: MonitorEvent[], from: number, now: number) => {
  const attrs = new Map<string, string>();
  const svg = {
    clientWidth: 800,
    innerHTML: "",
    setAttribute: (k: string, v: string) => attrs.set(k, v),
  };
  const sessions = sessionsSeen(events);
  drawMonitor(svg as unknown as SVGSVGElement, events, sessions, from, now);
  return { html: svg.innerHTML, viewBox: attrs.get("viewBox") };
};

describe("sessionsSeen", () => {
  it("lists each session once, in the order it was first heard", () => {
    expect(sessionsSeen([burst(1, 7), busy(1.5, true), burst(2, 3), burst(3, 7)])).toEqual([7, 3]);
  });
});

describe("busySpans", () => {
  it("pairs each busy edge with the next clear one and ends an open span at now", () => {
    const events = [busy(1, true), busy(2, false), busy(3, true)];
    expect(busySpans(events, 5)).toEqual([
      [1, 2],
      [3, 5],
    ]);
  });

  it("ignores a clear edge with no busy one before it", () => {
    expect(busySpans([busy(1, false)], 5)).toEqual([]);
  });
});

describe("eventsSince", () => {
  it("drops the events before the window", () => {
    expect(eventsSince([burst(1, 7), miss(2), burst(5, 7)], 3)).toEqual([burst(5, 7)]);
  });

  it("keeps the edge of a busy span still open where the window starts", () => {
    const kept = eventsSince([busy(1, true), burst(2, 7), busy(4, false)], 3);
    expect(kept).toEqual([busy(1, true), busy(4, false)]);
    expect(busySpans(kept, 6)).toEqual([[1, 4]]);
  });

  it("drops a busy span that closed before the window", () => {
    expect(eventsSince([busy(1, true), busy(2, false), miss(4)], 3)).toEqual([miss(4)]);
  });

  it("keeps a busy span open since before the window when nothing came after", () => {
    expect(eventsSince([busy(1, true), miss(2)], 3)).toEqual([busy(1, true)]);
  });
});

describe("tickStep", () => {
  it("keeps the ticks to about ten over any span", () => {
    for (const span of [4, 10, 59, 600, 7200, 100000]) {
      const step = tickStep(span);
      expect(span / step).toBeLessThanOrEqual(10);
    }
    expect(tickStep(10)).toBe(1);
    expect(tickStep(60)).toBe(10);
  });
});

describe("drawMonitor", () => {
  it("draws the busy lane and one lane per session, and sizes the drawing to them", () => {
    const { html, viewBox } = drawn([burst(1, 7), burst(2, 3)], 0, 3);
    const names = [...html.matchAll(/<text class="name"[^>]*>([^<]+)<\/text>/g)].map((m) => m[1]);
    expect(names).toEqual(["busy", "session 7", "session 3"]);
    expect(viewBox).toBe(`0 0 800 ${monitorHeight(2)}`);
  });

  it("hatches a burst whose codewords failed, so it does not rely on colour", () => {
    expect(drawn([burst(1, 7, { ok: 1 })], 0, 2).html).toContain('class="lost"');
    expect(drawn([burst(1, 7)], 0, 2).html).not.toContain('class="lost');
  });

  it("marks a miss on the busy lane and draws busy spans", () => {
    const { html } = drawn([busy(1, true), miss(1.2), busy(2, false)], 0, 3);
    expect(html).toContain('class="miss"');
    expect(html).toContain("header failed");
    expect(html).toMatch(/<rect class="busy"/);
  });

  it("leaves out what happened before the window", () => {
    const { html } = drawn([burst(1, 7), burst(50, 7, { burst: "ConnectReq" })], 40, 60);
    expect(html).toContain('class="control"');
    expect(html).not.toContain('class="data"');
  });
});
