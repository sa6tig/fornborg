//! How much of the monitor audio folds back when the page plays it at 2x.
//!
//! At 2x the audio worklet (`web/src/audio/ring.ts`) averages each pair of
//! frames and plays the result at 48 kHz, so whatever lies above 12 kHz and
//! passes the average folds back into the audible band.
//! `cargo test --test fold -- --nocapture` prints the measured levels.

use fornborg_core::{Clean, PairConfig, Session, State, CHANNELS};
use rustfft::{num_complex::Complex, FftPlanner};
use std::f64::consts::PI;

/// The modem's sample rate, Hz.
const FS: f64 = vardefm_engine::RATE as f64;
/// DFT length: 94 Hz bins.
const N: usize = 512;

/// Power of each channel's audio below 12 kHz as the pair average keeps it, and
/// above 12 kHz as it passes the average, summed over the windows that are not
/// silent, from Hann-windowed DFTs.
fn kept_and_folded(cfg: &PairConfig, until_s: f64) -> [(f64, f64); CHANNELS] {
    let mut session = Session::new(cfg, Some(Box::new(Clean::default()))).unwrap();
    session.set_audio(true);
    let mut audio = Vec::new();
    while session.state() == State::Running && session.now() < until_s {
        session.step();
        audio.extend(session.take_audio());
    }
    let hann: Vec<f64> = (0..N).map(|i| 0.5 - 0.5 * (2.0 * PI * i as f64 / N as f64).cos()).collect();
    let fft = FftPlanner::new().plan_fft_forward(N);
    let mut bins = vec![Complex::new(0.0, 0.0); N];
    let mut out = [(0.0, 0.0); CHANNELS];
    for (ch, (kept, folded)) in out.iter_mut().enumerate() {
        let x: Vec<f64> = audio.iter().skip(ch).step_by(CHANNELS).map(|&s| f64::from(s)).collect();
        for w in x.as_chunks::<N>().0.iter().filter(|w| w.iter().any(|&s| s != 0.0)) {
            for ((bin, s), h) in bins.iter_mut().zip(w).zip(&hann) {
                *bin = Complex::new(s * h, 0.0);
            }
            fft.process(&mut bins);
            for (k, bin) in bins.iter().enumerate().take(N / 2).skip(1) {
                let f = k as f64 * FS / N as f64;
                // Power gain of the mean of two samples at `f`.
                let p = bin.norm_sqr() * (PI * f / FS).cos().powi(2);
                if f < FS / 4.0 {
                    *kept += p;
                } else {
                    *folded += p;
                }
            }
        }
    }
    out
}

#[test]
fn pair_average_folds_back_little() {
    // Low enough for noise, high enough that B hears A's call and the right channel is not silent.
    for (mode, cnr_db) in [("narrow", 4.0), ("narrow", 20.0), ("wide", 10.0), ("wide", 20.0)] {
        let cfg = PairConfig { mode: mode.into(), cnr_db: Some(cnr_db), ..PairConfig::default() };
        for (ch, (kept, folded)) in kept_and_folded(&cfg, 30.0).into_iter().enumerate() {
            assert!(kept > 0.0, "{mode}, {cnr_db} dB: channel {ch} is silent");
            let db = 10.0 * (folded / kept).log10();
            println!("{mode}, {cnr_db} dB CNR, channel {ch}: folded power {db:.1} dB relative to kept");
            // Measured with seed 1: about -41 dB wide and -56 dB narrow or lower.
            assert!(db < -35.0, "{mode}, {cnr_db} dB, channel {ch}: {db:.1} dB");
        }
    }
}
