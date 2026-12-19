/// The names of vardeFM's `Detector` values: Schmidl-Cox and matched filter.
export type Detector = "sc" | "mf";

/// `speed`: simulated seconds per real second; 0 or less = as fast as possible.
/// `cnrDb`: carrier-to-noise ratio of the channel, dB; with fading, the mean CNR.
/// `fading`: flat fading of the carrier, "rayleigh:<Doppler Hz>" or
/// "rician:<Doppler Hz>:<K dB>"; null for a static channel.
/// `sound`: send the channel's audio; the worker makes it only while the speed is 1 or 2.
/// `scenario`: the scenario that drives the stations, such as "clean"; null for none,
/// and then the session runs until closed.
export type SessionConfig = {
  scenario: string | null;
  mode: string;
  seed: number;
  speed: number;
  cnrDb: number;
  fading: string | null;
  detector: Detector;
  sound: boolean;
};

/// Mirrors `JsDefaults` in `crates/fornborg-wasm/src/lib.rs`: the `SessionConfig`
/// fields a scenario sets.
export type ScenarioDefaults = {
  mode: string;
  seed: number;
  cnrDb: number;
  fading: string | null;
  detector: Detector;
};

/// Mirrors `JsScenario` in `crates/fornborg-wasm/src/lib.rs`. `name` is what
/// `SessionConfig.scenario` takes.
export type ScenarioInfo = { name: string; description: string; defaults: ScenarioDefaults };

/// Whether the worker sends `audio` messages for a session at `speed` with `sound`.
/// The worker and the page both follow this one rule. At 5x, the next speed the
/// page offers, the wide mode's band would pass the output's Nyquist frequency.
export const sendsAudio = (speed: number, sound: boolean) => sound && (speed === 1 || speed === 2);

/// Station names by index, as events number them: 0 is A, 1 is B.
export const STATION_NAMES = ["A", "B"];

/// Mirrors `JsEvent` in `crates/fornborg-wasm/src/lib.rs`. `text` is the log line.
/// `data`: `bytes` of payload reached the host of `station`.
export type JsEvent =
  | { kind: "host"; t: number; station: number; text: string }
  | { kind: "data"; t: number; station: number; bytes: number; text: string }
  | { kind: "tx"; t: number; station: number; burst: string; level: number; ncw: number; seconds: number; text: string }
  | { kind: "rx"; t: number; station: number; burst: string; ncw: number; ok: number; snr_db: number; text: string };

/// One worker serves the page; it runs at most one session at a time. Opening a
/// session closes the one before. `id` names the session; the page picks it.
/// `speed` and `sound` change a running session, as the `SessionConfig` fields of those names.
/// `scenarios` asks for the list of scenarios; its `id` names the reply, not a session,
/// and comes from the same count as the sessions' ids.
export type ToWorker =
  | { kind: "open"; id: number; config: SessionConfig }
  | { kind: "scenarios"; id: number }
  | { kind: "speed"; id: number; speed: number }
  | { kind: "sound"; id: number; on: boolean }
  | { kind: "close"; id: number };

/// Every message carries the id of the session or request it answers, so the page
/// can drop the stragglers of a session it has closed. A `scenarios` request gets a
/// `scenarios` reply or an `error` with its id.
export type FromWorker = { id: number } & (
  | { kind: "scenarios"; scenarios: ScenarioInfo[] }
  | { kind: "built"; ms: number }
  /// `now`: simulated time after these events, seconds.
  | { kind: "events"; events: JsEvent[]; now: number }
  /// The channel's audio for the steps of the `events` message before it: 48 kHz,
  /// full scale 1, frames of `channels` samples (left: what A transmits, right: B).
  /// `t`: simulated time of the first frame, seconds. `samples` is transferred, not copied.
  | { kind: "audio"; t: number; channels: number; samples: Float32Array }
  /// `simS`: simulated seconds; `ms`: real milliseconds since the modem was built.
  | { kind: "end"; state: string; simS: number; ms: number }
  | { kind: "error"; message: string }
);

/// From the page to the audio player's worklet. `audio` is a `FromWorker` audio
/// message passed on; `drain` plays the rest without waiting for the lead;
/// `flush` drops everything buffered and starts epoch `epoch`; `rate` plays
/// `rate` simulated seconds per real second, 1 or 2, at that multiple of the
/// pitch; `mono` plays the sum of both channels on both speakers.
export type ToPlayer =
  | { kind: "audio"; t: number; channels: number; samples: Float32Array }
  | { kind: "drain" }
  | { kind: "flush"; epoch: number }
  | { kind: "rate"; rate: number }
  | { kind: "mono"; on: boolean };

/// From the worklet to the page. `played`: `t` is the simulated time of the next
/// sample to play, seconds, as the worklet hands samples to the output; sent when
/// it changes. `epoch` is that of the last flush, so the page can drop reports
/// sent before it. `error`: a message from the page was refused.
export type FromPlayer = { kind: "played"; t: number; epoch: number } | { kind: "error"; message: string };
