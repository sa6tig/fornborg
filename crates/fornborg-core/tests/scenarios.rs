//! Each scenario at its own defaults reaches the outcome it is meant to show.

use fornborg_core::{scenario, Clean, Event, PairConfig, Session, State, A, B};
use vardefm_engine::HostOut;

/// Runs scenario `name` with `cfg` to its end.
fn run_with(name: &str, cfg: &PairConfig) -> (Session, Vec<Event>) {
    let mut session = Session::new(cfg, scenario(name)).unwrap();
    let mut log = Vec::new();
    while session.state() == State::Running {
        log.extend(session.step());
    }
    (session, log)
}

/// Runs scenario `name` at its defaults to its end.
fn run(name: &str) -> (Session, Vec<Event>) {
    run_with(name, &scenario(name).unwrap().defaults())
}

fn bursts_sent(log: &[Event]) -> usize {
    log.iter().filter(|e| matches!(e, Event::Tx { .. })).count()
}

/// Bursts sent that no receiver reported, not even with failed codewords.
fn bursts_missed(log: &[Event]) -> usize {
    bursts_sent(log) - log.iter().filter(|e| matches!(e, Event::Rx { .. })).count()
}

#[test]
fn clean_loses_nothing() {
    let (session, log) = run("clean");
    assert_eq!(session.state(), State::Done);
    assert_eq!(bursts_missed(&log), 0, "{log:#?}");
}

#[test]
fn marginal_gets_through_with_lost_bursts_and_resends() {
    let (session, log) = run("marginal");
    assert_eq!(session.state(), State::Done, "ended at {:.2} s", session.now());
    assert!(bursts_missed(&log) > 0, "{log:#?}");
    let (_, clean) = run("clean");
    assert!(bursts_sent(&log) > bursts_sent(&clean), "{} bursts against {}", bursts_sent(&log), bursts_sent(&clean));
}

#[test]
fn mobile_loses_bursts_to_the_fading_alone() {
    let (session, log) = run("mobile");
    assert_eq!(session.state(), State::Done, "ended at {:.2} s", session.now());
    assert!(bursts_missed(&log) > 0, "{log:#?}");

    let still = PairConfig { fading: None, ..scenario("mobile").unwrap().defaults() };
    let (session, log) = run_with("mobile", &still);
    assert_eq!(session.state(), State::Done);
    assert_eq!(bursts_missed(&log), 0, "{log:#?}");
}

#[test]
fn no_answer_fails_soon_after_a_gives_up() {
    let (session, log) = run("no-answer");
    assert_eq!(session.state(), State::Failed);
    assert!(!log.iter().any(|e| matches!(e, Event::Tx { station: B, .. })), "B answered: {log:#?}");
    let a_gave_up = log
        .iter()
        .find_map(|e| match e {
            Event::Host { t, station: A, out: HostOut::Line(l) } if l == "DISCONNECTED" => Some(*t),
            _ => None,
        })
        .expect("A never reported DISCONNECTED");
    let end = session.now();
    assert!(end - a_gave_up < 1.0, "A gave up at {a_gave_up:.2} s, run ended at {end:.2} s");
    assert!(end < Clean::CAP_S / 4.0, "run ended at {end:.2} s, not well before the {} s cap", Clean::CAP_S);
}
