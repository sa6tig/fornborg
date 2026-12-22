import { useSignal } from "@preact/signals";
import { useEffect, useRef } from "preact/hooks";
import { Player } from "../audio/player";
import { Log } from "../components/log";
import { Timeline } from "../components/timeline";
import { height } from "../components/timeline-draw";
import { type Controls, loadDefaults, toConfig } from "../controls";
import * as engine from "../engine";
import { goodputLines } from "../goodput";
import { type End, Hold, type Released, STALL_MS } from "../hold";
import {
  type Detector,
  type JsEvent,
  DETECTORS,
  type ScenarioInfo,
  sendsAudio,
  type Stations,
} from "../messages";

/// The speed slider's steps, simulated seconds per real second; 0 = as fast as possible.
const SPEEDS = [1, 2, 5, 10, 0];
const speedText = (speed: number) => (speed > 0 ? `${speed}x` : "max");

/// Always 7 characters, so the label does not shift as the slider steps: one decimal, and a
/// figure space (as wide as a digit) in front of values below 10.
const cnrText = (db: number) => `${db.toFixed(1).padStart(4, "\u2007")} dB`;

/// The sound control's choices. Stereo puts A's transmissions left and B's right.
type SoundChoice = "off" | "mono" | "stereo";
const SOUND_CHOICES: SoundChoice[] = ["off", "mono", "stereo"];

/// The scenario the page opens on: its first run already shows losses.
const FIRST_SCENARIO = "marginal";

/// A scenario played by vardeFM stations; its defaults load into the controls when picked.
export function NetSim() {
  /// Undefined until the worker has listed them.
  const scenarios = useSignal<ScenarioInfo[] | undefined>(undefined);
  const scenario = useSignal<ScenarioInfo | undefined>(undefined);
  /// Seed and fading have no control: they are always the picked scenario's.
  const controls: Controls = {
    mode: useSignal("narrow"),
    seed: useSignal(1),
    cnrDb: useSignal(4),
    fading: useSignal<string | null>(null),
    detector: useSignal<Detector>("sc"),
  };
  const { mode, cnrDb, seed, fading, detector } = controls;
  const speed = useSignal(1);
  const running = useSignal(false);
  const lines = useSignal<string[]>([]);
  const events = useSignal<JsEvent[]>([]);
  /// The stations of the run that made `events`; undefined before the first run.
  const ran = useSignal<Stations | undefined>(undefined);
  const now = useSignal(0);
  const sound = useSignal<SoundChoice>("off");
  const soundOn = () => sound.value !== "off";
  const session = useRef<number | undefined>(undefined);
  /// Why the scenarios could not be listed; undefined while they load or once they have.
  const listError = useSignal<string | undefined>(undefined);
  /// False once the view has unmounted, so a late answer is dropped.
  const live = useRef(true);
  /// Made on the first click that turns the sound on, and kept for the life of the view.
  const player = useRef<Player | undefined>(undefined);

  /// Asks the worker for the scenarios; on failure the picker offers to ask again.
  const listScenarios = () => {
    listError.value = undefined;
    engine.scenarios().then(
      (list) => {
        if (!live.current) return;
        scenarios.value = list;
        const first = list.find((s) => s.name === FIRST_SCENARIO);
        if (!first) print(`error: no scenario "${FIRST_SCENARIO}" to open on`);
        const shown = first ?? list.at(0);
        if (shown) pick(shown);
      },
      (err: unknown) => {
        if (live.current) listError.value = err instanceof Error ? err.message : String(err);
      },
    );
  };

  useEffect(() => {
    live.current = true;
    listScenarios();
    // Held events must not wait for sound that never comes: a suspended or
    // interrupted context, or a run that ended before its audio reached the player.
    const watchdog = setInterval(() => {
      if (hold.current.stalled(performance.now())) releaseAll();
    }, STALL_MS / 4);
    return () => {
      live.current = false;
      clearInterval(watchdog);
      if (session.current !== undefined) engine.close(session.current);
      player.current?.close();
    };
  }, []);

  /// Loads the scenario's defaults into the controls, over whatever they held.
  const pick = (s: ScenarioInfo) => {
    scenario.value = s;
    loadDefaults(controls, s.defaults);
  };

  const print = (...more: string[]) => {
    lines.value = [...lines.value, ...more];
  };

  /// Events and the end wait here while the sound plays, so they show as they are heard.
  const hold = useRef(new Hold());
  /// Simulated time the worker has reached, seconds.
  const reached = useRef(0);
  const holding = () => sendsAudio(speed.value, soundOn()) && player.current !== undefined;

  const show = (r: Released) => {
    if (r.events.length > 0) {
      events.value = [...events.value, ...r.events];
      print(...r.events.map((ev) => ev.text));
    }
    if (r.end) finish(r.end);
  };

  const names = () => ran.value?.names ?? [];

  const finish = (m: End) => {
    print(
      `${m.state}: ${m.simS.toFixed(2)} s simulated in ${(m.ms / 1000).toFixed(2)} s, ` +
        `${(m.simS / (m.ms / 1000)).toFixed(1)}x real time`,
      ...goodputLines(events.value, m.simS, names()),
    );
    ended();
  };

  const ended = () => {
    running.value = false;
    session.current = undefined;
    player.current?.flush();
  };

  /// Closes the run where the worker has reached and sums it up there. What the sound
  /// had not yet played shows at once.
  const stop = () => {
    if (session.current === undefined) return;
    engine.close(session.current);
    releaseAll();
    // The run may have ended already, its end held for the sound; releasing it finished the run.
    if (!running.value) return;
    print(
      `stopped: ${reached.current.toFixed(2)} s simulated`,
      ...goodputLines(events.value, reached.current, names()),
    );
    ended();
  };

  /// Shows everything held, at once: the sound has stopped following the run.
  const releaseAll = () => {
    show(hold.current.releaseAll());
    now.value = reached.current;
  };

  const played = (t: number) => {
    if (!holding()) return;
    now.value = Math.min(Math.max(now.value, t), reached.current);
    show(hold.current.release(t, performance.now()));
  };

  const run = () => {
    if (!scenario.value) return;
    running.value = true;
    lines.value = [];
    events.value = [];
    ran.value = scenario.value.stations;
    now.value = 0;
    reached.current = 0;
    hold.current.clear();
    player.current?.flush();
    print(
      `scenario ${scenario.value.name}, mode ${mode.value}, CNR ${cnrDb.value} dB, ` +
        `fading ${fading.value ?? "none"}, detector ${detector.value}, seed ${seed.value}, ` +
        `speed ${speedText(speed.value)}, building modem...`,
    );
    const config = toConfig(controls, scenario.value.name, speed.value, soundOn());
    session.current = engine.open(config, (m) => {
      switch (m.kind) {
        case "built":
          print(`modem built in ${m.ms.toFixed(0)} ms`);
          break;
        case "events":
          reached.current = m.now;
          if (holding()) {
            hold.current.push(m.events, performance.now());
          } else {
            show({ events: m.events });
            now.value = m.now;
          }
          break;
        case "audio":
          if (soundOn()) player.current?.play(m);
          break;
        case "end":
          if (holding()) {
            hold.current.finish(m, performance.now());
            player.current?.drain();
          } else {
            finish(m);
          }
          break;
        case "error":
          releaseAll();
          print(`error: ${m.message}`);
          ended();
          break;
      }
    });
  };

  const changeSpeed = (value: number) => {
    if (value === speed.value) return;
    const leaving = sendsAudio(speed.value, true) && !sendsAudio(value, true);
    speed.value = value;
    if (leaving) {
      releaseAll();
      player.current?.flush();
    } else if (sendsAudio(value, true)) {
      player.current?.setRate(value);
    }
    if (session.current === undefined) return;
    engine.setSpeed(session.current, value);
    print(`speed ${speedText(value)}`);
  };

  /// Mono and stereo switch in the player alone: the worker always sends both channels.
  const changeSound = (choice: SoundChoice) => {
    const on = choice !== "off";
    const changed = on !== soundOn();
    sound.value = choice;
    if (on) player.current?.setMono(choice === "mono");
    if (changed && on) {
      if (!startPlayer()) return;
      player.current?.resume();
    } else if (changed) {
      releaseAll();
      player.current?.flush();
    }
    if (session.current === undefined) return;
    if (changed) engine.setSound(session.current, on);
    print(`sound ${choice}`);
  };

  /// Makes the player if there is none; on failure, says why and turns the sound off.
  const startPlayer = () => {
    if (player.current) return true;
    const fail = (err: unknown) => {
      print(`sound failed: ${err instanceof Error ? err.message : String(err)}`);
      sound.value = "off";
      releaseAll();
      player.current?.close();
      player.current = undefined;
      if (session.current !== undefined) engine.setSound(session.current, false);
    };
    try {
      const p = new Player();
      p.onError = (err) => {
        if (player.current === p) fail(err);
      };
      p.onPlayed = played;
      p.setMono(sound.value === "mono");
      if (sendsAudio(speed.value, true)) p.setRate(speed.value);
      player.current = p;
      p.ready.catch((err: unknown) => {
        if (player.current === p) fail(err);
      });
      return true;
    } catch (err) {
      fail(err);
      return false;
    }
  };

  // A run's events stay drawn with its stations after another scenario is picked.
  const drawn = events.value.length > 0 ? ran.value : scenario.value?.stations;

  return (
    <>
      <p class="intro">
        vardeFM stations play a scenario over a simulated FM channel. Picking a scenario loads its
        defaults. The sound is what a receiver on the channel hears; in stereo, A is left, B is
        right and any other station is in the centre.
      </p>
      <div class="controls">
        <div class="scenario">
          <label>
            Scenario
            <select
              value={scenario.value?.name ?? ""}
              disabled={running.value || !scenarios.value}
              onChange={(e) => {
                const s = scenarios.value?.find((x) => x.name === e.currentTarget.value);
                if (s) pick(s);
              }}
            >
              {(scenarios.value ?? []).map((s) => (
                <option key={s.name} value={s.name}>
                  {s.name}
                </option>
              ))}
            </select>
          </label>
          {listError.value === undefined ? (
            <p class="description">{scenario.value?.description ?? "Loading the scenarios..."}</p>
          ) : (
            <p class="description">
              The scenarios could not be listed: {listError.value}{" "}
              <button onClick={listScenarios}>Retry</button>
            </p>
          )}
        </div>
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
          CNR
          <span class="range">
            <input
              type="range"
              min="0"
              max="30"
              step="0.5"
              value={cnrDb}
              disabled={running}
              onInput={(e) => (cnrDb.value = Number(e.currentTarget.value))}
            />
            <output>{cnrText(cnrDb.value)}</output>
          </span>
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
        <label>
          Speed
          <span class="range">
            <input
              type="range"
              min="0"
              max={SPEEDS.length - 1}
              step="1"
              value={SPEEDS.indexOf(speed.value)}
              onInput={(e) => changeSpeed(SPEEDS[Number(e.currentTarget.value)])}
            />
            <output>{speedText(speed.value)}</output>
          </span>
        </label>
        <div class="field" role="radiogroup" aria-labelledby="sound-label">
          <span id="sound-label">Sound at 1x and 2x</span>
          <span class="check">
            {SOUND_CHOICES.map((choice) => (
              <label key={choice}>
                <input
                  type="radio"
                  name="sound"
                  value={choice}
                  checked={choice === sound.value}
                  onChange={() => changeSound(choice)}
                />
                {choice}
              </label>
            ))}
          </span>
        </div>
        <div class="actions">
          <button
            class="primary"
            onClick={running.value ? stop : run}
            disabled={!running.value && !scenario.value}
          >
            {running.value ? "Stop" : "Run"}
          </button>
        </div>
      </div>
      <figure class="card">
        {drawn ? (
          <Timeline events={events.value} now={now} stations={drawn} />
        ) : (
          // Holds the place of two lanes while the scenarios load, so the page does not jump.
          <svg class="timeline" width="100%" height={height(2)} />
        )}
        <figcaption class="legend">
          <span class="control">control</span>
          <span class="data">data</span>
          <span class="ack">ack</span>
          <span class="busy">channel busy</span>
          <span class="wait">planned wait</span>
          <span class="until-clear">waits until the channel is clear</span>
          <span class="failed">header decoded, codewords failed at the station it is for</span>
          <span class="missed">
            missed by the station it is for (not detected, or its header failed)
          </span>
          {events.value.some((e) => e.kind === "miss") && (
            <span class="miss">detected, then given up (noise can cause one too)</span>
          )}
          {events.value.some((e) => e.kind === "tx" && e.addressee === null) && (
            <span class="unjudged">not known whom it is for, so not judged</span>
          )}
          {drawn?.digi.some((call) => call !== null) && (
            <span class="repeat">repeated by a digipeater</span>
          )}
        </figcaption>
      </figure>
      <Log lines={lines.value} />
    </>
  );
}
