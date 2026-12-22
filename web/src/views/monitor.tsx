import { type ReadonlySignal, useSignal } from "@preact/signals";
import { useEffect, useRef } from "preact/hooks";
import { type Input, type InputDevice, grantInputs, listInputs, openInput } from "../audio/input";
import { Log } from "../components/log";
import { drawMonitor, eventsSince, monitorHeight, sessionsSeen } from "../components/monitor-draw";
import * as engine from "../engine";
import {
  type Detector,
  type FromWorker,
  type MonitorConfig,
  type MonitorEvent,
  type MonitorSource,
} from "../messages";
import { eventLine } from "../monitor-lines";
import { decodeWav } from "../wav";

type SourceKind = "device" | "file";

/// A live run's timeline shows only this many most recent seconds, so a run of hours
/// keeps its bursts readable. A file's shows the whole file.
const LIVE_WINDOW_S = 120;
/// The log keeps only this many most recent lines, so a run of hours stays light.
const MAX_LOG_LINES = 1000;
/// The meter reading with no input, as the core reports an empty push.
const SILENT_DBFS = -120;
/// A live run on channel 2 that hears only digital silence this long says so once: a
/// mono input whose browser does not report its channel count gives exactly that.
const SILENT_WARN_S = 1;
/// The meter's bars span this many dB below full scale.
const METER_FLOOR_DB = -60;

const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

/// Width of a meter bar for `db`, percent of the full bar.
const barPercent = (db: number) =>
  Math.min(Math.max((db - METER_FLOOR_DB) / -METER_FLOOR_DB, 0), 1) * 100;

const dbText = (db: number) => `${db.toFixed(1).padStart(6, "\u2007")} dBFS`;

/// Input level and busy light. Reads its signals itself, so the level's updates, many a
/// second, redraw only the meter.
function Meter({
  rmsDbfs,
  peakDbfs,
  busy,
}: {
  rmsDbfs: ReadonlySignal<number>;
  peakDbfs: ReadonlySignal<number>;
  busy: ReadonlySignal<boolean>;
}) {
  return (
    <div class="field">
      <span>Input level</span>
      <span class="meter-row">
        <span class="meter" role="img" aria-label={`peak ${peakDbfs.value.toFixed(1)} dBFS`}>
          <span class="meter-peak" style={{ width: `${barPercent(peakDbfs.value)}%` }} />
          <span class="meter-rms" style={{ width: `${barPercent(rmsDbfs.value)}%` }} />
        </span>
        <output>
          RMS {dbText(rmsDbfs.value)}, peak {dbText(peakDbfs.value)}
        </output>
        <span class={busy.value ? "busy-light on" : "busy-light"}>
          {busy.value ? "busy" : "clear"}
        </span>
      </span>
    </div>
  );
}

/// What the monitor heard, drawn up to `now`. Reads `now` itself, as `Timeline` does.
function MonitorTimeline({
  events,
  now,
  windowS,
}: {
  events: MonitorEvent[];
  now: ReadonlySignal<number>;
  windowS: number | undefined;
}) {
  const svg = useRef<SVGSVGElement>(null);
  const t = now.value;
  const sessions = sessionsSeen(events);
  useEffect(() => {
    const from = windowS === undefined ? 0 : Math.max(0, t - windowS);
    if (svg.current) drawMonitor(svg.current, events, sessions, from, t);
  }, [events, t, windowS]);
  return (
    <svg
      ref={svg}
      class="timeline"
      width="100%"
      height={monitorHeight(sessions.length)}
      font-size="12"
    />
  );
}

/// Decodes vardeFM bursts from a sound card input or a WAV file. Receive only: it never
/// transmits.
export function Monitor() {
  const source = useSignal<SourceKind>("device");
  const devices = useSignal<InputDevice[]>([]);
  /// Device ids and names are known only once the page has the microphone.
  const named = useSignal(false);
  const deviceId = useSignal("");
  const channel = useSignal(0);
  const mode = useSignal("narrow");
  const detector = useSignal<Detector>("sc");
  const file = useSignal<File | undefined>(undefined);
  const running = useSignal(false);
  const lines = useSignal<string[]>([]);
  const events = useSignal<MonitorEvent[]>([]);
  const now = useSignal(0);
  const rmsDbfs = useSignal(SILENT_DBFS);
  const peakDbfs = useSignal(SILENT_DBFS);
  const busy = useSignal(false);
  /// The source of the run shown; a file's timeline shows the whole file.
  const ran = useSignal<SourceKind>("device");
  const deviceError = useSignal<string | undefined>(undefined);

  const monitorId = useRef<number | undefined>(undefined);
  const input = useRef<Input | undefined>(undefined);
  /// Counts starts and stops, so a start still awaiting its input or file can tell
  /// it was stopped meanwhile.
  const generation = useRef(0);
  const live = useRef(true);
  /// What the run has heard in all, as `events` keeps only a live run's window.
  const heard = useRef({ bursts: 0, misses: 0 });
  /// Whether the run has heard anything but digital silence, or warned that it has not.
  const sounded = useRef(false);

  const print = (...more: string[]) => {
    lines.value = [...lines.value, ...more].slice(-MAX_LOG_LINES);
  };

  const list = (granted: boolean) => {
    (granted ? grantInputs() : listInputs()).then(
      (found) => {
        if (!live.current) return;
        devices.value = found.filter((d) => d.deviceId !== "");
        named.value = found.some((d) => d.label !== "");
        if (!devices.value.some((d) => d.deviceId === deviceId.value)) deviceId.value = "";
        deviceError.value = undefined;
      },
      (err: unknown) => {
        if (live.current) deviceError.value = message(err);
      },
    );
  };

  useEffect(() => {
    live.current = true;
    const media = navigator.mediaDevices as MediaDevices | undefined;
    const relist = () => list(false);
    if (media) {
      relist();
      media.addEventListener("devicechange", relist);
    } else {
      deviceError.value = "this browser offers no audio inputs here";
    }
    return () => {
      live.current = false;
      media?.removeEventListener("devicechange", relist);
      release();
    };
  }, []);

  /// Closes the worker's monitor and the capture, whichever are open.
  const release = () => {
    generation.current++;
    if (monitorId.current !== undefined) engine.closeMonitor(monitorId.current);
    monitorId.current = undefined;
    input.current?.close();
    input.current = undefined;
  };

  const ended = () => {
    release();
    running.value = false;
    busy.value = false;
    rmsDbfs.value = SILENT_DBFS;
    peakDbfs.value = SILENT_DBFS;
  };

  const summary = () => `${heard.current.bursts} burst(s), ${heard.current.misses} miss(es)`;

  const stop = () => {
    if (!running.value) return;
    print(`stopped at ${now.value.toFixed(2)} s: ${summary()}`);
    ended();
  };

  const open = (config: MonitorConfig, from: MonitorSource) => {
    const id = engine.openMonitor(config, from, (m: FromWorker) => {
      if (!live.current || monitorId.current !== m.id) return;
      switch (m.kind) {
        case "built":
          print(`modem built in ${m.ms.toFixed(0)} ms`);
          break;
        case "monitor": {
          const more: string[] = [];
          for (const e of m.events) {
            now.value = Math.max(now.value, e.t);
            if (e.kind === "burst") heard.current.bursts++;
            if (e.kind === "miss") heard.current.misses++;
            if (e.kind === "busy") busy.value = e.on;
            const line = eventLine(e);
            if (line !== undefined) more.push(line);
          }
          const all = [...events.value, ...m.events];
          events.value = ran.value === "device" ? eventsSince(all, now.value - LIVE_WINDOW_S) : all;
          if (more.length > 0) print(...more);
          break;
        }
        case "level":
          rmsDbfs.value = m.rmsDbfs;
          peakDbfs.value = m.peakDbfs;
          now.value = Math.max(now.value, m.seconds);
          if (m.peakDbfs > SILENT_DBFS) sounded.current = true;
          const watch = ran.value === "device" && channel.value === 1;
          if (!sounded.current && watch && m.seconds >= SILENT_WARN_S) {
            sounded.current = true;
            print(`channel 2 silent for ${SILENT_WARN_S} s: is the input mono?`);
          }
          break;
        case "monitorDone":
          now.value = m.seconds;
          print(`file done, ${m.seconds.toFixed(2)} s: ${summary()}`);
          ended();
          break;
        case "error":
          print(`error: ${m.message}`);
          ended();
          break;
      }
    });
    monitorId.current = id;
  };

  const startFile = async (run: number) => {
    const f = file.value;
    if (!f) return;
    const bytes = await f.arrayBuffer();
    if (run !== generation.current) return;
    const wav = decodeWav(bytes, channel.value);
    const seconds = wav.samples.length / wav.rateHz;
    print(
      `file ${f.name}: ${wav.rateHz} Hz, ${wav.channels} channel(s), ${seconds.toFixed(2)} s; ` +
        `channel ${channel.value + 1}, mode ${mode.value}, detector ${detector.value}`,
    );
    const config = { mode: mode.value, detector: detector.value, inputHz: wav.rateHz };
    open(config, { kind: "file", samples: wav.samples });
  };

  const startDevice = async (run: number) => {
    const ports = new MessageChannel();
    let opened: Input;
    try {
      opened = await openInput(deviceId.value || undefined, channel.value, ports.port2);
    } catch (err) {
      ports.port1.close();
      throw err;
    }
    if (run !== generation.current) {
      opened.close();
      ports.port1.close();
      return;
    }
    input.current = opened;
    // The grant that opening asked for may have been the first: the names are known now.
    if (!named.value) list(false);
    const name = devices.value.find((d) => d.deviceId === deviceId.value)?.label || "default";
    print(
      `input ${name}, captured at ${opened.inputHz} Hz, channel ${channel.value + 1}, ` +
        `mode ${mode.value}, detector ${detector.value}`,
    );
    const config = { mode: mode.value, detector: detector.value, inputHz: opened.inputHz };
    open(config, { kind: "port", port: ports.port1 });
  };

  const start = () => {
    if (running.value) return;
    const run = ++generation.current;
    running.value = true;
    ran.value = source.value;
    lines.value = [];
    events.value = [];
    heard.current = { bursts: 0, misses: 0 };
    sounded.current = false;
    now.value = 0;
    busy.value = false;
    const starting = source.value === "file" ? startFile(run) : startDevice(run);
    starting.catch((err: unknown) => {
      if (!live.current || run !== generation.current) return;
      print(`error: ${message(err)}`);
      ended();
    });
  };

  const canStart = source.value === "device" ? deviceError.value === undefined : !!file.value;

  return (
    <>
      <p class="intro">
        Decodes vardeFM bursts heard on a sound card input, such as a radio's audio, or in a WAV
        file, and lists each burst and each detection that did not become one.{" "}
        <strong>Receive only: the monitor never transmits.</strong>
      </p>
      <div class="controls">
        <div class="field" role="radiogroup" aria-labelledby="source-label">
          <span id="source-label">Input</span>
          <span class="check">
            {(["device", "file"] as const).map((kind) => (
              <label key={kind}>
                <input
                  type="radio"
                  name="source"
                  value={kind}
                  checked={source.value === kind}
                  disabled={running.value}
                  onChange={() => (source.value = kind)}
                />
                {kind === "device" ? "sound card" : "WAV file"}
              </label>
            ))}
          </span>
        </div>
        {source.value === "device" ? (
          <div class="field">
            <label for="monitor-device">Device</label>
            <span class="device-row">
              <select
                id="monitor-device"
                value={deviceId}
                disabled={running}
                onChange={(e) => (deviceId.value = e.currentTarget.value)}
              >
                <option value="">default input</option>
                {devices.value.map((d, i) => (
                  <option key={d.deviceId} value={d.deviceId}>
                    {d.label || `input ${i + 1}`}
                  </option>
                ))}
              </select>
              {!named.value && deviceError.value === undefined && (
                <button disabled={running} onClick={() => list(true)}>
                  Show names
                </button>
              )}
            </span>
          </div>
        ) : (
          <label>
            File
            <input
              type="file"
              accept=".wav,audio/wav,audio/x-wav"
              disabled={running}
              onChange={(e) => (file.value = e.currentTarget.files?.[0])}
            />
          </label>
        )}
        <Meter rmsDbfs={rmsDbfs} peakDbfs={peakDbfs} busy={busy} />
        <label>
          Channel
          <select
            value={channel}
            disabled={running}
            onChange={(e) => (channel.value = Number(e.currentTarget.value))}
          >
            <option value="0">1 (left)</option>
            <option value="1">2 (right)</option>
          </select>
        </label>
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
          Detector
          <select
            value={detector}
            disabled={running}
            onChange={(e) => (detector.value = e.currentTarget.value as Detector)}
          >
            <option value="sc">Schmidl-Cox</option>
            <option value="mf">matched filter</option>
          </select>
        </label>
        <div class="actions">
          <button
            class="primary"
            onClick={running.value ? stop : start}
            disabled={!running.value && !canStart}
          >
            {running.value ? "Stop" : "Start"}
          </button>
        </div>
        {source.value === "device" && deviceError.value !== undefined && (
          <p class="description">The audio inputs could not be listed: {deviceError.value}</p>
        )}
      </div>
      <figure class="card">
        <MonitorTimeline
          events={events.value}
          now={now}
          windowS={ran.value === "device" ? LIVE_WINDOW_S : undefined}
        />
        <figcaption class="legend">
          <span class="control">control</span>
          <span class="data">data</span>
          <span class="ack">ack</span>
          <span class="busy">channel busy</span>
          <span class="failed">header decoded, codewords failed</span>
          <span class="miss">detected, then given up (noise can cause one too)</span>
          <span class="plain">each burst is drawn at its end, as wide as a mark</span>
        </figcaption>
      </figure>
      <Log lines={lines.value} />
    </>
  );
}
