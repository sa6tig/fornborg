import { useSignal } from "@preact/signals";
import { useEffect, useRef } from "preact/hooks";
import { Clip, stereo } from "../audio/clip";
import { FS, Player } from "../audio/player";
import { baseline, levelCurves } from "../baseline";
import { draw, HEIGHT, WIDTH } from "../components/tiles-draw";
import * as waterfall from "../components/waterfall-draw";
import * as engine from "../engine";
import type { FromWorker, KneeEnd, ProbeStep, ProbeTrial } from "../messages";
import {
  CAP,
  CODEWORDS,
  CONFIDENCE,
  INTERVAL_TEXT,
  LEVEL_COUNT,
  ferText,
  kneeText,
  offsetText,
  progressText,
  runsText,
  TARGET_TEXT,
  verdictText,
} from "../sensitivity";

/// Always 8 characters, so the label does not shift as the slider steps: two decimals, and a
/// figure space (as wide as a digit) in front of values below 10.
const cnrText = (db: number) => `${db.toFixed(2).padStart(5, "\u2007")} dB`;

/// The settings of a run, kept with it so its verdict names the CNR it ran at.
type Ran = { mode: string; level: number; cnrDb: number; seed: number };

/// A knee search: its level's recorded point, dB, each run so far with its last step, in the
/// order probed, and how it ended, null while it runs.
type Search = {
  mode: string;
  level: number;
  recordedDb: number;
  runs: waterfall.Live[];
  end: KneeEnd | null;
};

/// Real milliseconds between the batches of a clip handed to the player.
const CLIP_TICK_MS = 50;

/// The recorded decoder-only point of `level` in `mode`, dB; undefined where none is recorded.
const recordedDb = (mode: string, level: number) =>
  levelCurves(mode).find((c) => c.level === level)?.cnr_db;

/// Finds the CNR at which the whole receiver loses one burst in ten, by repeating bursts through
/// the FM channel and counting how often the receiver loses them.
export function Sensitivity() {
  const mode = useSignal("narrow");
  const level = useSignal(2);
  /// The CNR of a manual run and of the burst to hear: the level's recorded point, then the knee
  /// once one is found.
  const cnrDb = useSignal(recordedDb("narrow", 2) ?? 6);
  const seed = useSignal(1);
  const advanced = useSignal(false);
  /// The level names; undefined until the worker answers.
  const levels = useSignal<string[] | undefined>(undefined);
  const trials = useSignal<ProbeTrial[]>([]);
  const last = useSignal<ProbeStep | undefined>(undefined);
  const ran = useSignal<Ran | undefined>(undefined);
  /// What runs in the worker: a run at one CNR or a knee search; undefined for neither.
  const busy = useSignal<"run" | "knee" | undefined>(undefined);
  const search = useSignal<Search | undefined>(undefined);
  const stopped = useSignal(false);
  const error = useSignal<string | undefined>(undefined);
  /// Whether a clip is being fetched or played, and why the last one failed.
  const hearing = useSignal(false);
  const hearError = useSignal<string | undefined>(undefined);
  const run = useRef<number | undefined>(undefined);
  const live = useRef(true);
  const player = useRef<Player | undefined>(undefined);
  const clipTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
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
      clearTimeout(clipTimer.current);
      player.current?.close();
    };
  }, []);

  useEffect(() => {
    if (svg.current) draw(svg.current, trials.value);
  }, [trials.value]);

  // The live point and a search's runs belong to their mode and level, so they show only
  // while the pickers name them.
  const r = ran.value;
  const step = last.value;
  const k = search.value;
  const here = (x: { mode: string; level: number } | undefined) =>
    x !== undefined && x.mode === mode.value && x.level === level.value;
  const point = !k && here(r) && r && step ? { cnrDb: r.cnrDb, step } : undefined;
  const shown = here(k) ? k : undefined;
  useEffect(() => {
    if (!chart.current) return;
    waterfall.draw(chart.current, {
      levels: levelCurves(mode.value),
      level: level.value,
      recordedRate: baseline.target_rate,
      gateMarginDb: baseline.gate_margin_db,
      live: point,
      runs: shown?.runs,
      knee: shown?.end ?? undefined,
    });
  }, [mode.value, level.value, point?.cnrDb, point?.step, shown]);

  /// Clears what the last run or search showed, before a new one starts.
  const reset = () => {
    trials.value = [];
    last.value = undefined;
    error.value = undefined;
    stopped.value = false;
  };

  /// Passes on the errors of run or search `id`; any other message goes to `on`.
  const handle = (on: (m: FromWorker) => void) => (m: FromWorker) => {
    if (m.id !== run.current) return;
    if (m.kind === "error") {
      error.value = m.message;
      ended();
    } else {
      on(m);
    }
  };

  const start = () => {
    const request = {
      mode: mode.value,
      level: level.value,
      cnrDb: cnrDb.value,
      seed: seed.value,
    };
    ran.value = request;
    search.value = undefined;
    reset();
    busy.value = "run";
    run.current = engine.probe(
      request,
      handle((m) => {
        if (m.kind !== "trial") return;
        trials.value = [...trials.value, m.step.trial];
        last.value = m.step;
        if (m.step.verdict !== null) ended();
      }),
    );
  };

  const findKnee = () => {
    const around = recordedDb(mode.value, level.value);
    if (around === undefined) return;
    const at = { mode: mode.value, level: level.value, seed: seed.value };
    search.value = { mode: at.mode, level: at.level, recordedDb: around, runs: [], end: null };
    ran.value = undefined;
    reset();
    busy.value = "knee";
    run.current = engine.findKnee(
      { ...at, aroundDb: around },
      handle((m) => {
        const s = search.value;
        if (m.kind !== "knee" || !s) return;
        const { cnrDb: c, step: st, end } = m.step;
        // A run's first trial starts the next CNR: a new point, and its own tiles.
        const fresh = st.trials === 1;
        const runs = fresh
          ? [...s.runs, { cnrDb: c, step: st }]
          : [...s.runs.slice(0, -1), { cnrDb: c, step: st }];
        search.value = { ...s, runs, end };
        ran.value = { ...at, cnrDb: c };
        trials.value = fresh ? [st.trial] : [...trials.value, st.trial];
        last.value = st;
        if (end !== null) {
          ended();
          if (end.kneeDb !== null) cnrDb.value = end.kneeDb;
        }
      }),
    );
  };

  /// Picks a mode and level; the CNR moves to the level's recorded point.
  const pick = (m: string, l: number) => {
    mode.value = m;
    level.value = l;
    const db = recordedDb(m, l);
    if (db !== undefined) cnrDb.value = db;
  };

  const ended = () => {
    busy.value = undefined;
    run.current = undefined;
  };

  const stop = () => {
    if (run.current === undefined) return;
    engine.stopProbe(run.current);
    stopped.value = true;
    ended();
  };

  /// Makes the player if there is none: in a click handler, so the browser lets it play.
  const startPlayer = (): Player | undefined => {
    if (player.current) return player.current;
    const fail = (err: unknown) => {
      hearError.value = err instanceof Error ? err.message : String(err);
      hearing.value = false;
      clearTimeout(clipTimer.current);
      player.current?.close();
      player.current = undefined;
    };
    try {
      const p = new Player();
      p.onError = (err) => {
        if (player.current === p) fail(err);
      };
      p.ready.catch((err: unknown) => {
        if (player.current === p) fail(err);
      });
      player.current = p;
      return p;
    } catch (err) {
      fail(err);
      return undefined;
    }
  };

  /// Plays the first trial's burst at the picked level, CNR and seed, as its receiver hears it.
  const hear = () => {
    const p = startPlayer();
    if (!p) return;
    // The pacing clock starts only once the worklet is loaded and the context runs: batches
    // queued before then would reach the player together and cost the burst its start.
    const ready = Promise.all([p.ready, p.resume()]);
    hearing.value = true;
    hearError.value = undefined;
    const request = { mode: mode.value, level: level.value, cnrDb: cnrDb.value, seed: seed.value };
    engine.hear(request).then(
      (mono) =>
        ready.then(
          () => {
            if (live.current && player.current === p) play(p, mono);
          },
          // A player that fails to load reports through `onError`.
          () => {},
        ),
      (err: unknown) => {
        if (!live.current) return;
        hearError.value = err instanceof Error ? err.message : String(err);
        hearing.value = false;
      },
    );
  };

  const play = (p: Player, mono: Float32Array) => {
    p.flush();
    const clip = new Clip(stereo(mono), FS);
    const t0 = performance.now();
    const tick = () => {
      const elapsed = (performance.now() - t0) / 1000;
      const batch = clip.next(elapsed);
      if (batch) p.play(batch);
      if (!clip.done) {
        clipTimer.current = setTimeout(tick, CLIP_TICK_MS);
        return;
      }
      p.drain();
      clipTimer.current = setTimeout(
        () => (hearing.value = false),
        Math.max(0, clip.seconds - elapsed) * 1000,
      );
    };
    tick();
  };

  const names = levels.value ?? [];
  const running = busy.value !== undefined;
  const around = recordedDb(mode.value, level.value);
  const s = last.value;
  const status = () => {
    if (error.value !== undefined) return `error: ${error.value}`;
    if (!s) {
      if (running) return "Building the modem...";
      return stopped.value && (ran.value || search.value) ? "stopped before a verdict" : "";
    }
    if (!ran.value) return "";
    if (s.verdict !== null) return verdictText(s.verdict, ran.value.cnrDb, s.trials);
    return stopped.value ? "stopped before a verdict" : progressText(s.trials);
  };
  const found = () => {
    if (!k) return "";
    if (k.end === null) {
      if (error.value !== undefined) return "knee search failed";
      return stopped.value ? "knee search stopped" : "finding the knee...";
    }
    const text = kneeText(k.end, k.recordedDb);
    return k.end.kneeDb === null ? text : `${text}; ${offsetText(k.end.kneeDb, k.recordedDb)}`;
  };

  return (
    <>
      <p class="intro">
        Find knee looks for the CNR at which the whole receiver loses {TARGET_TEXT} of bursts, at
        the picked mode and level. It starts around the level's recorded point and halves the CNR
        range with a run at each step, until the crossing is pinned to 0.25 dB. One knee takes about
        30 s to 2 min. A run sends one burst per trial, up to {CODEWORDS} codewords with their own
        data and noise, through the FM channel into a fresh receiver. Finding the burst, decoding
        its header and every decoding pass all count: a trial succeeds only if the receiver returns
        the header and every codeword as sent. A run stops once it can tell whether the frame error
        rate is below or above {TARGET_TEXT}, or after {CAP} trials. Hear it plays one trial's burst
        as the receiver hears it. Advanced runs one CNR by hand.
      </p>
      <div class="controls">
        <label>
          Mode
          <select
            value={mode}
            disabled={running}
            onChange={(e) => pick(e.currentTarget.value, level.value)}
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
            onChange={(e) => pick(mode.value, Number(e.currentTarget.value))}
          >
            {Array.from({ length: LEVEL_COUNT }, (_, i) => (
              <option key={i} value={i}>
                {names[i] ? `${i}: ${names[i]}` : i}
              </option>
            ))}
          </select>
        </label>
        <div class="actions">
          <button
            aria-expanded={advanced.value}
            aria-controls="sensitivity-advanced"
            onClick={() => (advanced.value = !advanced.value)}
          >
            Advanced
          </button>
          <button onClick={hear} disabled={hearing.value}>
            {hearing.value ? "Playing..." : `Hear it at ${cnrDb.value.toFixed(2)} dB`}
          </button>
          <button
            class="primary"
            onClick={busy.value === "knee" ? stop : findKnee}
            disabled={busy.value === "run" || around === undefined}
          >
            {busy.value === "knee" ? "Stop" : "Find knee"}
          </button>
        </div>
      </div>
      {advanced.value && (
        <div class="controls" id="sensitivity-advanced">
          <label>
            CNR
            <span class="range">
              <input
                type="range"
                min="0"
                max="30"
                step="any"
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
            <button onClick={busy.value === "run" ? stop : start} disabled={busy.value === "knee"}>
              {busy.value === "run" ? "Stop" : "Run at this CNR"}
            </button>
          </div>
        </div>
      )}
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
            <span class="gate">
              recorded {waterfall.rateText(baseline.target_rate)} point, &plusmn;{" "}
              {baseline.gate_margin_db} dB, the margin vardeFM checks it to
            </span>
            <span class="live-point">
              a run: burst error rate of the whole receiver, {INTERVAL_TEXT}; hollow until decided,
              hatched if above {TARGET_TEXT}; a knee search numbers its runs
            </span>
            <span class="knee-line">
              knee: where the whole receiver loses {TARGET_TEXT} of bursts
            </span>
          </div>
          <p class="note">
            The live point and the curves measure different things, so the gap between them is not a
            regression: a burst is lost if the receiver misses it, gets its header wrong or loses
            any of its {CODEWORDS} codewords. Levels 0 and 1 sit farthest right of their recorded
            point because finding the burst and decoding its header limit them, not the code.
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
          {k && (
            <p class="probe-status">
              <span class={k.end ? "verdict" : undefined}>{found()}</span>
              {k.runs.length > 0 && <span class="runs">{runsText(k.runs)}</span>}
            </p>
          )}
          <p class="probe-status">
            {s && <span class="fer">{ferText(s)}</span>}
            <span class={s?.verdict ? "verdict" : undefined}>{status()}</span>
            {(s?.verdict === "below" || s?.verdict === "above") && (
              <span class="confidence">{CONFIDENCE}</span>
            )}
          </p>
          {hearError.value !== undefined && (
            <p class="probe-status">sound failed: {hearError.value}</p>
          )}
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
