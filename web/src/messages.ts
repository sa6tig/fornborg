/// `speed`: simulated seconds per real second; 0 or less = as fast as possible.
/// `cnrDb`: carrier-to-noise ratio of the channel, dB.
export type Start = { mode: string; seed: number; speed: number; cnrDb: number; detector: Detector };

/// The names of vardeFM's `Detector` values: Schmidl-Cox and matched filter.
export type Detector = "sc" | "mf";

/// Mirrors `JsEvent` in `crates/fornborg-wasm/src/lib.rs`. `text` is the log line.
export type JsEvent =
  | { kind: "host"; t: number; station: number; text: string }
  | { kind: "tx"; t: number; station: number; burst: string; level: number; ncw: number; seconds: number; text: string }
  | { kind: "rx"; t: number; station: number; burst: string; ncw: number; ok: number; snr_db: number; text: string };

export type FromWorker =
  | { kind: "built"; ms: number }
  /// `now`: simulated time after these events.
  | { kind: "events"; events: JsEvent[]; now: number }
  | { kind: "end"; state: string; simS: number; ms: number }
  | { kind: "error"; message: string };
