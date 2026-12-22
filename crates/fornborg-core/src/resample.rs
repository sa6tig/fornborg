//! A stopgap copy of vardeFM's streaming cubic `Resampler` (`vardefm-audio/src/lib.rs`).
//!
//! vardeFM keeps it private, in a crate that also depends on `cpal`, which does not build
//! for the browser. The copy uses the same algorithm, so the browser and a native vardeFM
//! station treat a 44.1 kHz sound card the same way. Drop it once vardeFM exposes the
//! resampler from a crate without `cpal`.

/// Streaming cubic (Hermite) resampler.
///
/// Output sample k sits at input time `k * from / to - 2` input samples: the
/// interpolation runs two input samples behind.
pub(crate) struct Resampler {
    step: f64,
    pos: f64,
    hist: [f32; 4],
}

impl Resampler {
    pub(crate) fn new(from: u32, to: u32) -> Self {
        Self { step: f64::from(from) / f64::from(to), pos: 0.0, hist: [0.0; 4] }
    }

    pub(crate) fn push(&mut self, x: f32, out: &mut Vec<f32>) {
        self.hist = [self.hist[1], self.hist[2], self.hist[3], x];
        // Interpolate between hist[1] and hist[2].
        while self.pos < 1.0 {
            let f = self.pos as f32;
            let [y0, y1, y2, y3] = self.hist;
            let c1 = 0.5 * (y2 - y0);
            let c2 = y0 - 2.5 * y1 + 2.0 * y2 - 0.5 * y3;
            let c3 = 0.5 * (y3 - y0) + 1.5 * (y1 - y2);
            out.push(((c3 * f + c2) * f + c1) * f + y1);
            self.pos += self.step;
        }
        self.pos -= 1.0;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_1_khz_tone_resampled_from_44_1_to_48_khz_stays_within_1_percent_of_the_ideal_tone() {
        let mut r = Resampler::new(44_100, 48_000);
        let mut out = Vec::new();
        for i in 0..44_100 {
            r.push((2.0 * std::f32::consts::PI * 1000.0 * i as f32 / 44_100.0).sin(), &mut out);
        }
        assert!((out.len() as i64 - 48_000).abs() < 5, "{}", out.len());
        let mut err = 0f32;
        for (k, y) in out.iter().enumerate().skip(100).take(40_000) {
            let t = (k as f64 * 44_100.0 / 48_000.0 - 2.0) / 44_100.0;
            let ideal = (2.0 * std::f64::consts::PI * 1000.0 * t).sin() as f32;
            err = err.max((y - ideal).abs());
        }
        assert!(err < 0.01, "max error {err}");
    }
}
