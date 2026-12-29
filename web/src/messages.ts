/// The names of vardeFM's `Detector` values: Schmidl-Cox and matched filter.
export type Detector = "sc" | "mf";
/// The detectors as the pickers name them, vardeFM's default first.
export const DETECTORS: { value: Detector; name: string }[] = [
  { value: "sc", name: "Schmidl-Cox" },
  { value: "mf", name: "matched filter" },
];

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
export type ScenarioDefaults = Pick<
  SessionConfig,
  "mode" | "seed" | "cnrDb" | "fading" | "detector"
>;

/// Mirrors `JsStations` in `crates/fornborg-wasm/src/lib.rs`: the stations of a
/// session. `names[i]` is the name of station `i` as events number stations;
/// `hears[to][from]` whether station `to` receives what station `from` transmits;
/// `order` every station index once, in the order of their lanes from top to bottom;
/// `digi[i]` the call sign station `i` repeats bursts for as a digipeater, null for none.
export type Stations = {
  names: string[];
  hears: boolean[][];
  order: number[];
  digi: (string | null)[];
};

/// Mirrors `JsScenario` in `crates/fornborg-wasm/src/lib.rs`. `name` is what
/// `SessionConfig.scenario` takes; `stations` are those its sessions run.
export type ScenarioInfo = {
  name: string;
  description: string;
  defaults: ScenarioDefaults;
  stations: Stations;
};

/// Simulated seconds per step: `STEP` in `crates/fornborg-core/src/pair.rs` at 48 kHz.
export const STEP_S = 0.01;

/// Whether the worker sends `audio` messages for a session at `speed` with `sound`.
/// The worker and the page both follow this one rule. At 5x, the next speed the
/// page offers, the wide mode's band would pass the output's Nyquist frequency.
export const sendsAudio = (speed: number, sound: boolean) => sound && (speed === 1 || speed === 2);

/// Where a receiver gave up a detection: `header` failed its decode or CRC,
/// `demodulate` started before the audio the receiver still held.
export type MissStage = "header" | "demodulate";

/// Mirrors `JsEvent` in `crates/fornborg-wasm/src/lib.rs`. `text` is the log line.
/// `station` indexes `Stations.names`. `data`: `bytes` of payload reached the host of
/// `station`. `repeat`: a digipeater repeats another station's burst. `addressee`: the
/// station a burst is for, which the core infers; null where it found none.
/// `miss`: a detection that did not become a burst, which noise can cause too;
/// `start_s` is where the detector placed it, `snr_db` null if it did not demodulate.
/// `wait`: the link holds back its next burst; `seconds` is the planned length, null
/// while the channel is busy; its reason is in `text`.
export type JsEvent =
  | { kind: "host"; t: number; station: number; text: string }
  | { kind: "data"; t: number; station: number; bytes: number; text: string }
  | {
      kind: "tx";
      t: number;
      station: number;
      burst: string;
      level: number;
      ncw: number;
      seconds: number;
      repeat: boolean;
      addressee: number | null;
      text: string;
    }
  | {
      kind: "rx";
      t: number;
      station: number;
      burst: string;
      ncw: number;
      ok: number;
      snr_db: number;
      text: string;
    }
  | {
      kind: "miss";
      t: number;
      station: number;
      start_s: number;
      stage: MissStage;
      snr_db: number | null;
      text: string;
    }
  | {
      kind: "wait";
      t: number;
      station: number;
      seconds: number | null;
      text: string;
    };

/// What a burst request names: one burst of `ncw` codewords at `level` (0 to 6) in `mode`.
export type BurstRequest = { mode: string; level: number; ncw: number };

/// Mirrors `JsLevel` in `crates/fornborg-wasm/src/lib.rs`.
export type LevelInfo = { name: string; maxNcw: number };

/// Mirrors `JsStft` in `crates/fornborg-wasm/src/lib.rs`. Frame `f` covers samples
/// `f * hop` to `f * hop + window`; bin `b` is at `b * binHz`, a finer spacing than the
/// carriers' `BurstMeta.binHz`.
export type StftInfo = { hop: number; window: number; frames: number; bins: number; binHz: number };

/// Mirrors `JsCoding` in `crates/fornborg-wasm/src/lib.rs`: how the header or the
/// payload is coded. Each codeword sends `codeBits` bits: its `infoBits` scrambled
/// information bits first, then parity. `dataBytes`: the payload's data bytes per
/// codeword, before its CRC-32; the header's 12 packed bytes.
export type CodingInfo = {
  codewords: number;
  infoBits: number;
  dataBytes: number;
  codeBits: number;
  bitsPerPoint: number;
};

/// Mirrors `JsBurstMeta` in `crates/fornborg-wasm/src/lib.rs`. Frequencies in Hz,
/// lengths in samples at `fs`, symbol counts per part in the order sent: leader,
/// preamble A, preamble B, header, payload.
export type BurstMeta = {
  mode: string;
  level: number;
  levelName: string;
  ncw: number;
  levels: LevelInfo[];
  /// The role each number in `BurstData.roles` stands for, by that number.
  roles: Role[];
  fsHz: number;
  firstBin: number;
  numCarriers: number;
  binHz: number;
  symbolLen: number;
  leaderSymbols: number;
  headerSymbols: number;
  payloadSymbols: number;
  samples: number;
  stft: StftInfo;
  header: CodingInfo;
  payload: CodingInfo;
};

/// The roles a cell can play: the names of `Role` in `crates/fornborg-core/src/anatomy.rs`.
export type Role =
  "leader" | "preamble-a" | "preamble-a-empty" | "preamble-b" | "pilot" | "header" | "payload";

/// One transmitted burst, measured. `roles` and `magnitudeDb` hold one value per cell,
/// symbol by symbol, `meta.numCarriers` per symbol; `stftDb` holds `meta.stft.bins`
/// values per frame. Levels in dB, 0 dB being a carrier of value 1 as vardeFM's OFDM
/// scales carriers: a sine of peak 2/sqrt(nfft) in the audio, where full scale is 1.
/// For header and payload cells, `cellBits` holds the bits a cell sends, its point's
/// first bit in the highest of `bitsPerPoint` places; `ideal` the point it sends and
/// `equalised` the point read back from the clean audio, two values per cell, I then
/// Q, NaN in other cells. `dataBits` and `scrambleBits` hold the information bits
/// before scrambling and what scrambling XORs onto them, `infoBits` per codeword;
/// `bitCells` where each coded bit is sent, `codeBits` per codeword, as
/// `cell * 8 + bit`, `bit` counting from the point's first. All three hold the
/// header's codeword, then the payload's.
/// `buildMs`: real milliseconds spent building the mode's modem for this request,
/// 0 once built; `ms`: real milliseconds building and measuring the burst, after the modem.
export type BurstData = {
  meta: BurstMeta;
  roles: Uint8Array;
  magnitudeDb: Float32Array;
  stftDb: Float32Array;
  cellBits: Uint8Array;
  ideal: Float32Array;
  equalised: Float32Array;
  dataBits: Uint8Array;
  scrambleBits: Uint8Array;
  bitCells: Uint32Array;
  buildMs: number;
  ms: number;
};

/// Mirrors `JsCalls` in `crates/fornborg-wasm/src/lib.rs`: the call signs of a connect
/// request or acknowledgement, upper case; `digis` in path order, empty on a direct session.
export type MonitorCalls = { src: string; dst: string; digis: string[] };

/// Mirrors `JsPreview` in `crates/fornborg-wasm/src/lib.rs`: the start of a burst's
/// decoded payload, failed codewords left out. `hex`: two lower-case digits per byte,
/// space-separated; `text`: printable ASCII as it is, any other byte as `.`; `bytes`:
/// decoded payload bytes in the whole burst.
export type MonitorPreview = { hex: string; text: string; bytes: number };

/// Mirrors `JsMonEvent` in `crates/fornborg-wasm/src/lib.rs`: what the monitor heard, in
/// the order its receiver found it. `t` counts seconds of audio at 48 kHz from the
/// monitor's open. `burst`: a decoded burst, `t` at its end; `burst` is its kind, the
/// other header fields as vardeFM's `Header` names them; `level_name` null for a level
/// vardeFM does not know; `ok` codewords decoded out of `ncw`; `rms_dbfs` and `peak_dbfs`
/// the received level over the burst; `calls` set only for a connect request or
/// acknowledgement whose call signs decoded. `miss`: a detection that did not become a
/// burst, which noise can cause too, `t` at the start of its preamble A, reported later;
/// `snr_db` null if it did not demodulate. `busy`: the channel turned busy (`on`) or clear.
export type MonitorEvent =
  | {
      kind: "burst";
      t: number;
      burst: string;
      session: number;
      level: number;
      level_name: string | null;
      ncw: number;
      ok: number;
      req_level: number;
      burst_id: number;
      ack_burst: number;
      ack_offset: number;
      bitmap: number;
      flags: number;
      snr_db: number;
      rms_dbfs: number;
      peak_dbfs: number;
      calls: MonitorCalls | null;
      preview: MonitorPreview;
    }
  | {
      kind: "miss";
      t: number;
      stage: MissStage;
      snr_db: number | null;
      rms_dbfs: number;
      peak_dbfs: number;
    }
  | { kind: "busy"; t: number; on: boolean };

/// Mirrors `JsMonPush` in `crates/fornborg-wasm/src/lib.rs`: what one push into the
/// wasm `RxMon` gives. `input` is the level of the pushed audio as it came in.
export type MonitorPush = {
  events: MonitorEvent[];
  input: { rms_dbfs: number; peak_dbfs: number };
};

/// How a monitor is fed. Audio is mono at `inputHz`, full scale 1, as `Float32Array`s.
/// `audio`: the page posts `monitorAudio` messages. `port`: live capture; the page
/// transfers one end of a `MessageChannel` with the open and gives the other to the
/// capture worklet, which posts each chunk on it as a bare `Float32Array`, so live audio
/// never passes through the main thread. `file`: a whole decoded recording, transferred
/// with the open; the worker pushes it in chunks of `MONITOR_CHUNK_S` as fast as it can,
/// then sends `monitorDone`.
export type MonitorSource =
  { kind: "audio" } | { kind: "port"; port: MessagePort } | { kind: "file"; samples: Float32Array };

/// What a monitor's open names. `mode` and `detector` as in `SessionConfig`.
export type MonitorConfig = { mode: string; detector: Detector; inputHz: number };

/// Seconds of audio per chunk of a file the worker feeds a monitor: the size of the
/// capture worklet's chunks, so a file run reports as a live one does.
export const MONITOR_CHUNK_S = 0.02;

/// The capture worklet's `processorOptions`. `channel`: the input channel it keeps, 0
/// the first; `chunkFrames`: frames per chunk it posts, at the context's rate.
export type CaptureOptions = { channel: number; chunkFrames: number };

/// From the page to the capture worklet. `port`: the end of the `MessageChannel` whose
/// other end the worker has; the worklet posts each chunk on it as a bare `Float32Array`,
/// transferred. Chunks completed before it arrives are dropped.
export type ToCapture = { kind: "port"; port: MessagePort };

/// What a probe request names: a run of trials at `level` (0 to 6) in `mode`, through a
/// channel at `cnrDb`, dB, into receivers that find bursts with `detector`. `seed` is a whole
/// number that fits a u32; it picks the data and noise of every trial.
export type ProbeRequest = {
  mode: string;
  detector: Detector;
  level: number;
  cnrDb: number;
  seed: number;
};

/// Mirrors `JsTrial` in `crates/fornborg-wasm/src/lib.rs`. `received`: header and every
/// codeword as sent. `missed`: the receiver returned no burst. `wrong-header`: it returned
/// one with another header. `codewords`: `failed` of the burst's codewords were lost.
/// `snrDb`: the receiver's estimate, null where it returned no burst.
export type ProbeTrial = {
  outcome: "received" | "missed" | "wrong-header" | "codewords";
  failed: number;
  snrDb: number | null;
};

/// The verdict of a run: frame error rate below, above or not told apart from the target.
export type Verdict = "below" | "above" | "undecided";

/// Mirrors `JsStep` in `crates/fornborg-wasm/src/lib.rs`: one trial of a run. `trials` and
/// `lost` count the run so far; `lo` and `hi` bound its frame error rate. A `verdict`
/// other than null ends the run.
export type ProbeStep = {
  trial: ProbeTrial;
  trials: number;
  lost: number;
  lo: number;
  hi: number;
  verdict: Verdict | null;
};

/// What a knee request names: a search at `level` (0 to 6) in `mode` for the CNR at which the
/// frame error rate crosses the target, its bracket set around `aroundDb`, the level's recorded
/// point, dB. `detector` and `seed` as for `ProbeRequest`; every CNR probed uses them.
export type KneeRequest = Omit<ProbeRequest, "cnrDb"> & { aroundDb: number };

/// Mirrors `JsKneeEnd` in `crates/fornborg-wasm/src/lib.rs`: how a knee search ended.
/// `crossing`: the rate is above the target at `loDb` and below it at `hiDb`; `undecided`: the
/// run at `loDb` = `hiDb` could not tell its rate from the target; `beyond`: the search gave up
/// with the knee past its last probe, the open side null. `kneeDb`: the knee, dB, null for `beyond`.
export type KneeEnd = {
  end: "crossing" | "undecided" | "beyond";
  kneeDb: number | null;
  loDb: number | null;
  hiDb: number | null;
};

/// Mirrors `JsKneeStep` in `crates/fornborg-wasm/src/lib.rs`: one trial of a knee search.
/// `step` belongs to the run at `cnrDb`, dB; its verdict ends that run, and the next step
/// starts the run at the next CNR. An `end` other than null ends the search.
export type KneeStep = { cnrDb: number; step: ProbeStep; end: KneeEnd | null };

/// One worker serves the page; it runs at most one session at a time. Opening a
/// session closes the one before. `id` names the session; the page picks it.
/// A monitor runs beside any session; opening a monitor closes the monitor before.
/// `monitorAudio` and audio on a monitor's port are ignored once that monitor is closed;
/// `monitorAudio` sent while the monitor is still being built is kept and pushed once
/// it is.
/// `speed` and `sound` change a running session, as the `SessionConfig` fields of those names.
/// `scenarios` asks for the list of scenarios, `levels` for the names of the speed levels
/// and `burst` for one burst, with no session;
/// their `id` names the reply, not a session, and comes from the same count as the sessions' ids.
/// `probe` starts a run of trials and `knee` a knee search, apart from any session; at most
/// one of the two exists, and a new one replaces the one before. `stop` ends run or search
/// `id`; `close` is for sessions only.
export type ToWorker =
  | { kind: "open"; id: number; config: SessionConfig }
  | { kind: "probe"; id: number; request: ProbeRequest }
  | { kind: "knee"; id: number; request: KneeRequest }
  | { kind: "stop"; id: number }
  | { kind: "scenarios"; id: number }
  | { kind: "levels"; id: number }
  | { kind: "burst"; id: number; request: BurstRequest }
  | { kind: "speed"; id: number; speed: number }
  | { kind: "sound"; id: number; on: boolean }
  | { kind: "close"; id: number }
  | ({ kind: "monitorOpen"; id: number; source: MonitorSource } & MonitorConfig)
  | { kind: "monitorAudio"; id: number; samples: Float32Array }
  | { kind: "monitorClose"; id: number };

/// Every message carries the id of the session or request it answers, so the page
/// can drop the stragglers of a session it has closed. A `scenarios`, `levels` or `burst` request
/// gets a reply of its own kind or an `error` with its id. A `burst` reply's arrays are
/// transferred, not copied. A monitor gets `built`, then a `monitor` message for each
/// push that heard anything and a `level` for each push, or for a file one per batch of
/// chunks, the level of its last chunk; then `monitorDone` after a file, or `error`.
/// A run sends one `trial` per trial, in order, until one with a verdict or an `error`;
/// a knee search one `knee` per trial, until one with an `end` or an `error`.
export type FromWorker = { id: number } & (
  | { kind: "scenarios"; scenarios: ScenarioInfo[] }
  /// `names[i]`: the name of level `i`, such as "QPSK 3/4".
  | { kind: "levels"; names: string[] }
  | { kind: "burst"; burst: BurstData }
  | { kind: "built"; ms: number }
  /// `now`: simulated time after these events, seconds.
  | { kind: "events"; events: JsEvent[]; now: number }
  | AudioBatch
  /// `simS`: simulated seconds; `ms`: real milliseconds since the modem was built.
  | { kind: "end"; state: string; simS: number; ms: number }
  | { kind: "trial"; step: ProbeStep }
  | { kind: "knee"; step: KneeStep }
  | { kind: "error"; message: string }
  | { kind: "monitor"; events: MonitorEvent[] }
  /// The level of the audio as it came in, dB relative to full scale; -120 for silence.
  /// `seconds`: the monitor's time at the end of that audio, as its `t` counts.
  | { kind: "level"; rmsDbfs: number; peakDbfs: number; seconds: number }
  /// A file is fed in full; `seconds`: its length at 48 kHz, as the monitor's `t` counts.
  | { kind: "monitorDone"; seconds: number }
);

/// The channel's audio for the steps of the `events` message before it: 48 kHz,
/// full scale 1, frames of `channels` samples (left: what A transmits, right: B,
/// any other station on both at half its level).
/// `t`: simulated time of the first frame, seconds. `samples` is transferred, not copied.
export type AudioBatch = { kind: "audio"; t: number; channels: number; samples: Float32Array };

/// From the page to the audio player's worklet. `audio` is a `FromWorker` audio
/// message passed on; `drain` plays the rest without waiting for the lead;
/// `flush` drops everything buffered and starts epoch `epoch`; `rate` plays
/// `rate` simulated seconds per real second, 1 or 2, at that multiple of the
/// pitch; `mono` plays the sum of both channels on both speakers.
export type ToPlayer =
  | AudioBatch
  | { kind: "drain" }
  | { kind: "flush"; epoch: number }
  | { kind: "rate"; rate: number }
  | { kind: "mono"; on: boolean };

/// From the worklet to the page. `played`: `t` is the simulated time of the next
/// sample to play, seconds, as the worklet hands samples to the output; sent when
/// it changes. `epoch` is that of the last flush, so the page can drop reports
/// sent before it. `error`: a message from the page was refused.
export type FromPlayer =
  { kind: "played"; t: number; epoch: number } | { kind: "error"; message: string };
