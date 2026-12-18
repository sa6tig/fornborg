//! Two stations, A and B, joined by the FM channel simulator.
//!
//! The stepping follows `vardefm-tnc/src/simpair.rs` (sim-pair) for a plain pair,
//! without its TCP ports, thread, pacing and recording. Seeds are derived as sim-pair
//! derives them. [`max_doppler_hz`] is a stopgap copy of the fading Doppler limit that
//! vardeFM asserts (notepid/vardeFM#126).

use std::sync::Arc;
use vardefm_engine::{HostOut, Station, TxStart};
use vardefm_link::LinkConfig;
use vardefm_modem::{Detector, Header, Modem, OfdmParams};
use vardefm_sim::{transmit, Fading, FmChannelConfig};

/// Samples per step: 10 ms at 48 kHz.
pub const STEP: usize = 480;

/// Channels of the monitor audio: left is what A transmits as heard on the channel
/// (what B receives), right is what B transmits.
pub const CHANNELS: usize = 2;

/// Scales the monitor audio into full scale. Unscaled, the sum of both channels peaked
/// at up to about 5.3 in runs of 30 s with seeds 1 to 3 at 0, 4, 20 and 60 dB, in both
/// modes, and hardly changed with the CNR: the OFDM crest sets the peak, not the noise.
/// Each channel alone stays within full scale; a mono sum of a collision can clip.
pub const MONITOR_GAIN: f32 = 0.15;

pub const A: usize = 0;
pub const B: usize = 1;

// `step` puts each transmitter's audio in the channel of its station index:
// A's on the left, B's on the right.
const _: () = assert!(CHANNELS == 2 && A == 0 && B == 1);

#[derive(Clone, Debug)]
pub struct PairConfig {
    /// "narrow" or "wide".
    pub mode: String,
    /// Carrier-to-noise ratio in dB; None = noiseless. With fading, the mean CNR.
    pub cnr_db: Option<f32>,
    /// Flat fading of the carrier, the same on both directions; None = a static channel.
    /// Each burst fades independently of the others. vardeFM panics on a Doppler at or
    /// above [`max_doppler_hz`].
    pub fading: Option<Fading>,
    pub seed: u64,
    /// How both receivers find bursts.
    pub detector: Detector,
}

impl Default for PairConfig {
    fn default() -> Self {
        Self { mode: "narrow".into(), cnr_db: Some(20.0), fading: None, seed: 1, detector: Detector::default() }
    }
}

/// The fading Doppler of `mode` must stay below this, Hz: half the channel's sample rate,
/// where `vardefm_sim::Fading::gains` asserts. None for an unknown mode. A stopgap until
/// vardeFM refuses such a Doppler with an error (notepid/vardeFM#126).
pub fn max_doppler_hz(mode: &str) -> Option<f32> {
    FmChannelConfig::by_name(mode).map(|c| c.fs / 2.0)
}

/// `PairConfig::mode` names no vardeFM mode.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct UnknownMode(pub String);

impl std::fmt::Display for UnknownMode {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "unknown mode {:?}: must be narrow or wide", self.0)
    }
}

impl std::error::Error for UnknownMode {}

/// Radio key-up delay, seconds (sim-pair's default). The receiving squelch stays
/// closed this long after a carrier starts.
pub const KEYUP_S: f32 = 0.05;
/// Leader before each burst, seconds; must exceed `KEYUP_S` (sim-pair's default).
const TXDELAY_S: f32 = 0.1;

#[derive(Clone, Debug, PartialEq)]
pub enum Event {
    /// A station's host got a line or data.
    Host { t: f64, station: usize, out: HostOut },
    /// A station keyed up.
    Tx { t: f64, station: usize, header: Header, seconds: f32 },
    /// A station's receiver found a burst.
    Rx { t: f64, station: usize, header: Header, codewords_ok: usize, snr_db: f32 },
}

/// One log line, in the style of sim-pair's log.
impl std::fmt::Display for Event {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let name = |i: usize| ["A", "B"][i];
        match self {
            Event::Host { t, station, out: HostOut::Line(l) } => write!(f, "{t:8.2} s {} host  {l}", name(*station)),
            Event::Host { t, station, out: HostOut::Data(d) } => {
                write!(f, "{t:8.2} s {} data  {:?}", name(*station), String::from_utf8_lossy(d))
            }
            Event::Tx { t, station, header: h, seconds } => write!(
                f,
                "{t:8.2} s {} tx    {:<10} level {} cw {:>2} air {seconds:.2} s",
                name(*station),
                format!("{:?}", h.kind),
                h.level,
                h.ncw
            ),
            Event::Rx { t, station, header: h, codewords_ok, snr_db } => write!(
                f,
                "{t:8.2} s {} rx    {:<10} cw {codewords_ok:>2}/{:<2} SNR {snr_db:5.1} dB",
                name(*station),
                format!("{:?}", h.kind),
                h.ncw
            ),
        }
    }
}

pub struct Pair {
    stations: [Station; 2],
    channel: FmChannelConfig,
    /// Audio on its way to each station: (start sample, samples).
    incoming: [Vec<(u64, Vec<f32>)>; 2],
    /// Sample index at which each station's transmission ends.
    tx_end: [Option<u64>; 2],
    /// Current sample index.
    t: u64,
    tx_count: u64,
    seed: u64,
    /// Monitor audio not yet taken; None while audio is off.
    audio: Option<Vec<f32>>,
}

impl Pair {
    /// Builds the modem, which takes a while: it constructs the LDPC codes.
    pub fn new(cfg: &PairConfig) -> Result<Self, UnknownMode> {
        let unknown = || UnknownMode(cfg.mode.clone());
        let params = OfdmParams::by_name(&cfg.mode).ok_or_else(unknown)?;
        let channel = FmChannelConfig::by_name(&cfg.mode).ok_or_else(unknown)?;
        let modem = Arc::new(Modem::new(params, TXDELAY_S).with_detector(cfg.detector));
        let link = LinkConfig::default();
        let seed = (cfg.seed as u32).wrapping_mul(2);
        Ok(Self {
            stations: [
                Station::new("A", modem.clone(), link.clone(), seed.wrapping_add(1)),
                Station::new("B", modem, link, seed.wrapping_add(2)),
            ],
            channel: FmChannelConfig {
                cnr_db: cfg.cnr_db,
                fading: cfg.fading,
                clock_offset_ppm: 0.0,
                keyup_delay_s: KEYUP_S,
                lead_silence_s: 0.0,
                ..channel
            },
            incoming: [Vec::new(), Vec::new()],
            tx_end: [None; 2],
            t: 0,
            tx_count: 0,
            seed: cfg.seed,
            audio: None,
        })
    }

    fn fs(&self) -> f64 {
        self.stations[0].modem().fs() as f64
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

    /// Drains the monitor audio made since the last call: what each station receives,
    /// scaled by `MONITOR_GAIN`, at the modem's sample rate, interleaved by frame with
    /// the channel of its transmitter (see `CHANNELS`). Empty while audio is off.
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

        for i in 0..2 {
            if self.tx_end[i].is_some_and(|e| e <= self.t) {
                self.tx_end[i] = None;
                self.stations[i].tx_done(now);
            }
        }

        for i in 0..2 {
            if self.tx_end[i].is_none() {
                if let Some(tx) = self.stations[i].poll_tx(now) {
                    events.push(Event::Tx { t: now, station: i, header: tx.header, seconds: tx.seconds });
                    self.start_tx(i, tx);
                }
            }
        }

        let (a, b) = (self.t, self.t + STEP as u64);
        let mut frames = self.audio.is_some().then(|| vec![0f32; STEP * CHANNELS]);
        for i in 0..2 {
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
            if let Some(frames) = &mut frames {
                // Station i hears the other station's transmission, whose channel is its index.
                let ch = 1 - i;
                frames.as_chunks_mut::<CHANNELS>().0.iter_mut().zip(&chunk).for_each(|(f, x)| f[ch] = x * MONITOR_GAIN);
            }
            for burst in self.stations[i].rx_audio(now, &chunk) {
                let codewords_ok = burst.payload.iter().filter(|p| p.is_some()).count();
                events.push(Event::Rx { t: now, station: i, header: burst.header, codewords_ok, snr_db: burst.snr_db });
            }
        }
        if let (Some(audio), Some(frames)) = (&mut self.audio, frames) {
            audio.extend(frames);
        }

        for i in 0..2 {
            for out in self.stations[i].take_output() {
                events.push(Event::Host { t: now, station: i, out });
            }
        }

        self.t = b;
        events
    }

    fn start_tx(&mut self, i: usize, tx: TxStart) {
        let j = 1 - i;
        let seed = self.seed.wrapping_mul(100_000).wrapping_add(self.tx_count);
        let channel = FmChannelConfig { seed, ..self.channel.clone() };
        self.incoming[j].push((self.t, transmit(&channel, &tx.audio)));
        self.tx_count += 1;
        self.tx_end[i] = Some(self.t + tx.audio.len() as u64);
    }
}
