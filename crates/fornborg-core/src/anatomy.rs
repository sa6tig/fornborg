//! One transmitted burst laid open, with no session and no channel: the role each
//! OFDM cell (symbol × carrier) plays, the magnitude each cell measures in the
//! transmitted audio, and a spectrogram of that audio. For the header and payload
//! cells also the point each one sends, its bits, where every coded bit lands, and the
//! point a receiver reads back from the clean audio.
//!
//! `roles` copies vardeFM's frame layout: the order of the parts, preamble A on the
//! even absolute bins only, and pilots in every header and payload symbol. vardeFM keeps
//! that layout private to `Ofdm`, so this copy is a stopgap until vardeFM exposes it
//! (<https://github.com/notepid/vardeFM/issues/128>).

use rustfft::num_complex::Complex32;
use rustfft::{Fft, FftPlanner};
use vardefm_dsp::{Modulation, Ofdm};
use vardefm_modem::{Burst, Header, Kind, Modem, OfdmParams, LEVELS};

use crate::bits::{self, place, Coded, Place};
use crate::pair::TXDELAY_S;

/// What a cell carries. The discriminants are what the page reads.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u8)]
pub enum Role {
    /// Filler that covers the radio's key-up.
    Leader = 0,
    /// A filled carrier of preamble A.
    PreambleA = 1,
    /// A carrier preamble A leaves empty, so its body repeats every half symbol.
    PreambleAEmpty = 2,
    PreambleB = 3,
    /// A known value on a fixed carrier, in every header and payload symbol.
    Pilot = 4,
    Header = 5,
    Payload = 6,
}

impl Role {
    pub const ALL: [Role; 7] = [
        Role::Leader,
        Role::PreambleA,
        Role::PreambleAEmpty,
        Role::PreambleB,
        Role::Pilot,
        Role::Header,
        Role::Payload,
    ];

    /// The name the page knows the role by.
    pub fn name(self) -> &'static str {
        match self {
            Role::Leader => "leader",
            Role::PreambleA => "preamble-a",
            Role::PreambleAEmpty => "preamble-a-empty",
            Role::PreambleB => "preamble-b",
            Role::Pilot => "pilot",
            Role::Header => "header",
            Role::Payload => "payload",
        }
    }
}

/// A cell that measures nothing at all is shown at this level, dB.
const MIN_DB: f32 = -120.0;

/// The payload: readable English, repeated for as long as the codewords need.
pub(crate) const TEXT: &str = "vardeFM sends data over an FM radio as sound. Each burst opens with a leader \
while the radio keys up, then two preambles that let the receiver find the burst and measure the \
channel. A short header names the speed level and the number of codewords. The payload follows: \
this text, cut into codewords, scrambled, LDPC coded, interleaved and spread over the data carriers \
of many OFDM symbols. Pilots on fixed carriers let the receiver follow the channel as it drifts. ";

/// Symbols of each part of a burst, in the order they are sent: leader, preamble A,
/// preamble B, header, payload.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Layout {
    pub leader: usize,
    pub header: usize,
    pub payload: usize,
}

impl Layout {
    /// The first header symbol: after the leader and the two preambles.
    pub fn header_start(&self) -> usize {
        self.leader + 2
    }

    /// The first payload symbol, right after the header.
    pub fn payload_start(&self) -> usize {
        self.header_start() + self.header
    }

    pub fn symbols(&self) -> usize {
        self.payload_start() + self.payload
    }
}

/// A burst the modem refuses to build.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum AnatomyError {
    UnknownMode(String),
    UnknownLevel(u8),
    /// `ncw` is outside `1..=max`.
    Codewords {
        level: u8,
        ncw: usize,
        max: usize,
    },
    /// The modem's audio is not the length the layout gives.
    AudioLength {
        samples: usize,
        expected: usize,
    },
    /// The receiver could not read the burst's own clean audio back.
    Unreadable,
}

impl std::fmt::Display for AnatomyError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::UnknownMode(mode) => write!(f, "unknown mode {mode:?}: must be narrow or wide"),
            Self::UnknownLevel(level) => write!(f, "no level {level}: must be 0 to {}", LEVELS.len() - 1),
            Self::Codewords { level, ncw, max } => {
                write!(f, "{ncw} codewords at level {level}: must be 1 to {max}")
            }
            Self::AudioLength { samples, expected } => {
                write!(f, "the burst's audio has {samples} samples where its layout gives {expected}")
            }
            Self::Unreadable => write!(f, "the burst's own audio does not demodulate"),
        }
    }
}

impl std::error::Error for AnatomyError {}

/// Frames per symbol body in the spectrogram.
const STFT_HOPS_PER_WINDOW: usize = 16;
/// Spectrogram bins per carrier. The frames are zero-padded to this many times `nfft`,
/// which draws the window's lobes between carriers but resolves nothing finer: a Hann
/// window one symbol body long is 4 carriers wide at its first nulls.
const STFT_OVERSAMPLE: usize = 8;

/// A short-time spectrum of the burst's audio: Hann window of the mode's `nfft`,
/// hop `nfft / STFT_HOPS_PER_WINDOW`, zero-padded to `STFT_OVERSAMPLE` bins per carrier,
/// from 0 Hz to just above the TX low-pass.
#[derive(Clone, Debug)]
pub struct Stft {
    /// Samples between frames. Frame `f` covers samples `f * hop .. f * hop + window`.
    pub hop: usize,
    pub window: usize,
    pub frames: usize,
    /// Bins per frame, from bin 0; bin `b` is at `b * bin_hz`.
    pub bins: usize,
    /// Spacing of the bins, Hz: the carrier spacing over `STFT_OVERSAMPLE`.
    pub bin_hz: f32,
    /// Frame by frame, `frames * bins` values, dB, scaled so that a band of carriers
    /// with random values, such as a burst's payload, reads on average as in
    /// [`BurstAnatomy::magnitude_db`]. A steady tone reads 1.76 dB lower than there,
    /// since the Hann window's noise bandwidth is 1.5 bins.
    pub db: Vec<f32>,
}

/// One burst, transmitted and measured.
#[derive(Clone, Debug)]
pub struct BurstAnatomy {
    pub level: u8,
    pub ncw: usize,
    pub layout: Layout,
    /// Symbol by symbol, `layout.symbols() * num_carriers` roles.
    pub roles: Vec<Role>,
    /// Same order as `roles`: each carrier's magnitude in the FFT of its symbol's body
    /// (cyclic prefix skipped), in dB. 0 dB is a carrier of value 1 as vardeFM's OFDM
    /// scales carriers: a sine of peak 2/sqrt(nfft) in the audio, where full scale is 1.
    /// Never below `MIN_DB`.
    pub magnitude_db: Vec<f32>,
    pub stft: Stft,
    /// Audio samples of the burst, leader included.
    pub samples: usize,
    /// Same order as `roles`: the bits a header or payload cell sends, the point's
    /// first bit in the highest place of `bits_per_point`; 0 in every other cell.
    pub cell_bits: Vec<u8>,
    /// Same order as `roles`: the point a header or payload cell sends, before the
    /// modem scales the burst to its level; NaN in every other cell.
    pub ideal: Vec<Complex32>,
    /// Same order as `roles`: the point `Ofdm::demodulate` reads back from the burst's
    /// own audio, equalised by preamble B, for header and payload cells; NaN in every
    /// other cell. It differs from `ideal` by the transmitter's clipping and low-pass,
    /// both directly and through the channel estimate taken from preamble B.
    pub equalised: Vec<Complex32>,
    pub header: Part,
    pub payload: Part,
}

/// The coded bits of the header or the payload, and where each is sent.
#[derive(Clone, Debug)]
pub struct Part {
    pub coded: Coded,
    /// BPSK in the header, the level's modulation in the payload.
    pub modulation: Modulation,
    /// The place of each coded bit, in the order of `coded.coded`.
    pub places: Vec<Place>,
}

impl Part {
    pub fn bits_per_point(&self) -> usize {
        self.modulation.bits_per_symbol()
    }
}

/// The modem of one mode, ready to build bursts. Building it constructs the modem's
/// LDPC codes, and for the first mode built also the copy's in [`bits`], which
/// takes a while; keep it for every burst of the mode.
pub struct Anatomy {
    modem: Modem,
    fft: std::sync::Arc<dyn Fft<f32>>,
    stft_fft: std::sync::Arc<dyn Fft<f32>>,
}

impl Anatomy {
    /// The text every burst's payload carries, from its first byte, repeated as needed.
    pub const TEXT: &'static str = TEXT;

    pub fn new(mode: &str) -> Result<Self, AnatomyError> {
        let params = OfdmParams::by_name(mode).ok_or_else(|| AnatomyError::UnknownMode(mode.into()))?;
        let mut planner = FftPlanner::new();
        let fft = planner.plan_fft_forward(params.nfft);
        let stft_fft = planner.plan_fft_forward(params.nfft * STFT_OVERSAMPLE);
        // Now rather than in the first burst, so the cost counts as building the modem.
        bits::prepare();
        Ok(Self { modem: Modem::new(params, TXDELAY_S), fft, stft_fft })
    }

    pub fn params(&self) -> &OfdmParams {
        &self.modem.ofdm.p
    }

    /// Most codewords per burst at `level`.
    pub fn max_ncw(&self, level: u8) -> Result<usize, AnatomyError> {
        if usize::from(level) >= LEVELS.len() {
            return Err(AnatomyError::UnknownLevel(level));
        }
        Ok(self.modem.max_ncw(level))
    }

    /// The symbols of a burst of `ncw` codewords at `level`.
    fn layout(&self, level: u8, ncw: usize) -> Layout {
        Layout {
            leader: self.modem.ofdm.leader_symbols(self.modem.txdelay),
            header: self.modem.header_symbols(),
            payload: ncw * self.modem.symbols_per_codeword(level),
        }
    }

    /// The burst of `ncw` codewords of [`TEXT`] at `level`, with a Data header, as
    /// [`Modem::modulate`] sends it.
    pub fn burst(&self, level: u8, ncw: usize) -> Result<BurstAnatomy, AnatomyError> {
        let max = self.max_ncw(level)?;
        let refused = AnatomyError::Codewords { level, ncw, max };
        if !(1..=max).contains(&ncw) {
            return Err(refused);
        }
        let burst = payload_burst(level, u8::try_from(ncw).map_err(|_| refused)?);
        let audio = self.modem.modulate(&burst);
        let layout = self.layout(level, ncw);
        let expected = layout.symbols() * self.params().symbol_len();
        if audio.len() != expected {
            return Err(AnatomyError::AudioLength { samples: audio.len(), expected });
        }
        let ofdm = &self.modem.ofdm;
        let first = layout.header_start();
        let part = |coded: Coded, first_symbol: usize, modulation: Modulation| {
            let bps = modulation.bits_per_symbol();
            let places = coded.slot.iter().map(|&s| place(first_symbol, &ofdm.data_idx, bps, s)).collect();
            Part { coded, modulation, places }
        };
        let header = part(bits::header(&burst.header.pack()), first, Modulation::Bpsk);
        let modulation = LEVELS[usize::from(level)].modulation;
        let payload = part(bits::payload(level, &burst.payload), first + layout.header, modulation);
        let (cell_bits, ideal) = points(ofdm, &layout, &[&header, &payload]);
        let equalised = self.equalised(&audio, &layout).ok_or(AnatomyError::Unreadable)?;
        Ok(BurstAnatomy {
            level,
            ncw,
            layout,
            roles: roles(ofdm, &layout),
            magnitude_db: self.cell_db(&audio),
            stft: self.stft(&audio),
            samples: audio.len(),
            cell_bits,
            ideal,
            equalised,
            header,
            payload,
        })
    }

    /// The equalised point of every header and payload cell, read from `audio`; NaN
    /// in every other cell.
    fn equalised(&self, audio: &[f32], layout: &Layout) -> Option<Vec<Complex32>> {
        let ofdm = &self.modem.ofdm;
        let p = &ofdm.p;
        let nc = p.num_carriers;
        let first = layout.header_start();
        // Preamble B's body starts one cyclic prefix into the symbol after preamble A.
        let b_start = (layout.leader + 1) * p.symbol_len() + p.ncp;
        let frame = ofdm.demodulate(audio, b_start, layout.header + layout.payload)?;
        let mut out = vec![Complex32::new(f32::NAN, f32::NAN); layout.symbols() * nc];
        for (i, symbol) in frame.symbols.iter().enumerate() {
            for (&k, &y) in ofdm.data_idx.iter().zip(symbol) {
                out[(first + i) * nc + k] = y;
            }
        }
        Some(out)
    }

    /// Each carrier's magnitude in the FFT of each whole symbol's body, dB.
    fn cell_db(&self, audio: &[f32]) -> Vec<f32> {
        let p = self.params();
        let scale = 1.0 / (p.nfft as f32).sqrt();
        let mut out = Vec::with_capacity(audio.len() / p.symbol_len() * p.num_carriers);
        let mut x = vec![Complex32::new(0.0, 0.0); p.nfft];
        for symbol in audio.chunks_exact(p.symbol_len()) {
            x.iter_mut().zip(&symbol[p.ncp..]).for_each(|(c, &v)| *c = Complex32::new(v, 0.0));
            self.fft.process(&mut x);
            out.extend((0..p.num_carriers).map(|k| db(x[p.first_bin + k].norm() * scale)));
        }
        out
    }

    fn stft(&self, audio: &[f32]) -> Stft {
        let p = self.params();
        let n = p.nfft;
        let hop = n / STFT_HOPS_PER_WINDOW;
        let padded = n * STFT_OVERSAMPLE;
        let bin_hz = p.bin_hz() / STFT_OVERSAMPLE as f32;
        let bins = ((self.modem.ofdm.tx_lowpass_hz() / bin_hz).ceil() as usize + 1).min(padded / 2);
        let frames = if audio.len() >= n { (audio.len() - n) / hop + 1 } else { 0 };
        let window: Vec<f32> =
            (0..n).map(|i| 0.5 - 0.5 * (2.0 * std::f32::consts::PI * i as f32 / n as f32).cos()).collect();
        // `cell_db` scales its rectangular window by 1/sqrt(n), which keeps the power of
        // random carrier values; the Hann window keeps it when scaled by 1/sqrt(sum w^2).
        // Zero-padding changes no value at a carrier's own bin.
        let scale = 1.0 / window.iter().map(|w| w * w).sum::<f32>().sqrt();
        let mut db_out = Vec::with_capacity(frames * bins);
        let mut x = vec![Complex32::new(0.0, 0.0); padded];
        for f in 0..frames {
            let frame = &audio[f * hop..f * hop + n];
            x[..n].iter_mut().zip(frame.iter().zip(&window)).for_each(|(c, (&v, &w))| *c = Complex32::new(v * w, 0.0));
            x[n..].fill(Complex32::new(0.0, 0.0));
            self.stft_fft.process(&mut x);
            db_out.extend(x[..bins].iter().map(|c| db(c.norm() * scale)));
        }
        Stft { hop, window: n, frames, bins, bin_hz, db: db_out }
    }
}

/// `magnitude` in dB, no lower than [`MIN_DB`]; NaN stays NaN.
fn db(magnitude: f32) -> f32 {
    let d = 20.0 * magnitude.log10();
    if d.is_nan() {
        d
    } else {
        d.max(MIN_DB)
    }
}

/// `ncw` codewords of [`TEXT`], repeated as far as needed, under a Data header.
fn payload_burst(level: u8, ncw: u8) -> Burst {
    let size = Modem::payload_bytes(level);
    let mut text = TEXT.bytes().cycle();
    let payload: Vec<Vec<u8>> = (0..ncw).map(|_| text.by_ref().take(size).collect()).collect();
    let header = Header { kind: Kind::Data, level, ncw, ..Header::default() };
    Burst { header, payload }
}

/// Every cell's sent bits and ideal point, from the places of `parts`' coded bits,
/// each part mapped with its modulation. Cells of no part send 0 and NaN.
fn points(ofdm: &Ofdm, layout: &Layout, parts: &[&Part]) -> (Vec<u8>, Vec<Complex32>) {
    let nc = ofdm.p.num_carriers;
    let cells = layout.symbols() * nc;
    let mut cell_bits = vec![0u8; cells];
    let mut ideal = vec![Complex32::new(f32::NAN, f32::NAN); cells];
    for part in parts {
        let bps = part.bits_per_point();
        for (&b, at) in part.coded.coded.iter().zip(&part.places) {
            cell_bits[at.symbol * nc + at.carrier] |= b << (bps - 1 - at.bit);
        }
        let mut bits = vec![0u8; bps];
        for at in part.places.iter().filter(|at| at.bit == 0) {
            let cell = at.symbol * nc + at.carrier;
            bits.iter_mut().enumerate().for_each(|(i, b)| *b = (cell_bits[cell] >> (bps - 1 - i)) & 1);
            ideal[cell] = part.modulation.map(&bits);
        }
    }
    (cell_bits, ideal)
}

/// The role of every cell of a burst laid out as `layout`, symbol by symbol.
fn roles(ofdm: &Ofdm, layout: &Layout) -> Vec<Role> {
    let p = &ofdm.p;
    let nc = p.num_carriers;
    let mut pilot = vec![false; nc];
    ofdm.pilot_idx.iter().for_each(|&k| pilot[k] = true);
    let a = layout.leader;
    let header_end = layout.payload_start();
    let mut out = Vec::with_capacity(layout.symbols() * nc);
    for s in 0..layout.symbols() {
        out.extend((0..nc).map(|k| match s {
            _ if s < a => Role::Leader,
            // Preamble A fills only the even absolute bins; its body then repeats every
            // half symbol. Which carriers that leaves empty depends on `first_bin`.
            _ if s == a && (p.first_bin + k) % 2 == 1 => Role::PreambleAEmpty,
            _ if s == a => Role::PreambleA,
            _ if s == a + 1 => Role::PreambleB,
            _ if pilot[k] => Role::Pilot,
            _ if s < header_end => Role::Header,
            _ => Role::Payload,
        }));
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn count(roles: &[Role], role: Role) -> usize {
        roles.iter().filter(|&&r| r == role).count()
    }

    #[test]
    fn roles_match_the_mode_s_leader_preambles_pilots_and_header() {
        // (mode, leader symbols for a 0.1 s leader, header symbols, pilot carriers)
        let expected = [
            ("narrow", 5, 10, vec![0, 6, 12, 18, 24, 30, 36, 42, 48]),
            ("wide", 9, 8, vec![0, 6, 12, 18, 24, 30, 36, 42, 48, 54, 60, 61]),
        ];
        for (mode, leader, header, pilots) in expected {
            let params = OfdmParams::by_name(mode).unwrap();
            let ofdm = Ofdm::new(params);
            let nc = ofdm.p.num_carriers;
            let layout =
                Layout { leader: ofdm.leader_symbols(TXDELAY_S), header: 400 / ofdm.data_carriers(), payload: 7 };
            assert_eq!((layout.leader, layout.header), (leader, header), "{mode}");
            assert_eq!(ofdm.pilot_idx, pilots, "{mode}");
            let r = roles(&ofdm, &layout);
            assert_eq!(r.len(), layout.symbols() * nc);
            let at = |s: usize, k: usize| r[s * nc + k];

            assert!(r[..leader * nc].iter().all(|&x| x == Role::Leader), "{mode}");
            // Both modes have an odd first bin, so preamble A leaves the even carriers empty.
            for k in 0..nc {
                let want = if k % 2 == 0 { Role::PreambleAEmpty } else { Role::PreambleA };
                assert_eq!(at(leader, k), want, "{mode} carrier {k}");
                assert_eq!(at(leader + 1, k), Role::PreambleB, "{mode} carrier {k}");
            }
            for s in leader + 2..layout.symbols() {
                let data = if s < leader + 2 + header { Role::Header } else { Role::Payload };
                for k in 0..nc {
                    assert_eq!(at(s, k), if pilots.contains(&k) { Role::Pilot } else { data }, "{mode} {s} {k}");
                }
            }
            let nd = nc - pilots.len();
            assert_eq!(count(&r, Role::Header), header * nd);
            assert_eq!(count(&r, Role::Payload), 7 * nd);
        }
    }

    #[test]
    fn a_burst_measures_its_empty_bins_far_below_its_filled_ones() {
        for mode in ["narrow", "wide"] {
            let anatomy = Anatomy::new(mode).unwrap();
            let nc = anatomy.params().num_carriers;
            let b = anatomy.burst(0, 1).unwrap();
            assert_eq!(b.samples, b.layout.symbols() * anatomy.params().symbol_len(), "{mode}");
            assert_eq!(b.magnitude_db.len(), b.roles.len());
            assert!(b.magnitude_db.iter().all(|d| d.is_finite()), "{mode}");
            let a = b.layout.leader * nc;
            let (roles, mags) = (&b.roles, &b.magnitude_db);
            let of = |role: Role| (0..nc).filter(move |&k| roles[a + k] == role).map(move |k| mags[a + k]);
            let loudest_empty = of(Role::PreambleAEmpty).fold(MIN_DB, f32::max);
            let quietest_filled = of(Role::PreambleA).fold(f32::INFINITY, f32::min);
            assert!(quietest_filled > loudest_empty + 20.0, "{mode}: {quietest_filled} vs {loudest_empty}");
        }
    }

    #[test]
    fn the_spectrogram_spans_the_burst_and_reaches_past_the_low_pass() {
        for mode in ["narrow", "wide"] {
            let anatomy = Anatomy::new(mode).unwrap();
            let p = anatomy.params();
            let b = anatomy.burst(1, 2).unwrap();
            let s = &b.stft;
            assert_eq!((s.window, s.hop), (p.nfft, p.nfft / STFT_HOPS_PER_WINDOW));
            assert_eq!(s.bin_hz, p.bin_hz() / STFT_OVERSAMPLE as f32);
            assert_eq!(s.db.len(), s.frames * s.bins);
            assert!((s.frames - 1) * s.hop + s.window <= b.samples && s.frames * s.hop + s.window > b.samples);
            assert!((s.bins - 1) as f32 * s.bin_hz >= anatomy.modem.ofdm.tx_lowpass_hz(), "{mode}");
            assert!(s.db.iter().all(|d| d.is_finite() && *d >= MIN_DB));
        }
    }

    #[test]
    fn every_role_has_its_own_name_at_its_own_number() {
        for (i, r) in Role::ALL.iter().enumerate() {
            assert_eq!(*r as usize, i, "{r:?}");
            assert!(!r.name().is_empty());
            assert_eq!(Role::ALL.iter().filter(|q| q.name() == r.name()).count(), 1, "{r:?}");
        }
    }

    #[test]
    fn a_level_is_never_below_the_floor_and_nan_stays_nan() {
        assert_eq!(db(0.0), MIN_DB);
        assert!((db(1.0)).abs() < 1e-6);
        assert!(db(f32::NAN).is_nan());
    }

    #[test]
    fn a_steady_carrier_reads_1_76_db_lower_in_the_spectrogram_than_in_the_grid() {
        for mode in ["narrow", "wide"] {
            let anatomy = Anatomy::new(mode).unwrap();
            let p = anatomy.params().clone();
            let (n, k) = (p.nfft as f32, p.num_carriers / 2);
            let bin = (p.first_bin + k) as f32;
            // A carrier of value 1, as `Ofdm` puts it on air: 2 cos / sqrt(nfft) at the bin's centre.
            let tone: Vec<f32> = (0..8 * p.symbol_len())
                .map(|t| 2.0 / n.sqrt() * (2.0 * std::f32::consts::PI * bin * t as f32 / n).cos())
                .collect();
            let grid = anatomy.cell_db(&tone);
            let stft = anatomy.stft(&tone);
            let in_grid = grid[3 * p.num_carriers + k];
            let in_stft = stft.db[(stft.frames / 2) * stft.bins + STFT_OVERSAMPLE * (p.first_bin + k)];
            assert!(in_grid.abs() < 0.1, "{mode}: {in_grid} dB in the grid");
            // Hann's noise bandwidth: n * sum(w^2) / sum(w)^2 = 1.5 bins.
            let expected = in_grid - 10.0 * 1.5f32.log10();
            assert!((in_stft - expected).abs() < 0.1, "{mode}: {in_stft} dB in the spectrogram, {in_grid} in the grid");
        }
    }

    #[test]
    fn a_steady_carrier_falls_away_smoothly_to_the_hann_window_s_first_null() {
        for mode in ["narrow", "wide"] {
            let anatomy = Anatomy::new(mode).unwrap();
            let p = anatomy.params().clone();
            let n = p.nfft as f32;
            let bin = p.first_bin + p.num_carriers / 2;
            let tone: Vec<f32> = (0..8 * p.symbol_len())
                .map(|t| (2.0 * std::f32::consts::PI * bin as f32 * t as f32 / n).cos())
                .collect();
            let s = anatomy.stft(&tone);
            let row = &s.db[(s.frames / 2) * s.bins..][..s.bins];
            let centre = STFT_OVERSAMPLE * bin;
            // The first nulls of a Hann window are two carriers away on either side.
            let reach = 2 * STFT_OVERSAMPLE;
            for side in [-1isize, 1] {
                let at = |i: usize| row[(centre as isize + side * i as isize) as usize];
                for i in 0..reach - 1 {
                    assert!(at(i + 1) < at(i), "{mode}: bin {i} to {} rises on side {side}", i + 1);
                }
                assert!(at(reach) < at(0) - 60.0, "{mode}: {} dB at the null, {} dB at the peak", at(reach), at(0));
            }
            // Half a bin off the peak, Hann reads 20 log10(sinc(1/2) / (1 - 1/4)) = -1.42 dB.
            let half = row[centre + STFT_OVERSAMPLE / 2] - row[centre];
            assert!((half + 1.42).abs() < 0.1, "{mode}: {half} dB half a carrier off the peak");
        }
    }

    #[test]
    fn a_payload_reads_on_average_the_same_in_the_grid_and_the_spectrogram() {
        let mean_db = |v: &mut dyn Iterator<Item = f32>| {
            let (sum, n) = v.fold((0.0f64, 0usize), |(s, n), d| (s + 10f64.powf(f64::from(d) / 10.0), n + 1));
            10.0 * (sum / n as f64).log10()
        };
        for mode in ["narrow", "wide"] {
            let anatomy = Anatomy::new(mode).unwrap();
            let p = anatomy.params();
            let nc = p.num_carriers;
            // 16QAM: wide mode drives only levels 0 to 2 hard enough to clip.
            let b = anatomy.burst(4, 2).unwrap();
            let start = b.layout.payload_start() * p.symbol_len();
            let grid = mean_db(
                &mut b.roles.iter().zip(&b.magnitude_db).filter(|(r, _)| **r == Role::Payload).map(|(_, &d)| d),
            );
            let s = &b.stft;
            let frames = (0..s.frames).filter(|f| f * s.hop >= start);
            let band = p.first_bin..p.first_bin + nc;
            let stft =
                mean_db(&mut frames.flat_map(|f| band.clone().map(move |k| s.db[f * s.bins + STFT_OVERSAMPLE * k])));
            assert!(
                (stft - grid).abs() < 0.5,
                "{mode}: payload at {grid:.2} dB in the grid, {stft:.2} dB in the spectrogram"
            );
        }
    }

    #[test]
    fn a_burst_s_spectrogram_is_louder_in_its_band_than_below_it() {
        for mode in ["narrow", "wide"] {
            let anatomy = Anatomy::new(mode).unwrap();
            let p = anatomy.params();
            let b = anatomy.burst(3, 1).unwrap();
            let s = &b.stft;
            let mean = |bins: std::ops::Range<usize>| {
                let n = (s.frames * bins.len()) as f32;
                (0..s.frames).flat_map(|f| bins.clone().map(move |i| s.db[f * s.bins + i])).sum::<f32>() / n
            };
            let band = mean(STFT_OVERSAMPLE * p.first_bin..STFT_OVERSAMPLE * (p.first_bin + p.num_carriers));
            let below = mean(0..STFT_OVERSAMPLE * (p.first_bin - 1));
            assert!(band > below + 10.0, "{mode}: {band} dB in the band, {below} dB below it");
        }
    }

    /// The header and payload cells' ideal points, as the data-carrier values `Ofdm` takes.
    fn carrier_values(ofdm: &Ofdm, b: &BurstAnatomy) -> Vec<Vec<Complex32>> {
        let nc = ofdm.p.num_carriers;
        let first = b.layout.header_start();
        (first..b.layout.symbols()).map(|s| ofdm.data_idx.iter().map(|&k| b.ideal[s * nc + k]).collect()).collect()
    }

    #[test]
    fn the_copy_s_carrier_values_modulate_to_the_modem_s_audio_sample_for_sample() {
        for mode in ["narrow", "wide"] {
            let anatomy = Anatomy::new(mode).unwrap();
            let modem = &anatomy.modem;
            for level in 0..LEVELS.len() as u8 {
                let max = anatomy.max_ncw(level).unwrap();
                let mut counts: Vec<usize> = [1, 2, 3, max].into_iter().filter(|&n| n <= max).collect();
                counts.sort_unstable();
                counts.dedup();
                for ncw in counts {
                    let b = anatomy.burst(level, ncw).unwrap();
                    let ours = modem.ofdm.modulate_with_leader_rms(
                        &carrier_values(&modem.ofdm, &b),
                        modem.txdelay,
                        modem.tx_rms(level),
                    );
                    let theirs = modem.modulate(&payload_burst(level, ncw as u8));
                    assert!(ours == theirs, "{mode} level {level}, {ncw} codewords: the copy drifted from vardeFM");
                }
            }
        }
    }

    #[test]
    fn a_traced_byte_is_its_text_s_8_bits_sent_on_payload_cells() {
        let anatomy = Anatomy::new("narrow").unwrap();
        let nc = anatomy.params().num_carriers;
        for level in [0u8, 3, 6] {
            let b = anatomy.burst(level, 2).unwrap();
            let p = &b.payload;
            let (k, n, bps) = (p.coded.k, p.coded.n, p.bits_per_point());
            let size = Modem::payload_bytes(level);
            assert_eq!(k, 8 * (size + 4));
            // Byte 5 of codeword 1 is the text's byte `size + 5`.
            let (j, byte) = (1, 5);
            let want = TEXT.as_bytes()[size + byte];
            for i in 0..8 {
                let d = j * k + 8 * byte + i;
                assert_eq!(p.coded.data[d], (want >> (7 - i)) & 1, "level {level} bit {i}");
                let c = j * n + 8 * byte + i;
                let sent = p.coded.data[d] ^ p.coded.scramble[d];
                assert_eq!(p.coded.coded[c], sent);
                let at = p.places[c];
                let cell = at.symbol * nc + at.carrier;
                assert_eq!(b.roles[cell], Role::Payload);
                assert_eq!((b.cell_bits[cell] >> (bps - 1 - at.bit)) & 1, sent, "level {level} bit {i}");
            }
        }
    }

    #[test]
    fn every_header_and_payload_slot_is_one_bit_of_one_cell_of_its_part() {
        for mode in ["narrow", "wide"] {
            let anatomy = Anatomy::new(mode).unwrap();
            let nc = anatomy.params().num_carriers;
            let b = anatomy.burst(5, 3).unwrap();
            for (part, role) in [(&b.header, Role::Header), (&b.payload, Role::Payload)] {
                let bps = part.bits_per_point();
                let mut seen = vec![0u8; b.roles.len()];
                for at in &part.places {
                    let cell = at.symbol * nc + at.carrier;
                    assert_eq!(b.roles[cell], role, "{mode}");
                    assert!(at.bit < bps);
                    assert_eq!(seen[cell] & (1 << at.bit), 0, "{mode}: a slot sent twice");
                    seen[cell] |= 1 << at.bit;
                }
                let cells = b.roles.iter().filter(|&&r| r == role).count();
                assert_eq!(part.places.len(), cells * bps, "{mode} {role:?}");
            }
            let data = |r: Role| r == Role::Header || r == Role::Payload;
            for (i, r) in b.roles.iter().enumerate() {
                assert_eq!(b.ideal[i].re.is_nan(), !data(*r), "{mode} cell {i}");
                assert_eq!(b.equalised[i].re.is_nan(), !data(*r), "{mode} cell {i}");
            }
        }
    }

    #[test]
    fn a_burst_that_does_not_clip_reads_back_nearest_the_points_it_sent() {
        let anatomy = Anatomy::new("narrow").unwrap();
        for level in 0..LEVELS.len() as u8 {
            let b = anatomy.burst(level, 1).unwrap();
            let worst = b
                .ideal
                .iter()
                .zip(&b.equalised)
                .filter(|(x, _)| !x.re.is_nan())
                .map(|(x, y)| (x - y).norm())
                .fold(0.0f32, f32::max);
            // 64QAM's nearest neighbour is 2/sqrt(42) = 0.31 away.
            assert!(worst < 0.15, "level {level}: an equalised point lies {worst} from its ideal point");
        }
    }

    #[test]
    fn codeword_counts_outside_the_level_s_range_are_refused() {
        let anatomy = Anatomy::new("narrow").unwrap();
        let max = anatomy.max_ncw(6).unwrap();
        assert!(anatomy.burst(6, max).is_ok());
        assert_eq!(anatomy.burst(6, max + 1).unwrap_err(), AnatomyError::Codewords { level: 6, ncw: max + 1, max });
        assert!(matches!(anatomy.burst(0, 0), Err(AnatomyError::Codewords { .. })));
        assert_eq!(anatomy.burst(7, 1).unwrap_err(), AnatomyError::UnknownLevel(7));
        assert!(matches!(Anatomy::new("bogus"), Err(AnatomyError::UnknownMode(_))));
    }
}
