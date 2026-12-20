//! The call of [`Clean`] under harder conditions, with more data, through a digipeater, or
//! overheard by a third station.

use crate::clean::Clean;
use crate::pair::{Event, Pair, PairConfig, Topology};
use crate::session::{Scenario, State};
use vardefm_sim::Fading;

/// The clean call with its own name, defaults and text. Each constructor is one
/// scenario.
pub struct Variant {
    name: &'static str,
    description: &'static str,
    defaults: PairConfig,
    clean: Clean,
}

impl Variant {
    /// 2.6 bursts at the top level in the narrow mode (16 codewords of 242 bytes),
    /// 1.8 at the top level in the wide mode, and 36 at level 0 in the narrow mode.
    const BULK_BYTES: usize = 10 * 1024;
    /// Narrow at 4 dB, all at level 0, took 474 s with seed 1.
    const BULK_CAP_S: f64 = 1200.0;
    /// D's call sign in [`Variant::digipeater`], which A names after `VIA`.
    const DIGI_CALL: &str = "LA3DDD";
    /// C's call sign in [`Variant::bystander`].
    const BYSTANDER_CALL: &str = "LA4CCC";

    // The CNR and seeds of the marginal, fading and bystander scenarios come from runs
    // over seeds 1 to 40: the lowest CNR at which none of them failed. That close to the
    // failing CNR only some seeds lose bursts, so the marginal default seed is one that
    // does, and the bystander default seed one where B misses a burst that C decodes.

    /// The clean call near the noise floor.
    pub fn marginal() -> Self {
        Self {
            name: "marginal",
            description: "A calls B over a channel near the noise floor and sends a text. Bursts get lost, and \
the link layer retries and resends until B has it all; then A disconnects.",
            defaults: PairConfig { cnr_db: Some(5.5), seed: 2, ..PairConfig::default() },
            clean: Clean::default(),
        }
    }

    /// The clean call from a moving station, through Rayleigh fading, at a mean CNR at
    /// which, without the fading, the call loses no burst.
    fn faded(name: &'static str, description: &'static str, cnr_db: f32, doppler_hz: f32, seed: u64) -> Self {
        let fading = Some(Fading::rayleigh(doppler_hz));
        let defaults = PairConfig { cnr_db: Some(cnr_db), fading, seed, ..PairConfig::default() };
        Self { name, description, defaults, clean: Clean::default() }
    }

    /// 5 km/h on 70 cm: 1.39 m/s over a 0.69 m wavelength is 2 Hz.
    pub fn walking() -> Self {
        Self::faded(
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
        Self::faded(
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
        Self::faded(
            "fast-car",
            "A calls B from a car at about 100 km/h on 70 cm, sends a text and disconnects: Rayleigh fading at \
40 Hz Doppler. The signal fades tens of times a second, many times within every burst, so every burst \
arrives weaker than the mean CNR suggests and some get lost.",
            14.0,
            40.0,
            3,
        )
    }

    /// The clean call with 10 KiB of text instead of a short one.
    pub fn bulk() -> Self {
        Self {
            name: "bulk",
            description: "A calls B over a good channel, sends 10 KiB and disconnects. At the top level that \
takes three bursts in the narrow mode; at a lower CNR the link layer drops to slower levels and the same \
data takes many more bursts.",
            defaults: PairConfig::default(),
            clean: Clean::with_text(Self::bulk_text(), Self::BULK_CAP_S),
        }
    }

    /// Numbered lines, so the log shows how far B has got.
    fn bulk_text() -> Vec<u8> {
        let mut text = Vec::with_capacity(Self::BULK_BYTES + 64);
        let mut line = 1;
        while text.len() < Self::BULK_BYTES {
            text.extend_from_slice(
                format!("{line:04} LA1AAA to LA2BBB, bulk data over a simulated FM channel.\n").as_bytes(),
            );
            line += 1;
        }
        text.truncate(Self::BULK_BYTES);
        text
    }

    /// The clean call to a B that is not listening.
    pub fn no_answer() -> Self {
        Self {
            name: "no-answer",
            description: "A calls B, but B is not listening, so the connect goes unanswered. A retries, then \
gives up, and the run ends failed.",
            defaults: PairConfig::default(),
            clean: Clean::b_not_listening(),
        }
    }

    /// The clean call through a digipeater D, in a chain A - D - B where A and B do not
    /// hear each other.
    pub fn digipeater() -> Self {
        Self {
            name: "digipeater",
            description: "A calls B through the digipeater D, sends a text and disconnects. A and B are out \
of each other's range and each hears only D, which repeats every burst between them. Each burst goes on \
air twice and both ends wait longer for answers, so the call takes more than twice as long as a direct \
one.",
            // Clean's channel: the scenario shows the routing, not losses.
            defaults: PairConfig { topology: Topology::chain(Self::DIGI_CALL), ..PairConfig::default() },
            clean: Clean::via(Self::DIGI_CALL),
        }
    }

    /// The clean call near the noise floor in a full mesh, where a third station C hears
    /// both ends and never transmits.
    pub fn bystander() -> Self {
        Self {
            name: "bystander",
            description: "A calls B near the noise floor, sends a text and disconnects, while a third station \
C hears both and stays silent. Each burst is for one station only: one that B misses is lost and resent, \
even when C decoded it.",
            defaults: PairConfig {
                cnr_db: Some(5.5),
                seed: 14,
                topology: Topology::mesh(Self::BYSTANDER_CALL),
                ..PairConfig::default()
            },
            clean: Clean::overheard_by(Self::BYSTANDER_CALL),
        }
    }
}

impl Scenario for Variant {
    fn name(&self) -> &'static str {
        self.name
    }

    fn description(&self) -> &'static str {
        self.description
    }

    fn defaults(&self) -> PairConfig {
        self.defaults.clone()
    }

    fn start(&mut self, pair: &mut Pair) {
        self.clean.call(pair);
    }

    fn react(&mut self, pair: &mut Pair, events: &[Event]) -> State {
        self.clean.follow(pair, events)
    }
}
