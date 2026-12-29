import { describe, expect, it } from "vitest";
import type { MonitorEvent } from "./messages";
import { eventLine } from "./monitor-lines";

type Burst = Extract<MonitorEvent, { kind: "burst" }>;

const burst = (over: Partial<Burst> = {}): Burst => ({
  kind: "burst",
  t: 1.5,
  burst: "ConnectReq",
  session: 42,
  level: 0,
  level_name: "BPSK 1/2",
  ncw: 1,
  ok: 1,
  req_level: 0,
  burst_id: 0,
  ack_burst: 0,
  ack_offset: 0,
  bitmap: 0,
  flags: 0,
  snr_db: 14.26,
  rms_dbfs: -20,
  peak_dbfs: -10,
  calls: null,
  preview: { hex: "", text: "", bytes: 0 },
  ...over,
});

describe("eventLine", () => {
  it("gives a burst's time, kind, session, level, codewords and SNR", () => {
    expect(eventLine(burst())).toBe(
      "    1.50 s  ConnectReq  session 42  BPSK 1/2  1/1 cw  SNR 14.3 dB",
    );
  });

  it("adds the call signs, with the digipeaters in path order", () => {
    const line = eventLine(burst({ calls: { src: "SA6TIG", dst: "LB1DK", digis: ["D1", "D2"] } }));
    expect(line).toContain("SA6TIG>LB1DK via D1,D2");
    expect(eventLine(burst({ calls: { src: "A", dst: "B", digis: [] } }))).toMatch(/A>B$/);
  });

  it("shows the payload preview and marks one cut short", () => {
    const whole = eventLine(burst({ preview: { hex: "68 69", text: "hi", bytes: 2 } }));
    expect(whole).toMatch(/2 B: 68 69 \|hi\|$/);
    const cut = eventLine(burst({ preview: { hex: "68 69", text: "hi", bytes: 40 } }));
    expect(cut).toMatch(/40 B: 68 69 \.\.\. \|hi\|$/);
  });

  it("names a level vardeFM does not know by its number", () => {
    expect(eventLine(burst({ level_name: null, level: 9 }))).toContain("level 9");
  });

  it("says why a miss was given up, with its SNR when it demodulated", () => {
    const miss: MonitorEvent = {
      kind: "miss",
      t: 2,
      stage: "header",
      snr_db: 3.04,
      rms_dbfs: -31.26,
      peak_dbfs: -20,
    };
    expect(eventLine(miss)).toBe("    2.00 s  miss: header failed, SNR 3.0 dB, -31.3 dBFS");
    expect(eventLine({ ...miss, stage: "demodulate", snr_db: null })).toBe(
      "    2.00 s  miss: not demodulated, -31.3 dBFS",
    );
  });

  it("leaves busy edges out of the log", () => {
    expect(eventLine({ kind: "busy", t: 1, on: true })).toBeUndefined();
  });
});
