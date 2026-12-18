//! The call of [`Clean`] under harder conditions.

use crate::clean::Clean;
use crate::pair::{Event, Pair, PairConfig};
use crate::session::{Scenario, State};
use vardefm_sim::Fading;

/// The clean call near the noise floor.
#[derive(Default)]
pub struct Marginal(Clean);

impl Marginal {
    pub const CNR_DB: f32 = 4.0;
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
        PairConfig { cnr_db: Some(Self::CNR_DB), ..PairConfig::default() }
    }

    fn start(&mut self, pair: &mut Pair) {
        self.0.call(pair);
    }

    fn react(&mut self, pair: &mut Pair, events: &[Event]) -> State {
        self.0.follow(pair, events)
    }
}

/// The clean call with a station on the move.
#[derive(Default)]
pub struct Mobile(Clean);

impl Mobile {
    /// Mean CNR, dB: without the fading, the call loses no burst at this CNR.
    pub const CNR_DB: f32 = 10.0;
    pub const FADING: Fading = Fading { doppler_hz: 20.0, k_factor: 0.0 };
}

impl Scenario for Mobile {
    fn name(&self) -> &'static str {
        "mobile"
    }

    fn description(&self) -> &'static str {
        "A calls B, sends a text and disconnects while one of them is on the move: Rayleigh fading at 20 Hz \
Doppler (about 50 km/h on 70 cm). The mean CNR is good, but bursts that fall into a fade get lost, a picket \
fence along the timeline."
    }

    fn defaults(&self) -> PairConfig {
        PairConfig { cnr_db: Some(Self::CNR_DB), fading: Some(Self::FADING), ..PairConfig::default() }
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
