//! vardeFM's simulated stations, one burst laid open, and a receive-only listener, free of
//! I/O, for the browser.

#![forbid(unsafe_code)]

mod anatomy;
mod bits;
mod calls;
mod chat;
mod clean;
mod pair;
mod resample;
mod rxmon;
mod scenarios;
mod sensitivity;
mod session;

pub use anatomy::{Anatomy, AnatomyError, BurstAnatomy, Layout, Part, Role, Stft};
pub use bits::{Coded, Place};
pub use chat::Chat;
pub use clean::Clean;
pub use pair::{
    ConfigError, Event, Pair, PairConfig, Topology, A, B, C, CALL_A, CALL_B, CHANNELS, D, KEYUP_S, MONITOR_GAIN, STEP,
};
pub use rustfft::num_complex::Complex32;
pub use rxmon::{
    Calls, Preview, RxMon, RxMonBurst, RxMonError, RxMonEvent, RxMonOut, MAX_INPUT_HZ, MIN_INPUT_HZ, PREVIEW_BYTES,
};
pub use scenarios::Variant;
pub use sensitivity::{
    Knee, KneeEnd, Outcome, Probe, ProbeError, Run, Tally, Trial, Verdict, CODEWORDS, LOOKS, TARGET_FER, Z,
};
pub use session::{Scenario, Session, State};
pub use vardefm_engine::HostOut;
pub use vardefm_modem::{AudioLevel, Detector, Header, Kind, MissStage, RxMiss, LEVELS};
pub use vardefm_sim::Fading;

/// Every scenario, ready to start, in the order the page lists them.
pub fn scenarios() -> Vec<Box<dyn Scenario>> {
    vec![
        Box::new(Clean::default()),
        Box::new(Variant::marginal()),
        Box::new(Variant::walking()),
        Box::new(Variant::town_car()),
        Box::new(Variant::fast_car()),
        Box::new(Variant::bulk()),
        Box::new(Chat::default()),
        Box::new(Variant::no_answer()),
        Box::new(Variant::digipeater()),
        Box::new(Variant::bystander()),
    ]
}

/// The scenario named `name`, ready to start; None for an unknown name.
pub fn scenario(name: &str) -> Option<Box<dyn Scenario>> {
    scenarios().into_iter().find(|s| s.name() == name)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn scenarios_are_found_by_name_only() {
        assert!(scenario("clean").is_some());
        assert!(scenario("Clean").is_none());
        assert!(scenario("bogus").is_none());
    }

    #[test]
    fn no_scenario_defaults_to_a_noiseless_channel() {
        for s in scenarios() {
            assert!(s.defaults().cnr_db.is_some(), "{}", s.name());
        }
    }

    #[test]
    fn every_scenario_is_found_by_its_own_name_and_no_two_share_one() {
        let names: Vec<&str> = scenarios().iter().map(|s| s.name()).collect();
        for name in &names {
            assert_eq!(scenario(name).map(|s| s.name()), Some(*name));
            assert_eq!(names.iter().filter(|n| *n == name).count(), 1, "{name}");
        }
    }
}
