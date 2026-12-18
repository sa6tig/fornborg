import { describe, expect, it } from "vitest";
import { type End, Hold } from "./hold";
import type { JsEvent } from "./messages";

const host = (t: number): JsEvent => ({ kind: "host", t, station: 0, text: `at ${t}` });
const end = (simS: number): End => ({ id: 1, kind: "end", state: "done", simS, ms: 1 });

describe("Hold", () => {
  it("releases events once the sound has played to their time, in order", () => {
    const hold = new Hold();
    hold.push([host(0), host(0.5)]);
    hold.push([host(1)]);

    expect(hold.release(0.4).events).toEqual([host(0)]);
    expect(hold.release(0.4).events).toEqual([]);
    expect(hold.release(1).events).toEqual([host(0.5), host(1)]);
  });

  it("releases an event whose time the float sum of steps barely misses", () => {
    const hold = new Hold();
    // 0.1 + 0.2 is 0.30000000000000004, a step sum just past 0.3.
    hold.push([host(0.1 + 0.2)]);
    expect(hold.release(0.3).events).toHaveLength(1);
  });

  it("holds the end until its time has played and every event is out", () => {
    const hold = new Hold();
    hold.push([host(1)]);
    hold.finish(end(2));

    expect(hold.release(1.5)).toEqual({ events: [host(1)] });
    expect(hold.release(2)).toEqual({ events: [], end: end(2) });
    expect(hold.release(3)).toEqual({ events: [] });
  });

  it("releases everything at once", () => {
    const hold = new Hold();
    hold.push([host(1), host(2)]);
    hold.finish(end(3));

    expect(hold.releaseAll()).toEqual({ events: [host(1), host(2)], end: end(3) });
    expect(hold.releaseAll()).toEqual({ events: [] });
  });

  it("drops what it holds on clear", () => {
    const hold = new Hold();
    hold.push([host(1)]);
    hold.finish(end(2));
    hold.clear();

    expect(hold.releaseAll()).toEqual({ events: [] });
  });
});
