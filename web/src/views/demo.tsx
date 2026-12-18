import { useSignal } from "@preact/signals";
import { useEffect, useRef } from "preact/hooks";
import { Log } from "../components/log";
import { Timeline } from "../components/timeline";
import * as engine from "../engine";
import type { Detector, JsEvent } from "../messages";

const params = new URLSearchParams(location.search);
const MODE = params.get("mode") ?? "narrow";
const asked = Number(params.get("speed") ?? "1");
// Also catches NaN, which would never step.
const SPEED = asked >= 0 ? asked : 1;

/// The fixed script: A calls B, sends a text and disconnects.
export function Demo() {
  const cnrDb = useSignal(4);
  const detector = useSignal<Detector>("sc");
  const running = useSignal(false);
  const lines = useSignal<string[]>([]);
  const events = useSignal<JsEvent[]>([]);
  const now = useSignal(0);
  const session = useRef<number | undefined>(undefined);

  useEffect(
    () => () => {
      if (session.current !== undefined) engine.close(session.current);
    },
    [],
  );

  const print = (...more: string[]) => {
    lines.value = [...lines.value, ...more];
  };

  const run = () => {
    running.value = true;
    lines.value = [];
    events.value = [];
    now.value = 0;
    print(`mode ${MODE}, CNR ${cnrDb.value} dB, detector ${detector.value}, speed ${SPEED}, building modem...`);
    const config = { mode: MODE, seed: 1, speed: SPEED, cnrDb: cnrDb.value, detector: detector.value };
    session.current = engine.open(config, (m) => {
      switch (m.kind) {
        case "built":
          print(`modem built in ${m.ms.toFixed(0)} ms`);
          break;
        case "events":
          events.value = [...events.value, ...m.events];
          now.value = m.now;
          print(...m.events.map((ev) => ev.text));
          break;
        case "end":
          print(
            `${m.state}: ${m.simS.toFixed(2)} s simulated in ${(m.ms / 1000).toFixed(2)} s, ` +
              `${(m.simS / (m.ms / 1000)).toFixed(1)} x real time`,
          );
          break;
        case "error":
          print(`error: ${m.message}`);
          break;
      }
      if (m.kind === "end" || m.kind === "error") {
        running.value = false;
        session.current = undefined;
      }
    });
  };

  return (
    <>
      <p class="intro">
        Two vardeFM stations over a simulated FM channel. A calls B, sends a text and disconnects. It runs in real
        time. Add <code>?mode=wide</code> to the address for wide mode, and <code>?speed=10</code> for ten times real
        time (<code>0</code>: as fast as possible).
      </p>
      <div class="controls">
        <label>
          CNR
          <span class="range">
            <input
              type="range"
              min="0"
              max="30"
              step="1"
              value={cnrDb}
              disabled={running}
              onInput={(e) => (cnrDb.value = Number(e.currentTarget.value))}
            />
            <output>{cnrDb} dB</output>
          </span>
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
          <button class="primary" onClick={run} disabled={running}>
            Run
          </button>
        </div>
      </div>
      <figure class="card">
        <Timeline events={events.value} now={now.value} />
        <figcaption class="legend">
          <span class="control">control</span>
          <span class="data">data</span>
          <span class="ack">ack</span>
          <span class="failed">solid outline, hatched: header decoded, codewords failed</span>
          <span class="missed">dashed outline, hollow mark: missed (not detected, or its header failed)</span>
        </figcaption>
      </figure>
      <Log lines={lines.value} />
    </>
  );
}
