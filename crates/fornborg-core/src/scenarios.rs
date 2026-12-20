//! The call of [`Clean`] under harder conditions, with more data, or through a digipeater.

use crate::clean::Clean;
use crate::pair::{Event, Pair, PairConfig, Topology};
use crate::session::{Scenario, State};
use vardefm_sim::Fading;

/// The clean call near the noise floor.
#[derive(Default)]
pub struct Marginal(Clean);

// The CNR and seeds of Marginal and the fading scenarios come from runs over seeds
// 1 to 40: the lowest CNR at which none of them failed. That close to the failing
// CNR only some seeds lose bursts, so the default seed is one that does.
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

/// The clean call from a moving station, through Rayleigh fading. Each constructor
/// gives a mean CNR at which, without the fading, the call loses no burst.
pub struct Faded {
    name: &'static str,
    description: &'static str,
    cnr_db: f32,
    fading: Fading,
    seed: u64,
    clean: Clean,
}

impl Faded {
    fn new(name: &'static str, description: &'static str, cnr_db: f32, doppler_hz: f32, seed: u64) -> Self {
        let fading = Fading { doppler_hz, k_factor: 0.0 };
        Self { name, description, cnr_db, fading, seed, clean: Clean::default() }
    }

    /// 5 km/h on 70 cm: 1.39 m/s over a 0.69 m wavelength is 2 Hz.
    pub fn walking() -> Self {
        Self::new(
            "walking",
            "A calls B while walking at about 5 km/h on 70 cm, sends a text and disconnects: Rayleigh fading \
at 2 Hz Doppler. The signal fades a couple of times a second, slowly next to a burst, so a burst either \
misses the fades or is hit by one, and the link layer resends what a fade took.",
            9.5,
            2.0,
            1,
        )
    }

    /// 30 km/h on 70 cm: 8.3 m/s over a 0.69 m wavelength is 12 Hz.
    pub fn town_car() -> Self {
        Self::new(
            "town-car",
            "A calls B from a car at about 30 km/h on 70 cm, sends a text and disconnects: Rayleigh fading at \
12 Hz Doppler, the picket fencing of a mobile in town. The signal fades about a dozen times a second, \
a few times within a burst, and some bursts get lost.",
            12.0,
            12.0,
            1,
        )
    }

    /// 100 km/h on 70 cm: 27.8 m/s over a 0.69 m wavelength is 40 Hz.
    pub fn fast_car() -> Self {
        Self::new(
            "fast-car",
            "A calls B from a car at about 100 km/h on 70 cm, sends a text and disconnects: Rayleigh fading at \
40 Hz Doppler. The signal fades tens of times a second, many times within every burst, so every burst \
arrives weaker than the mean CNR suggests and some get lost.",
            14.0,
            40.0,
            3,
        )
    }
}

impl Scenario for Faded {
    fn name(&self) -> &'static str {
        self.name
    }

    fn description(&self) -> &'static str {
        self.description
    }

    fn defaults(&self) -> PairConfig {
        PairConfig { cnr_db: Some(self.cnr_db), fading: Some(self.fading), seed: self.seed, ..PairConfig::default() }
    }

    fn start(&mut self, pair: &mut Pair) {
        self.clean.call(pair);
    }

    fn react(&mut self, pair: &mut Pair, events: &[Event]) -> State {
        self.clean.follow(pair, events)
    }
}

/// The clean call with [`Bulk::BYTES`] of text instead of a short one.
pub struct Bulk(Clean);

impl Bulk {
    /// 2.6 bursts at the top level in the narrow mode (16 codewords of 242 bytes),
    /// 1.8 at the top level in the wide mode, and 36 at level 0 in the narrow mode.
    pub const BYTES: usize = 10 * 1024;
    /// Narrow at 4 dB, all at level 0, took 474 s with seed 1.
    pub const CAP_S: f64 = 1200.0;

    /// Numbered lines, so the log shows how far B has got.
    pub fn text() -> Vec<u8> {
        let mut text = Vec::with_capacity(Self::BYTES + 64);
        let mut line = 1;
        while text.len() < Self::BYTES {
            text.extend_from_slice(
                format!("{line:04} LA1AAA to LA2BBB, bulk data over a simulated FM channel.\n").as_bytes(),
            );
            line += 1;
        }
        text.truncate(Self::BYTES);
        text
    }
}

impl Default for Bulk {
    fn default() -> Self {
        Self(Clean::with_text(Self::text(), Self::CAP_S))
    }
}

impl Scenario for Bulk {
    fn name(&self) -> &'static str {
        "bulk"
    }

    fn description(&self) -> &'static str {
        "A calls B over a good channel, sends 10 KiB and disconnects. At the top level that takes three \
bursts in the narrow mode; at a lower CNR the link layer drops to slower levels and the same data takes \
many more bursts."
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

/// The clean call through a digipeater D, in a chain A - D - B where A and B do not
/// hear each other.
pub struct Digipeated(Clean);

impl Digipeated {
    /// D's call sign, which A names after `VIA`.
    pub const CALL: &str = "LA3DDD";
    // Clean's channel: the scenario shows the routing, not losses. The call got
    // through on seeds 1 to 40 at 20, 10 and 8 dB.
    pub const CNR_DB: f32 = 20.0;
    pub const SEED: u64 = 1;
}

impl Default for Digipeated {
    fn default() -> Self {
        Self(Clean::via(Self::CALL))
    }
}

impl Scenario for Digipeated {
    fn name(&self) -> &'static str {
        "digipeater"
    }

    fn description(&self) -> &'static str {
        "A calls B through the digipeater D, sends a text and disconnects. A and B are out of each other's \
range and each hears only D, which repeats every burst between them. Each burst goes on air twice and \
both ends wait longer for answers, so the call takes more than twice as long as a direct one."
    }

    fn defaults(&self) -> PairConfig {
        PairConfig {
            cnr_db: Some(Self::CNR_DB),
            seed: Self::SEED,
            topology: Topology::chain(Self::CALL),
            ..PairConfig::default()
        }
    }

    fn start(&mut self, pair: &mut Pair) {
        self.0.call(pair);
    }

    fn react(&mut self, pair: &mut Pair, events: &[Event]) -> State {
        self.0.follow(pair, events)
    }
}
