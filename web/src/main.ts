import type { Detector, FromWorker, JsEvent, Start } from "./messages";
import { draw } from "./timeline";

const button = document.querySelector<HTMLButtonElement>("#run")!;
const log = document.querySelector<HTMLPreElement>("#log")!;
const timeline = document.querySelector<SVGSVGElement>("#timeline")!;
const cnr = document.querySelector<HTMLInputElement>("#cnr")!;
const cnrValue = document.querySelector<HTMLOutputElement>("#cnr-value")!;
const detector = document.querySelector<HTMLSelectElement>("#detector")!;
cnr.oninput = () => {
  cnrValue.textContent = `${cnr.value} dB`;
};
const params = new URLSearchParams(location.search);
const mode = params.get("mode") ?? "narrow";
const asked = Number(params.get("speed") ?? "1");
// Also catches NaN, which would never step.
const speed = asked >= 0 ? asked : 1;

const print = (line: string) => {
  log.textContent += line + "\n";
};

const busy = (on: boolean) => {
  button.disabled = on;
  cnr.disabled = on;
  detector.disabled = on;
};

button.onclick = () => {
  busy(true);
  log.textContent = "";
  const events: JsEvent[] = [];
  draw(timeline, events, 0);
  const cnrDb = Number(cnr.value);
  print(`mode ${mode}, CNR ${cnrDb} dB, detector ${detector.value}, speed ${speed}, building modem...`);
  const worker = new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });
  // A worker or wasm file that fails to load reports only here.
  worker.onerror = (e) => {
    print(`error: ${e.message || "the worker failed to load; has npm run wasm been run?"}`);
    worker.terminate();
    busy(false);
  };
  worker.onmessage = (e: MessageEvent<FromWorker>) => {
    const m = e.data;
    switch (m.kind) {
      case "built":
        print(`modem built in ${m.ms.toFixed(0)} ms`);
        break;
      case "events":
        events.push(...m.events);
        m.events.forEach((ev) => print(ev.text));
        draw(timeline, events, m.now);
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
      worker.terminate();
      busy(false);
    }
  };
  worker.postMessage({ mode, seed: 1, speed, cnrDb, detector: detector.value as Detector } satisfies Start);
};
