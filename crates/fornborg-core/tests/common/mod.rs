//! Helpers shared by the whole-session tests.

use fornborg_core::{Event, PairConfig, Scenario, Session, State, A};
use vardefm_engine::HostOut;

/// Runs a session with `scenario` until it ends; returns it and every event.
pub fn run(cfg: &PairConfig, scenario: Box<dyn Scenario>) -> (Session, Vec<Event>) {
    let mut session = Session::new(cfg, Some(scenario)).unwrap();
    let mut log = Vec::new();
    while session.state() == State::Running {
        log.extend(session.step());
    }
    (session, log)
}

/// When A's host first reported DISCONNECTED, seconds.
pub fn a_gave_up_at(log: &[Event]) -> Option<f64> {
    log.iter().find_map(|e| match e {
        Event::Host { t, station: A, out: HostOut::Line(l), .. } if l == "DISCONNECTED" => Some(*t),
        _ => None,
    })
}
