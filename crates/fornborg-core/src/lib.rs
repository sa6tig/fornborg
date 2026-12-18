//! vardeFM's simulated two-station pair, free of I/O, for the browser demo.

#![forbid(unsafe_code)]

mod clean;
mod pair;
mod session;

pub use clean::Clean;
pub use pair::{Event, Pair, PairConfig, UnknownMode, A, B, CHANNELS, KEYUP_S, MONITOR_GAIN, STEP};
pub use session::{Scenario, Session, State};
pub use vardefm_modem::Detector;

/// The scenario named `name`, ready to start; None for an unknown name.
pub fn scenario(name: &str) -> Option<Box<dyn Scenario>> {
    match name {
        "clean" => Some(Box::new(Clean::default())),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn scenarios_are_found_by_name_only() {
        assert!(super::scenario("clean").is_some());
        assert!(super::scenario("Clean").is_none());
        assert!(super::scenario("bogus").is_none());
    }
}
