//! The call of [`Clean`] under harder conditions.

use crate::clean::Clean;
use crate::pair::{Event, Pair, PairConfig};
use crate::session::{Scenario, State};
use vardefm_sim::Fading;

/// The clean call near the noise floor.
#[derive(Default)]
pub struct Marginal(Clean);

// The CNR and seeds of Marginal and the fading scenarios come from runs over seeds 1 to 40: the
// lowest CNR at which none of them failed. That close to the failing CNR only some
// seeds lose bursts, so the default seed is one that does.
impl Marginal {
    pub const CNR_DB: f32 = 5.5;
    pub const SEED: u64 = 2;
}

impl Scenario for Marginal {
    fn name(&self) -> &'static str {
        "marginal"
    }

    fn description(&self) -> &'static str {
        "A calls B over a channel near the noise floor and sends a text. Bursts get lost, and the link layer \
retries and resends until B has it all; then A disconnects."
    }

    fn defaults(&self) -> PairConfig {
        PairConfig { cnr_db: Some(Self::CNR_DB), seed: Self::SEED, ..PairConfig::default() }
    }

    fn start(&mut self, pair: &mut Pair) {
        self.0.call(pair);
    }

    fn react(&mut self, pair: &mut Pair, events: &[Event]) -> State {
        self.0.follow(pair, events)
    }
}

/// The clean call from someone walking.
#[derive(Default)]
pub struct Walking(Clean);

impl Walking {
    /// Mean CNR, dB: without the fading, the call loses no burst at this CNR.
    pub const CNR_DB: f32 = 9.5;
    /// 5 km/h on 70 cm: 1.39 m/s over a 0.69 m wavelength is 2 Hz.
    pub const FADING: Fading = Fading { doppler_hz: 2.0, k_factor: 0.0 };
    pub const SEED: u64 = 1;
}

impl Scenario for Walking {
    fn name(&self) -> &'static str {
        "walking"
    }

    fn description(&self) -> &'static str {
        "A calls B while walking at about 5 km/h on 70 cm, sends a text and disconnects: Rayleigh fading at \
2 Hz Doppler. The signal fades a couple of times a second, slowly next to a burst, so a burst either \
misses the fades or is hit by one, and the link layer resends what a fade took."
    }

    fn defaults(&self) -> PairConfig {
        PairConfig { cnr_db: Some(Self::CNR_DB), fading: Some(Self::FADING), seed: Self::SEED, ..PairConfig::default() }
    }

    fn start(&mut self, pair: &mut Pair) {
        self.0.call(pair);
    }

    fn react(&mut self, pair: &mut Pair, events: &[Event]) -> State {
        self.0.follow(pair, events)
    }
}

/// The clean call from a car in town.
#[derive(Default)]
pub struct TownCar(Clean);

impl TownCar {
    /// Mean CNR, dB: without the fading, the call loses no burst at this CNR.
    pub const CNR_DB: f32 = 12.0;
    /// 30 km/h on 70 cm: 8.3 m/s over a 0.69 m wavelength is 12 Hz.
    pub const FADING: Fading = Fading { doppler_hz: 12.0, k_factor: 0.0 };
    pub const SEED: u64 = 1;
}

impl Scenario for TownCar {
    fn name(&self) -> &'static str {
        "town-car"
    }

    fn description(&self) -> &'static str {
        "A calls B from a car at about 30 km/h on 70 cm, sends a text and disconnects: Rayleigh fading at \
12 Hz Doppler, the picket fencing of a mobile in town. The signal fades about a dozen times a second, \
a few times within a burst, and some bursts get lost."
    }

    fn defaults(&self) -> PairConfig {
        PairConfig { cnr_db: Some(Self::CNR_DB), fading: Some(Self::FADING), seed: Self::SEED, ..PairConfig::default() }
    }

    fn start(&mut self, pair: &mut Pair) {
        self.0.call(pair);
    }

    fn react(&mut self, pair: &mut Pair, events: &[Event]) -> State {
        self.0.follow(pair, events)
    }
}

/// The clean call from a fast car.
#[derive(Default)]
pub struct FastCar(Clean);

impl FastCar {
    /// Mean CNR, dB: without the fading, the call loses no burst at this CNR.
    pub const CNR_DB: f32 = 14.0;
    /// 100 km/h on 70 cm: 27.8 m/s over a 0.69 m wavelength is 40 Hz.
    pub const FADING: Fading = Fading { doppler_hz: 40.0, k_factor: 0.0 };
    pub const SEED: u64 = 3;
}

impl Scenario for FastCar {
    fn name(&self) -> &'static str {
        "fast-car"
    }

    fn description(&self) -> &'static str {
        "A calls B from a car at about 100 km/h on 70 cm, sends a text and disconnects: Rayleigh fading at \
40 Hz Doppler. The signal fades tens of times a second, many times within every burst, so every burst \
arrives weaker than the mean CNR suggests and some get lost."
    }

    fn defaults(&self) -> PairConfig {
        PairConfig { cnr_db: Some(Self::CNR_DB), fading: Some(Self::FADING), seed: Self::SEED, ..PairConfig::default() }
    }

    fn start(&mut self, pair: &mut Pair) {
        self.0.call(pair);
    }

    fn react(&mut self, pair: &mut Pair, events: &[Event]) -> State {
        self.0.follow(pair, events)
    }
}

/// The clean call to a B that is not listening.
pub struct NoAnswer(Clean);

impl Default for NoAnswer {
    fn default() -> Self {
        Self(Clean::b_not_listening())
    }
}

impl Scenario for NoAnswer {
    fn name(&self) -> &'static str {
        "no-answer"
    }

    fn description(&self) -> &'static str {
        "A calls B, but B is not listening, so the connect goes unanswered. A retries, then gives up, and the \
run ends failed."
    }

    fn defaults(&self) -> PairConfig {
        PairConfig::default()
    }

    fn start(&mut self, pair: &mut Pair) {
        self.0.call(pair);
    }

    fn react(&mut self, pair: &mut Pair, events: &[Event]) -> State {
        self.0.follow(pair, events)
    }
}
