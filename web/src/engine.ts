import type {
  BurstData,
  BurstRequest,
  FromWorker,
  KneeRequest,
  MonitorConfig,
  MonitorSource,
  ProbeRequest,
  ScenarioInfo,
  SessionConfig,
  ToWorker,
} from "./messages";

type Handler = (m: FromWorker) => void;

let worker: Worker | undefined;
let nextId = 1;
let active: { id: number; handler: Handler } | undefined;
/// The open monitor, which runs beside any session.
let monitor: { id: number; handler: Handler } | undefined;
/// The probe run or knee search, apart from the session: the two run side by side in the worker.
let probing: { id: number; handler: Handler } | undefined;
/// The scenario list, asked for once and kept; forgotten if the asking fails.
let list: Promise<ScenarioInfo[]> | undefined;

/// The requests that get a reply of their own kind.
type Request = Extract<ToWorker, { kind: "scenarios" | "levels" | "burst" }>;
type Reply<K> = Extract<FromWorker, { kind: K }>;

/// Requests waiting for their reply, by id.
const requests = new Map<
  number,
  { kind: Request["kind"]; resolve: (m: FromWorker) => void; reject: (err: Error) => void }
>();

const send = (m: ToWorker) => worker?.postMessage(m);

/// The worker, started on first use and kept for the life of the page.
const get = () => {
  if (worker) return worker;
  const w = new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });
  w.onmessage = (e: MessageEvent<FromWorker>) => {
    const waiting = requests.get(e.data.id);
    if (waiting) {
      requests.delete(e.data.id);
      if (e.data.kind === waiting.kind) waiting.resolve(e.data);
      else if (e.data.kind === "error") waiting.reject(new Error(e.data.message));
      else waiting.reject(new Error(`a ${e.data.kind} reply to a ${waiting.kind} request`));
      return;
    }
    if (monitor && e.data.id === monitor.id) {
      const { handler } = monitor;
      if (e.data.kind === "error") monitor = undefined;
      handler(e.data);
      return;
    }
    if (e.data.id === probing?.id) {
      const { handler } = probing;
      const last =
        e.data.kind === "error" ||
        (e.data.kind === "trial" && e.data.step.verdict !== null) ||
        (e.data.kind === "knee" && e.data.step.end !== null);
      if (last) probing = undefined;
      handler(e.data);
      return;
    }
    if (e.data.id !== active?.id) return;
    const { handler } = active;
    if (e.data.kind === "end" || e.data.kind === "error") active = undefined;
    handler(e.data);
  };
  // A worker or wasm file that fails to load reports only here. The worker is
  // dropped so the next open tries again.
  w.onerror = (e) => {
    const message = e.message || "the worker failed to load; has npm run wasm been run?";
    if (active) active.handler({ id: active.id, kind: "error", message });
    if (monitor) monitor.handler({ id: monitor.id, kind: "error", message });
    if (probing) {
      const { id, handler } = probing;
      probing = undefined;
      handler({ id, kind: "error", message });
    }
    for (const r of requests.values()) r.reject(new Error(message));
    requests.clear();
    w.terminate();
    worker = undefined;
  };
  worker = w;
  return w;
};

/// Posts `m` and resolves with the worker's reply of the same kind; an `error` reply
/// rejects. No timeout: the worker answers or reports an error, and a wasm load that
/// hangs would hang every session too.
function ask<R extends Request>(m: R): Promise<Reply<R["kind"]>> {
  return new Promise((resolve, reject) => {
    get().postMessage(m satisfies ToWorker);
    // invariant: `onmessage` resolves only with a reply whose kind is `m.kind`.
    requests.set(m.id, { kind: m.kind, resolve: resolve as (m: FromWorker) => void, reject });
  });
}

/// The scenarios the worker offers, in the order to list them.
export function scenarios(): Promise<ScenarioInfo[]> {
  if (list) return list;
  const asked = ask({ kind: "scenarios", id: nextId++ }).then((m) => m.scenarios);
  list = asked;
  // A failed list is forgotten, so the next call asks again.
  asked.catch(() => {
    if (list === asked) list = undefined;
  });
  return asked;
}

/// The names of the speed levels, level 0 first.
export function levels(): Promise<string[]> {
  return ask({ kind: "levels", id: nextId++ }).then((m) => m.names);
}

/// One burst, measured, with no session; an open session runs on meanwhile. Each call
/// asks the worker again: the caller drops answers it no longer wants.
export function burst(request: BurstRequest): Promise<BurstData> {
  return ask({ kind: "burst", id: nextId++, request }).then((m) => m.burst);
}

/// Opens a session, closing any before it; the closed session's handler gets a
/// last `error`. `handler` sees only this session's messages. Returns its id for `close`.
///
/// The closed session's handler runs inside `open`, before it returns, so a handler
/// shared by both sessions must check `m.id`. It must not call `open` itself: that
/// would close the session this call is opening.
export function open(config: SessionConfig, handler: Handler): number {
  const id = nextId++;
  // The new session is active before the old handler runs, so a `close` or
  // `setSpeed` it makes for its own id is ignored.
  const replaced = active;
  active = { id, handler };
  get().postMessage({ kind: "open", id, config } satisfies ToWorker);
  replaced?.handler({ id: replaced.id, kind: "error", message: "closed by a newer session" });
  return id;
}

/// Changes the speed of session `id` while it runs, if it is still the open one.
export function setSpeed(id: number, speed: number) {
  if (active?.id !== id) return;
  send({ kind: "speed", id, speed });
}

/// Turns the sound of session `id` on or off while it runs, if it is still the open one.
export function setSound(id: number, on: boolean) {
  if (active?.id !== id) return;
  send({ kind: "sound", id, on });
}

/// Closes session `id` if it is still the open one.
export function close(id: number) {
  if (active?.id !== id) return;
  active = undefined;
  send({ kind: "close", id });
}

/// Opens a monitor fed from `source`, closing any monitor before it; the closed
/// monitor's handler gets a last `error`, as `open` does for sessions. A session open
/// meanwhile runs on. A `port` or `file` source is transferred to the worker, so the
/// caller must not use it afterwards. Returns the monitor's id for `pushMonitor` and
/// `closeMonitor`.
export function openMonitor(
  config: MonitorConfig,
  source: MonitorSource,
  handler: Handler,
): number {
  const id = nextId++;
  const replaced = monitor;
  monitor = { id, handler };
  const transfer: Transferable[] =
    source.kind === "port"
      ? [source.port]
      : source.kind === "file"
        ? [source.samples.buffer as ArrayBuffer]
        : [];
  get().postMessage({ kind: "monitorOpen", id, source, ...config } satisfies ToWorker, transfer);
  replaced?.handler({ id: replaced.id, kind: "error", message: "closed by a newer monitor" });
  return id;
}

/// Pushes `samples` into monitor `id` if it is still the open one. The samples' buffer
/// is transferred, so the caller must not use it afterwards.
export function pushMonitor(id: number, samples: Float32Array) {
  if (monitor?.id !== id) return;
  worker?.postMessage({ kind: "monitorAudio", id, samples } satisfies ToWorker, [
    samples.buffer as ArrayBuffer,
  ]);
}

/// Closes monitor `id` if it is still the open one.
export function closeMonitor(id: number) {
  if (monitor?.id !== id) return;
  monitor = undefined;
  send({ kind: "monitorClose", id });
}

/// Starts a run of trials, apart from any open session, replacing the run or knee search
/// before; the replaced one's handler gets a last `error`. `handler` sees only this run's
/// messages: a `trial` per trial, the last one with a verdict, or an `error`. Returns its id
/// for `stopProbe`. The replaced run's handler runs inside `probe`, as for `open`.
export function probe(request: ProbeRequest, handler: Handler): number {
  return startRun({ kind: "probe", id: nextId++, request }, handler);
}

/// Starts a knee search as `probe` starts a run, replacing the run or search before. `handler`
/// gets a `knee` per trial, the last one with an `end`, or an `error`. Returns its id for
/// `stopProbe`.
export function findKnee(request: KneeRequest, handler: Handler): number {
  return startRun({ kind: "knee", id: nextId++, request }, handler);
}

function startRun(m: Extract<ToWorker, { kind: "probe" | "knee" }>, handler: Handler): number {
  const replaced = probing;
  probing = { id: m.id, handler };
  get().postMessage(m satisfies ToWorker);
  replaced?.handler({ id: replaced.id, kind: "error", message: "replaced by a newer run" });
  return m.id;
}

/// Stops run or knee search `id` if it is still the running one.
export function stopProbe(id: number) {
  if (probing?.id !== id) return;
  probing = undefined;
  send({ kind: "stop", id });
}
