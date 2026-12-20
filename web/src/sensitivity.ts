import type { KneeEnd, ProbeStep, Verdict } from "./messages";

// The test `the_page_s_copies_of_the_probe_constants_match_the_core` in
// crates/fornborg-wasm/src/lib.rs pins the core values these copies hold.

/// Mirrors `TARGET_FER` in `crates/fornborg-core/src/sensitivity.rs`, for the page's text;
/// the verdict itself comes from the core.
export const TARGET_FER = 0.1;
/// Mirrors `LOOKS` in `crates/fornborg-core/src/sensitivity.rs`: the trial counts at
/// which a run checks its tally. The last is the cap.
export const LOOKS = [50, 100, 200, 400];
/// Mirrors `CODEWORDS` in `crates/fornborg-core/src/sensitivity.rs`: the most codewords
/// in one trial's burst.
export const CODEWORDS = 4;
/// Mirrors `LEVELS.len()` in vardeFM's `vardefm-modem`: the picker numbers this many
/// levels until the worker has named them.
export const LEVEL_COUNT = 7;
/// The most trials a run takes.
export const CAP = LOOKS[LOOKS.length - 1];

/// `x` as a percentage with one decimal, without the sign.
const pct = (x: number) => (x * 100).toFixed(1);

/// The confidence of the interval at each check: `Z` in
/// `crates/fornborg-core/src/sensitivity.rs` (2.498, pinned with the other copies) splits
/// 5 % over the checks.
export const INTERVAL_TEXT = `${(100 - 5 / LOOKS.length).toFixed(2)} % interval`;

/// "FER 7.9 %, 98.75 % interval [5.0, 12.1], n = 240": the run's frame error rate so far
/// and the interval its verdict is checked against.
export function ferText(s: Pick<ProbeStep, "trials" | "lost" | "lo" | "hi">): string {
  const fer = s.trials > 0 ? s.lost / s.trials : 0;
  return `FER ${pct(fer)} %, ${INTERVAL_TEXT} [${pct(s.lo)}, ${pct(s.hi)}], n = ${s.trials}`;
}

/// The target frame error rate as the page writes it: "10 %".
export const TARGET_TEXT = `${pct(TARGET_FER).replace(/\.0$/, "")} %`;

/// What a verdict says about the run at `cnrDb`, dB, after `trials` trials.
export function verdictText(verdict: Verdict, cnrDb: number, trials: number): string {
  const at = `${cnrDb.toFixed(2)} dB`;
  switch (verdict) {
    case "below":
      return `FER < ${TARGET_TEXT} at ${at}`;
    case "above":
      return `FER > ${TARGET_TEXT} at ${at}`;
    case "undecided":
      return `undecided at ${trials} trials`;
  }
}

/// The first look after `trials` trials; undefined at or past the cap.
export function nextLook(trials: number): number | undefined {
  return LOOKS.find((n) => n > trials);
}

/// What the page says while a run has no verdict yet.
export function progressText(trials: number): string {
  const next = nextLook(trials);
  return next === undefined ? "no verdict" : `no verdict yet: next check at n = ${next}`;
}

/// How sure a verdict of below or above is.
export const CONFIDENCE = `95 % confidence overall (checked at n = ${LOOKS.join(", ")})`;

/// Where `db` lies from the recorded point `recordedDb`: "0.83 dB right of the recorded point
/// (5.42 dB)", right meaning a higher CNR.
export function offsetText(db: number, recordedDb: number): string {
  const off = db - recordedDb;
  const side = off >= 0 ? "right" : "left";
  return `${Math.abs(off).toFixed(2)} dB ${side} of the recorded point (${recordedDb.toFixed(2)} dB)`;
}

/// What a knee search found. `last` is the tally of its last run, which an undecided end
/// quotes: its rate only says the knee is near, not how near.
export function kneeText(k: KneeEnd, last: { lost: number; trials: number } | undefined): string {
  const db = (x: number | null) => `${(x ?? NaN).toFixed(2)} dB`;
  switch (k.end) {
    case "crossing":
      return `knee at ${db(k.kneeDb)}: FER > ${TARGET_TEXT} at ${db(k.loDb)}, < ${TARGET_TEXT} at ${db(k.hiDb)}`;
    case "undecided":
      return (
        `knee near ${db(k.kneeDb)}, not pinned: FER there ` +
        (last ? `${pct(last.lost / last.trials)} %, ` : "") +
        `not told apart from ${TARGET_TEXT} in ${CAP} trials`
      );
    case "beyond":
      return k.loDb !== null
        ? `no knee found: FER > ${TARGET_TEXT} up to ${db(k.loDb)}`
        : `no knee found: FER < ${TARGET_TEXT} down to ${db(k.hiDb)}`;
  }
}

/// A knee search's runs so far, numbered as the chart numbers them: "1: 7.50 dB < 10 %, 2: 5.50
/// dB > 10 %, 3: 6.50 dB ...", the last still running.
export function runsText(runs: { cnrDb: number; step: Pick<ProbeStep, "verdict"> }[]): string {
  const mark = (v: Verdict | null) => {
    switch (v) {
      case null:
        return "...";
      case "below":
        return `< ${TARGET_TEXT}`;
      case "above":
        return `> ${TARGET_TEXT}`;
      case "undecided":
        return "undecided";
    }
  };
  return runs
    .map((r, i) => `${i + 1}: ${r.cnrDb.toFixed(2)} dB ${mark(r.step.verdict)}`)
    .join(", ");
}
