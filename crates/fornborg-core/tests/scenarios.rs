//! Each scenario at its own defaults reaches the outcome it is meant to show.
//!
//! Marginal and Mobile exist to show lost bursts, so a better modem can fail these
//! tests: that means the scenario needs a harder channel, not that the modem regressed.

mod common;

use fornborg_core::{scenario, Clean, Event, Mobile, PairConfig, Scenario, Session, State, B};

/// The seeds each outcome must hold for, so it is the scenario's and not one seed's.
const SEEDS: std::ops::RangeInclusive<u64> = 1..=4;

fn named(name: &str) -> Box<dyn Scenario> {
    scenario(name).unwrap_or_else(|| panic!("no scenario {name:?}"))
}

/// Runs scenario `name` at its defaults, with `seed` if given.
fn run(name: &str, seed: Option<u64>) -> (Session, Vec<Event>) {
    let defaults = named(name).defaults();
    let cfg = PairConfig { seed: seed.unwrap_or(defaults.seed), ..defaults };
    common::run(&cfg, named(name))
}

fn bursts_sent(log: &[Event]) -> usize {
    log.iter().filter(|e| matches!(e, Event::Tx { .. })).count()
}

/// Bursts sent that the other station did not report, not even with failed codewords.
/// A burst counts as reported when the other station reports its header after the
/// burst ends and before the sender's next burst ends, so a resend cannot stand in for it.
fn bursts_missed(log: &[Event]) -> usize {
    let ends = |i: usize| match &log[i] {
        Event::Tx { t, seconds, .. } => t + f64::from(*seconds),
        _ => unreachable!(),
    };
    let mut missed = 0;
    for (i, e) in log.iter().enumerate() {
        let Event::Tx { station, header, .. } = e else { continue };
        let next = log[i + 1..]
            .iter()
            .position(|n| matches!(n, Event::Tx { station: s, .. } if s == station))
            .map_or(f64::INFINITY, |k| ends(i + 1 + k));
        let end = ends(i);
        let heard = log[i..].iter().any(|r| {
            matches!(r, Event::Rx { t, station: s, header: h, .. } if s != station && h == header && *t >= end && *t < next)
        });
        missed += usize::from(!heard);
    }
    missed
}

#[test]
fn clean_loses_nothing() {
    for seed in SEEDS {
        let (session, log) = run("clean", Some(seed));
        assert_eq!(session.state(), State::Done, "seed {seed}");
        assert_eq!(bursts_missed(&log), 0, "seed {seed}: {log:#?}");
    }
}

#[test]
fn marginal_gets_through_with_lost_bursts_and_resends() {
    for seed in SEEDS {
        let (session, log) = run("marginal", Some(seed));
        assert_eq!(session.state(), State::Done, "seed {seed}: ended at {:.2} s", session.now());
        assert!(bursts_missed(&log) > 0, "seed {seed}: {log:#?}");
        let (_, clean) = run("clean", Some(seed));
        let (sent, clean_sent) = (bursts_sent(&log), bursts_sent(&clean));
        assert!(sent > clean_sent, "seed {seed}: {sent} bursts against {clean_sent}");
    }
}

#[test]
fn mobile_loses_bursts_to_the_fading_alone() {
    for seed in SEEDS {
        let (session, log) = run("mobile", Some(seed));
        assert_eq!(session.state(), State::Done, "seed {seed}: ended at {:.2} s", session.now());
        assert!(bursts_missed(&log) > 0, "seed {seed}: {log:#?}");

        let still = PairConfig { fading: None, seed, ..named("mobile").defaults() };
        let (session, log) = common::run(&still, named("mobile"));
        assert_eq!(session.state(), State::Done, "seed {seed}");
        assert_eq!(bursts_missed(&log), 0, "seed {seed}: {log:#?}");
    }
}

#[test]
fn mobile_describes_its_own_doppler() {
    let doppler = format!("{} Hz Doppler", Mobile::FADING.doppler_hz);
    assert!(named("mobile").description().contains(&doppler), "no {doppler:?} in the description");
}

#[test]
fn no_answer_fails_soon_after_a_gives_up() {
    let (session, log) = run("no-answer", None);
    assert_eq!(session.state(), State::Failed);
    assert!(!log.iter().any(|e| matches!(e, Event::Tx { station: B, .. })), "B answered: {log:#?}");
    let a_gave_up = common::a_gave_up_at(&log).expect("A never reported DISCONNECTED");
    let end = session.now();
    assert!(end - a_gave_up < 1.0, "A gave up at {a_gave_up:.2} s, run ended at {end:.2} s");
    assert!(end < Clean::CAP_S / 4.0, "run ended at {end:.2} s, not well before the {} s cap", Clean::CAP_S);
}
