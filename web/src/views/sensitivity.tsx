import { useSignal } from "@preact/signals";
import { useEffect, useRef } from "preact/hooks";
import { baseline, headerCurves, levelCurves } from "../baseline";
import { draw, HEIGHT, WIDTH } from "../components/tiles-draw";
import * as waterfall from "../components/waterfall-draw";
import * as engine from "../engine";
import type { ProbeStep, ProbeTrial } from "../messages";
import {
  CAP,
  CODEWORDS,
  CONFIDENCE,
  INTERVAL_TEXT,
  LEVEL_COUNT,
  ferText,
  progressText,
  TARGET_TEXT,
  verdictText,
} from "../sensitivity";

/// Always 8 characters, so the label does not shift as the slider steps: two decimals, and a
/// figure space (as wide as a digit) in front of values below 10.
const cnrText = (db: number) => `${db.toFixed(2).padStart(5, "\u2007")} dB`;

/// The settings of a run, kept with it so its verdict names the CNR it ran at.
type Ran = { mode: string; level: number; cnrDb: number; seed: number };

/// Repeats one burst through the FM channel and counts how often the whole receiver loses it.
export function Sensitivity() {
  const mode = useSignal("narrow");
  const level = useSignal(2);
  const cnrDb = useSignal(6);
  const seed = useSignal(1);
  /// The level names; undefined until the worker answers.
  const levels = useSignal<string[] | undefined>(undefined);
  const trials = useSignal<ProbeTrial[]>([]);
  const last = useSignal<ProbeStep | undefined>(undefined);
  const ran = useSignal<Ran | undefined>(undefined);
  const running = useSignal(false);
  const stopped = useSignal(false);
  const error = useSignal<string | undefined>(undefined);
  const run = useRef<number | undefined>(undefined);
  const live = useRef(true);
  const svg = useRef<SVGSVGElement>(null);
  const chart = useRef<SVGSVGElement>(null);

  useEffect(() => {
    live.current = true;
    engine.levels().then(
      (names) => {
        if (live.current) levels.value = names;
      },
      // The picker numbers the levels without names.
      () => {},
    );
    return () => {
      live.current = false;
      if (run.current !== undefined) engine.stopProbe(run.current);
    };
  }, []);

  useEffect(() => {
    if (svg.current) draw(svg.current, trials.value);
  }, [trials.value]);

  // The live point belongs to the run's mode and level, so it shows only while the
  // pickers name them.
  const r = ran.value;
  const step = last.value;
  const point =
    r && step && r.mode === mode.value && r.level === level.value
      ? { cnrDb: r.cnrDb, step }
      : undefined;
  useEffect(() => {
    if (!chart.current) return;
    waterfall.draw(chart.current, {
      levels: levelCurves(mode.value),
      headers: headerCurves(mode.value),
      level: level.value,
      gateMarginDb: baseline.gate_margin_db,
      headerMarginDb: baseline.header_margin_db,
      live: point,
    });
  }, [mode.value, level.value, point?.cnrDb, point?.step]);

  const start = () => {
    const request = {
      mode: mode.value,
      level: level.value,
      cnrDb: cnrDb.value,
      seed: seed.value,
    };
    ran.value = request;
    trials.value = [];
    last.value = undefined;
    error.value = undefined;
    stopped.value = false;
    running.value = true;
    const id = engine.probe(request, (m) => {
      if (m.id !== run.current) return;
      if (m.kind === "trial") {
        trials.value = [...trials.value, m.step.trial];
        last.value = m.step;
        if (m.step.verdict !== null) ended();
      } else if (m.kind === "error") {
        error.value = m.message;
        ended();
      }
    });
    run.current = id;
  };

  const ended = () => {
    running.value = false;
    run.current = undefined;
  };

  const stop = () => {
    if (run.current === undefined) return;
    engine.stopProbe(run.current);
    stopped.value = true;
    ended();
  };

  const names = levels.value ?? [];
  const s = last.value;
  const status = () => {
    if (error.value !== undefined) return `error: ${error.value}`;
    if (!ran.value) return "";
    if (!s) {
      if (running.value) return "Building the modem...";
      return stopped.value ? "stopped before a verdict" : "";
    }
    if (s.verdict !== null) return verdictText(s.verdict, ran.value.cnrDb, s.trials);
    return stopped.value ? "stopped before a verdict" : progressText(s.trials);
  };

  return (
    <>
      <p class="intro">
        A frame error is a burst that does not arrive whole. Each trial sends one burst of up to{" "}
        {CODEWORDS} codewords, with its own data and noise, through the FM channel at the chosen CNR
        into a fresh receiver. The whole receiver counts: finding the burst, decoding its header,
        and every decoding pass. A trial succeeds only if the receiver returns the header and every
        codeword as sent. A run stops once it can tell whether the frame error rate is below or
        above {TARGET_TEXT}, or after {CAP} trials.
      </p>
      <div class="controls">
        <label>
          Mode
          <select
            value={mode}
            disabled={running}
            onChange={(e) => (mode.value = e.currentTarget.value)}
          >
            <option value="narrow">narrow</option>
            <option value="wide">wide</option>
          </select>
        </label>
        <label>
          Speed level
          <select
            value={level}
            disabled={running}
            onChange={(e) => (level.value = Number(e.currentTarget.value))}
          >
            {Array.from({ length: LEVEL_COUNT }, (_, i) => (
              <option key={i} value={i}>
                {names[i] ? `${i}: ${names[i]}` : i}
              </option>
            ))}
          </select>
        </label>
        <label>
          CNR
          <span class="range">
            <input
              type="range"
              min="0"
              max="30"
              step="0.25"
              value={cnrDb}
              disabled={running}
              onInput={(e) => (cnrDb.value = Number(e.currentTarget.value))}
            />
            <output>{cnrText(cnrDb.value)}</output>
          </span>
        </label>
        <label>
          Seed
          <input
            class="seed"
            type="number"
            min="0"
            max="4294967295"
            step="1"
            value={seed}
            disabled={running}
            onChange={(e) => {
              const n = Number(e.currentTarget.value);
              if (Number.isInteger(n) && n >= 0 && n <= 0xffffffff) seed.value = n;
              else e.currentTarget.value = String(seed.value);
            }}
          />
        </label>
        <div class="actions">
          <button class="primary" onClick={running.value ? stop : start}>
            {running.value ? "Stop" : "Run"}
          </button>
        </div>
      </div>
      <figure class="card waterfall-card">
        <svg
          ref={chart}
          class="waterfall"
          viewBox={`0 0 ${waterfall.WIDTH} ${waterfall.HEIGHT}`}
          width={waterfall.WIDTH}
          height={waterfall.HEIGHT}
          aria-label={`Error rate against CNR for each ${mode.value} level`}
        />
        <figcaption>
          <div class="legend">
            <span class="recorded">
              recorded: codeword error rate of the decoder only (burst position known, first
              decoding pass), measured natively at vardeFM {baseline.source.commit}
            </span>
            <span class="recorded-header">
              recorded: header error rate, one curve per drive; the picked level's curve and the
              header curve of its drive stand out
            </span>
            <span class="gate">
              recorded 10 % point, &plusmn; {baseline.gate_margin_db} dB (header &plusmn;{" "}
              {baseline.header_margin_db} dB), the margin vardeFM checks it to
            </span>
            <span class="live-point">
              this run: burst error rate of the whole receiver, {INTERVAL_TEXT}; hatched if above{" "}
              {TARGET_TEXT}
            </span>
          </div>
          <p class="note">
            The live point and the curves measure different things, so the gap between them is not a
            regression: a burst is lost if the receiver misses it, gets its header wrong or loses
            any of its {CODEWORDS} codewords. Levels 0 and 1 sit farthest right of their recorded
            point because finding the burst and decoding its header limit them, not the code: narrow
            level 0 still loses about 45 % of bursts 1 dB above it.
          </p>
        </figcaption>
      </figure>
      <figure class="card probe">
        <svg
          ref={svg}
          class="tiles"
          viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
          width={WIDTH}
          height={HEIGHT}
          aria-label="One tile per trial, in order"
        />
        <figcaption>
          <p class="probe-status">
            {s && <span class="fer">{ferText(s)}</span>}
            <span class={s?.verdict ? "verdict" : undefined}>{status()}</span>
            {(s?.verdict === "below" || s?.verdict === "above") && (
              <span class="confidence">{CONFIDENCE}</span>
            )}
          </p>
          <div class="legend">
            <span class="data">received</span>
            <span class="failed">lost: header wrong or codewords failed</span>
            <span class="missed">missed: no burst returned</span>
          </div>
        </figcaption>
      </figure>
    </>
  );
}
