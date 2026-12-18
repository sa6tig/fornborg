import { describe, expect, it } from "vitest";
import { type End, Hold, STALL_MS } from "./hold";
import type { JsEvent } from "./messages";

const host = (t: number): JsEvent => ({ kind: "host", t, station: 0, text: `at ${t}` });
const end = (simS: number): End => ({ id: 1, kind: "end", state: "done", simS, ms: 1 });

describe("Hold", () => {
  it("releases events once the sound has played to their time, in order", () => {
    const hold = new Hold();
    hold.push([host(0), host(0.5)], 0);
    hold.push([host(1)], 0);

    expect(hold.release(0.4, 0).events).toEqual([host(0)]);
    expect(hold.release(0.4, 0).events).toEqual([]);
    expect(hold.release(1, 0).events).toEqual([host(0.5), host(1)]);
  });

  it("releases an event whose time the float sum of steps barely misses", () => {
    const hold = new Hold();
    // 0.1 + 0.2 is 0.30000000000000004, a step sum just past 0.3.
    hold.push([host(0.1 + 0.2)], 0);
    expect(hold.release(0.3, 0).events).toHaveLength(1);
  });

  it("holds the end until its time has played and every event is out", () => {
    const hold = new Hold();
    hold.push([host(1)], 0);
    hold.finish(end(2), 0);

    expect(hold.release(1.5, 0)).toEqual({ events: [host(1)] });
    expect(hold.release(2, 0)).toEqual({ events: [], end: end(2) });
    expect(hold.release(3, 0)).toEqual({ events: [] });
  });

  it("releases everything at once", () => {
    const hold = new Hold();
    hold.push([host(1), host(2)], 0);
    hold.finish(end(3), 0);

    expect(hold.releaseAll()).toEqual({ events: [host(1), host(2)], end: end(3) });
    expect(hold.releaseAll()).toEqual({ events: [] });
  });

  it("drops what it holds on clear", () => {
    const hold = new Hold();
    hold.push([host(1)], 0);
    hold.finish(end(2), 0);
    hold.clear();

    expect(hold.releaseAll()).toEqual({ events: [] });
  });

  it("refuses events that go back in time and keeps what it holds", () => {
    const hold = new Hold();
    hold.push([host(1)], 0);
    expect(() => hold.push([host(0.5)], 0)).toThrow();
    expect(() => hold.push([host(2), host(1.5)], 0)).toThrow();
    expect(hold.releaseAll().events).toEqual([host(1)]);
  });

  it("counts as stalled when the played time stops advancing while something is held", () => {
    const hold = new Hold();
    hold.push([host(1), host(2)], 0);
    hold.release(1, 500);

    expect(hold.stalled(500 + STALL_MS - 1)).toBe(false);
    expect(hold.stalled(500 + STALL_MS)).toBe(true);
    hold.release(1, 2000);
    expect(hold.stalled(2000)).toBe(true);
  });

  it("counts as stalled when an end is held and no sound ever reaches it", () => {
    const hold = new Hold();
    hold.finish(end(2), 100);

    expect(hold.stalled(100 + STALL_MS - 1)).toBe(false);
    expect(hold.stalled(100 + STALL_MS)).toBe(true);
  });

  it("is not stalled while empty, and times a new hold from when it is held", () => {
    const hold = new Hold();
    hold.push([host(1)], 0);
    hold.release(1, 0);

    expect(hold.stalled(5000)).toBe(false);
    hold.push([host(2)], 5000);
    expect(hold.stalled(5000 + STALL_MS - 1)).toBe(false);
  });
});
