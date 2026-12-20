//! Stations joined by the FM channel simulator: A and B, and in other topologies more.
//!
//! A stopgap copy of the stepping of `vardefm-tnc/src/simpair.rs` (sim-pair), without
//! its TCP ports, thread, pacing and recording. Like sim-pair, the stepping takes any
//! number of stations and sends each transmission to every station that hears the
//! sender, as a [`Topology`] says. Each station's seed follows from its index; for
//! the pair and the chain A - D - B that gives the seeds sim-pair gives them. Every
//! station that hears a transmission gets the same channel noise.

use std::sync::Arc;
use vardefm_engine::host::valid_call;
use vardefm_engine::{HostOut, Station, TxStart};
use vardefm_link::LinkConfig;
use vardefm_modem::{Detector, Header, Modem, OfdmParams};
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
}

impl Topology {
    /// A and B, each hearing the other.
    pub fn pair() -> Self {
        Self {
            names: vec!["A".into(), "B".into()],
            hears: vec![vec![false, true], vec![true, false]],
            order: vec![A, B],
            digi: vec![None, None],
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
        }
    }

    /// Refuses a topology that has fewer than A and B or does not name stations 0 and 1
    /// so (`pan` places them by index), an empty or repeated name, is
    /// not square, has a station hear itself or one that no station hears, orders
    /// the stations other than once each, or does not say for each station whether it
    /// is a digipeater, and for which valid call sign.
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
    Tx { t: f64, station: usize, name: Arc<str>, header: Header, seconds: f32, repeat: bool },
    /// A station's receiver found a burst.
    Rx { t: f64, station: usize, name: Arc<str>, header: Header, codewords_ok: usize, snr_db: f32 },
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
        }
    }
}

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
                if let Some(tx) = self.stations[i].poll_tx(now) {
                    let name = self.names[i].clone();
                    let (header, seconds, repeat) = (tx.header, tx.seconds, tx.repeat);
                    events.push(Event::Tx { t: now, station: i, name, header, seconds, repeat });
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
            for burst in self.stations[i].rx_audio(now, &chunk) {
                let codewords_ok = burst.payload.iter().filter(|p| p.is_some()).count();
                let (name, header, snr_db) = (self.names[i].clone(), burst.header, burst.snr_db);
                events.push(Event::Rx { t: now, station: i, name, header, codewords_ok, snr_db });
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

    fn start_tx(&mut self, i: usize, tx: TxStart) {
        let seed = self.seed.wrapping_mul(100_000).wrapping_add(self.tx_count);
        let channel = FmChannelConfig { seed, ..self.channel.clone() };
        let heard: Arc<[f32]> = transmit(&channel, &tx.audio).into();
        for j in (0..self.stations.len()).filter(|&j| self.topology.hears[j][i]) {
            self.incoming[j].push((self.t, heard.clone()));
        }
        self.on_air.push((self.t, i, heard));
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
            Event::Tx { t: 1.0, station: D, name: "D".into(), header, seconds: 0.5, repeat }.to_string()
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
