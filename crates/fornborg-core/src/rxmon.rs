//! A receive-only listener: audio from a sound card or a file in, every vardeFM burst it
//! hears out. It joins no session and never transmits.
//!
//! Time counts the receiver's samples at the modem's rate (48 kHz), after resampling, from 0
//! when the [`RxMon`] is built.

use crate::calls::parse_calls_payload;
use crate::pair::{STEP, TXDELAY_S};
use crate::resample::Resampler;
use std::borrow::Cow;
use std::sync::Arc;
use vardefm_dsp::MAX_SAMPLE;
use vardefm_modem::{
    AudioLevel, Detector, Header, Kind, Modem, OfdmParams, Receiver, RxBurst, RxEvent, RxMiss, LEVELS,
};

/// Lowest input rate [`RxMon::new`] takes, Hz.
pub const MIN_INPUT_HZ: u32 = 8_000;
/// Highest input rate [`RxMon::new`] takes, Hz: the highest common sound card rate.
pub const MAX_INPUT_HZ: u32 = 192_000;
/// Decoded payload bytes a burst's [`Preview`] shows, from the first decoded codeword on.
pub const PREVIEW_BYTES: usize = 32;

/// Samples at the modem's rate the receiver is given at a time. Busy edges are looked for
/// after each, so they are placed to within 10 ms whatever size the caller's chunks are.
const SLICE: usize = STEP;

/// An [`RxMon`] that cannot be built.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum RxMonError {
    /// The mode names no vardeFM mode.
    UnknownMode(String),
    /// The input rate, Hz, is outside [`MIN_INPUT_HZ`] to [`MAX_INPUT_HZ`].
    InputRate(u32),
}

impl std::fmt::Display for RxMonError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::UnknownMode(mode) => write!(f, "unknown mode {mode:?}: must be narrow or wide"),
            Self::InputRate(hz) => {
                write!(f, "input rate {hz} Hz: must be {MIN_INPUT_HZ} Hz to {MAX_INPUT_HZ} Hz")
            }
        }
    }
}

impl std::error::Error for RxMonError {}

/// The call signs a connect request or acknowledgement carries, upper case.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Calls {
    pub src: String,
    pub dst: String,
    /// The digipeaters of a routed session, in path order; empty on a direct one.
    pub digis: Vec<String>,
}

/// The start of a burst's decoded payload: the codewords that decoded, in order, with the
/// failed ones left out, cut to [`PREVIEW_BYTES`].
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Preview {
    /// Two lower-case hex digits per byte, separated by spaces.
    pub hex: String,
    /// One character per byte: printable ASCII as it is, any other byte as `.`.
    pub text: String,
    /// Decoded payload bytes in the whole burst, of which the preview shows the first.
    pub bytes: usize,
}

impl Preview {
    fn of(payload: &[Option<Vec<u8>>]) -> Self {
        let decoded = || payload.iter().flatten().flatten().copied();
        let shown: Vec<u8> = decoded().take(PREVIEW_BYTES).collect();
        let hex = shown.iter().map(|b| format!("{b:02x}")).collect::<Vec<_>>().join(" ");
        let text = shown.iter().map(|&b| if (0x20..0x7f).contains(&b) { b as char } else { '.' }).collect();
        Self { hex, text, bytes: decoded().count() }
    }
}

/// A burst the monitor decoded.
#[derive(Clone, Debug, PartialEq)]
pub struct RxMonBurst {
    /// When the burst ended, seconds. A burst is reported once its last FFT window is in, a
    /// little before its end, so this can lie up to half a cyclic prefix past
    /// [`RxMon::now`] at that time.
    pub t: f64,
    pub header: Header,
    /// The name of the header's speed level, such as "QPSK 1/2"; None for a level vardeFM
    /// does not know.
    pub level_name: Option<&'static str>,
    /// Codewords that decoded and passed their CRC, out of `header.ncw`.
    pub codewords_ok: usize,
    pub snr_db: f32,
    /// Received audio level over the burst.
    pub audio: AudioLevel,
    /// Set for a connect request or acknowledgement whose call signs decoded.
    pub calls: Option<Calls>,
    pub preview: Preview,
}

impl RxMonBurst {
    fn of(burst: RxBurst, fs: f64) -> Self {
        let RxBurst { header, payload, snr_db, end_sample, level } = burst;
        let calls = match header.kind {
            Kind::ConnectReq | Kind::ConnectAck => payload
                .first()
                .and_then(Option::as_deref)
                .and_then(parse_calls_payload)
                .map(|(src, dst, digis)| Calls { src, dst, digis }),
            _ => None,
        };
        Self {
            t: end_sample as f64 / fs,
            header,
            level_name: LEVELS.get(usize::from(header.level)).map(|l| l.name),
            codewords_ok: payload.iter().flatten().count(),
            snr_db,
            audio: level,
            calls,
            preview: Preview::of(&payload),
        }
    }
}

/// What the monitor heard, in the order the receiver found it.
#[derive(Clone, Debug, PartialEq)]
pub enum RxMonEvent {
    Burst(RxMonBurst),
    /// A detection that did not become a burst. `t`: where the detector placed the start of
    /// preamble A, seconds; it is reported later, once the receiver gives up. Noise can
    /// cause one too, and one burst can cause several.
    Miss {
        t: f64,
        miss: RxMiss,
    },
    /// The channel turned busy (`on`) or clear at `t`, seconds.
    Busy {
        t: f64,
        on: bool,
    },
}

/// What one [`RxMon::push`] gives.
#[derive(Clone, Debug, PartialEq)]
pub struct RxMonOut {
    pub events: Vec<RxMonEvent>,
    /// Level of the pushed audio as it came in, before resampling; -120 dBFS for an empty
    /// push.
    pub input: AudioLevel,
}

/// A vardeFM receiver with nothing behind it: no link, no session, no transmitter.
pub struct RxMon {
    receiver: Receiver,
    /// None when the input is at the modem's rate already: then the audio is passed on as
    /// it is, as vardeFM's own sound card input does.
    resampler: Option<Resampler>,
    /// The modem's sample rate, Hz: the resampler's target and the clock of every `t`, one
    /// number for both.
    fs: f64,
    /// The receiver's busy state after the last slice.
    busy: bool,
    /// Audio at the modem's rate, reused across pushes.
    buf: Vec<f32>,
}

impl RxMon {
    /// A monitor of `mode` ("narrow" or "wide") finding bursts with `detector`, for audio at
    /// `input_hz`. Builds the modem, which takes a while: it constructs the LDPC codes.
    pub fn new(mode: &str, detector: Detector, input_hz: u32) -> Result<Self, RxMonError> {
        let params = OfdmParams::by_name(mode).ok_or_else(|| RxMonError::UnknownMode(mode.into()))?;
        if !(MIN_INPUT_HZ..=MAX_INPUT_HZ).contains(&input_hz) {
            return Err(RxMonError::InputRate(input_hz));
        }
        let modem = Arc::new(Modem::new(params, TXDELAY_S).with_detector(detector));
        // Every mode runs at a whole number of Hz (48 kHz), which
        // `every_mode_runs_at_a_whole_number_of_hz` checks at each repin.
        let fs_hz = modem.fs() as u32;
        let resampler = (input_hz != fs_hz).then(|| Resampler::new(input_hz, fs_hz));
        Ok(Self { receiver: Receiver::new(modem), resampler, fs: f64::from(fs_hz), busy: false, buf: Vec::new() })
    }

    /// Seconds of audio the receiver has had, at the modem's rate.
    pub fn now(&self) -> f64 {
        self.receiver.position() as f64 / self.fs
    }

    /// Pushes audio at the input rate, in chunks of any size. A sample that is NaN,
    /// infinite or beyond [`MAX_SAMPLE`] counts as 0: the receiver would refuse it anyway,
    /// and a huge one would overflow the input level's square sum to infinity.
    pub fn push(&mut self, samples: &[f32]) -> RxMonOut {
        let good = |x: f32| x.abs() <= MAX_SAMPLE;
        let input: Cow<[f32]> = if samples.iter().all(|&x| good(x)) {
            Cow::Borrowed(samples)
        } else {
            Cow::Owned(samples.iter().map(|&x| if good(x) { x } else { 0.0 }).collect())
        };
        self.resample(&input);
        let buf = std::mem::take(&mut self.buf);
        let mut events = Vec::new();
        for slice in buf.chunks(SLICE) {
            for e in self.receiver.push(slice) {
                events.push(match e {
                    RxEvent::Burst(b) => RxMonEvent::Burst(RxMonBurst::of(b, self.fs)),
                    RxEvent::Miss(miss) => RxMonEvent::Miss { t: miss.start_sample as f64 / self.fs, miss },
                });
            }
            let busy = self.receiver.busy();
            if busy != self.busy {
                self.busy = busy;
                events.push(RxMonEvent::Busy { t: self.now(), on: busy });
            }
        }
        self.buf = buf;
        RxMonOut { events, input: AudioLevel::of(&input) }
    }

    /// Fills `buf` with `input` at the modem's rate.
    fn resample(&mut self, input: &[f32]) {
        self.buf.clear();
        match &mut self.resampler {
            Some(r) => input.iter().for_each(|&x| r.push(x, &mut self.buf)),
            None => self.buf.extend_from_slice(input),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use vardefm_modem::{Burst, MissStage};
    use vardefm_sim::{transmit, FmChannelConfig};

    const FS: f64 = 48_000.0;
    /// Carrier-to-noise ratio of the test channel, dB: high enough that every burst decodes.
    const CNR_DB: f32 = 30.0;

    fn modem() -> Modem {
        Modem::new(OfdmParams::by_name("narrow").unwrap(), TXDELAY_S)
    }

    /// A Data burst of `ncw` level-1 codewords of text, in session `session`.
    fn data_burst(session: u8, ncw: u8) -> Burst {
        let size = Modem::payload_bytes(1);
        let mut text = b"The quick brown fox jumps over the lazy dog. ".iter().copied().cycle();
        let payload = (0..ncw).map(|_| text.by_ref().take(size).collect()).collect();
        Burst { header: Header { kind: Kind::Data, session, level: 1, ncw, ..Header::default() }, payload }
    }

    /// What a radio on the narrow FM channel hears: `lead_s` of closed squelch, then each
    /// burst sent with its own noise seed and followed by `gap_s`, which starts with the
    /// squelch tail. Also returns where each burst ends, in samples; with a clock offset
    /// the ends are those before it.
    fn on_air(
        modem: &Modem,
        bursts: &[Burst],
        lead_s: f64,
        gap_s: f64,
        clock_offset_ppm: f32,
    ) -> (Vec<f32>, Vec<usize>) {
        let mut audio = vec![0.0; (lead_s * FS) as usize];
        let mut ends = Vec::new();
        for (seed, b) in (1..).zip(bursts) {
            let sent = modem.modulate(b);
            let channel = FmChannelConfig {
                cnr_db: Some(CNR_DB),
                lead_silence_s: 0.0,
                trail_silence_s: gap_s as f32,
                clock_offset_ppm,
                seed,
                ..FmChannelConfig::by_name("narrow").unwrap()
            };
            ends.push(audio.len() + sent.len());
            audio.extend(transmit(&channel, &sent));
        }
        (audio, ends)
    }

    fn resampled(audio: &[f32], from: u32, to: u32) -> Vec<f32> {
        let mut r = Resampler::new(from, to);
        let mut out = Vec::new();
        audio.iter().for_each(|&x| r.push(x, &mut out));
        out
    }

    /// Pushes `audio` in chunks of the sizes `chunks` gives, over and over.
    fn run(mon: &mut RxMon, audio: &[f32], chunks: &[usize]) -> Vec<RxMonEvent> {
        let mut events = Vec::new();
        let mut rest = audio;
        for &n in chunks.iter().cycle() {
            if rest.is_empty() {
                break;
            }
            let (chunk, after) = rest.split_at(n.min(rest.len()));
            events.extend(mon.push(chunk).events);
            rest = after;
        }
        events
    }

    fn bursts(events: &[RxMonEvent]) -> Vec<&RxMonBurst> {
        events
            .iter()
            .filter_map(|e| match e {
                RxMonEvent::Burst(b) => Some(b),
                _ => None,
            })
            .collect()
    }

    fn misses(events: &[RxMonEvent]) -> Vec<(f64, &RxMiss)> {
        events
            .iter()
            .filter_map(|e| match e {
                RxMonEvent::Miss { t, miss } => Some((*t, miss)),
                _ => None,
            })
            .collect()
    }

    fn narrow(input_hz: u32) -> RxMon {
        RxMon::new("narrow", Detector::default(), input_hz).unwrap()
    }

    /// Asserts that `events` hold exactly the bursts `sent`, whole, in order, each reported
    /// within 2 ms of its end in `ends_s`.
    fn assert_heard(events: &[RxMonEvent], sent: &[Burst], ends_s: &[f64]) {
        let got = bursts(events);
        assert_eq!(got.len(), sent.len(), "{events:?}");
        for ((b, s), end) in got.iter().zip(sent).zip(ends_s) {
            assert_eq!((b.header, b.codewords_ok), (s.header, usize::from(s.header.ncw)));
            assert!((b.t - end).abs() < 0.002, "session {}: ended at {end} s, reported at {} s", s.header.session, b.t);
        }
    }

    #[test]
    fn every_mode_runs_at_a_whole_number_of_hz() {
        for name in ["narrow", "wide"] {
            let fs = Modem::new(OfdmParams::by_name(name).unwrap(), TXDELAY_S).fs();
            assert_eq!(fs.fract(), 0.0, "{name}: {fs} Hz");
        }
    }

    #[test]
    fn a_burst_pushed_in_odd_sized_chunks_decodes_once_with_its_header_and_end_time() {
        let modem = modem();
        let sent = data_burst(5, 3);
        let (audio, ends) = on_air(&modem, std::slice::from_ref(&sent), 0.5, 0.5, 0.0);
        let mut mon = narrow(48_000);
        let events = run(&mut mon, &audio, &[1, 7, 333, 1021, 4999]);
        assert_heard(&events, std::slice::from_ref(&sent), &[ends[0] as f64 / FS]);
        let b = bursts(&events)[0];
        assert_eq!(b.level_name, Some("QPSK 1/2"));
        assert_eq!(b.calls, None);
        assert_eq!(b.preview.text, "The quick brown fox jumps over t");
        assert!(b.preview.hex.starts_with("54 68 65 20"), "{}", b.preview.hex);
        assert_eq!(b.preview.bytes, 3 * Modem::payload_bytes(1));
    }

    #[test]
    fn a_burst_at_44_1_khz_input_decodes_at_its_end_time() {
        let modem = modem();
        let sent = data_burst(9, 2);
        let (audio, ends) = on_air(&modem, std::slice::from_ref(&sent), 0.5, 0.5, 0.0);
        let mut mon = narrow(44_100);
        let events = run(&mut mon, &resampled(&audio, 48_000, 44_100), &[441]);
        assert_heard(&events, &[sent], &[ends[0] as f64 / FS]);
    }

    #[test]
    fn a_burst_from_a_sound_card_clock_100_ppm_off_either_way_decodes() {
        let modem = modem();
        let sent = data_burst(3, 4);
        for ppm in [100.0, -100.0] {
            let (audio, _) = on_air(&modem, std::slice::from_ref(&sent), 0.5, 0.5, ppm);
            let mut mon = narrow(48_000);
            let events = run(&mut mon, &audio, &[960]);
            let got = bursts(&events);
            assert_eq!(got.len(), 1, "{ppm} ppm: {events:?}");
            assert_eq!((got[0].header, got[0].codewords_ok), (sent.header, 4), "{ppm} ppm");
        }
    }

    #[test]
    fn busy_turns_on_before_a_burst_decodes_and_off_after_it_ends() {
        let modem = modem();
        let (audio, ends) = on_air(&modem, &[data_burst(1, 2)], 1.0, 1.0, 0.0);
        let start_s = 1.0;
        let end_s = ends[0] as f64 / FS;
        let mut mon = narrow(48_000);
        let events = run(&mut mon, &audio, &[960]);
        let busy: Vec<(f64, bool)> = events
            .iter()
            .filter_map(|e| match *e {
                RxMonEvent::Busy { t, on } => Some((t, on)),
                _ => None,
            })
            .collect();
        let decoded_at = bursts(&events)[0].t;
        assert!(busy.len() >= 2 && busy.len().is_multiple_of(2), "{busy:?}");
        assert!(busy.iter().enumerate().all(|(i, &(_, on))| on == (i % 2 == 0)), "{busy:?}");
        let (on_s, off_s) = (busy[0].0, busy[busy.len() - 1].0);
        assert!((start_s..start_s + 0.1).contains(&on_s), "busy from {on_s} s, burst from {start_s} s");
        assert!(on_s < decoded_at, "{busy:?}");
        assert!((end_s..end_s + 0.3).contains(&off_s), "busy until {off_s} s, burst until {end_s} s");
    }

    #[test]
    fn silence_gives_no_events_and_reads_minus_120_dbfs() {
        let mut mon = narrow(44_100);
        for _ in 0..100 {
            let out = mon.push(&[0.0; 882]);
            assert_eq!(out.events, vec![]);
            assert_eq!(out.input, AudioLevel { rms_dbfs: -120.0, peak_dbfs: -120.0 });
        }
        assert!((mon.now() - 2.0).abs() < 0.001, "{} s", mon.now());
    }

    #[test]
    fn two_bursts_back_to_back_give_two_events_in_order() {
        let modem = modem();
        let sent = [data_burst(1, 1), data_burst(2, 1)];
        let (audio, ends) = on_air(&modem, &sent, 0.5, 0.05, 0.0);
        let mut mon = narrow(48_000);
        let events = run(&mut mon, &audio, &[1000]);
        assert_heard(&events, &sent, &ends.iter().map(|&e| e as f64 / FS).collect::<Vec<_>>());
    }

    #[test]
    fn ten_bursts_in_a_row_at_44_1_khz_all_decode_in_order_at_their_end_times() {
        let modem = modem();
        let sent: Vec<Burst> = (1..=10).map(|s| data_burst(s, 2)).collect();
        let (audio, ends) = on_air(&modem, &sent, 0.5, 0.5, 0.0);
        let mut mon = narrow(44_100);
        let events = run(&mut mon, &resampled(&audio, 48_000, 44_100), &[882]);
        assert_heard(&events, &sent, &ends.iter().map(|&e| e as f64 / FS).collect::<Vec<_>>());
    }

    #[test]
    fn a_burst_after_a_minute_of_exact_silence_decodes_at_its_end_time() {
        let modem = modem();
        let sent = data_burst(4, 2);
        let (audio, ends) = on_air(&modem, std::slice::from_ref(&sent), 0.0, 0.5, 0.0);
        let mut mon = narrow(44_100);
        let mut events = Vec::new();
        for _ in 0..3000 {
            events.extend(mon.push(&[0.0; 882]).events);
        }
        assert_eq!(events, vec![]);
        events.extend(run(&mut mon, &resampled(&audio, 48_000, 44_100), &[882]));
        assert_heard(&events, &[sent], &[60.0 + ends[0] as f64 / FS]);
    }

    #[test]
    fn a_burst_after_nan_infinite_and_huge_samples_at_44_1_khz_decodes_at_its_end_time() {
        let modem = modem();
        let sent = data_burst(6, 2);
        let (audio, ends) = on_air(&modem, std::slice::from_ref(&sent), 0.5, 0.5, 0.0);
        let bad = [f32::NAN, f32::INFINITY, f32::NEG_INFINITY, 1e30, -1e30, 2.0 * MAX_SAMPLE];
        let mut mon = narrow(44_100);
        // A quarter of a second of nothing but bad samples.
        for _ in 0..25 {
            let out = mon.push(&bad.repeat(74)[..441]);
            assert_eq!(out.events, vec![]);
            assert_eq!(out.input, AudioLevel { rms_dbfs: -120.0, peak_dbfs: -120.0 });
        }
        let events = run(&mut mon, &resampled(&audio, 48_000, 44_100), &[441]);
        assert_heard(&events, &[sent], &[0.25 + ends[0] as f64 / FS]);
    }

    #[test]
    fn a_burst_whose_header_fails_gives_a_header_miss_at_its_preamble_and_no_burst() {
        let modem = modem();
        let lead_s = 0.5;
        let (mut audio, _) = on_air(&modem, &[data_burst(2, 2)], lead_s, 0.5, 0.0);
        let sym = modem.ofdm.p.symbol_len();
        let preamble_a = (lead_s * FS) as usize + modem.ofdm.leader_symbols(modem.txdelay) * sym;
        let header = preamble_a + 2 * sym;
        audio[header..header + modem.header_symbols() * sym].fill(0.0);
        let mut mon = narrow(44_100);
        let events = run(&mut mon, &resampled(&audio, 48_000, 44_100), &[441]);
        assert_eq!(bursts(&events).len(), 0, "{events:?}");
        let heard = misses(&events);
        let &(t, miss) = heard.first().unwrap_or_else(|| panic!("no miss: {events:?}"));
        assert_eq!(miss.stage, MissStage::Header);
        let want = preamble_a as f64 / FS;
        assert!((t - want).abs() < 0.002, "preamble A at {want} s, miss at {t} s");
        assert!(heard.iter().all(|&(later, _)| later >= t), "{heard:?}");
    }

    #[test]
    fn the_input_level_is_that_of_the_audio_as_pushed_with_bad_samples_as_0() {
        let mut mon = narrow(44_100);
        let out = mon.push(&[0.5, -0.5, 0.5, -0.5]);
        assert!((out.input.rms_dbfs + 6.02).abs() < 0.01, "{:?}", out.input);
        assert!((out.input.peak_dbfs + 6.02).abs() < 0.01, "{:?}", out.input);
        let out = mon.push(&[f32::NAN, f32::INFINITY, 1e30, 0.5, 0.0, 0.0, 0.0, 0.0]);
        assert!((out.input.peak_dbfs + 6.02).abs() < 0.01, "{:?}", out.input);
        assert!((out.input.rms_dbfs + 15.05).abs() < 0.01, "{:?}", out.input);
    }

    #[test]
    fn audio_at_48_khz_reaches_the_receiver_bit_for_bit() {
        let mut mon = narrow(48_000);
        let input: Vec<f32> = (0..4801u32).map(|i| (i * 7919 % 2000) as f32 / 1000.0 - 1.0).collect();
        mon.resample(&input);
        assert!(mon.buf.iter().map(|x| x.to_bits()).eq(input.iter().map(|x| x.to_bits())));
    }

    #[test]
    fn an_unknown_mode_or_an_input_rate_out_of_range_is_refused() {
        let build = |mode: &str, hz| RxMon::new(mode, Detector::default(), hz).err();
        assert_eq!(build("medium", 48_000), Some(RxMonError::UnknownMode("medium".into())));
        for hz in [0, MIN_INPUT_HZ - 1, MAX_INPUT_HZ + 1, u32::MAX] {
            assert_eq!(build("narrow", hz), Some(RxMonError::InputRate(hz)));
        }
        assert!(build("wide", MIN_INPUT_HZ).is_none() && build("wide", MAX_INPUT_HZ).is_none());
    }
}
