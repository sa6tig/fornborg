import { describe, expect, it } from "vitest";
import type { BurstMeta } from "../messages";
import {
  canvasHeight,
  cellAt,
  fitRows,
  frameAt,
  geometry,
  parsePalette,
  stftBin,
  stftRect,
  symbolCount,
} from "./burst-draw";

/// The parts of a burst's meta the geometry reads, for a mode at 48 kHz.
const meta = (
  nfft: number,
  ncp: number,
  firstBin: number,
  numCarriers: number,
  leader: number,
  header: number,
): BurstMeta => {
  const m = {
    fsHz: 48000,
    firstBin,
    numCarriers,
    binHz: 48000 / nfft,
    symbolLen: nfft + ncp,
    leaderSymbols: leader,
    headerSymbols: header,
    payloadSymbols: 24,
    stft: {
      hop: nfft / 16,
      window: nfft,
      frames: 0,
      bins: 8 * (firstBin + numCarriers + 8),
      binHz: 48000 / nfft / 8,
    },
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

    it(`draws each carrier's own spectrogram bin over the carrier's centre (${mode})`, () => {
      const withFrames = {
        ...m,
        stft: { ...m.stft, frames: (m.samples - m.stft.window) / m.stft.hop + 1 },
      };
      const g = geometry(withFrames, 760, canvasHeight(withFrames, true), true);
      const r = stftRect(g, withFrames);
      expect(r).toBeDefined();
      if (!r) return;
      for (let k = 0; k < m.numCarriers; k++) {
        const column = g.left + ((stftBin(m, k) + 0.5) / m.stft.bins) * (g.right - g.left);
        const centre =
          g.left +
          (((m.firstBin + k) * m.binHz - g.fLow) / (g.fHigh - g.fLow)) * (g.right - g.left);
        expect(column).toBeCloseTo(centre, 6);
      }
    });

    it(`reads each carrier's level at its own spectrogram bin (${mode})`, () => {
      for (let k = 0; k < m.numCarriers; k++) expect(stftBin(m, k)).toBe(8 * (m.firstBin + k));
    });

    it(`answers the collapsed leader with its first symbol (${mode})`, () => {
      const g = geometry(m, 760, canvasHeight(m, false), false);
      const hz = (m.firstBin + 3) * m.binHz;
      const x = g.left + ((hz - g.fLow) / (g.fHigh - g.fLow)) * (g.right - g.left);
      expect(cellAt(g, m, x, g.top + 2)).toEqual({ symbol: 0, carrier: 3 });
    });

    it(`finds no cell outside the carriers or the plot (${mode})`, () => {
      const g = geometry(m, 760, canvasHeight(m, true), true);
      const y = (g.top + g.bottom) / 2;
      const below =
        g.left + (((m.firstBin - 1) * m.binHz - g.fLow) / (g.fHigh - g.fLow)) * (g.right - g.left);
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

describe("spectrogram rows", () => {
  const bins = 2;
  // Frame f reads f dB in bin 0 and -f dB in bin 1.
  const db = Float32Array.from(
    { length: 10 * bins },
    (_, i) => (i % 2 === 0 ? 1 : -1) * Math.floor(i / bins),
  );

  it("keeps the frames as they are when they fit", () => {
    const fit = fitRows(db, bins, 10, 3, 7);
    expect(fit.rows).toBe(7);
    expect(Array.from(fit.db)).toEqual(Array.from(db.subarray(3 * bins)));
  });

  it("gives each row the mean power of its frames, every frame used once", () => {
    const mean = (fs: number[], sign: number) =>
      10 * Math.log10(fs.reduce((s, f) => s + 10 ** ((sign * f) / 10), 0) / fs.length);
    const fit = fitRows(db, bins, 10, 0, 3);
    expect(fit.rows).toBe(3);
    // Frames 0 to 9 into 3 rows: the split is uneven, and frame 9 still counts.
    const want = [
      [0, 1, 2],
      [3, 4, 5],
      [6, 7, 8, 9],
    ].flatMap((fs) => [mean(fs, 1), mean(fs, -1)]);
    fit.db.forEach((d, i) => expect(d).toBeCloseTo(want[i], 4));
  });

  it("uses only the frames the meta counts", () => {
    const fit = fitRows(db, bins, 6, 0, 2);
    expect(Array.from(fit.db)).toEqual(
      Array.from(fitRows(db.subarray(0, 6 * bins), bins, 6, 0, 2).db),
    );
    expect(fitRows(db, bins, 6, 2, 7).db.length).toBe(4 * bins);
  });

  it("reads a steady level the same after fitting", () => {
    const flat = new Float32Array(40 * bins).fill(-12);
    fitRows(flat, bins, 40, 0, 6).db.forEach((d) => expect(d).toBeCloseTo(-12, 4));
  });
});

describe("burst palette", () => {
  const props: Record<string, string> = {
    "--burst-plot": "#002b36",
    "--burst-outline": "#eee8d5",
    "--burst-hatch": "#002b36",
    "--burst-trace": "#cb4b16",
    "--burst-leader": "#4a5f66",
    "--burst-preamble-a": "#6c71c4",
    "--burst-preamble-b": "#d33682",
    "--burst-pilot": "#fdf6e3",
    "--burst-header": "#268bd2",
    "--burst-payload": "#2aa198",
    "--tl-axis": "#586e75",
    "--text-muted": "#839496",
    "--fs-chart": "10px",
    "--font": "sans-serif",
    "--cmap-0": "#000000",
    "--cmap-1": "#ffffff",
  };
  const read = (over: Record<string, string>) => (name: string) => over[name] ?? props[name] ?? "";

  it("reads every colour and the colour map, and no colour for preamble A's empty carriers", () => {
    const p = parsePalette(read({}));
    if (typeof p === "string") throw new Error(p);
    expect(p.roles.pilot).toBe("#fdf6e3");
    expect(Object.keys(p.roles)).not.toContain("preamble-a-empty");
    expect(p.trace).toBe("#cb4b16");
    expect(p.font).toBe("10px sans-serif");
    expect(p.cmap).toEqual([
      [0, 0, 0],
      [255, 255, 255],
    ]);
  });

  it("refuses a palette with a missing colour, naming it", () => {
    expect(parsePalette(read({ "--burst-header": "" }))).toContain("--burst-header");
    expect(parsePalette(read({ "--burst-trace": "" }))).toContain("--burst-trace");
  });

  it("refuses an unreadable colour-map stop, naming it, and a map of one stop", () => {
    expect(parsePalette(read({ "--cmap-1": "white" }))).toContain("--cmap-1");
    expect(parsePalette(read({ "--cmap-1": "" }))).toContain("fewer than two");
  });
});
