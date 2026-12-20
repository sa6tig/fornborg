import data from "./baseline.json";

/// One recorded curve of vardeFM's `crates/vardefm-modem/perf/levels.toml`: the error rate
/// `rate[i]` at CNR `grid_db[i]`, dB, and `cnr_db`, the CNR where the rate crosses 10 %. A
/// level's rate counts codewords, a header curve's counts headers. `drive`: the transmit
/// level the curve was measured at; the header curve of a drive serves every level sent at it.
export type Curve = {
  mode: string;
  level: number;
  name: string;
  drive: number;
  cnr_db: number;
  grid_db: number[];
  rate: number[];
};

/// `web/src/baseline.json`, written by `tools/baseline.py` (`just baseline`) from the
/// vardeFM rev in `Cargo.toml`. `source` is the toml's own header; `commit` there is the
/// vardeFM commit that recorded the curves. The margins are `GATE_MARGIN_DB` and
/// `HEADER_MARGIN_DB` in vardeFM's `level_eval.rs`: how far, in dB, a re-recorded point may
/// move before vardeFM's own check fails.
export type Baseline = {
  vardefm_rev: string;
  gate_margin_db: number;
  header_margin_db: number;
  source: { commit: string; bursts: number; codewords: number; headers_per_burst: number };
  header: Curve[];
  level: Curve[];
};

export const baseline: Baseline = data;

/// The recorded level curves of `mode`, by level.
export function levelCurves(mode: string, b: Baseline = baseline): Curve[] {
  return b.level.filter((c) => c.mode === mode).sort((p, q) => p.level - q.level);
}

/// The recorded header curves of `mode`, one per drive.
export function headerCurves(mode: string, b: Baseline = baseline): Curve[] {
  return b.header.filter((c) => c.mode === mode);
}
