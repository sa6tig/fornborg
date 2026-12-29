//! JavaScript wrapper around [`fornborg_core::Session`], [`fornborg_core::Anatomy`] and
//! [`fornborg_core::RxMon`] and [`fornborg_core::Probe`].

#![forbid(unsafe_code)]

use fornborg_core::{
    Anatomy, AudioLevel, BurstAnatomy, Detector, Event, Fading, HostOut, Knee, KneeEnd, Outcome, PairConfig, Part,
    Probe, Role, Run, RxMon, RxMonEvent, Session, State, Topology, Trial, Verdict, CHANNELS, LEVELS,
};
use serde::Serialize;
use wasm_bindgen::prelude::*;

/// An [`Event`] as the page reads it. Mirrored by `JsEvent` in `web/src/messages.ts`.
/// `text` is the event's log line. A `Data` is a [`HostOut::Data`]: `bytes` reached the
/// host of `station`. `repeat`: a digipeater repeats another station's burst.
/// `addressee`: the station a burst is for, null where the core found none.
/// A `Miss` is a detection that did not become a burst: `start_s` is where the detector
/// placed it, `stage` the name of its `MissStage`, `snr_db` null if it did not demodulate.
/// A `Wait` is a wait the link chose: `seconds` its planned length, null while the
/// channel is busy. Its reason is in `text`.
#[derive(Serialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
enum JsEvent {
    Host {
        t: f64,
        station: usize,
        text: String,
    },
    Data {
        t: f64,
        station: usize,
        bytes: usize,
        text: String,
    },
    Tx {
        t: f64,
        station: usize,
        burst: String,
        level: u8,
        ncw: u8,
        seconds: f32,
        repeat: bool,
        addressee: Option<usize>,
        text: String,
    },
    Rx {
        t: f64,
        station: usize,
        burst: String,
        ncw: u8,
        ok: usize,
        snr_db: f32,
        text: String,
    },
    Miss {
        t: f64,
        station: usize,
        start_s: f64,
        stage: &'static str,
        snr_db: Option<f32>,
        text: String,
    },
    Wait {
        t: f64,
        station: usize,
        seconds: Option<f64>,
        text: String,
    },
}

impl From<&Event> for JsEvent {
    fn from(e: &Event) -> Self {
        let text = e.to_string();
        match *e {
            Event::Host { t, station, out: HostOut::Data(ref d), .. } => {
                JsEvent::Data { t, station, bytes: d.len(), text }
            }
            Event::Host { t, station, .. } => JsEvent::Host { t, station, text },
            Event::Tx { t, station, header: h, seconds, repeat, addressee, .. } => {
                let burst = format!("{:?}", h.kind);
                JsEvent::Tx { t, station, burst, level: h.level, ncw: h.ncw, seconds, repeat, addressee, text }
            }
            Event::Rx { t, station, header: h, codewords_ok, snr_db, .. } => {
                JsEvent::Rx { t, station, burst: format!("{:?}", h.kind), ncw: h.ncw, ok: codewords_ok, snr_db, text }
            }
            Event::Miss { t, station, start_s, miss, .. } => {
                JsEvent::Miss { t, station, start_s, stage: miss.stage.name(), snr_db: miss.snr_db, text }
            }
            Event::Wait { t, station, ref wait, .. } => JsEvent::Wait { t, station, seconds: wait.wait_s, text },
        }
    }
}

/// A scenario's defaults as the page reads them. Mirrored by `ScenarioDefaults` in
/// `web/src/messages.ts`. `fading` is written as [`JsSession::new`] takes it.
/// `cnr_db` is never noiseless: the page's CNR control cannot say so. `seed` is a
/// whole number that fits a `u32`, as [`JsSession::new`] requires.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct JsDefaults {
    mode: String,
    seed: u32,
    cnr_db: f32,
    fading: Option<String>,
    detector: &'static str,
}

/// A [`Topology`] as the page reads it. Mirrored by `Stations` in `web/src/messages.ts`.
#[derive(Serialize)]
struct JsStations {
    names: Vec<String>,
    hears: Vec<Vec<bool>>,
    order: Vec<usize>,
    digi: Vec<Option<String>>,
}

impl From<&Topology> for JsStations {
    fn from(t: &Topology) -> Self {
        Self { names: t.names.clone(), hears: t.hears.clone(), order: t.order.clone(), digi: t.digi.clone() }
    }
}

/// A scenario as the page lists it. Mirrored by `ScenarioInfo` in `web/src/messages.ts`.
/// `stations`: the stations its sessions run at its defaults.
#[derive(Serialize)]
struct JsScenario {
    name: &'static str,
    description: &'static str,
    defaults: JsDefaults,
    stations: JsStations,
}

/// The names of the speed levels, level 0 first, as a JSON array.
#[wasm_bindgen]
pub fn levels() -> String {
    // invariant: a list of strings always serializes.
    serde_json::to_string(&LEVELS.iter().map(|l| l.name).collect::<Vec<_>>()).expect("level names serialize")
}

/// Every scenario the `scenario` argument of `new Session` accepts, with its
/// description and defaults, as a JSON array in the order to list them. Refuses
/// a scenario whose default channel is noiseless or whose seed does not fit a `u32`.
#[wasm_bindgen]
pub fn scenarios() -> Result<String, JsError> {
    list().map_err(|e| JsError::new(&e))
}

/// [`scenarios`], with its refusal as a message, since a `JsError` cannot be made outside wasm.
fn list() -> Result<String, String> {
    let list = fornborg_core::scenarios()
        .iter()
        .map(|s| {
            let d = s.defaults();
            let cnr_db =
                d.cnr_db.ok_or_else(|| format!("scenario {:?}: its default channel is noiseless", s.name()))?;
            let seed = u32::try_from(d.seed)
                .map_err(|_| format!("scenario {:?}: its default seed {} does not fit a u32", s.name(), d.seed))?;
            Ok(JsScenario {
                name: s.name(),
                description: s.description(),
                stations: JsStations::from(&d.topology),
                defaults: JsDefaults {
                    mode: d.mode,
                    seed,
                    cnr_db,
                    fading: d.fading.map(|f| f.to_string()),
                    detector: d.detector.name(),
                },
            })
        })
        .collect::<Result<Vec<JsScenario>, String>>()?;
    // invariant: the list holds only strings, numbers and options, which serde_json always serializes.
    Ok(serde_json::to_string(&list).expect("scenarios serialize"))
}

/// `x` as the integer type `T`, or a refusal naming the argument `name` unless `x` is a
/// whole number in `T`'s range. Exported functions take integers from the page as `f64`
/// and convert them here: an integer parameter would make wasm-bindgen truncate and wrap
/// the number instead, so 2.7 would arrive as 2 and -1 as `u32::MAX`.
fn whole<T: TryFrom<i64>>(name: &str, x: f64) -> Result<T, String> {
    // Number.MAX_SAFE_INTEGER; beyond it a number may not be the integer the page meant.
    const SAFE: f64 = 9_007_199_254_740_991.0;
    let refuse = || format!("{name} must be a whole number that fits a {}, not {x}", std::any::type_name::<T>());
    if !(x.fract() == 0.0 && x.abs() <= SAFE) {
        return Err(refuse());
    }
    T::try_from(x as i64).map_err(|_| refuse())
}

/// Validated arguments of [`JsSession::new`]; refusals as messages, since a
/// `JsError` cannot be made outside wasm.
fn build(
    mode: &str,
    seed: f64,
    cnr_db: f32,
    fading: Option<&str>,
    detector: &str,
    scenario: Option<&str>,
) -> Result<Session, String> {
    let seed: u32 = whole("seed", seed)?;
    let fading = fading.map(str::parse::<Fading>).transpose()?;
    let detector: Detector = detector.parse()?;
    let scenario = match scenario {
        Some(name) => Some(fornborg_core::scenario(name).ok_or_else(|| format!("unknown scenario {name:?}"))?),
        None => None,
    };
    // The page sets the channel; the stations are always the scenario's.
    let topology = scenario.as_ref().map_or_else(Topology::pair, |s| s.defaults().topology);
    let cfg = PairConfig { mode: mode.into(), seed: seed.into(), cnr_db: Some(cnr_db), fading, detector, topology };
    Session::new(&cfg, scenario).map_err(|e| e.to_string())
}

/// Station index of `station` as the page numbers it, among `count` stations: 0 is A, 1 is B.
fn station_index(station: f64, count: usize) -> Result<usize, String> {
    match whole::<usize>("station", station) {
        Ok(s) if s < count => Ok(s),
        _ => Err(format!("no station {station}: must be a whole number below {count}")),
    }
}

#[wasm_bindgen(js_name = Session)]
pub struct JsSession(Session);

#[wasm_bindgen(js_class = Session)]
impl JsSession {
    /// `mode`: "narrow" or "wide". `cnr_db`: carrier-to-noise ratio of the channel,
    /// the mean CNR with fading. `fading`: flat fading of the carrier, as
    /// "rayleigh:<Doppler Hz>" or "rician:<Doppler Hz>:<K dB>"; none for a static channel.
    /// `detector`: "sc" (Schmidl-Cox) or "mf" (matched filter), for both receivers.
    /// `scenario`: the scenario that drives the stations, such as "clean"; without
    /// one the session runs until freed and takes host input only from the page.
    /// Builds the modem, which takes a while.
    #[wasm_bindgen(constructor)]
    pub fn new(
        mode: &str,
        seed: f64,
        cnr_db: f32,
        fading: Option<String>,
        detector: &str,
        scenario: Option<String>,
    ) -> Result<JsSession, JsError> {
        build(mode, seed, cnr_db, fading.as_deref(), detector, scenario.as_deref())
            .map(JsSession)
            .map_err(|e| JsError::new(&e))
    }

    /// A command line from the host of `station`, an index into the scenario's `stations.names`.
    pub fn host_line(&mut self, station: f64, line: &str) -> Result<(), JsError> {
        let i = station_index(station, self.0.topology().names.len()).map_err(|e| JsError::new(&e))?;
        self.0.host_line(i, line);
        Ok(())
    }

    /// Data from the host of `station`, an index into the scenario's `stations.names`.
    pub fn host_data(&mut self, station: f64, data: &[u8]) -> Result<(), JsError> {
        let i = station_index(station, self.0.topology().names.len()).map_err(|e| JsError::new(&e))?;
        self.0.host_data(i, data);
        Ok(())
    }

    /// Runs up to `steps` steps of 10 ms; returns their events as a JSON array.
    pub fn step(&mut self, steps: f64) -> Result<String, JsError> {
        self.run(steps).map_err(|e| JsError::new(&e))
    }

    /// [`Self::step`], with its refusal as a message, since a `JsError` cannot be made outside wasm.
    fn run(&mut self, steps: f64) -> Result<String, String> {
        let steps: u32 = whole("steps", steps)?;
        let mut events = Vec::new();
        for _ in 0..steps {
            if self.0.state() != State::Running {
                break;
            }
            events.extend(self.0.step().iter().map(JsEvent::from));
        }
        // invariant: JsEvent holds only strings and finite-or-null numbers, which always serialize.
        Ok(serde_json::to_string(&events).expect("events serialize"))
    }

    /// "running", "done" or "failed". Always "running" without a scenario.
    pub fn state(&self) -> String {
        match self.0.state() {
            State::Running => "running",
            State::Done => "done",
            State::Failed => "failed",
        }
        .into()
    }

    /// Simulated time, seconds.
    pub fn now(&self) -> f64 {
        self.0.now()
    }

    /// Turns the monitor receiver on or off. Off drops the audio not yet taken.
    pub fn set_audio(&mut self, on: bool) {
        self.0.set_audio(on);
    }

    /// The monitor audio of the steps since the last call, at 48 kHz, as a
    /// `Float32Array` of frames of `audio_channels()` samples: left is what A
    /// transmits, right what B transmits, and what any other station transmits is
    /// on both, at half its level on each. Its first frame is at `now()` before those
    /// steps ran.
    pub fn take_audio(&mut self) -> Vec<f32> {
        self.0.take_audio()
    }

    /// Samples per frame of `take_audio`.
    pub fn audio_channels(&self) -> u32 {
        CHANNELS as u32
    }
}

/// A level as the burst view's pickers list it. Mirrored by `LevelInfo` in `web/src/messages.ts`.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct JsLevel {
    name: &'static str,
    max_ncw: usize,
}

/// The size of [`fornborg_core::Stft`]. Mirrored by `StftInfo` in `web/src/messages.ts`.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct JsStft {
    hop: usize,
    window: usize,
    frames: usize,
    bins: usize,
    bin_hz: f32,
}

/// The coding of the header or the payload. Mirrored by `CodingInfo` in `web/src/messages.ts`.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct JsCoding {
    codewords: usize,
    /// Information bits per codeword: `data_bytes`, then for the payload a CRC-32.
    info_bits: usize,
    /// The payload's data bytes per codeword; the header's 12 packed bytes.
    data_bytes: usize,
    code_bits: usize,
    bits_per_point: usize,
}

impl From<&Part> for JsCoding {
    fn from(p: &Part) -> Self {
        Self {
            codewords: p.coded.coded.len() / p.coded.n,
            info_bits: p.coded.k,
            data_bytes: p.coded.data_bytes,
            code_bits: p.coded.n,
            bits_per_point: p.bits_per_point(),
        }
    }
}

/// What the page needs to lay out the grids of a [`JsBurst`]. Mirrored by `BurstMeta`
/// in `web/src/messages.ts`. Symbol counts are per part, in the order sent; the grids
/// hold `num_carriers` values per symbol.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct JsBurstMeta {
    mode: &'static str,
    level: u8,
    level_name: &'static str,
    ncw: usize,
    /// Every level of the mode, by index.
    levels: Vec<JsLevel>,
    /// The name of each role, by the number a cell's role has in [`JsBurst::roles`].
    roles: Vec<&'static str>,
    fs_hz: f32,
    first_bin: usize,
    num_carriers: usize,
    bin_hz: f32,
    symbol_len: usize,
    leader_symbols: usize,
    header_symbols: usize,
    payload_symbols: usize,
    samples: usize,
    stft: JsStft,
    header: JsCoding,
    payload: JsCoding,
}

fn role_names() -> Vec<&'static str> {
    let mut names = vec![""; Role::ALL.len()];
    Role::ALL.iter().for_each(|&r| names[r as usize] = r.name());
    names
}

fn meta(anatomy: &Anatomy, b: &BurstAnatomy) -> Result<JsBurstMeta, String> {
    let p = anatomy.params();
    let levels = (0..LEVELS.len() as u8)
        .map(|l| Ok(JsLevel { name: LEVELS[usize::from(l)].name, max_ncw: anatomy.max_ncw(l)? }))
        .collect::<Result<_, fornborg_core::AnatomyError>>()
        .map_err(|e| e.to_string())?;
    Ok(JsBurstMeta {
        mode: p.name,
        level: b.level,
        level_name: LEVELS[usize::from(b.level)].name,
        ncw: b.ncw,
        levels,
        roles: role_names(),
        fs_hz: p.fs,
        first_bin: p.first_bin,
        num_carriers: p.num_carriers,
        bin_hz: p.bin_hz(),
        symbol_len: p.symbol_len(),
        leader_symbols: b.layout.leader,
        header_symbols: b.layout.header,
        payload_symbols: b.layout.payload,
        samples: b.samples,
        stft: JsStft {
            hop: b.stft.hop,
            window: b.stft.window,
            frames: b.stft.frames,
            bins: b.stft.bins,
            bin_hz: b.stft.bin_hz,
        },
        header: (&b.header).into(),
        payload: (&b.payload).into(),
    })
}

/// The modems of the burst view, one per mode, each built on first use and kept.
#[wasm_bindgen(js_name = Anatomy)]
#[derive(Default)]
pub struct JsAnatomy {
    modes: Vec<Anatomy>,
}

impl JsAnatomy {
    /// The anatomy of `mode`, built if it is not yet; whether it was built now.
    fn get(&mut self, mode: &str) -> Result<(&Anatomy, bool), String> {
        let found = self.modes.iter().position(|a| a.params().name == mode);
        let (i, built) = match found {
            Some(i) => (i, false),
            None => {
                self.modes.push(Anatomy::new(mode).map_err(|e| e.to_string())?);
                (self.modes.len() - 1, true)
            }
        };
        Ok((&self.modes[i], built))
    }

    fn build(&mut self, mode: &str, level: f64, ncw: f64) -> Result<JsBurst, String> {
        let level: u8 = whole("level", level)?;
        let ncw: u32 = whole("ncw", ncw)?;
        let (anatomy, _) = self.get(mode)?;
        let b = anatomy.burst(level, ncw as usize).map_err(|e| e.to_string())?;
        // invariant: the meta holds only strings and finite numbers, which always serialize.
        let meta = serde_json::to_string(&meta(anatomy, &b)?).expect("burst meta serializes");
        let nc = anatomy.params().num_carriers;
        let parts = [&b.header, &b.payload];
        let xy = |v: &[fornborg_core::Complex32]| v.iter().flat_map(|c| [c.re, c.im]).collect();
        Ok(JsBurst {
            meta,
            roles: b.roles.iter().map(|&r| r as u8).collect(),
            magnitude_db: b.magnitude_db,
            stft_db: b.stft.db,
            cell_bits: b.cell_bits,
            ideal: xy(&b.ideal),
            equalised: xy(&b.equalised),
            data_bits: parts.iter().flat_map(|p| p.coded.data.iter().copied()).collect(),
            scramble_bits: parts.iter().flat_map(|p| p.coded.scramble.iter().copied()).collect(),
            bit_cells: parts
                .iter()
                .flat_map(|p| p.places.iter())
                .map(|at| u32::try_from((at.symbol * nc + at.carrier) * 8 + at.bit))
                .collect::<Result<_, _>>()
                .map_err(|_| "the burst has too many cells to index".to_string())?,
        })
    }
}

#[wasm_bindgen(js_class = Anatomy)]
impl JsAnatomy {
    #[wasm_bindgen(constructor)]
    pub fn new() -> JsAnatomy {
        JsAnatomy::default()
    }

    /// Builds the modem of `mode` ("narrow" or "wide") unless it is built already,
    /// which takes a while; returns whether it built one now.
    pub fn prepare(&mut self, mode: &str) -> Result<bool, JsError> {
        self.get(mode).map(|(_, built)| built).map_err(|e| JsError::new(&e))
    }

    /// The burst of `ncw` codewords of fixed text at `level` (0 to 6) in `mode`, as
    /// sent, with its cells' roles and measured magnitudes. `ncw` runs from 1 to the
    /// level's `maxNcw` in the meta.
    pub fn burst(&mut self, mode: &str, level: f64, ncw: f64) -> Result<JsBurst, JsError> {
        self.build(mode, level, ncw).map_err(|e| JsError::new(&e))
    }
}

/// One burst for the page. Each getter returns a fresh copy.
#[wasm_bindgen(js_name = Burst)]
pub struct JsBurst {
    meta: String,
    roles: Vec<u8>,
    magnitude_db: Vec<f32>,
    stft_db: Vec<f32>,
    cell_bits: Vec<u8>,
    ideal: Vec<f32>,
    equalised: Vec<f32>,
    data_bits: Vec<u8>,
    scramble_bits: Vec<u8>,
    bit_cells: Vec<u32>,
}

#[wasm_bindgen(js_class = Burst)]
impl JsBurst {
    /// `BurstMeta` as JSON.
    pub fn meta(&self) -> String {
        self.meta.clone()
    }

    /// One role per cell, symbol by symbol (`numCarriers` per symbol), as a
    /// `Uint8Array`; the meta's `roles` names each number.
    pub fn roles(&self) -> Vec<u8> {
        self.roles.clone()
    }

    /// Each cell's measured magnitude, dB, in the order of `roles()`, as a `Float32Array`.
    pub fn magnitude_db(&self) -> Vec<f32> {
        self.magnitude_db.clone()
    }

    /// The spectrogram, dB, frame by frame (`stft.bins` per frame), as a `Float32Array`.
    pub fn stft_db(&self) -> Vec<f32> {
        self.stft_db.clone()
    }

    /// The bits each header and payload cell sends, in the order of `roles()`, as a
    /// `Uint8Array`: a point's first bit in the highest of its part's `bitsPerPoint`
    /// places; 0 in other cells.
    pub fn cell_bits(&self) -> Vec<u8> {
        self.cell_bits.clone()
    }

    /// The point each header and payload cell sends, I then Q, in the order of
    /// `roles()`, as a `Float32Array`; NaN in other cells.
    pub fn ideal(&self) -> Vec<f32> {
        self.ideal.clone()
    }

    /// The point read back from the burst's own audio, equalised, laid out as `ideal()`.
    pub fn equalised(&self) -> Vec<f32> {
        self.equalised.clone()
    }

    /// Information bits before scrambling, as a `Uint8Array`: the header's, then the
    /// payload's codeword by codeword, `infoBits` per codeword.
    pub fn data_bits(&self) -> Vec<u8> {
        self.data_bits.clone()
    }

    /// What scrambling XORs onto each bit of `data_bits()`, laid out the same.
    pub fn scramble_bits(&self) -> Vec<u8> {
        self.scramble_bits.clone()
    }

    /// Where each coded bit is sent, as a `Uint32Array`: the header's, then the
    /// payload's codeword by codeword, `codeBits` per codeword, each as `cell * 8 + bit`,
    /// `cell` indexing `roles()` and `bit` counting from the point's first bit. A
    /// codeword's first `infoBits` coded bits are its scrambled information bits.
    pub fn bit_cells(&self) -> Vec<u32> {
        self.bit_cells.clone()
    }
}

/// A [`RxMonEvent`] as the page reads it. Mirrored by `MonitorEvent` in
/// `web/src/messages.ts`. A `Burst` carries its header's fields, `burst` being its kind;
/// `level_name` is null for a level vardeFM does not know; `ok` counts the codewords that
/// decoded, out of `ncw`; `rms_dbfs` and `peak_dbfs` are the received level over the
/// burst; `calls` is set only for a connect request or acknowledgement whose call signs
/// decoded. A `Miss` is placed at `t`, the start of its preamble A, and reported later;
/// `stage` is the name of its `MissStage`, `snr_db` null if it did not demodulate.
#[derive(Serialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
enum JsMonEvent {
    Burst {
        t: f64,
        burst: String,
        session: u8,
        level: u8,
        level_name: Option<&'static str>,
        ncw: u8,
        ok: usize,
        req_level: u8,
        burst_id: u8,
        ack_burst: u8,
        ack_offset: u32,
        bitmap: u32,
        flags: u8,
        snr_db: f32,
        rms_dbfs: f32,
        peak_dbfs: f32,
        calls: Option<JsCalls>,
        preview: JsPreview,
    },
    Miss {
        t: f64,
        stage: &'static str,
        snr_db: Option<f32>,
        rms_dbfs: f32,
        peak_dbfs: f32,
    },
    Busy {
        t: f64,
        on: bool,
    },
}

/// [`fornborg_core::Calls`]. Mirrored by `MonitorCalls` in `web/src/messages.ts`.
#[derive(Serialize)]
struct JsCalls {
    src: String,
    dst: String,
    digis: Vec<String>,
}

/// [`fornborg_core::Preview`]. Mirrored by `MonitorPreview` in `web/src/messages.ts`.
#[derive(Serialize)]
struct JsPreview {
    hex: String,
    text: String,
    bytes: usize,
}

impl From<RxMonEvent> for JsMonEvent {
    fn from(e: RxMonEvent) -> Self {
        match e {
            RxMonEvent::Burst(b) => {
                let h = b.header;
                JsMonEvent::Burst {
                    t: b.t,
                    burst: format!("{:?}", h.kind),
                    session: h.session,
                    level: h.level,
                    level_name: b.level_name,
                    ncw: h.ncw,
                    ok: b.codewords_ok,
                    req_level: h.req_level,
                    burst_id: h.burst_id,
                    ack_burst: h.ack_burst,
                    ack_offset: h.ack_offset,
                    bitmap: h.bitmap,
                    flags: h.flags,
                    snr_db: b.snr_db,
                    rms_dbfs: b.audio.rms_dbfs,
                    peak_dbfs: b.audio.peak_dbfs,
                    calls: b.calls.map(|c| JsCalls { src: c.src, dst: c.dst, digis: c.digis }),
                    preview: JsPreview { hex: b.preview.hex, text: b.preview.text, bytes: b.preview.bytes },
                }
            }
            RxMonEvent::Miss { t, miss } => JsMonEvent::Miss {
                t,
                stage: miss.stage.name(),
                snr_db: miss.snr_db,
                rms_dbfs: miss.level.rms_dbfs,
                peak_dbfs: miss.level.peak_dbfs,
            },
            RxMonEvent::Busy { t, on } => JsMonEvent::Busy { t, on },
        }
    }
}

/// An [`AudioLevel`] as the page reads it. Mirrored by `MonitorPush.input` in `web/src/messages.ts`.
#[derive(Serialize)]
struct JsLevelDbfs {
    rms_dbfs: f32,
    peak_dbfs: f32,
}

impl From<AudioLevel> for JsLevelDbfs {
    fn from(l: AudioLevel) -> Self {
        Self { rms_dbfs: l.rms_dbfs, peak_dbfs: l.peak_dbfs }
    }
}

/// What one [`JsRxMon::push`] gives. Mirrored by `MonitorPush` in `web/src/messages.ts`.
/// `input`: the level of the pushed audio as it came in.
#[derive(Serialize)]
struct JsMonPush {
    events: Vec<JsMonEvent>,
    input: JsLevelDbfs,
}

/// Validated arguments of [`JsRxMon::new`]; refusals as messages, since a `JsError`
/// cannot be made outside wasm.
fn build_monitor(mode: &str, detector: &str, input_hz: f64) -> Result<RxMon, String> {
    let detector: Detector = detector.parse()?;
    let input_hz: u32 = whole("input_hz", input_hz)?;
    RxMon::new(mode, detector, input_hz).map_err(|e| e.to_string())
}

/// A receive-only listener: audio in, every vardeFM burst it hears out.
#[wasm_bindgen(js_name = RxMon)]
pub struct JsRxMon(RxMon);

#[wasm_bindgen(js_class = RxMon)]
impl JsRxMon {
    /// `mode`: "narrow" or "wide". `detector`: "sc" (Schmidl-Cox) or "mf" (matched
    /// filter). `input_hz`: the rate of the audio `push` gets, a whole number of Hz from
    /// [`fornborg_core::MIN_INPUT_HZ`] to [`fornborg_core::MAX_INPUT_HZ`]. Builds the modem, which takes a while.
    #[wasm_bindgen(constructor)]
    pub fn new(mode: &str, detector: &str, input_hz: f64) -> Result<JsRxMon, JsError> {
        build_monitor(mode, detector, input_hz).map(JsRxMon).map_err(|e| JsError::new(&e))
    }

    /// Pushes audio at the input rate, full scale 1, in chunks of any size; returns what
    /// the monitor heard and the chunk's level as JSON.
    pub fn push(&mut self, samples: &[f32]) -> String {
        let out = self.0.push(samples);
        let push =
            JsMonPush { events: out.events.into_iter().map(JsMonEvent::from).collect(), input: out.input.into() };
        // invariant: the push holds only strings, numbers and options; serde_json writes a
        // non-finite number as null rather than failing.
        serde_json::to_string(&push).expect("monitor push serializes")
    }

    /// Seconds of audio the receiver has had, at the modem's rate.
    pub fn now(&self) -> f64 {
        self.0.now()
    }
}

/// A trial as the page reads it. Mirrored by `ProbeTrial` in `web/src/messages.ts`.
/// `outcome`: "received", "missed", "wrong-header" or "codewords"; `failed`: the
/// codewords lost, 0 unless `outcome` is "codewords". `snr_db`: the receiver's estimate,
/// null where it returned no burst.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct JsTrial {
    outcome: &'static str,
    failed: usize,
    snr_db: Option<f32>,
}

impl From<Trial> for JsTrial {
    fn from(t: Trial) -> Self {
        let (outcome, failed) = match t.outcome {
            Outcome::Received => ("received", 0),
            Outcome::Missed => ("missed", 0),
            Outcome::WrongHeader => ("wrong-header", 0),
            Outcome::Codewords { failed } => ("codewords", failed),
        };
        Self { outcome, failed, snr_db: t.snr_db }
    }
}

/// One step of a run as the page reads it. Mirrored by `ProbeStep` in `web/src/messages.ts`.
/// `trials` and `lost` are the tally after this trial; `lo` and `hi` the bounds of its
/// Wilson interval (see `Tally::interval`); `verdict`: "below", "above" or "undecided"
/// once the run has one, which ends it, null before.
#[derive(Serialize)]
struct JsStep {
    trial: JsTrial,
    trials: u32,
    lost: u32,
    lo: f64,
    hi: f64,
    verdict: Option<&'static str>,
}

impl JsStep {
    fn new(trial: Trial, run: &Run) -> Self {
        let tally = run.tally();
        let (lo, hi) = tally.interval();
        let verdict = run.verdict().map(verdict_name);
        Self { trial: trial.into(), trials: tally.trials, lost: tally.lost, lo, hi, verdict }
    }
}

fn verdict_name(v: Verdict) -> &'static str {
    match v {
        Verdict::Below => "below",
        Verdict::Above => "above",
        Verdict::Undecided => "undecided",
    }
}

/// How a knee search ended, as the page reads it. Mirrored by `KneeEnd` in
/// `web/src/messages.ts`. `end`: "crossing", "undecided" or "beyond", as [`KneeEnd`]'s
/// variants. The knee lies between `lo_db` and `hi_db`, dB; None leaves that side open.
/// `knee_db`: the knee reported, None where the search found none.
#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
struct JsKneeEnd {
    end: &'static str,
    knee_db: Option<f32>,
    lo_db: Option<f32>,
    hi_db: Option<f32>,
}

impl From<KneeEnd> for JsKneeEnd {
    fn from(e: KneeEnd) -> Self {
        let knee_db = e.knee_db();
        let (end, lo_db, hi_db) = match e {
            KneeEnd::Crossing { lo_db, hi_db } => ("crossing", Some(lo_db), Some(hi_db)),
            KneeEnd::Undecided { cnr_db } => ("undecided", Some(cnr_db), Some(cnr_db)),
            KneeEnd::Beyond { cnr_db, verdict: Verdict::Below } => ("beyond", None, Some(cnr_db)),
            KneeEnd::Beyond { cnr_db, .. } => ("beyond", Some(cnr_db), None),
        };
        Self { end, knee_db, lo_db, hi_db }
    }
}

/// One step of a knee search as the page reads it. Mirrored by `KneeStep` in
/// `web/src/messages.ts`. `step` belongs to the run at `cnr_db`, dB; `end` is None until the
/// search ends.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct JsKneeStep {
    cnr_db: f32,
    step: JsStep,
    end: Option<JsKneeEnd>,
}

/// The trials of the sensitivity view for one mode, and the one run it steps.
#[wasm_bindgen(js_name = Probe)]
pub struct JsProbe {
    probe: Probe,
    run: Option<Run>,
    knee: Option<Knee>,
}

/// Validated arguments of [`JsProbe::new`]; refusals as messages, as for [`build`].
fn probe(mode: &str, detector: &str) -> Result<JsProbe, String> {
    let detector: Detector = detector.parse()?;
    let probe = Probe::new(mode, detector).map_err(|e| e.to_string())?;
    Ok(JsProbe { probe, run: None, knee: None })
}

impl JsProbe {
    /// The level, CNR and seed of a run or search, checked; `db_name` names the CNR in refusals.
    fn args(level: f64, db_name: &str, db: f64, seed: f64) -> Result<(u8, f32, u32), String> {
        let level: u8 = whole("level", level)?;
        let seed: u32 = whole("seed", seed)?;
        if !db.is_finite() {
            return Err(format!("{db_name} must be a finite number, not {db}"));
        }
        Ok((level, db as f32, seed))
    }

    fn begin(&mut self, level: f64, cnr_db: f64, seed: f64) -> Result<(), String> {
        let (level, cnr_db, seed) = Self::args(level, "cnr_db", cnr_db, seed)?;
        self.run = Some(self.probe.start(level, cnr_db, seed).map_err(|e| e.to_string())?);
        Ok(())
    }

    fn next(&mut self) -> Result<String, String> {
        let run = self.run.as_mut().ok_or("no run to step: start one first")?;
        let t = self.probe.step(run).map_err(|e| e.to_string())?;
        // invariant: a step holds only strings, integers, finite numbers and an f32, which always serialize.
        Ok(serde_json::to_string(&JsStep::new(t, run)).expect("step serializes"))
    }

    fn begin_knee(&mut self, level: f64, around_db: f64, seed: f64) -> Result<(), String> {
        let (level, around_db, seed) = Self::args(level, "around_db", around_db, seed)?;
        self.knee = Some(self.probe.start_knee(level, around_db, seed).map_err(|e| e.to_string())?);
        Ok(())
    }

    fn next_knee(&mut self) -> Result<String, String> {
        let knee = self.knee.as_mut().ok_or("no knee search to step: start one first")?;
        let t = self.probe.step_knee(knee).map_err(|e| e.to_string())?;
        let step = JsKneeStep {
            cnr_db: knee.run().cnr_db(),
            step: JsStep::new(t, knee.run()),
            end: knee.end().map(JsKneeEnd::from),
        };
        // invariant: as for `next`, plus optional f32s, which always serialize.
        Ok(serde_json::to_string(&step).expect("knee step serializes"))
    }
}

#[wasm_bindgen(js_class = Probe)]
impl JsProbe {
    /// The modem and channel of `mode`, "narrow" or "wide", with `detector`, "sc" (Schmidl-Cox)
    /// or "mf" (matched filter); building it takes a while.
    #[wasm_bindgen(constructor)]
    pub fn new(mode: &str, detector: &str) -> Result<JsProbe, JsError> {
        probe(mode, detector).map_err(|e| JsError::new(&e))
    }

    /// Starts a run of trials at `level` (0 to 6) through the channel at `cnr_db`, replacing
    /// any run before. `seed` is a whole number that fits a u32. A refused run leaves the
    /// one before as it was.
    pub fn start(&mut self, level: f64, cnr_db: f64, seed: f64) -> Result<(), JsError> {
        self.begin(level, cnr_db, seed).map_err(|e| JsError::new(&e))
    }

    /// Runs the run's next trial; returns the step as JSON. Refuses a run with a verdict.
    pub fn step(&mut self) -> Result<String, JsError> {
        self.next().map_err(|e| JsError::new(&e))
    }

    /// Starts a knee search at `level` with its bracket around `around_db`, the level's
    /// recorded point, replacing any search before; `seed` as for `start`. A refused search
    /// leaves the one before as it was.
    pub fn start_knee(&mut self, level: f64, around_db: f64, seed: f64) -> Result<(), JsError> {
        self.begin_knee(level, around_db, seed).map_err(|e| JsError::new(&e))
    }

    /// Runs the knee search's next trial; returns the step as JSON. Refuses a search that has ended.
    pub fn step_knee(&mut self) -> Result<String, JsError> {
        self.next_knee().map_err(|e| JsError::new(&e))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use fornborg_core::Scenario as _;
    use serde_json::Value;

    #[test]
    fn every_burst_is_one_tx_and_one_rx_in_the_json() {
        let mut session = JsSession(build("narrow", 1.0, 20.0, None, "sc", Some("clean")).unwrap());
        let mut events: Vec<Value> = Vec::new();
        while session.0.state() == State::Running {
            events.extend(serde_json::from_str::<Vec<Value>>(&session.run(100.0).unwrap()).unwrap());
        }
        let of = |kind: &str| events.iter().filter(|e| e["kind"] == kind).collect::<Vec<_>>();
        let (tx, rx) = (of("tx"), of("rx"));
        assert!(!tx.is_empty());
        // At the default 20 dB every burst decodes, so each one is received once, by the other station.
        assert_eq!(tx.len(), rx.len());
        // The receiver returns a burst up to ncp/2 before its last sample, and an rx is
        // stamped at the start of the step that found it.
        let p = vardefm_modem::OfdmParams::by_name("narrow").unwrap();
        let early_s = (fornborg_core::STEP + p.ncp / 2) as f64 / f64::from(p.fs);
        for (t, r) in tx.iter().zip(&rx) {
            assert_eq!(t["burst"], r["burst"]);
            assert_eq!(t["ncw"], r["ncw"]);
            assert_ne!(t["station"], r["station"]);
            assert_eq!(t["addressee"], r["station"]);
            assert_eq!(r["ok"], r["ncw"]);
            let tx_end = t["t"].as_f64().unwrap() + t["seconds"].as_f64().unwrap();
            assert!(r["t"].as_f64().unwrap() >= tx_end - early_s);
        }
        assert!(events.iter().all(|e| e["text"].as_str().is_some_and(|s| !s.is_empty())));
        // The pair has no digipeater.
        assert!(tx.iter().all(|t| t["repeat"] == false), "{tx:?}");
        // web/src/goodput.ts starts the data phase at the first codeword burst named "Data".
        assert!(tx.iter().any(|t| t["burst"] == "Data" && t["ncw"].as_u64().unwrap() > 0), "{tx:?}");
        let delivered: u64 =
            of("data").iter().filter(|e| e["station"] == 1).map(|e| e["bytes"].as_u64().unwrap()).sum();
        assert_eq!(delivered, fornborg_core::Clean::TEXT.len() as u64);
    }

    /// Every event of clean in the narrow mode at `cnr_db`, as the page reads them.
    fn clean_json(cnr_db: f32) -> Vec<Value> {
        let mut session = JsSession(build("narrow", 1.0, cnr_db, None, "sc", Some("clean")).unwrap());
        let mut events: Vec<Value> = Vec::new();
        while session.0.state() == State::Running {
            events.extend(serde_json::from_str::<Vec<Value>>(&session.run(100.0).unwrap()).unwrap());
        }
        events
    }

    #[test]
    fn a_miss_reaches_the_page_with_its_start_and_stage() {
        let events = clean_json(0.0);
        let misses: Vec<_> = events.iter().filter(|e| e["kind"] == "miss").collect();
        assert!(!misses.is_empty(), "{events:?}");
        for m in misses {
            assert!(m["start_s"].as_f64().unwrap() <= m["t"].as_f64().unwrap(), "{m}");
            assert!(["header", "demodulate"].contains(&m["stage"].as_str().unwrap()), "{m}");
            assert!(m["snr_db"].is_number() || m["snr_db"].is_null(), "{m}");
        }
    }

    #[test]
    fn a_wait_reaches_the_page_with_its_length_or_null_while_busy() {
        let events = clean_json(20.0);
        let waits: Vec<_> = events.iter().filter(|e| e["kind"] == "wait").collect();
        assert!(waits.iter().any(|w| w["seconds"].as_f64().is_some_and(|s| s > 0.0)), "{waits:?}");
        assert!(waits.iter().any(|w| w["seconds"].is_null()), "{waits:?}");
    }

    #[test]
    fn a_session_is_built_with_or_without_a_scenario() {
        assert_eq!(build("narrow", 1.0, 4.0, None, "mf", Some("clean")).unwrap().state(), State::Running);
        assert_eq!(build("wide", 1.0, 4.0, None, "sc", None).unwrap().state(), State::Running);
    }

    #[test]
    fn bad_arguments_are_refused_with_a_message() {
        let err = |r: Result<Session, String>| r.err().unwrap();
        assert_eq!(err(build("narrow", 1.0, 4.0, None, "sc", Some("bogus"))), "unknown scenario \"bogus\"");
        assert!(err(build("bogus", 1.0, 4.0, None, "sc", None)).contains("unknown mode"));
        assert!(err(build("narrow", 1.0, f32::NAN, None, "sc", None)).contains("CNR"));
        assert!(err(build("narrow", 1.0, 4.0, None, "bogus", None)).contains("bogus"));
    }

    #[test]
    fn host_input_reaches_only_the_station_it_names() {
        for (station, call, other) in [(0.0, "LA1AAA", "LA2BBB"), (1.0, "LA2BBB", "LA1AAA")] {
            let mut session = JsSession(build("narrow", 1.0, 20.0, None, "sc", None).unwrap());
            assert!(session.host_line(station, &format!("MYCALL {call}")).is_ok());
            assert!(session.host_line(station, &format!("CONNECT {call} {other}")).is_ok());
            let events: Vec<Value> = serde_json::from_str(&session.run(200.0).unwrap()).unwrap();
            let keyed: Vec<&Value> = events.iter().filter(|e| e["kind"] == "tx").map(|e| &e["station"]).collect();
            assert!(!keyed.is_empty(), "station {station} never keyed up");
            assert!(keyed.iter().all(|&s| *s == station), "station {station}: {keyed:?}");
        }
    }

    #[test]
    fn a_fading_spec_is_parsed_and_a_bad_one_refused() {
        assert!(build("narrow", 1.0, 10.0, Some("rayleigh:10"), "sc", None).is_ok());
        assert!(build("narrow", 1.0, 10.0, Some("rician:10:6"), "sc", None).is_ok());
        let err = |f: &str| build("narrow", 1.0, 10.0, Some(f), "sc", None).err().unwrap();
        assert!(err("bogus").contains("fading"));
        assert!(err("rayleigh:-1").contains("Doppler"));
        assert!(err("rayleigh:24000").contains("below"));
    }

    #[test]
    fn the_list_gives_each_scenario_s_own_defaults() {
        let list: Vec<Value> = serde_json::from_str(&list().unwrap()).unwrap();
        let names: Vec<&str> = list.iter().map(|s| s["name"].as_str().unwrap()).collect();
        let core: Vec<_> = fornborg_core::scenarios();
        assert_eq!(names, core.iter().map(|s| s.name()).collect::<Vec<_>>());
        for (s, c) in list.iter().zip(&core) {
            let d = c.defaults();
            let expected = serde_json::json!({
                "mode": d.mode,
                "seed": d.seed,
                "cnrDb": d.cnr_db,
                "fading": d.fading.map(|f| f.to_string()),
                "detector": d.detector.name(),
            });
            assert_eq!(s["defaults"], expected, "{}", c.name());
            assert_eq!(s["description"], c.description(), "{}", c.name());
        }
    }

    #[test]
    fn every_listed_scenario_builds_from_its_listed_defaults() {
        let list: Vec<Value> = serde_json::from_str(&list().unwrap()).unwrap();
        assert_eq!(list.len(), fornborg_core::scenarios().len());
        for s in &list {
            let (name, d) = (s["name"].as_str().unwrap(), &s["defaults"]);
            assert!(s["description"].as_str().is_some_and(|t| !t.is_empty()), "{name}");
            let session = build(
                d["mode"].as_str().unwrap(),
                d["seed"].as_f64().unwrap(),
                d["cnrDb"].as_f64().unwrap() as f32,
                d["fading"].as_str(),
                d["detector"].as_str().unwrap(),
                Some(name),
            );
            assert!(session.is_ok(), "{name}: {:?}", session.err());
        }
        let fast_car = list.iter().find(|s| s["name"] == "fast-car").unwrap();
        assert_eq!(
            fast_car["defaults"]["fading"],
            fornborg_core::Variant::fast_car().defaults().fading.unwrap().to_string()
        );
    }

    /// Decodes every text byte of a burst from its boundary arrays as
    /// `web/src/components/trace.ts` does: coded bits numbered header first, a coded
    /// bit's cell as `cell * 8 + bit`, a point's first bit highest in `cell_bits`, an
    /// information bit as its coded bit of the same index, XORed with its scramble bit.
    #[test]
    fn the_page_s_reading_of_the_bit_arrays_gives_back_the_text() {
        let mut anatomy = JsAnatomy::default();
        for (mode, level) in [("narrow", 5.0), ("wide", 0.0), ("wide", 3.0)] {
            let b = anatomy.build(mode, level, 2.0).unwrap();
            let m: Value = serde_json::from_str(&b.meta).unwrap();
            let c = |part: &str, k: &str| m[part][k].as_u64().unwrap() as usize;
            let header_coded = c("header", "codewords") * c("header", "codeBits");
            let header_info = c("header", "codewords") * c("header", "infoBits");
            let (k, n, bps, size) = (
                c("payload", "infoBits"),
                c("payload", "codeBits"),
                c("payload", "bitsPerPoint"),
                c("payload", "dataBytes"),
            );
            let payload_role = Role::Payload as u8;
            let text = Anatomy::TEXT.as_bytes();
            for j in 0..2 {
                for byte in 0..size {
                    let mut v = 0u8;
                    for i in 0..8 {
                        let at = b.bit_cells[header_coded + j * n + 8 * byte + i] as usize;
                        let (cell, bit) = (at / 8, at % 8);
                        assert_eq!(b.roles[cell], payload_role, "{mode} level {level}");
                        let sent = (b.cell_bits[cell] >> (bps - 1 - bit)) & 1;
                        let info = header_info + j * k + 8 * byte + i;
                        let data = sent ^ b.scramble_bits[info];
                        assert_eq!(data, b.data_bits[info], "{mode} level {level} codeword {j} byte {byte} bit {i}");
                        v = (v << 1) | data;
                    }
                    assert_eq!(
                        v,
                        text[(j * size + byte) % text.len()],
                        "{mode} level {level} codeword {j} byte {byte}"
                    );
                }
            }
        }
    }

    #[test]
    fn a_burst_comes_with_grids_the_size_its_meta_gives() {
        let mut anatomy = JsAnatomy::default();
        for mode in ["narrow", "wide"] {
            assert!(anatomy.get(mode).unwrap().1, "{mode} built on first use");
            assert!(!anatomy.get(mode).unwrap().1, "{mode} kept");
            let b = anatomy.build(mode, 2.0, 2.0).unwrap();
            let m: Value = serde_json::from_str(&b.meta).unwrap();
            let n = |k: &str| m[k].as_u64().unwrap() as usize;
            let symbols = n("leaderSymbols") + 2 + n("headerSymbols") + n("payloadSymbols");
            assert_eq!(b.roles.len(), symbols * n("numCarriers"), "{mode}");
            assert_eq!(b.magnitude_db.len(), b.roles.len());
            assert_eq!(n("samples"), symbols * n("symbolLen"));
            assert_eq!(
                b.stft_db.len(),
                (m["stft"]["frames"].as_u64().unwrap() * m["stft"]["bins"].as_u64().unwrap()) as usize
            );
            assert_eq!((m["mode"].as_str(), m["level"].as_u64(), m["ncw"].as_u64()), (Some(mode), Some(2), Some(2)));
            assert_eq!(m["levelName"], "QPSK 3/4");
            assert_eq!(m["levels"].as_array().unwrap().len(), 7);
            let names = m["roles"].as_array().unwrap();
            for r in Role::ALL {
                assert_eq!(names[r as usize], r.name());
            }
            assert!(b.roles.iter().all(|&r| usize::from(r) < names.len()));
            assert!(m["levels"].as_array().unwrap().iter().all(|l| l["maxNcw"].as_u64().unwrap() >= 1));
            let cells = b.roles.len();
            assert_eq!((b.cell_bits.len(), b.ideal.len(), b.equalised.len()), (cells, 2 * cells, 2 * cells));
            let (h, p) = (&m["header"], &m["payload"]);
            let c = |v: &Value, k: &str| v[k].as_u64().unwrap() as usize;
            assert_eq!((c(h, "codewords"), c(h, "infoBits"), c(h, "codeBits"), c(h, "bitsPerPoint")), (1, 96, 400, 1));
            assert_eq!(
                (c(p, "codewords"), c(p, "infoBits"), c(p, "codeBits"), c(p, "bitsPerPoint")),
                (2, 1800, 2400, 2)
            );
            assert_eq!(b.data_bits.len(), 96 + 2 * 1800);
            assert_eq!(b.scramble_bits.len(), b.data_bits.len());
            assert_eq!(b.bit_cells.len(), 400 + 2 * 2400);
            assert!(b.bit_cells.iter().all(|&x| (x / 8) < cells as u32 && x % 8 < 2));
        }
        assert_eq!(anatomy.modes.len(), 2);
    }

    #[test]
    fn a_bad_burst_request_is_refused_with_a_message() {
        let mut anatomy = JsAnatomy::default();
        assert!(anatomy.build("bogus", 0.0, 1.0).err().unwrap().contains("unknown mode"));
        assert!(anatomy.build("narrow", 9.0, 1.0).err().unwrap().contains("no level 9"));
        assert!(anatomy.build("narrow", 0.0, 0.0).err().unwrap().contains("must be 1 to"));
        assert!(anatomy.modes.iter().all(|a| a.params().name == "narrow"));
    }

    #[test]
    fn a_burst_level_or_ncw_that_is_not_a_whole_number_is_refused_before_any_modem_is_built() {
        let mut anatomy = JsAnatomy::default();
        for x in NOT_U32.into_iter().chain([256.0, 262.0]) {
            let e = anatomy.build("wide", x, 1.0).err().unwrap();
            assert!(e.starts_with("level must be a whole number that fits a u8"), "{x}: {e}");
        }
        for x in NOT_U32 {
            let e = anatomy.build("wide", 0.0, x).err().unwrap();
            assert!(e.starts_with("ncw must be a whole number that fits a u32"), "{x}: {e}");
        }
        assert!(anatomy.modes.is_empty());
    }

    #[test]
    fn only_stations_below_the_count_exist() {
        assert_eq!(station_index(0.0, 2), Ok(0));
        assert_eq!(station_index(1.0, 2), Ok(1));
        assert!(station_index(2.0, 2).is_err());
        assert_eq!(station_index(2.0, 3), Ok(2));
        assert!(station_index(3.0, 3).is_err());
    }

    #[test]
    fn stations_reach_the_page_with_names_hears_and_order() {
        // One way round, so a transposed `hears` would show: D hears A, B hears D, A hears B.
        let chain = Topology {
            names: vec!["A".into(), "B".into(), "D".into()],
            hears: vec![vec![false, true, false], vec![false, false, true], vec![true, false, false]],
            order: vec![0, 2, 1],
            digi: vec![None, None, Some("LA3DDD".into())],
            calls: vec!["LA1AAA".into(), "LA2BBB".into(), "LA3DDD".into()],
        };
        let json = serde_json::to_value(JsStations::from(&chain)).unwrap();
        assert_eq!(
            json,
            serde_json::json!({
                "names": ["A", "B", "D"],
                "hears": [[false, true, false], [false, false, true], [true, false, false]],
                "order": [0, 2, 1],
                "digi": [null, null, "LA3DDD"],
            })
        );
    }

    #[test]
    fn a_repeat_reaches_the_page_as_one() {
        let tx = |repeat| {
            let header = vardefm_modem::Header::default();
            let e = Event::Tx { t: 1.0, station: 2, name: "D".into(), header, seconds: 0.5, repeat, addressee: None };
            serde_json::to_value(JsEvent::from(&e)).unwrap()
        };
        assert_eq!(tx(true)["repeat"], true);
        assert_eq!(tx(false)["repeat"], false);
    }

    #[test]
    fn a_burst_s_addressee_reaches_the_page_as_an_index_or_null() {
        let tx = |addressee| {
            let header = vardefm_modem::Header::default();
            let e = Event::Tx { t: 1.0, station: 0, name: "A".into(), header, seconds: 0.5, repeat: false, addressee };
            serde_json::to_value(JsEvent::from(&e)).unwrap()
        };
        assert_eq!(tx(Some(1))["addressee"], 1);
        assert_eq!(tx(None)["addressee"], Value::Null);
    }

    #[test]
    fn every_listed_scenario_lists_the_stations_its_sessions_run() {
        let json = |t: &Topology| serde_json::to_value(JsStations::from(t)).unwrap();
        let list: Vec<Value> = serde_json::from_str(&list().unwrap()).unwrap();
        for s in &list {
            let name = s["name"].as_str().unwrap();
            // The page's channel settings never change a scenario's stations.
            let session = build("wide", 7.0, 3.0, None, "mf", Some(name)).unwrap();
            assert_eq!(s["stations"], json(session.topology()), "{name}");
        }
        let chain = json(&fornborg_core::Variant::digipeater().defaults().topology);
        let on_chain: Vec<&Value> = list.iter().filter(|s| s["stations"] == chain).map(|s| &s["name"]).collect();
        assert_eq!(on_chain, ["digipeater"]);
    }

    #[test]
    fn a_session_without_a_scenario_runs_the_pair() {
        let session = build("narrow", 1.0, 20.0, None, "sc", None).unwrap();
        assert_eq!(session.topology(), &Topology::pair());
    }

    #[test]
    fn a_probe_steps_its_run_in_order_and_reports_the_tally() {
        let mut probe = JsProbe::new("narrow", "sc").unwrap();
        assert!(probe.next().unwrap_err().contains("no run"));
        probe.begin(0.0, 30.0, 1.0).unwrap();
        for i in 1..=3 {
            let step: Value = serde_json::from_str(&probe.next().unwrap()).unwrap();
            assert_eq!(step["trial"]["outcome"], "received");
            assert_eq!(step["trial"]["failed"], 0);
            assert!(step["trial"]["snrDb"].is_number());
            assert_eq!((step["trials"].as_u64(), step["lost"].as_u64()), (Some(i), Some(0)));
            assert!(step["lo"].as_f64().unwrap() == 0.0 && step["hi"].as_f64().unwrap() < 1.0);
            assert_eq!(step["verdict"], Value::Null);
        }
    }

    #[test]
    fn a_trial_s_outcome_and_a_verdict_reach_the_page_as_their_names() {
        let run = Probe::new("narrow", Detector::SchmidlCox).unwrap().start(0, 10.0, 1).unwrap();
        let missed = Trial { outcome: Outcome::Missed, snr_db: None };
        let step = serde_json::to_value(JsStep::new(missed, &run)).unwrap();
        assert_eq!(step["trial"], serde_json::json!({ "outcome": "missed", "failed": 0, "snrDb": null }));
        assert_eq!((step["lo"].as_f64(), step["hi"].as_f64()), (Some(0.0), Some(1.0)));
        let lost = Trial { outcome: Outcome::Codewords { failed: 2 }, snr_db: Some(3.5) };
        assert_eq!(
            serde_json::to_value(JsTrial::from(lost)).unwrap(),
            serde_json::json!({ "outcome": "codewords", "failed": 2, "snrDb": 3.5 })
        );
        let wrong = Trial { outcome: Outcome::WrongHeader, snr_db: Some(1.0) };
        assert_eq!(serde_json::to_value(JsTrial::from(wrong)).unwrap()["outcome"], "wrong-header");
    }

    #[test]
    fn a_clean_run_ends_below_the_target_at_its_second_look_and_refuses_more() {
        let mut probe = JsProbe::new("narrow", "sc").unwrap();
        probe.begin(0.0, 30.0, 1.0).unwrap();
        let steps: Vec<Value> = (0..100).map(|_| serde_json::from_str(&probe.next().unwrap()).unwrap()).collect();
        // 0 of 50 leaves the upper bound at 0.111, above the target; 0 of 100 clears it.
        assert!(steps[..99].iter().all(|s| s["verdict"].is_null()));
        assert_eq!(steps[99]["verdict"], "below");
        assert_eq!(steps[99]["trials"], 100);
        assert!(probe.next().unwrap_err().contains("verdict already"));
    }

    #[test]
    fn a_bad_run_is_refused_with_a_message_and_leaves_the_run_before() {
        let mut probe = JsProbe::new("wide", "sc").unwrap();
        probe.begin(1.0, 20.0, 1.0).unwrap();
        for x in NOT_U32.into_iter().chain([256.0]) {
            let e = probe.begin(x, 10.0, 1.0).unwrap_err();
            assert!(e.starts_with("level must be a whole number that fits a u8"), "{x}: {e}");
        }
        for x in NOT_U32 {
            let e = probe.begin(0.0, 10.0, x).unwrap_err();
            assert!(e.starts_with("seed must be a whole number that fits a u32"), "{x}: {e}");
        }
        for x in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
            let e = probe.begin(0.0, x, 1.0).unwrap_err();
            assert!(e.starts_with("cnr_db must be a finite number"), "{x}: {e}");
        }
        assert!(probe.begin(7.0, 10.0, 1.0).unwrap_err().contains("no level 7"));
        assert_eq!(probe.run.as_ref().map(|r| (r.level(), r.cnr_db(), r.seed())), Some((1, 20.0, 1)));
    }

    #[test]
    fn a_knee_search_steps_with_the_cnr_of_each_trial_s_run_and_refuses_bad_arguments() {
        let mut probe = JsProbe::new("narrow", "sc").unwrap();
        assert!(probe.next_knee().unwrap_err().contains("no knee search"));
        probe.begin_knee(0.0, 30.0, 1.0).unwrap();
        let step: Value = serde_json::from_str(&probe.next_knee().unwrap()).unwrap();
        assert_eq!(step["cnrDb"], 32.0);
        assert_eq!(step["step"]["trial"]["outcome"], "received");
        assert_eq!(step["step"]["trials"], 1);
        assert_eq!(step["end"], Value::Null);
        for x in NOT_U32 {
            assert!(probe.begin_knee(0.0, 10.0, x).unwrap_err().starts_with("seed must be"), "{x}");
        }
        assert!(probe.begin_knee(0.0, f64::NAN, 1.0).unwrap_err().starts_with("around_db must be a finite"));
        assert!(probe.begin_knee(7.0, 10.0, 1.0).unwrap_err().contains("no level 7"));
        assert_eq!(probe.knee.as_ref().map(|k| k.run().tally().trials), Some(1));
    }

    #[test]
    fn a_probe_is_built_with_either_detector_and_refuses_another() {
        assert!(probe("narrow", "sc").is_ok());
        assert!(probe("wide", "mf").is_ok());
        assert!(probe("narrow", "xx").is_err());
        assert!(probe("bogus", "sc").err().unwrap().contains("unknown mode"));
    }

    #[test]
    fn a_knee_end_reaches_the_page_as_its_name_and_the_open_sides_of_its_bracket() {
        let js = |e: KneeEnd| serde_json::to_value(JsKneeEnd::from(e)).unwrap();
        assert_eq!(
            js(KneeEnd::Crossing { lo_db: 4.5, hi_db: 4.75 }),
            serde_json::json!({ "end": "crossing", "kneeDb": 4.625, "loDb": 4.5, "hiDb": 4.75 })
        );
        assert_eq!(
            js(KneeEnd::Undecided { cnr_db: 5.0 }),
            serde_json::json!({ "end": "undecided", "kneeDb": 5.0, "loDb": 5.0, "hiDb": 5.0 })
        );
        assert_eq!(
            js(KneeEnd::Beyond { cnr_db: 25.0, verdict: Verdict::Above }),
            serde_json::json!({ "end": "beyond", "kneeDb": null, "loDb": 25.0, "hiDb": null })
        );
        assert_eq!(
            js(KneeEnd::Beyond { cnr_db: -15.0, verdict: Verdict::Below }),
            serde_json::json!({ "end": "beyond", "kneeDb": null, "loDb": null, "hiDb": -15.0 })
        );
    }

    #[test]
    fn the_page_s_copies_of_the_probe_constants_match_the_core() {
        // web/src/sensitivity.ts copies these for its text and tile grid; update it with them.
        assert_eq!(fornborg_core::LOOKS, [50, 100, 200, 400]);
        assert_eq!(fornborg_core::TARGET_FER, 0.1);
        assert_eq!(fornborg_core::CODEWORDS, 4);
        assert_eq!(fornborg_core::LEVELS.len(), 7);
        // The page labels the interval at `Z` as 98.75 %: 5 % split over the four looks.
        assert_eq!(fornborg_core::Z, 2.498);
    }

    /// Numbers that wasm-bindgen would truncate or wrap into a valid `u32`.
    const NOT_U32: [f64; 7] = [2.7, -1.0, 4_294_967_296.0, 4_294_967_297.0, f64::NAN, f64::INFINITY, f64::NEG_INFINITY];

    #[test]
    fn whole_takes_only_whole_numbers_in_range() {
        assert_eq!(whole::<u32>("n", 0.0), Ok(0));
        assert_eq!(whole::<u32>("n", -0.0), Ok(0));
        assert_eq!(whole::<u32>("n", 4_294_967_295.0), Ok(u32::MAX));
        assert_eq!(whole::<u8>("n", 255.0), Ok(255));
        assert!(whole::<u8>("n", 256.0).is_err());
        assert_eq!(whole::<i64>("n", 9_007_199_254_740_991.0), Ok(9_007_199_254_740_991));
        assert!(whole::<i64>("n", 9_007_199_254_740_992.0).is_err());
        assert!(whole::<i64>("n", 1e300).is_err());
        for x in NOT_U32 {
            let e = whole::<u32>("seed", x).unwrap_err();
            assert!(e.starts_with("seed must be a whole number that fits a u32"), "{x}: {e}");
        }
    }

    #[test]
    fn a_seed_that_is_not_a_whole_u32_is_refused() {
        for x in NOT_U32 {
            let e = build("narrow", x, 4.0, None, "sc", None).err().unwrap();
            assert!(e.starts_with("seed must be"), "{x}: {e}");
        }
    }

    #[test]
    fn a_station_that_is_not_a_whole_number_is_refused() {
        // host_line and host_data both take their station through station_index.
        for x in NOT_U32.into_iter().chain([0.5, 2.0]) {
            let e = station_index(x, 2).unwrap_err();
            assert_eq!(e, format!("no station {x}: must be a whole number below 2"));
        }
        assert_eq!(station_index(1.0, 2), Ok(1));
    }

    #[test]
    fn a_step_count_that_is_not_a_whole_u32_is_refused() {
        let mut session = JsSession(build("narrow", 1.0, 20.0, None, "sc", None).unwrap());
        for x in NOT_U32 {
            let e = session.run(x).unwrap_err();
            assert!(e.starts_with("steps must be"), "{x}: {e}");
        }
        assert_eq!(session.now(), 0.0);
        assert!(session.run(3.0).is_ok());
        assert!(session.now() > 0.0);
    }

    #[test]
    fn a_monitor_with_a_bad_mode_detector_or_rate_is_refused_with_a_message() {
        let err = |mode, detector, hz| build_monitor(mode, detector, hz).err().unwrap();
        assert!(err("bogus", "sc", 48_000.0).contains("unknown mode"));
        assert!(err("narrow", "bogus", 48_000.0).contains("unknown detector"));
        assert!(err("narrow", "sc", 4_000.0).contains("input rate 4000 Hz"));
        for x in NOT_U32 {
            let e = err("narrow", "sc", x);
            assert!(e.starts_with("input_hz must be a whole number that fits a u32"), "{x}: {e}");
        }
        assert!(build_monitor("wide", "mf", 44_100.0).is_ok());
    }

    #[test]
    fn silence_pushed_to_the_monitor_gives_no_events_and_its_level() {
        let mut mon = JsRxMon(build_monitor("narrow", "sc", 44_100.0).unwrap());
        let out: Value = serde_json::from_str(&mon.push(&[0.0; 4410])).unwrap();
        assert_eq!(out, serde_json::json!({ "events": [], "input": { "rms_dbfs": -120.0, "peak_dbfs": -120.0 } }));
        assert!((mon.now() - 0.1).abs() < 1e-3, "{}", mon.now());
    }

    #[test]
    fn a_burst_heard_by_the_monitor_reaches_the_page_with_its_header_and_busy_edges() {
        let params = vardefm_modem::OfdmParams::by_name("narrow").unwrap();
        let modem = vardefm_modem::Modem::new(params, 0.1);
        let size = vardefm_modem::Modem::payload_bytes(0);
        let header = vardefm_modem::Header {
            kind: fornborg_core::Kind::Data,
            session: 9,
            level: 0,
            ncw: 2,
            burst_id: 4,
            ..Default::default()
        };
        let payload = (0..2).map(|i| vec![b'a' + i; size]).collect();
        let mut audio = vec![0.0f32; 24_000];
        audio.extend(modem.modulate(&vardefm_modem::Burst { header, payload }));
        audio.resize(audio.len() + 24_000, 0.0);
        let mut mon = JsRxMon(build_monitor("narrow", "sc", 48_000.0).unwrap());
        let events: Vec<Value> = audio
            .chunks(960)
            .flat_map(|c| {
                let out: Value = serde_json::from_str(&mon.push(c)).unwrap();
                out["events"].as_array().unwrap().clone()
            })
            .collect();
        let kinds: Vec<&str> = events.iter().map(|e| e["kind"].as_str().unwrap()).collect();
        assert_eq!(kinds, ["busy", "burst", "busy"], "{events:?}");
        let b = &events[1];
        assert_eq!(
            (&b["burst"], &b["session"], &b["ncw"], &b["ok"], &b["burst_id"]),
            (&"Data".into(), &9.into(), &2.into(), &2.into(), &4.into())
        );
        assert_eq!(b["level_name"], LEVELS[0].name);
        assert_eq!(b["calls"], Value::Null);
        assert!(b["preview"]["text"].as_str().unwrap().starts_with("aaaa"), "{b}");
        assert_eq!(b["preview"]["bytes"], 2 * size);
        assert!(b["snr_db"].as_f64().unwrap() > 10.0, "{b}");
        assert!(b["peak_dbfs"].as_f64().unwrap() > b["rms_dbfs"].as_f64().unwrap(), "{b}");
        assert_eq!((&events[0]["on"], &events[2]["on"]), (&true.into(), &false.into()));
        let t = |e: &Value| e["t"].as_f64().unwrap();
        assert!(t(&events[0]) < t(b) && t(b) <= t(&events[2]) + 0.01, "{events:?}");
    }

    #[test]
    fn a_miss_heard_by_the_monitor_reaches_the_page_with_its_stage_and_level() {
        let level = AudioLevel { rms_dbfs: -30.0, peak_dbfs: -20.0 };
        let miss = fornborg_core::RxMiss {
            stage: fornborg_core::MissStage::Header,
            start_sample: 48_000,
            snr_db: None,
            level,
        };
        let json = serde_json::to_value(JsMonEvent::from(RxMonEvent::Miss { t: 1.0, miss })).unwrap();
        assert_eq!(
            json,
            serde_json::json!({
                "kind": "miss", "t": 1.0, "stage": "header", "snr_db": null, "rms_dbfs": -30.0, "peak_dbfs": -20.0,
            })
        );
    }

    #[test]
    fn the_call_signs_of_a_connect_request_reach_the_page() {
        let burst = fornborg_core::RxMonBurst {
            t: 2.0,
            header: vardefm_modem::Header { kind: fornborg_core::Kind::ConnectReq, ncw: 1, ..Default::default() },
            level_name: None,
            codewords_ok: 1,
            snr_db: 12.0,
            audio: AudioLevel { rms_dbfs: -30.0, peak_dbfs: -20.0 },
            calls: Some(fornborg_core::Calls {
                src: "LA1AAA".into(),
                dst: "LA2BBB".into(),
                digis: vec!["LA3DDD".into()],
            }),
            preview: fornborg_core::Preview { hex: "56 46".into(), text: "VF".into(), bytes: 2 },
        };
        let json = serde_json::to_value(JsMonEvent::from(RxMonEvent::Burst(burst))).unwrap();
        assert_eq!(json["kind"], "burst");
        assert_eq!(json["burst"], "ConnectReq");
        assert_eq!(json["level_name"], Value::Null);
        assert_eq!(json["calls"], serde_json::json!({ "src": "LA1AAA", "dst": "LA2BBB", "digis": ["LA3DDD"] }));
        assert_eq!(json["preview"], serde_json::json!({ "hex": "56 46", "text": "VF", "bytes": 2 }));
    }
}
