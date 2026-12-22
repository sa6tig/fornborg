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
    /// The modem's sample rate, Hz.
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
        let fs = modem.fs();
        let fs_hz = fs as u32;
        let resampler = (input_hz != fs_hz).then(|| Resampler::new(input_hz, fs_hz));
        Ok(Self { receiver: Receiver::new(modem), resampler, fs: f64::from(fs), busy: false, buf: Vec::new() })
    }

    /// Seconds of audio the receiver has had, at the modem's rate.
    pub fn now(&self) -> f64 {
        self.receiver.position() as f64 / self.fs
    }

    /// Pushes audio at the input rate, in chunks of any size. A NaN or infinite sample
    /// counts as 0, so that the input level stays a number.
    pub fn push(&mut self, samples: &[f32]) -> RxMonOut {
        let input: Cow<[f32]> = if samples.iter().all(|x| x.is_finite()) {
            Cow::Borrowed(samples)
        } else {
            Cow::Owned(samples.iter().map(|&x| if x.is_finite() { x } else { 0.0 }).collect())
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
    use vardefm_modem::Burst;

    const FS: f64 = 48_000.0;

    /// Gaussian noise of `rms`, from a fixed seed.
    struct Noise {
        state: u64,
        rms: f32,
    }

    impl Noise {
        fn new(seed: u64, rms: f32) -> Self {
            Self { state: seed.wrapping_mul(0x9e37_79b9_7f4a_7c15) | 1, rms }
        }

        fn uniform(&mut self) -> f64 {
            self.state ^= self.state << 13;
            self.state ^= self.state >> 7;
            self.state ^= self.state << 17;
            ((self.state >> 11) as f64 + 0.5) / (1u64 << 53) as f64
        }

        fn sample(&mut self) -> f32 {
            let (u, v) = (self.uniform(), self.uniform());
            ((-2.0 * u.ln()).sqrt() * (2.0 * std::f64::consts::PI * v).cos()) as f32 * self.rms
        }

        fn add_to(&mut self, audio: &mut [f32]) {
            audio.iter_mut().for_each(|x| *x += self.sample());
        }
    }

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

    /// `lead_s` of silence, then each burst followed by `gap_s` of silence, all with noise
    /// 20 dB below the level-0 transmit level. Also returns where each burst ends, in samples.
    fn on_air(modem: &Modem, bursts: &[Burst], lead_s: f64, gap_s: f64) -> (Vec<f32>, Vec<usize>) {
        let mut audio = vec![0.0; (lead_s * FS) as usize];
        let mut ends = Vec::new();
        for b in bursts {
            audio.extend(modem.modulate(b));
            ends.push(audio.len());
            audio.resize(audio.len() + (gap_s * FS) as usize, 0.0);
        }
        Noise::new(7, modem.tx_rms(0) * 0.1).add_to(&mut audio);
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

    fn narrow(input_hz: u32) -> RxMon {
        RxMon::new("narrow", Detector::default(), input_hz).unwrap()
    }

    #[test]
    fn a_burst_pushed_in_odd_sized_chunks_decodes_once_with_its_header_and_end_time() {
        let modem = modem();
        let sent = data_burst(5, 3);
        let (audio, ends) = on_air(&modem, std::slice::from_ref(&sent), 0.5, 0.5);
        let mut mon = narrow(48_000);
        let events = run(&mut mon, &audio, &[1, 7, 333, 1021, 4999]);
        let got = bursts(&events);
        assert_eq!(got.len(), 1, "{events:?}");
        let b = got[0];
        assert_eq!(b.header, sent.header);
        assert_eq!((b.codewords_ok, b.level_name), (3, Some("QPSK 1/2")));
        assert!((b.t - ends[0] as f64 / FS).abs() < 0.002, "ended at {} s, reported at {} s", ends[0] as f64 / FS, b.t);
        assert_eq!(b.calls, None);
        assert_eq!(b.preview.text, "The quick brown fox jumps over t");
        assert!(b.preview.hex.starts_with("54 68 65 20"), "{}", b.preview.hex);
        assert_eq!(b.preview.bytes, 3 * Modem::payload_bytes(1));
    }

    #[test]
    fn a_burst_at_44_1_khz_input_decodes_at_its_end_time() {
        let modem = modem();
        let sent = data_burst(9, 2);
        let (audio, ends) = on_air(&modem, std::slice::from_ref(&sent), 0.5, 0.5);
        let mut mon = narrow(44_100);
        let events = run(&mut mon, &resampled(&audio, 48_000, 44_100), &[441]);
        let got = bursts(&events);
        assert_eq!(got.len(), 1, "{events:?}");
        assert_eq!((got[0].header, got[0].codewords_ok), (sent.header, 2));
        assert!((got[0].t - ends[0] as f64 / FS).abs() < 0.002, "{} s", got[0].t);
    }

    #[test]
    fn a_burst_from_a_sound_card_clock_100_ppm_off_either_way_decodes() {
        let modem = modem();
        let sent = data_burst(3, 4);
        let (audio, _) = on_air(&modem, std::slice::from_ref(&sent), 0.5, 0.5);
        // 48 005 and 47 995 Hz against 48 000: 104 ppm.
        for card_hz in [48_005, 47_995] {
            let mut mon = narrow(48_000);
            let events = run(&mut mon, &resampled(&audio, 48_000, card_hz), &[960]);
            let got = bursts(&events);
            assert_eq!(got.len(), 1, "{card_hz} Hz: {events:?}");
            assert_eq!((got[0].header, got[0].codewords_ok), (sent.header, 4), "{card_hz} Hz");
        }
    }

    #[test]
    fn busy_turns_on_before_a_burst_decodes_and_off_after_it_ends() {
        let modem = modem();
        let (audio, ends) = on_air(&modem, &[data_burst(1, 2)], 1.0, 1.0);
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
        let (audio, ends) = on_air(&modem, &[data_burst(1, 1), data_burst(2, 1)], 0.5, 0.05);
        let mut mon = narrow(48_000);
        let events = run(&mut mon, &audio, &[1000]);
        let got = bursts(&events);
        assert_eq!(got.iter().map(|b| b.header.session).collect::<Vec<_>>(), [1, 2], "{events:?}");
        for (b, end) in got.iter().zip(ends) {
            assert!((b.t - end as f64 / FS).abs() < 0.002, "{} s against {} s", b.t, end as f64 / FS);
        }
    }

    #[test]
    fn the_input_level_is_that_of_the_audio_as_pushed() {
        let mut mon = narrow(44_100);
        let out = mon.push(&[0.5, -0.5, 0.5, -0.5]);
        assert!((out.input.rms_dbfs + 6.02).abs() < 0.01, "{:?}", out.input);
        assert!((out.input.peak_dbfs + 6.02).abs() < 0.01, "{:?}", out.input);
        let out = mon.push(&[f32::NAN, f32::INFINITY, 0.5, 0.0]);
        assert!((out.input.peak_dbfs + 6.02).abs() < 0.01, "{:?}", out.input);
        assert!(out.input.rms_dbfs.is_finite(), "{:?}", out.input);
    }

    #[test]
    fn audio_at_48_khz_reaches_the_receiver_bit_for_bit() {
        let mut mon = narrow(48_000);
        let mut noise = Noise::new(3, 0.3);
        let input: Vec<f32> = (0..4801).map(|_| noise.sample()).collect();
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
