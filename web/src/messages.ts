/// The names of vardeFM's `Detector` values: Schmidl-Cox and matched filter.
export type Detector = "sc" | "mf";

/// `speed`: simulated seconds per real second; 0 or less = as fast as possible.
/// `cnrDb`: carrier-to-noise ratio of the channel, dB.
export type SessionConfig = { mode: string; seed: number; speed: number; cnrDb: number; detector: Detector };

/// Mirrors `JsEvent` in `crates/fornborg-wasm/src/lib.rs`. `text` is the log line.
export type JsEvent =
  | { kind: "host"; t: number; station: number; text: string }
  | { kind: "tx"; t: number; station: number; burst: string; level: number; ncw: number; seconds: number; text: string }
  | { kind: "rx"; t: number; station: number; burst: string; ncw: number; ok: number; snr_db: number; text: string };

/// One worker serves the page; it runs at most one session at a time. Opening a
/// session closes the one before. `id` names the session; the page picks it.
/// `speed` changes the pace of a running session, as `SessionConfig.speed`.
export type ToWorker =
  | { kind: "open"; id: number; config: SessionConfig }
  | { kind: "speed"; id: number; speed: number }
  | { kind: "close"; id: number };

/// Every message names the session it belongs to, so the page can drop the
/// stragglers of a session it has closed.
export type FromWorker = { id: number } & (
  | { kind: "built"; ms: number }
  /// `now`: simulated time after these events, seconds.
  | { kind: "events"; events: JsEvent[]; now: number }
  /// `simS`: simulated seconds; `ms`: real milliseconds since the modem was built.
  | { kind: "end"; state: string; simS: number; ms: number }
  | { kind: "error"; message: string }
);
