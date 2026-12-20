import type {
  BurstData,
  BurstRequest,
  FromWorker,
  ScenarioInfo,
  SessionConfig,
  ToWorker,
} from "./messages";

type Handler = (m: FromWorker) => void;

let worker: Worker | undefined;
let nextId = 1;
let active: { id: number; handler: Handler } | undefined;
/// The scenario list, asked for once and kept; forgotten if the asking fails.
let list:
  | {
      id: number;
      promise: Promise<ScenarioInfo[]>;
      resolve: (s: ScenarioInfo[]) => void;
      reject: (err: Error) => void;
    }
  | undefined;

/// Burst requests waiting for their reply, by id.
const bursts = new Map<number, { resolve: (b: BurstData) => void; reject: (err: Error) => void }>();

const send = (m: ToWorker) => worker?.postMessage(m);

/// The worker, started on first use and kept for the life of the page.
const get = () => {
  if (worker) return worker;
  const w = new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });
  w.onmessage = (e: MessageEvent<FromWorker>) => {
    if (list && e.data.id === list.id) {
      if (e.data.kind === "scenarios") list.resolve(e.data.scenarios);
      else if (e.data.kind === "error") failList(new Error(e.data.message));
      return;
    }
    const waiting = bursts.get(e.data.id);
    if (waiting) {
      bursts.delete(e.data.id);
      if (e.data.kind === "burst") waiting.resolve(e.data.burst);
      else if (e.data.kind === "error") waiting.reject(new Error(e.data.message));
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
    failList(new Error(message));
    for (const b of bursts.values()) b.reject(new Error(message));
    bursts.clear();
    w.terminate();
    worker = undefined;
  };
  worker = w;
  return w;
};

/// Rejects the scenario list's promise if it is still pending, and forgets the list, pending or not,
/// so the next call asks again.
const failList = (err: Error) => {
  list?.reject(err);
  list = undefined;
};

/// The scenarios the worker offers, in the order to list them. No timeout: the worker
/// answers or reports an error, and a wasm load that hangs would hang every session too.
export function scenarios(): Promise<ScenarioInfo[]> {
  if (list) return list.promise;
  const id = nextId++;
  let resolve!: (s: ScenarioInfo[]) => void;
  let reject!: (err: Error) => void;
  const promise = new Promise<ScenarioInfo[]>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  list = { id, promise, resolve, reject };
  get().postMessage({ kind: "scenarios", id } satisfies ToWorker);
  return promise;
}

/// One burst, measured, with no session; an open session runs on meanwhile. Each call
/// asks the worker again: the caller drops answers it no longer wants. No timeout, as
/// for `scenarios`.
export function burst(request: BurstRequest): Promise<BurstData> {
  const id = nextId++;
  const promise = new Promise<BurstData>((resolve, reject) => bursts.set(id, { resolve, reject }));
  get().postMessage({ kind: "burst", id, request } satisfies ToWorker);
  return promise;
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
