import { useSignal } from "@preact/signals";
import { useEffect, useRef } from "preact/hooks";
import { baseline, levelCurves } from "../baseline";
import { draw, HEIGHT, WIDTH } from "../components/tiles-draw";
import * as waterfall from "../components/waterfall-draw";
import * as engine from "../engine";
import {
  type Detector,
  DETECTORS,
  type FromWorker,
  type KneeEnd,
  type ProbeStep,
  type ProbeTrial,
} from "../messages";
import {
  CAP,
  CODEWORDS,
  CONFIDENCE,
  INTERVAL_TEXT,
  LEVEL_COUNT,
  LOOKS,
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
type Ran = { mode: string; detector: Detector; level: number; cnrDb: number; seed: number };

/// A knee search: its level's recorded point, dB, each run so far with its last step, in the
/// order probed, and how it ended, null while it runs.
type Search = {
  mode: string;
  detector: Detector;
  level: number;
  recordedDb: number;
  runs: waterfall.Live[];
  end: KneeEnd | null;
};

/// The recorded decoder-only point of `level` in `mode`, dB; undefined where none is recorded.
const recordedDb = (mode: string, level: number) =>
  levelCurves(mode).find((c) => c.level === level)?.cnr_db;

/// Finds the CNR at which the whole receiver loses one burst in ten, by repeating bursts through
/// the FM channel and counting how often the receiver loses them.
export function Sensitivity() {
  const mode = useSignal("narrow");
  const level = useSignal(2);
  /// vardeFM's default detector, so the knee is the receiver's as shipped.
  const detector = useSignal<Detector>("sc");
  /// The CNR of a manual run: the level's recorded point, then the knee once one is found.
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

  // The live point and a search's runs belong to their mode, level and detector, so they show
  // only while the pickers name them.
  const r = ran.value;
  const step = last.value;
  const k = search.value;
  const here = <T extends { mode: string; detector: Detector; level: number }>(
    x: T | undefined,
  ): x is T =>
    x !== undefined &&
    x.mode === mode.value &&
    x.detector === detector.value &&
    x.level === level.value;
  const point = !k && here(r) && step ? { cnrDb: r.cnrDb, step } : undefined;
  const shown = here(k) ? k : undefined;
  /// Whether the last run or search is of the picked mode, level and detector: its tiles and
  /// text, like its points on the chart, show only then, so none is read as another pick's.
  const current = k ? here(k) : r === undefined || here(r);
  useEffect(() => {
    if (svg.current) draw(svg.current, current ? trials.value : []);
  }, [trials.value, current]);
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
  }, [mode.value, detector.value, level.value, point?.cnrDb, point?.step, shown]);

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
      detector: detector.value,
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
    const at = { mode: mode.value, detector: detector.value, level: level.value, seed: seed.value };
    search.value = { ...at, recordedDb: around, runs: [], end: null };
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
        if (fresh) ran.value = { ...at, cnrDb: c };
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

  const names = levels.value ?? [];
  const running = busy.value !== undefined;
  const around = recordedDb(mode.value, level.value);
  const s = current ? last.value : undefined;
  const status = () => {
    if (error.value !== undefined) return `error: ${error.value}`;
    if (!current) return "";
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
    const text = kneeText(k.end, k.runs.at(-1)?.step);
    return k.end.kneeDb === null ? text : `${text}; ${offsetText(k.end.kneeDb, k.recordedDb)}`;
  };

  return (
    <>
      <p class="intro">
        vardeFM keeps a baseline for each mode and speed level: the CNR at which the level's error
        rate crosses {TARGET_TEXT}. The baselines say how much signal each level needs, and
        vardeFM's gate test fails when a change to the modem moves one. This page measures such a
        point live, for the whole receiver, and draws it beside vardeFM's recorded curves. Pick a
        mode and a level and press Find knee; one knee takes about 30 s to 2 min. The sections below
        the chart explain what is measured and how.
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
        <label>
          Detector
          <select
            value={detector}
            disabled={running}
            onChange={(e) => (detector.value = e.currentTarget.value as Detector)}
          >
            {DETECTORS.map((d) => (
              <option key={d.value} value={d.value}>
                {d.name}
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
              recorded: codeword error rate of the decoder alone, measured natively at vardeFM{" "}
              {baseline.source.commit}
            </span>
            <span class="gate">
              recorded point, &plusmn; {baseline.gate_margin_db} dB: how far a new measurement may
              move it before vardeFM's gate test fails
            </span>
            <span class="live-point">
              a run: FER of the whole receiver, {INTERVAL_TEXT}; hollow until decided, hatched if
              above {TARGET_TEXT}; a knee search numbers its runs
            </span>
            <span class="knee-line">knee: where the FER crosses {TARGET_TEXT}</span>
          </div>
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
          {k && current && (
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
          <div class="legend">
            <span class="data">received</span>
            <span class="failed">lost: header wrong or codewords failed</span>
            <span class="missed">missed: no burst returned</span>
          </div>
        </figcaption>
      </figure>
      <Explainer />
    </>
  );
}

/// "50, 100, 200 and 400": the trial counts at which a run looks at its tally.
const LOOKS_TEXT = `${LOOKS.slice(0, -1).join(", ")} and ${CAP}`;

/// What the page measures and how, in the order a visitor meets it.
function Explainer() {
  return (
    <div class="explainer">
      <section>
        <h2>One trial</h2>
        <p>
          A trial sends one burst through the simulated FM channel at the set CNR. The burst carries
          up to {CODEWORDS} codewords, and every trial draws its own data and noise. A fresh
          receiver hears the channel's audio as a sound card would deliver it. To receive the burst,
          it must first detect it in the noise, then decode its header, which names the speed level
          and the number of codewords, and then decode every codeword. A failure at any step loses
          the burst. Each tile shows one trial, in order: received; missed, when the receiver found
          no burst or could not decode its header; or lost, when it returned a wrong header or a
          codeword failed.
        </p>
        <p>
          CNR, the carrier-to-noise ratio, is how strong the signal is against the noise on the air,
          before the receiver demodulates it. The <a href="#/faq">FAQ</a> says more, and how it
          differs from SNR.
        </p>
      </section>
      <section>
        <h2>Frame error rate</h2>
        <p>
          The frame error rate (FER) is the share of bursts lost; here a frame is one burst. A burst
          is lost if any one of its codewords fails, so its FER is higher than the codeword error
          rate at the same CNR. The target is {TARGET_TEXT}, the same rate vardeFM records its
          codeword error rates at.
        </p>
      </section>
      <section>
        <h2>How sure a run is</h2>
        <p>
          A run repeats trials at one CNR. Losses come at random: 8 bursts lost in 100 does not mean
          the FER is 8 %, as it could well be 12 %. A run therefore keeps an interval that holds the
          true FER with high confidence and narrows as trials add up. It looks at its tally after{" "}
          {LOOKS_TEXT} trials, and stops at the first look where the whole interval lies below or
          above {TARGET_TEXT}. Each look is another chance to be wrong, so each uses a wide one, a{" "}
          {INTERVAL_TEXT}, which keeps the chance of a wrong verdict over all {LOOKS.length} looks
          at most about 5 %. A FER well above {TARGET_TEXT} is settled after {LOOKS[0]} trials, one
          well below after {LOOKS[1]}. One near {TARGET_TEXT} may not be settled after {CAP}: the
          run then ends undecided.
        </p>
      </section>
      <section>
        <h2>The knee</h2>
        <p>
          Plotted against CNR, a level's FER does not fall gently. It drops from almost every burst
          lost to almost none within a dB or two: the curve looks like a waterfall, and its bend is
          the knee. Here the knee is the CNR where the FER crosses {TARGET_TEXT}. Below it the level
          is of little use; a little above it, nearly every burst gets through. Each level has its
          own knee, and faster levels need more CNR.
        </p>
        <p>
          Find knee searches for it with runs. It starts at the level's recorded point, where the
          knee most likely is, and probes 0.25, 0.5, 1, 2 dB and so on away from it until a run's
          verdict flips; past 16 dB out it gives up and reports no knee. It then halves the gap
          between the highest CNR still above {TARGET_TEXT} and the lowest already below, until they
          are 0.25 dB apart, the spacing of vardeFM's own recorded points, and puts the knee halfway
          between. The chart numbers the runs in the order they ran. A run near the knee may end
          undecided: its FER is too close to {TARGET_TEXT} to tell. The search stops there, and the
          knee is only near that run's CNR: within a fraction of a step where the curve is steep,
          but up to about 1 dB where it falls slowly, as where missed bursts limit a level.
        </p>
      </section>
      <section>
        <h2>Recorded curves and live points</h2>
        <p>
          vardeFM builds its baselines natively. It sweeps a grid of CNRs with a fixed number of
          bursts at each and reads off where the error rate crosses {TARGET_TEXT}. These runs
          measure the decoder alone: each burst starts at its known position, the header is taken as
          known, and each codeword gets the first decoding pass only. The rate counts codewords. A
          level's recorded point is its curve's crossing; vardeFM's gate test fails if a new
          measurement moves it by more than {baseline.gate_margin_db} dB. The header gets a curve of
          its own, gated to {baseline.header_margin_db} dB, and at the low levels it fails before
          the payload does.
        </p>
        <p>
          A live point measures the whole receiver and counts bursts. The receiver must find the
          burst and decode its header, and every codeword must decode; on the other hand, at levels
          3 to 6 its later decoding passes repair some codewords the first pass leaves. So the gap
          between a knee and its recorded point is not a regression. Levels 0 and 1 sit farthest
          right of their recorded points because finding the burst and decoding its header limit
          them, not the code.
        </p>
      </section>
      <section>
        <h2>Detectors</h2>
        <p>
          The detector is how the receiver finds a burst in the noise. Schmidl-Cox, vardeFM's
          default, finds preamble A by its repeat halfway through, then confirms against preamble B.
          The matched filter compares the audio with the known preambles and finds weak bursts more
          often. The choice matters most where missed bursts limit a level.
        </p>
      </section>
      <section>
        <h2>Advanced</h2>
        <p>
          Advanced runs one CNR by hand: a single run with the same test, at the CNR the slider
          sets. After a knee search the slider holds the knee. The seed fixes every trial's data and
          noise, so the same settings give the same tiles again.
        </p>
      </section>
    </div>
  );
}
