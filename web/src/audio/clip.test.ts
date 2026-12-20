import { describe, expect, it } from "vitest";
import { AHEAD_S, Clip, stereo } from "./clip";

describe("stereo", () => {
  it("puts each sample on both channels, interleaved", () => {
    expect(Array.from(stereo(new Float32Array([0.5, -0.25])))).toEqual([0.5, 0.5, -0.25, -0.25]);
  });
});

describe("clip", () => {
  /// A clip of `frames` frames at 10 Hz whose frame i holds i on both channels.
  const clip = (frames: number) => new Clip(stereo(new Float32Array(frames).map((_, i) => i)), 10);

  it("sends the frames up to its lead ahead of the time, each once, placed by time", () => {
    const c = clip(20);
    const first = c.next(0);
    expect(first?.t).toBe(0);
    expect(first?.channels).toBe(2);
    expect(first?.samples.length).toBe(2 * AHEAD_S * 10);
    expect(c.next(0)).toBeUndefined();
    const second = c.next(0.5);
    expect(second?.t).toBe(AHEAD_S);
    expect(Array.from(second?.samples ?? []).filter((_, i) => i % 2 === 0)).toEqual([
      3, 4, 5, 6, 7,
    ]);
    expect(c.done).toBe(false);
  });

  it("ends with the last frame however late it is asked", () => {
    const c = clip(20);
    c.next(0);
    const rest = c.next(60);
    expect(rest?.t).toBe(AHEAD_S);
    expect(rest?.samples.length).toBe(2 * (20 - AHEAD_S * 10));
    expect(c.done).toBe(true);
    expect(c.next(61)).toBeUndefined();
    expect(c.seconds).toBe(2);
  });

  it("hands over copies, so the player may take each batch's buffer", () => {
    const c = clip(20);
    const a = c.next(0);
    const b = c.next(1);
    expect(a?.samples.buffer).not.toBe(b?.samples.buffer);
  });
});
