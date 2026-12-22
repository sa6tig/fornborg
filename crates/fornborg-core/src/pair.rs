//! Stations joined by the FM channel simulator: A and B, and in other topologies more.
//!
//! A stopgap copy of the stepping of `vardefm-tnc/src/simpair.rs` (sim-pair), without
//! its TCP ports, thread, pacing and recording. Like sim-pair, the stepping takes any
//! number of stations and sends each transmission to every station that hears the
//! sender, as a [`Topology`] says. Each station's seed follows from its index; for
//! the pair and the chain A - D - B that gives the seeds sim-pair gives them. Each
//! station that hears a transmission gets its own noise and fading, at the one CNR
//! that all links share (see `Pair::start_tx`).
//!
//! Each transmission also names the station it is for, its addressee, so the page can
//! tell a burst lost at the station that needed it from one only a bystander missed.
//! vardeFM does not expose a burst's next hop, so the addressee is a stopgap inferred
//! here from the sender's link peer and the [`Topology`] ([`Topology::addressee`] and
//! `Pair::repeat_addressee`). It can be wrong where those do not settle it: a direct
//! session in a mesh that also has a digipeater, or a path through more than one
//! digipeater.

use std::collections::VecDeque;
use std::sync::Arc;
use vardefm_engine::host::valid_call;
use vardefm_engine::{HostOut, Station, TxStart};
use vardefm_link::{LinkConfig, Wait};
use vardefm_modem::{Detector, Header, Modem, OfdmParams, RxEvent, RxMiss};
use vardefm_sim::{transmit, Fading, FmChannelConfig};

/// Samples per step: 10 ms at 48 kHz.
pub const STEP: usize = 480;

/// Channels of the monitor audio: left is what A transmits as heard on the channel,
/// right is what B transmits, and what any other station transmits is in the centre
/// (see `CENTRE`).
pub const CHANNELS: usize = 2;

/// Scales the monitor audio into full scale. Unscaled, the sum of both channels peaked
/// at up to about 5.3 in runs of 30 s with seeds 1 to 3 at 0, 4, 20 and 60 dB, in both
/// modes, and hardly changed with the CNR: the OFDM crest sets the peak, not the noise.
/// Each channel alone stays within full scale; a mono sum of a collision can clip.
pub const MONITOR_GAIN: f32 = 0.15;

pub const A: usize = 0;
pub const B: usize = 1;
/// The digipeater of [`Topology::chain`].
pub const D: usize = 2;
/// The third station of [`Topology::mesh`].
pub const C: usize = 2;
/// A's call sign, which the scenarios set with MYCALL.
pub const CALL_A: &str = "LA1AAA";
/// B's call sign, which the scenarios set with MYCALL.
pub const CALL_B: &str = "LA2BBB";

/// Share of a centre station's audio on each monitor channel. Half, not the
/// equal-power 1/sqrt(2): the page's mono plays the sum of both channels, where a
/// centre station then has the level of a station on one side, and while one station
/// transmits, neither channel peaks higher than with A or B, so `MONITOR_GAIN` keeps
/// its headroom. A centre station overlapping A or B raises that side to 1.5 times.
pub(crate) const CENTRE: f32 = 0.5;

/// The share of station `i`'s audio on each monitor channel.
fn pan(i: usize) -> [f32; CHANNELS] {
    match i {
        A => [1.0, 0.0],
        B => [0.0, 1.0],
        _ => [CENTRE, CENTRE],
    }
}

/// The stations of a [`Pair`]: their names, who hears whom, and the order the page
/// draws them in.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Topology {
    /// Station names by index. A station's log lines and its lane on the page carry its name.
    pub names: Vec<String>,
    /// `hears[to][from]`: whether station `to` receives what station `from` transmits.
    /// No station hears itself.
    pub hears: Vec<Vec<bool>>,
    /// Every station index once, in the order the page draws the lanes from top to
    /// bottom: along the chain, so a digipeater sits between the stations it joins.
    pub order: Vec<usize>,
    /// By index, the call sign a station repeats bursts for as a digipeater; None for a
    /// station that is no digipeater.
    pub digi: Vec<Option<String>>,
    /// By index, each station's own call sign, the one its scenario sets with MYCALL.
    /// `Pair` reads it only to map a link peer's call to a station.
    pub calls: Vec<String>,
}

impl Topology {
    /// A and B, each hearing the other.
    pub fn pair() -> Self {
        Self {
            names: vec!["A".into(), "B".into()],
            hears: vec![vec![false, true], vec![true, false]],
            order: vec![A, B],
            digi: vec![None, None],
            calls: vec![CALL_A.into(), CALL_B.into()],
        }
    }

    /// A, B and the digipeater D in a chain A - D - B: D hears both ends and repeats
    /// for `call`, and the ends do not hear each other.
    pub fn chain(call: &str) -> Self {
        Self {
            names: vec!["A".into(), "B".into(), "D".into()],
            hears: vec![vec![false, false, true], vec![false, false, true], vec![true, true, false]],
            order: vec![A, D, B],
            digi: vec![None, None, Some(call.into())],
            calls: vec![CALL_A.into(), CALL_B.into(), call.into()],
        }
    }

    /// A, B and C in a full mesh, each hearing both others, with C's call sign `call`.
    pub fn mesh(call: &str) -> Self {
        Self {
            names: vec!["A".into(), "B".into(), "C".into()],
            hears: vec![vec![false, true, true], vec![true, false, true], vec![true, true, false]],
            order: vec![A, B, C],
            digi: vec![None; 3],
            calls: vec![CALL_A.into(), CALL_B.into(), call.into()],
        }
    }

    /// The station whose call sign is `call`, ignoring case.
    pub fn station_of(&self, call: &str) -> Option<usize> {
        self.calls.iter().position(|c| c.eq_ignore_ascii_case(call))
    }

    /// The station a burst from `sender` is for, when the sender's link peer is `peer`:
    /// the peer if it hears the sender, else the one digipeater that hears the sender.
    /// None if there is no peer, the peer is no station here, or neither the peer nor
    /// exactly one digipeater hears the sender. Not for a digipeater's repeat.
    ///
    /// A stopgap: vardeFM does not expose a burst's next hop, so this infers it. It is
    /// wrong for a routed session whose peer also hears the sender directly.
    pub fn addressee(&self, sender: usize, peer: Option<&str>) -> Option<usize> {
        let peer = self.station_of(peer?)?;
        if peer != sender && self.hears[peer][sender] {
            return Some(peer);
        }
        let mut digis = (0..self.names.len()).filter(|&d| self.digi[d].is_some() && self.hears[d][sender]);
        match (digis.next(), digis.next()) {
            (Some(d), None) => Some(d),
            _ => None,
        }
    }

    /// Refuses a topology that has fewer than A and B or does not name stations 0 and 1
    /// so (`pan` places them by index), an empty or repeated name, is
    /// not square, has a station hear itself or one that no station hears, orders
    /// the stations other than once each, or does not say for each station whether it
    /// is a digipeater, and for which valid call sign, or does not give each station a
    /// valid call sign of its own.
    fn check(&self) -> Result<(), String> {
        let n = self.names.len();
        if n < 2 {
            return Err(format!("{n} stations: need at least A and B"));
        }
        if self.names[A] != "A" || self.names[B] != "B" {
            return Err(format!("stations 0 and 1 must be A and B, not {:?}", &self.names[..2]));
        }
        if let Some(i) = (0..n).find(|&i| self.names[i].is_empty() || self.names[..i].contains(&self.names[i])) {
            return Err(format!("station {i} has an empty or repeated name {:?}", self.names[i]));
        }
        if self.hears.len() != n || self.hears.iter().any(|row| row.len() != n) {
            return Err(format!("hears is not {n} by {n}"));
        }
        if let Some(i) = (0..n).find(|&i| self.hears[i][i]) {
            return Err(format!("station {i} hears itself"));
        }
        if let Some(i) = (0..n).find(|&i| !self.hears.iter().any(|row| row[i])) {
            return Err(format!("no station hears station {i}"));
        }
        let mut sorted = self.order.clone();
        sorted.sort_unstable();
        if sorted != (0..n).collect::<Vec<_>>() {
            return Err(format!("order {:?} does not list stations 0 to {} once each", self.order, n - 1));
        }
        if self.digi.len() != n {
            return Err(format!("digi has {} entries, not {n}", self.digi.len()));
        }
        let bad_call = |i: &usize| self.digi[*i].as_deref().is_some_and(|c| !valid_call(c));
        if let Some(i) = (0..n).find(bad_call) {
            return Err(format!("digipeater {i}: {:?} is no valid call sign", self.digi[i]));
        }
        if self.calls.len() != n {
            return Err(format!("calls has {} entries, not {n}", self.calls.len()));
        }
        let bad_own = |i: &usize| !valid_call(&self.calls[*i]) || self.station_of(&self.calls[*i]) != Some(*i);
        if let Some(i) = (0..n).find(bad_own) {
            return Err(format!("station {i} has an invalid or repeated call sign {:?}", self.calls[i]));
        }
        Ok(())
    }
}

#[derive(Clone, Debug)]
pub struct PairConfig {
    /// "narrow" or "wide".
    pub mode: String,
    /// Carrier-to-noise ratio in dB; None = noiseless. With fading, the mean CNR.
    pub cnr_db: Option<f32>,
    /// Flat fading of the carrier, the same on both directions; None = a static channel.
    /// Each burst fades independently of the others.
    pub fading: Option<Fading>,
    pub seed: u64,
    /// How every receiver finds bursts.
    pub detector: Detector,
    /// The stations; [`Topology::pair`] by default.
    pub topology: Topology,
}

impl Default for PairConfig {
    fn default() -> Self {
        Self {
            mode: "narrow".into(),
            cnr_db: Some(20.0),
            fading: None,
            seed: 1,
            detector: Detector::default(),
            topology: Topology::pair(),
        }
    }
}

/// A `PairConfig` the pair cannot run.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ConfigError {
    /// `PairConfig::mode` names no vardeFM mode.
    UnknownMode(String),
    /// The channel the config gives refuses `FmChannelConfig::check`; its message.
    Channel(String),
    /// The stations do not form a [`Topology`] the pair can run; why.
    Topology(String),
}

impl std::fmt::Display for ConfigError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::UnknownMode(mode) => write!(f, "unknown mode {mode:?}: must be narrow or wide"),
            Self::Channel(msg) => f.write_str(msg),
            Self::Topology(msg) => write!(f, "bad topology: {msg}"),
        }
    }
}

impl std::error::Error for ConfigError {}

/// Radio key-up delay, seconds (sim-pair's default). The receiving squelch stays
/// closed this long after a carrier starts.
pub const KEYUP_S: f32 = 0.05;
/// Leader before each burst, seconds; must exceed `KEYUP_S` (sim-pair's default).
pub(crate) const TXDELAY_S: f32 = 0.1;

/// Characters of a host's data that its log line shows; a delivery can be a whole
/// burst, several kilobytes.
const DATA_CHARS: usize = 60;

/// What happened at station `station`, whose name is `name`: the name travels with the
/// event so that its log line needs no [`Topology`].
#[derive(Clone, Debug, PartialEq)]
pub enum Event {
    /// A station's host got a line or data.
    Host { t: f64, station: usize, name: Arc<str>, out: HostOut },
    /// A station keyed up. `repeat`: a digipeater repeats another station's burst.
    /// `addressee`: the station the burst is for, inferred as the module doc says; None
    /// where that finds none.
    Tx { t: f64, station: usize, name: Arc<str>, header: Header, seconds: f32, repeat: bool, addressee: Option<usize> },
    /// A station's receiver found a burst.
    Rx { t: f64, station: usize, name: Arc<str>, header: Header, codewords_ok: usize, snr_db: f32 },
    /// A station's receiver detected a frame that did not become a burst. `t`: when it
    /// gave up; `start_s`: where the detector placed preamble A. Noise can cause one too.
    Miss { t: f64, station: usize, name: Arc<str>, start_s: f64, miss: RxMiss },
    /// A station's link chose to hold back its next burst. `t` is the step it was reported
    /// in, like every other event's, so events stay in time order; `wait.at_s` is when it was
    /// decided.
    Wait { t: f64, station: usize, name: Arc<str>, wait: Wait },
}

/// One log line, in the style of sim-pair's log.
impl std::fmt::Display for Event {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Event::Host { t, name, out: HostOut::Line(l), .. } => write!(f, "{t:8.2} s {name} host  {l}"),
            Event::Host { t, name, out: HostOut::Data(d), .. } => {
                let text = String::from_utf8_lossy(d);
                let shown: String = text.chars().take(DATA_CHARS).collect();
                let more = if shown.len() < text.len() { "…" } else { "" };
                write!(f, "{t:8.2} s {name} data  {} bytes {shown:?}{more}", d.len())
            }
            Event::Tx { t, name, header: h, seconds, repeat, .. } => write!(
                f,
                "{t:8.2} s {name} tx    {:<10} level {} cw {:>2} air {seconds:.2} s{}",
                format!("{:?}", h.kind),
                h.level,
                h.ncw,
                if *repeat { " repeat" } else { "" }
            ),
            Event::Rx { t, name, header: h, codewords_ok, snr_db, .. } => write!(
                f,
                "{t:8.2} s {name} rx    {:<10} cw {codewords_ok:>2}/{:<2} SNR {snr_db:5.1} dB",
                format!("{:?}", h.kind),
                h.ncw
            ),
            Event::Miss { t, name, start_s, miss, .. } => {
                write!(f, "{t:8.2} s {name} miss  {miss} from {start_s:.2} s")
            }
            Event::Wait { t, name, wait, .. } => write!(f, "{t:8.2} s {name} {wait}"),
        }
    }
}

/// A transmission, as `Pair` remembers it to address repeats.
struct Sent {
    station: usize,
    header: Header,
    /// The end station the burst's session is going to: the sender's link peer, or
    /// for a repeat, that of the burst it repeats.
    far_end: Option<usize>,
}

/// How many transmissions, and decodes per station, `Pair` remembers. A repeat goes
/// out within a second of the burst it repeats, a few bursts later at most.
const SENT_KEPT: usize = 32;
const HEARD_KEPT: usize = 16;

pub struct Pair {
    /// By index, as `topology` names them.
    stations: Vec<Station>,
    /// `topology.names`, shared with the events.
    names: Vec<Arc<str>>,
    topology: Topology,
    channel: FmChannelConfig,
    /// Audio on its way to each station: (start sample, samples).
    incoming: Vec<Vec<(u64, Arc<[f32]>)>>,
    /// Each transmission as heard on the channel, for the monitor: (start sample,
    /// transmitter, samples). Kept while audio is off too, so audio turned on during a
    /// burst plays the rest of it.
    on_air: Vec<(u64, usize, Arc<[f32]>)>,
    /// Sample index at which each station's transmission ends.
    tx_end: Vec<Option<u64>>,
    /// The last `SENT_KEPT` transmissions, oldest first.
    sent: VecDeque<Sent>,
    /// By station, the last `HEARD_KEPT` bursts it decoded whose sender is known, oldest
    /// first, with the far end of the sender's burst.
    heard: Vec<VecDeque<(Header, Option<usize>)>>,
    /// Current sample index.
    t: u64,
    tx_count: u64,
    seed: u64,
    /// Monitor audio not yet taken; None while audio is off.
    audio: Option<Vec<f32>>,
}

impl Pair {
    /// Builds the modem, which takes a while: it constructs the LDPC codes. The config is
    /// checked first, since `transmit` panics on a channel that `FmChannelConfig::check`
    /// refuses.
    pub fn new(cfg: &PairConfig) -> Result<Self, ConfigError> {
        let topology = cfg.topology.clone();
        topology.check().map_err(ConfigError::Topology)?;
        let unknown = || ConfigError::UnknownMode(cfg.mode.clone());
        let params = OfdmParams::by_name(&cfg.mode).ok_or_else(unknown)?;
        let channel = FmChannelConfig::by_name(&cfg.mode).ok_or_else(unknown)?;
        let channel = FmChannelConfig {
            cnr_db: cfg.cnr_db,
            fading: cfg.fading,
            clock_offset_ppm: 0.0,
            keyup_delay_s: KEYUP_S,
            lead_silence_s: 0.0,
            ..channel
        };
        channel.check().map_err(ConfigError::Channel)?;
        let modem = Arc::new(Modem::new(params, TXDELAY_S).with_detector(cfg.detector));
        let link = LinkConfig::default();
        let seed = (cfg.seed as u32).wrapping_mul(2);
        // sim-pair gives A seed + 1, B seed + 2 and its n-th digipeater seed + 2 + n,
        // which for D at index 2 is seed + 3.
        let stations: Vec<Station> = (0u32..)
            .zip(topology.names.iter().zip(&topology.digi))
            .map(|(i, (name, digi))| {
                let mut s = Station::new(name, modem.clone(), link.clone(), seed.wrapping_add(i + 1));
                if let Some(call) = digi {
                    s.set_digi(std::slice::from_ref(call));
                }
                s
            })
            .collect();
        let n = stations.len();
        Ok(Self {
            stations,
            names: topology.names.iter().map(|s| Arc::from(s.as_str())).collect(),
            topology,
            channel,
            incoming: vec![Vec::new(); n],
            on_air: Vec::new(),
            tx_end: vec![None; n],
            sent: VecDeque::new(),
            heard: vec![VecDeque::new(); n],
            t: 0,
            tx_count: 0,
            seed: cfg.seed,
            audio: None,
        })
    }

    fn fs(&self) -> f64 {
        self.stations[0].modem().fs() as f64
    }

    /// The stations: their names, who hears whom, and their order on the page.
    pub fn topology(&self) -> &Topology {
        &self.topology
    }

    /// Simulated time, seconds.
    pub fn now(&self) -> f64 {
        self.t as f64 / self.fs()
    }

    /// A command line from station `i`'s host.
    pub fn host_line(&mut self, i: usize, line: &str) {
        let now = self.now();
        self.stations[i].host_line(now, line);
    }

    /// Data from station `i`'s host.
    pub fn host_data(&mut self, i: usize, data: &[u8]) {
        self.stations[i].host_data(data);
    }

    /// Turns the monitor receiver on or off. While it is on, each step appends `STEP`
    /// frames of `CHANNELS` samples to the audio that [`Pair::take_audio`] returns.
    /// Turning it off drops what was not taken.
    pub fn set_audio(&mut self, on: bool) {
        if on != self.audio.is_some() {
            self.audio = on.then(Vec::new);
        }
    }

    /// Drains the monitor audio made since the last call: each transmission as heard
    /// on the channel, scaled by `MONITOR_GAIN`, at the modem's sample rate,
    /// interleaved by frame, placed by its transmitter (see `CHANNELS`). Empty while
    /// audio is off.
    pub fn take_audio(&mut self) -> Vec<f32> {
        self.audio.as_mut().map(std::mem::take).unwrap_or_default()
    }

    /// Advances one step of `STEP` samples.
    pub fn step(&mut self) -> Vec<Event> {
        let now = self.now();
        let mut events = Vec::new();

        for s in &mut self.stations {
            s.tick(now);
        }

        let n = self.stations.len();
        for i in 0..n {
            if self.tx_end[i].is_some_and(|e| e <= self.t) {
                self.tx_end[i] = None;
                self.stations[i].tx_done(now);
            }
        }

        for i in 0..n {
            if self.tx_end[i].is_none() {
                // The peer before polling: sending a link's last burst can end its session.
                let peer = self.stations[i].link_view().peer;
                if let Some(tx) = self.stations[i].poll_tx(now) {
                    let name = self.names[i].clone();
                    let (header, seconds, repeat) = (tx.header, tx.seconds, tx.repeat);
                    let (addressee, far_end) = if repeat {
                        let far_end = self.repeat_addressee(i, &header);
                        (far_end, far_end)
                    } else {
                        let peer = peer.as_deref();
                        (self.topology.addressee(i, peer), peer.and_then(|p| self.topology.station_of(p)))
                    };
                    events.push(Event::Tx { t: now, station: i, name, header, seconds, repeat, addressee });
                    if self.sent.len() == SENT_KEPT {
                        self.sent.pop_front();
                    }
                    self.sent.push_back(Sent { station: i, header, far_end });
                    self.start_tx(i, tx);
                }
            }
        }

        let (a, b) = (self.t, self.t + STEP as u64);
        if let Some(audio) = &mut self.audio {
            let mut frames = vec![0f32; STEP * CHANNELS];
            for (s, from, heard) in &self.on_air {
                let end = s + heard.len() as u64;
                if end <= a || *s >= b {
                    continue;
                }
                let share = pan(*from).map(|p| p * MONITOR_GAIN);
                let frames = frames.as_chunks_mut::<CHANNELS>().0;
                for k in a.max(*s)..b.min(end) {
                    let x = heard[(k - s) as usize];
                    frames[(k - a) as usize].iter_mut().zip(share).for_each(|(f, g)| *f += g * x);
                }
            }
            audio.extend(frames);
        }
        self.on_air.retain(|(s, _, heard)| s + heard.len() as u64 > b);

        for i in 0..n {
            let mut chunk = vec![0f32; STEP];
            for (s, audio) in &self.incoming[i] {
                let end = s + audio.len() as u64;
                if end <= a || *s >= b {
                    continue;
                }
                for k in a.max(*s)..b.min(end) {
                    chunk[(k - a) as usize] += audio[(k - s) as usize];
                }
            }
            self.incoming[i].retain(|(s, audio)| s + audio.len() as u64 > b);
            let end_s = b as f64 / self.fs();
            for e in self.stations[i].rx_audio(now, &chunk) {
                let name = self.names[i].clone();
                match e {
                    RxEvent::Burst(burst) => {
                        self.note_heard(i, burst.header);
                        let codewords_ok = burst.payload.iter().filter(|p| p.is_some()).count();
                        let (header, snr_db) = (burst.header, burst.snr_db);
                        events.push(Event::Rx { t: now, station: i, name, header, codewords_ok, snr_db });
                    }
                    RxEvent::Miss(miss) => {
                        let start_s = self.stations[i].rx_time(miss.start_sample, end_s);
                        events.push(Event::Miss { t: now, station: i, name, start_s, miss });
                    }
                }
            }
        }

        for i in 0..n {
            for wait in self.stations[i].take_waits() {
                events.push(Event::Wait { t: now, station: i, name: self.names[i].clone(), wait });
            }
        }

        for i in 0..n {
            for out in self.stations[i].take_output() {
                events.push(Event::Host { t: now, station: i, name: self.names[i].clone(), out });
            }
        }

        self.t = b;
        events
    }

    /// Station `i` decoded `header`: if `i` is a digipeater, remembers it with the far
    /// end of its sender's burst, the last one sent with that exact header by a station
    /// `i` hears.
    fn note_heard(&mut self, i: usize, header: Header) {
        if self.topology.digi[i].is_none() {
            return;
        }
        let hears = &self.topology.hears[i];
        let Some(sent) = self.sent.iter().rev().find(|s| s.header == header && hears[s.station]) else { return };
        let heard = &mut self.heard[i];
        if heard.len() == HEARD_KEPT {
            heard.pop_front();
        }
        heard.push_back((header, sent.far_end));
    }

    /// The station a repeat with `header` from digipeater `d` is for: the session's end
    /// station that did not send the original, found from the last burst `d` decoded with
    /// the same kind, session, burst id and direction. Both ends can send a burst of the
    /// same kind and id; only the direction tells them apart, since a repeat changes
    /// nothing but the header's route field. A stopgap, as the module doc says; it
    /// assumes one digipeater on the path.
    fn repeat_addressee(&self, d: usize, header: &Header) -> Option<usize> {
        let same = |h: &Header| {
            h.kind == header.kind
                && h.session == header.session
                && h.burst_id == header.burst_id
                && h.up() == header.up()
        };
        self.heard[d].iter().rev().find(|(h, _)| same(h)).and_then(|(_, far_end)| *far_end)
    }

    /// Sends `tx` through the channel once per station that hears `i`, each with its own
    /// seed, so each link gets its own noise and fading; all links share one channel
    /// config, and so one CNR. The first hearer's seed depends on the transmission alone,
    /// which keeps a pair's seeds those of sim-pair; each further hearer's is offset by a
    /// multiple of 2^32, past any transmission count. The monitor plays what the first
    /// hearer gets.
    fn start_tx(&mut self, i: usize, tx: TxStart) {
        let base = self.seed.wrapping_mul(100_000).wrapping_add(self.tx_count);
        let hearers = (0..self.stations.len()).filter(|&j| self.topology.hears[j][i]);
        for (k, j) in (0u64..).zip(hearers) {
            let channel = FmChannelConfig { seed: base.wrapping_add(k << 32), ..self.channel.clone() };
            let heard: Arc<[f32]> = transmit(&channel, &tx.audio).into();
            if k == 0 {
                self.on_air.push((self.t, i, heard.clone()));
            }
            self.incoming[j].push((self.t, heard));
        }
        self.tx_count += 1;
        self.tx_end[i] = Some(self.t + tx.audio.len() as u64);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn data_line(d: &[u8]) -> String {
        Event::Host { t: 1.0, station: B, name: "B".into(), out: HostOut::Data(d.to_vec()) }.to_string()
    }

    /// [`Topology::chain`] with D no digipeater.
    fn chain() -> Topology {
        Topology { digi: vec![None; 3], ..Topology::chain("LA3DDD") }
    }

    fn with(topology: Topology) -> Result<Pair, ConfigError> {
        Pair::new(&PairConfig { topology, ..PairConfig::default() })
    }

    fn chain_pair() -> Pair {
        let mut pair = with(chain()).unwrap();
        for (i, call) in [(A, "LA1AAA"), (B, "LA2BBB"), (D, "LA3DDD")] {
            pair.host_line(i, &format!("MYCALL {call}"));
        }
        pair
    }

    /// Steps `pair` for `seconds`; returns the events and the monitor audio.
    fn run(pair: &mut Pair, seconds: f64) -> (Vec<Event>, Vec<f32>) {
        let (mut events, mut audio) = (Vec::new(), Vec::new());
        while pair.now() < seconds {
            events.extend(pair.step());
            audio.extend(pair.take_audio());
        }
        (events, audio)
    }

    #[test]
    fn the_pair_is_a_and_b_hearing_each_other_in_that_order() {
        let pair = Pair::new(&PairConfig::default()).unwrap();
        assert_eq!(pair.topology(), &Topology::pair());
        assert_eq!(pair.topology().hears, [[false, true], [true, false]]);
        assert_eq!(pair.topology().order, [A, B]);
    }

    #[test]
    fn the_chain_names_each_station_at_its_index_and_makes_d_the_digipeater() {
        let chain = Topology::chain("LA3DDD");
        assert_eq!([&chain.names[A], &chain.names[B], &chain.names[D]], ["A", "B", "D"]);
        assert_eq!(chain.digi, [None, None, Some("LA3DDD".into())]);
        assert_eq!(chain.order, [A, D, B]);
    }

    #[test]
    fn a_topology_the_pair_cannot_run_is_refused() {
        let refused = |t: Topology| with(t).err();
        let mut alone = Topology::pair();
        alone.names.truncate(1);
        let mut ragged = chain();
        ragged.hears[1].pop();
        let mut deaf_to_self = chain();
        deaf_to_self.hears[D][D] = true;
        let mut twice = chain();
        twice.order = vec![A, D, D];
        let mut swapped = chain();
        swapped.names.swap(A, B);
        let mut same_name = chain();
        same_name.names[D] = "A".into();
        let mut unnamed = chain();
        unnamed.names[D] = String::new();
        let mut unheard = chain();
        unheard.hears[A][D] = false;
        unheard.hears[B][D] = false;
        let mut short_digi = chain();
        short_digi.digi.pop();
        let mut short_calls = chain();
        short_calls.calls.pop();
        let mut same_call = chain();
        same_call.calls[D] = "la1aaa".into();
        let mut bad_own_call = chain();
        bad_own_call.calls[B] = "LA2 BBB".into();
        let mut empty_call = chain();
        empty_call.digi[D] = Some(String::new());
        let mut bad_call = chain();
        bad_call.digi[D] = Some("LA3 DDD".into());
        for (t, why) in [
            (alone, "1 stations"),
            (swapped, "stations 0 and 1 must be A and B, not [\"B\", \"A\"]"),
            (same_name, "station 2 has an empty or repeated name \"A\""),
            (unnamed, "station 2 has an empty or repeated name \"\""),
            (unheard, "no station hears station 2"),
            (ragged, "hears is not 3 by 3"),
            (deaf_to_self, "station 2 hears itself"),
            (twice, "order [0, 2, 2]"),
            (short_digi, "digi has 2 entries, not 3"),
            (short_calls, "calls has 2 entries, not 3"),
            (same_call, "station 2 has an invalid or repeated call sign \"la1aaa\""),
            (bad_own_call, "station 1 has an invalid or repeated call sign \"LA2 BBB\""),
            (empty_call, "digipeater 2: Some(\"\") is no valid call sign"),
            (bad_call, "digipeater 2: Some(\"LA3 DDD\") is no valid call sign"),
        ] {
            let e = refused(t).map(|e| e.to_string()).unwrap_or_default();
            assert!(e.contains(why), "{why}: {e}");
        }
    }

    #[test]
    fn each_event_carries_its_station_s_name_into_the_log() {
        let mut pair = chain_pair();
        pair.host_line(A, "CONNECT LA1AAA LA2BBB");
        let (events, _) = run(&mut pair, 2.0);
        let line = |station: usize, kind: &str| {
            events
                .iter()
                .filter(|e| matches!(e, Event::Tx { station: s, .. } | Event::Rx { station: s, .. } if *s == station))
                .map(Event::to_string)
                .find(|l| l.contains(kind))
                .unwrap_or_else(|| panic!("no {kind} at station {station}: {events:#?}"))
        };
        assert!(line(A, " tx ").contains(" s A tx    ConnectReq"), "{}", line(A, " tx "));
        assert!(line(D, " rx ").contains(" s D rx    ConnectReq"), "{}", line(D, " rx "));
    }

    #[test]
    fn a_burst_reaches_only_the_stations_that_hear_its_sender() {
        let mut pair = chain_pair();
        pair.host_line(A, "CONNECT LA1AAA LA2BBB");
        let (events, _) = run(&mut pair, 3.0);
        let rx_at: Vec<usize> = events
            .iter()
            .filter_map(|e| if let Event::Rx { station, .. } = e { Some(*station) } else { None })
            .collect();
        // B hears only D, and D, not addressed and no digipeater, never answers.
        assert!(rx_at.contains(&D), "{events:#?}");
        assert!(!rx_at.contains(&B), "{events:#?}");
        assert!(events.iter().all(|e| !matches!(e, Event::Tx { station: B | D, .. })), "{events:#?}");
    }

    #[test]
    fn a_burst_goes_where_hears_says_from_sender_to_receiver_not_back() {
        // One way round: D hears A, B hears D, A hears B, and none hears back.
        let topology = Topology {
            hears: vec![vec![false, true, false], vec![false, false, true], vec![true, false, false]],
            ..chain()
        };
        let mut pair = with(topology).unwrap();
        pair.host_line(A, "MYCALL LA1AAA");
        pair.host_line(A, "CONNECT LA1AAA LA2BBB");
        let (events, _) = run(&mut pair, 2.5);
        let rx_at: Vec<usize> = events
            .iter()
            .filter_map(|e| if let Event::Rx { station, .. } = e { Some(*station) } else { None })
            .collect();
        assert_eq!(rx_at, [D], "{events:#?}");
    }

    #[test]
    fn a_repeat_says_so_in_its_log_line() {
        let tx = |repeat| {
            let header = Header { ncw: 2, level: 1, ..Header::default() };
            Event::Tx { t: 1.0, station: D, name: "D".into(), header, seconds: 0.5, repeat, addressee: None }
                .to_string()
        };
        assert!(tx(true).ends_with(" air 0.50 s repeat"), "{}", tx(true));
        assert!(tx(false).ends_with(" air 0.50 s"), "{}", tx(false));
    }

    #[test]
    fn the_monitor_puts_a_left_and_a_third_station_in_the_centre() {
        let frames = |caller: usize, line: &str| {
            let mut pair = chain_pair();
            pair.host_line(caller, "MYCALL LA9ZZZ");
            pair.set_audio(true);
            pair.host_line(caller, line);
            let (events, audio) = run(&mut pair, 0.5);
            // Only the caller keys up this early: its first burst outlasts the run.
            assert!(events.iter().all(|e| !matches!(e, Event::Tx { station, .. } if *station != caller)));
            assert_eq!(audio.len(), (pair.now() * pair.fs()).round() as usize * CHANNELS);
            audio.as_chunks::<CHANNELS>().0.to_vec()
        };
        // A and D send the same call, so their bursts are alike, though not sample for
        // sample: each station's own seed goes into its burst.
        let a = frames(A, "CONNECT LA9ZZZ LA2BBB");
        let d = frames(D, "CONNECT LA9ZZZ LA2BBB");
        assert!(a.iter().all(|f| f[1] == 0.0));
        assert!(d.iter().all(|f| f[0] == f[1]));
        let rms =
            |f: &[[f32; CHANNELS]]| (f.iter().map(|f| f64::from(f[0]).powi(2)).sum::<f64>() / f.len() as f64).sqrt();
        let ratio = rms(&d) / rms(&a);
        assert!((ratio / f64::from(CENTRE) - 1.0).abs() < 0.02, "D's level is {ratio} of A's");
    }

    #[test]
    fn each_hearer_gets_its_own_noise_and_the_monitor_plays_the_first() {
        let mut pair = chain_pair();
        pair.set_audio(true);
        pair.host_line(D, "CONNECT LA3DDD LA2BBB");
        while pair.on_air.is_empty() {
            pair.step();
        }
        let [(_, at_a), (_, at_b)] = [&pair.incoming[A][0], &pair.incoming[B][0]];
        assert_eq!(at_a.len(), at_b.len());
        assert_ne!(at_a, at_b);
        assert!(Arc::ptr_eq(at_a, &pair.on_air[0].2));
    }

    /// Each Tx in `events`: (station, repeat, whether it goes towards the caller, addressee).
    fn addressed(events: &[Event]) -> Vec<(usize, bool, bool, Option<usize>)> {
        events
            .iter()
            .filter_map(|e| match e {
                Event::Tx { station, repeat, header, addressee, .. } => {
                    Some((*station, *repeat, header.up(), *addressee))
                }
                _ => None,
            })
            .collect()
    }

    #[test]
    fn a_burst_in_a_pair_is_for_the_peer() {
        let pair = Topology::pair();
        assert_eq!(pair.addressee(A, Some(CALL_B)), Some(B));
        assert_eq!(pair.addressee(B, Some("la1aaa")), Some(A));
    }

    #[test]
    fn a_burst_in_a_mesh_is_for_the_peer_and_never_the_bystander() {
        let mesh = Topology::mesh("LA4CCC");
        assert_eq!(mesh.addressee(A, Some(CALL_B)), Some(B));
        assert_eq!(mesh.addressee(B, Some(CALL_A)), Some(A));
        assert_eq!(mesh.addressee(C, Some(CALL_A)), Some(A));
    }

    #[test]
    fn a_burst_to_a_peer_out_of_range_is_for_the_digipeater_in_between() {
        let chain = Topology::chain("LA3DDD");
        assert_eq!(chain.addressee(A, Some(CALL_B)), Some(D));
        assert_eq!(chain.addressee(B, Some(CALL_A)), Some(D));
    }

    #[test]
    fn a_burst_has_no_addressee_without_a_peer_the_topology_can_reach() {
        let digi = Topology::chain("LA3DDD");
        assert_eq!(digi.addressee(A, None), None);
        assert_eq!(digi.addressee(A, Some("LA9ZZZ")), None);
        // D is no digipeater here, so nothing carries A's burst to B.
        assert_eq!(chain().addressee(A, Some(CALL_B)), None);
        // Two digipeaters that both hear A: which one is meant is not known.
        let mut two = Topology::mesh("LA4CCC");
        two.hears[A][B] = false;
        two.hears[B][A] = false;
        two.digi = vec![None, Some(CALL_B.into()), Some("LA4CCC".into())];
        assert_eq!(two.addressee(A, Some("LA9ZZZ")), None);
        assert_eq!(two.addressee(A, Some("LA4CCC")), Some(C));
    }

    #[test]
    fn a_direct_call_in_a_mesh_addresses_each_burst_to_the_other_end() {
        let mut pair = with(Topology::mesh("LA4CCC")).unwrap();
        pair.host_line(A, "MYCALL LA1AAA");
        pair.host_line(B, "MYCALL LA2BBB");
        pair.host_line(C, "MYCALL LA4CCC");
        pair.host_line(B, "LISTEN ON");
        pair.host_line(A, "CONNECT LA1AAA LA2BBB");
        let (events, _) = run(&mut pair, 6.0);
        let txs = addressed(&events);
        assert!(txs.iter().any(|t| t.0 == B), "{events:#?}");
        for (station, _, _, to) in txs {
            assert_eq!(to, Some(if station == A { B } else { A }), "{events:#?}");
        }
    }

    #[test]
    fn a_routed_call_addresses_bursts_to_the_digipeater_and_its_repeats_to_the_far_end() {
        let mut pair = with(Topology::chain("LA3DDD")).unwrap();
        pair.host_line(A, "MYCALL LA1AAA");
        pair.host_line(B, "MYCALL LA2BBB");
        pair.host_line(B, "LISTEN ON");
        pair.host_line(A, "CONNECT LA1AAA LA2BBB VIA LA3DDD");
        let (events, _) = run(&mut pair, 8.0);
        let txs = addressed(&events);
        // B answered through D, and D repeated both ways.
        assert!(txs.iter().any(|t| t.0 == B), "{events:#?}");
        assert!(txs.iter().any(|t| t.0 == D && t.2), "{events:#?}");
        for (station, repeat, up, to) in txs {
            let want = match station {
                A | B => D,
                _ if up => A,
                _ => B,
            };
            assert_eq!(repeat, station == D, "{events:#?}");
            assert_eq!(to, Some(want), "{events:#?}");
        }
    }

    #[test]
    fn a_repeat_is_for_the_end_its_own_direction_leads_to() {
        // D decoded a burst from each end with the same kind, session and id; the one
        // from B came last.
        let mut pair = with(Topology::chain("LA3DDD")).unwrap();
        let down = Header { kind: vardefm_modem::Kind::Data, session: 5, burst_id: 3, ..Header::default() };
        let up = Header { flags: vardefm_modem::FLAG_UP, ..down };
        pair.heard[D].extend([(down, Some(B)), (up, Some(A))]);
        assert_eq!(pair.repeat_addressee(D, &down), Some(B));
        assert_eq!(pair.repeat_addressee(D, &up), Some(A));
    }

    #[test]
    fn a_data_line_shows_short_data_whole() {
        assert_eq!(data_line(b"hi\n"), "    1.00 s B data  3 bytes \"hi\\n\"");
    }

    #[test]
    fn a_data_line_cuts_long_data_and_marks_the_cut() {
        let line = data_line(&[b'x'; 1000]);
        assert!(line.starts_with("    1.00 s B data  1000 bytes \""), "{line}");
        assert!(line.ends_with(&format!("{}\"…", "x".repeat(DATA_CHARS))), "{line}");
    }
}
