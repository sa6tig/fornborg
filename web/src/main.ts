import type { FromWorker, Start } from "./messages";

const button = document.querySelector<HTMLButtonElement>("#run")!;
const log = document.querySelector<HTMLPreElement>("#log")!;
const params = new URLSearchParams(location.search);
const mode = params.get("mode") ?? "narrow";
const speed = Number(params.get("speed") ?? "1");

const print = (line: string) => {
  log.textContent += line + "\n";
};

button.onclick = () => {
  button.disabled = true;
  log.textContent = "";
  print(`mode ${mode}, speed ${speed}, building modem...`);
  const worker = new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });
  worker.onmessage = (e: MessageEvent<FromWorker>) => {
    const m = e.data;
    switch (m.kind) {
      case "built":
        print(`modem built in ${m.ms.toFixed(0)} ms`);
        break;
      case "lines":
        m.lines.forEach(print);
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
      button.disabled = false;
    }
  };
  worker.postMessage({ mode, seed: 1, speed } satisfies Start);
};
