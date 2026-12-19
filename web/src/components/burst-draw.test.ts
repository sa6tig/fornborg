import { describe, expect, it } from "vitest";
import type { BurstMeta } from "../messages";
import { canvasHeight, cellAt, frameAt, geometry, symbolCount } from "./burst-draw";

/// The parts of a burst's meta the geometry reads, for a mode at 48 kHz.
const meta = (nfft: number, ncp: number, firstBin: number, numCarriers: number, leader: number, header: number): BurstMeta => {
  const m = {
    fsHz: 48000,
    firstBin,
    numCarriers,
    binHz: 48000 / nfft,
    symbolLen: nfft + ncp,
    leaderSymbols: leader,
    headerSymbols: header,
    payloadSymbols: 24,
    stft: { hop: nfft / 4, window: nfft, frames: 0, bins: firstBin + numCarriers + 8 },
  } as unknown as BurstMeta;
  m.samples = symbolCount(m) * m.symbolLen;
  return m;
};

const MODES = { narrow: meta(1024, 128, 9, 49, 5, 10), wide: meta(512, 64, 3, 62, 9, 8) };

describe("burst geometry", () => {
  for (const [mode, m] of Object.entries(MODES)) {
    for (const showLeader of [false, true]) {
      it(`finds every cell at its own centre (${mode}, leader ${showLeader ? "to scale" : "collapsed"})`, () => {
        const width = 760;
        const g = geometry(m, width, canvasHeight(m, showLeader), showLeader);
        const first = showLeader ? 0 : m.leaderSymbols;
        for (let s = first; s < symbolCount(m); s++) {
          for (let k = 0; k < m.numCarriers; k++) {
            // Each centre from the axes alone: carrier k sits at bin firstBin + k, symbol s at s symbols in.
            const hz = (m.firstBin + k) * m.binHz;
            const x = g.left + ((hz - g.fLow) / (g.fHigh - g.fLow)) * (g.right - g.left);
            const y = g.y0 + ((s + 0.5) * m.symbolLen - g.sample0) * g.pxPerSample;
            expect(cellAt(g, m, x, y)).toEqual({ symbol: s, carrier: k });
          }
        }
      });
    }

    it(`answers the collapsed leader with its first symbol (${mode})`, () => {
      const g = geometry(m, 760, canvasHeight(m, false), false);
      const hz = (m.firstBin + 3) * m.binHz;
      const x = g.left + ((hz - g.fLow) / (g.fHigh - g.fLow)) * (g.right - g.left);
      expect(cellAt(g, m, x, g.top + 2)).toEqual({ symbol: 0, carrier: 3 });
    });

    it(`finds no cell outside the carriers or the plot (${mode})`, () => {
      const g = geometry(m, 760, canvasHeight(m, true), true);
      const y = (g.top + g.bottom) / 2;
      const below = g.left + ((m.firstBin - 1) * m.binHz - g.fLow) / (g.fHigh - g.fLow) * (g.right - g.left);
      expect(cellAt(g, m, below, y)).toBeUndefined();
      expect(cellAt(g, m, g.left - 1, y)).toBeUndefined();
      expect(cellAt(g, m, (g.left + g.right) / 2, g.bottom + 1)).toBeUndefined();
    });
  }
});

describe("spectrogram frames", () => {
  /// `m` with as many frames as its samples hold.
  const framed = (m: BurstMeta): BurstMeta => {
    const { hop, window } = m.stft;
    return { ...m, stft: { ...m.stft, frames: Math.floor((m.samples - window) / hop) + 1 } };
  };

  for (const [mode, base] of Object.entries(MODES)) {
    const m = framed(base);
    for (const showLeader of [false, true]) {
      it(`finds frames in order down the plot, none above or below it (${mode}, leader ${showLeader ? "to scale" : "collapsed"})`, () => {
        const g = geometry(m, 760, canvasHeight(m, showLeader), showLeader);
        const seen: number[] = [];
        for (let y = g.y0; y < g.bottom; y += 0.25) {
          const f = frameAt(g, m, y);
          if (f !== undefined && f !== seen.at(-1)) seen.push(f);
        }
        const first = showLeader ? 0 : Math.ceil((g.sample0 - m.stft.window / 2) / m.stft.hop);
        expect(seen).toEqual(Array.from({ length: m.stft.frames - first }, (_, i) => first + i));
        expect(frameAt(g, m, g.y0 - 1)).toBeUndefined();
        expect(frameAt(g, m, g.bottom + 1)).toBeUndefined();
      });
    }

    it(`puts a frame near the symbol its centre falls in (${mode})`, () => {
      const g = geometry(m, 760, canvasHeight(m, true), true);
      const s = symbolCount(m) - 3;
      const y = g.y0 + (s + 0.5) * m.symbolLen * g.pxPerSample;
      const f = frameAt(g, m, y);
      expect(f).toBeDefined();
      const centre = (f ?? 0) * m.stft.hop + m.stft.window / 2;
      expect(Math.abs(centre - (s + 0.5) * m.symbolLen)).toBeLessThan(m.stft.hop);
    });
  }
});
