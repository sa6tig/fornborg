//! Each scenario at its own defaults reaches the outcome it is meant to show.
//!
//! The marginal and fading scenarios run close to the CNR at which the call fails,
//! and their default seeds are ones that lose bursts. A vardeFM change can move that
//! edge for any of them: then the scenario needs retuning, which is not a regression
//! of the modem.

mod common;

use fornborg_core::{scenario, Clean, Event, PairConfig, Scenario, Session, State, A, B, C, D};
use vardefm_modem::{Kind, MissStage, FLAG_POLL, LEVELS};

/// The seeds on which the marginal, fading, bystander and digipeater scenarios must still get through
/// at their CNR (digipeater at `ROUTED_CNR_DB`).
const SEEDS: std::ops::RangeInclusive<u64> = 1..=40;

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
/// burst starts and before the sender's next burst ends. The header and that bound
/// keep an earlier burst or a resend from standing in for it.
fn bursts_missed(log: &[Event]) -> usize {
    let mut missed = 0;
    for (i, e) in log.iter().enumerate() {
        let Event::Tx { t: start, station, header, .. } = e else { continue };
        let next = log[i + 1..]
            .iter()
            .find_map(|n| match n {
                Event::Tx { t, station: s, seconds, .. } if s == station => Some(t + f64::from(*seconds)),
                _ => None,
            })
            .unwrap_or(f64::INFINITY);
        let heard = log[i..].iter().any(|r| {
            matches!(r, Event::Rx { t, station: s, header: h, .. } if s != station && h == header && *t >= *start && *t < next)
        });
        missed += usize::from(!heard);
    }
    missed
}

#[test]
fn clean_loses_nothing() {
    let (session, log) = run("clean", None);
    assert_eq!(session.state(), State::Done);
    assert_eq!(bursts_missed(&log), 0, "{log:#?}");
}

/// Clean at its defaults logs exactly the run in `clean-seed-1.log`. It pins the
/// stepping, the routing of each burst and the seeds of the stations and the channel,
/// which no outcome test can see. A vardeFM change may move this log; then check the
/// new log reads as a sound run and replace the file with it.
#[test]
fn clean_logs_the_pinned_run_at_its_defaults() {
    let (_, log) = run("clean", None);
    let lines: Vec<String> = log.iter().map(Event::to_string).collect();
    let pinned: Vec<&str> = include_str!("clean-seed-1.log").lines().collect();
    assert_eq!(lines, pinned, "log:\n{}", lines.join("\n"));
}

#[test]
fn marginal_loses_bursts_and_resends_at_its_defaults() {
    let (session, log) = run("marginal", None);
    assert_eq!(session.state(), State::Done, "ended at {:.2} s", session.now());
    assert!(bursts_missed(&log) > 0, "{log:#?}");
    let (_, clean) = run("clean", Some(named("marginal").defaults().seed));
    let (sent, clean_sent) = (bursts_sent(&log), bursts_sent(&clean));
    assert!(sent > clean_sent, "{sent} bursts against {clean_sent}");
}

/// Scenario `name` loses bursts at its defaults, and none on the same channel without fading.
fn loses_bursts_to_the_fading_alone(name: &str) {
    let (session, log) = run(name, None);
    assert_eq!(session.state(), State::Done, "ended at {:.2} s", session.now());
    assert!(bursts_missed(&log) > 0, "{log:#?}");

    let still = PairConfig { fading: None, ..named(name).defaults() };
    let (session, log) = common::run(&still, named(name));
    assert_eq!(session.state(), State::Done);
    assert_eq!(bursts_missed(&log), 0, "{log:#?}");
}

#[test]
fn walking_loses_bursts_to_the_fading_alone() {
    loses_bursts_to_the_fading_alone("walking");
}

#[test]
fn town_car_loses_bursts_to_the_fading_alone() {
    loses_bursts_to_the_fading_alone("town-car");
}

#[test]
fn fast_car_loses_bursts_to_the_fading_alone() {
    loses_bursts_to_the_fading_alone("fast-car");
}

/// The seeds in [`SEEDS`] on which scenario `name` did not get through.
fn failed_seeds(name: &str) -> Vec<u64> {
    SEEDS.filter(|&seed| run(name, Some(seed)).0.state() != State::Done).collect()
}

#[test]
fn marginal_gets_through_on_every_seed() {
    assert_eq!(failed_seeds("marginal"), Vec::<u64>::new());
}

#[test]
fn walking_gets_through_on_every_seed() {
    assert_eq!(failed_seeds("walking"), Vec::<u64>::new());
}

#[test]
fn town_car_gets_through_on_every_seed() {
    assert_eq!(failed_seeds("town-car"), Vec::<u64>::new());
}

#[test]
fn fast_car_gets_through_on_every_seed() {
    assert_eq!(failed_seeds("fast-car"), Vec::<u64>::new());
}

#[test]
fn bystander_gets_through_on_every_seed() {
    assert_eq!(failed_seeds("bystander"), Vec::<u64>::new());
}

#[test]
fn fading_scenarios_describe_their_own_doppler() {
    let mut checked = 0;
    for s in fornborg_core::scenarios() {
        let Some(fading) = s.defaults().fading else { continue };
        let doppler = format!("{} Hz Doppler", fading.doppler_hz);
        assert!(s.description().contains(&doppler), "no {doppler:?} in the description of {}", s.name());
        checked += 1;
    }
    assert_eq!(checked, 3, "fading scenarios checked");
}

#[test]
fn bulk_takes_three_data_bursts_at_the_top_level_at_its_defaults() {
    let (session, log) = run("bulk", None);
    assert_eq!(session.state(), State::Done, "ended at {:.2} s", session.now());
    let levels: Vec<u8> = log
        .iter()
        .filter_map(|e| match e {
            Event::Tx { station: A, header, .. } if header.kind == Kind::Data && header.ncw > 0 => Some(header.level),
            _ => None,
        })
        .collect();
    assert_eq!(levels, vec![LEVELS.len() as u8 - 1; 3]);
}

/// The link of the chat scenario outlives a pause of more than two keepalive intervals: A
/// polls B in it, B answers, and A never has to call again.
#[test]
fn chat_holds_one_link_open_through_its_long_pause_with_keepalives() {
    for mode in ["narrow", "wide"] {
        let cfg = PairConfig { mode: mode.into(), ..named("chat").defaults() };
        let (session, log) = common::run(&cfg, named("chat"));
        assert_eq!(session.state(), State::Done, "{mode}: ended at {:.2} s: {log:#?}", session.now());
        let sent = |from: usize, kind: Kind| {
            log.iter().filter(
                move |e| matches!(e, Event::Tx { station, header, .. } if *station == from && header.kind == kind),
            )
        };
        assert_eq!(sent(A, Kind::ConnectReq).count(), 1, "{mode}: {log:#?}");
        let polls: Vec<f64> = sent(A, Kind::Data)
            .filter_map(|e| match e {
                Event::Tx { t, header, .. } if header.ncw == 0 && header.flags & FLAG_POLL != 0 => Some(*t),
                _ => None,
            })
            .collect();
        assert_eq!(polls.len(), 2, "{mode}: {log:#?}");
        for poll in polls {
            let answered =
                sent(B, Kind::Data).any(|e| matches!(e, Event::Tx { t, .. } if (poll..poll + 3.0).contains(t)));
            assert!(answered, "{mode}: no answer to the keepalive at {poll:.2} s: {log:#?}");
        }
    }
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

#[test]
fn digipeater_carries_the_call_and_a_and_b_never_decode_each_other() {
    for mode in ["narrow", "wide"] {
        let cfg = PairConfig { mode: mode.into(), ..named("digipeater").defaults() };
        let (session, log) = common::run(&cfg, named("digipeater"));
        carried_by_d_alone(&session, &log);
    }
}

/// The lowest CNR at which the digipeater scenario got through on every seed in [`SEEDS`],
/// found as the marginal scenario's was. Its default channel loses nothing, so the routed
/// session's retries and resends through D are tested here.
const ROUTED_CNR_DB: f32 = 5.0;

/// The digipeater scenario at `ROUTED_CNR_DB` with `seed`.
fn run_routed(seed: u64) -> (Session, Vec<Event>) {
    let cfg = PairConfig { cnr_db: Some(ROUTED_CNR_DB), seed, ..named("digipeater").defaults() };
    common::run(&cfg, named("digipeater"))
}

#[test]
fn digipeater_gets_through_on_every_seed_near_the_noise_floor() {
    let failed: Vec<u64> = SEEDS.filter(|&seed| run_routed(seed).0.state() != State::Done).collect();
    assert_eq!(failed, Vec::<u64>::new());
}

#[test]
fn digipeater_loses_bursts_and_resends_through_d_near_the_noise_floor() {
    let (session, log) = run_routed(1);
    carried_by_d_alone(&session, &log);
    assert!(bursts_missed(&log) > 0, "{log:#?}");
    let (_, clean) = run("digipeater", None);
    let (sent, clean_sent) = (bursts_sent(&log), bursts_sent(&clean));
    assert!(sent > clean_sent, "{sent} bursts against {clean_sent}");
}

/// The digipeater scenario at its defaults logs exactly the run in `digipeater-seed-1.log`, as Clean
/// does in `clean-seed-1.log`. It pins what Clean's log cannot: D's station seed, its
/// repeats, the routing of each burst through it, and the channel seed of each link a
/// repeat goes out on, which gives A and B different SNRs on the same repeat.
#[test]
fn digipeater_logs_the_pinned_run_at_its_defaults() {
    let (_, log) = run("digipeater", None);
    let lines: Vec<String> = log.iter().map(Event::to_string).collect();
    let pinned: Vec<&str> = include_str!("digipeater-seed-1.log").lines().collect();
    assert_eq!(lines, pinned, "log:\n{}", lines.join("\n"));
}

/// The run reached Done, D repeated and sent nothing of its own, and A and B decoded
/// only D's bursts.
fn carried_by_d_alone(session: &Session, log: &[Event]) {
    assert_eq!(session.state(), State::Done, "ended at {:.2} s: {log:#?}", session.now());
    assert!(log.iter().any(|e| matches!(e, Event::Tx { station: D, repeat: true, .. })), "{log:#?}");
    // D keys up for no burst of its own.
    assert!(log.iter().all(|e| !matches!(e, Event::Tx { station: D, repeat: false, .. })), "{log:#?}");
    // Every burst A or B decodes is one D keyed up. An rx is stamped at the start of
    // the step that found it, up to a step and half a cyclic prefix before the burst
    // ends: 0.1 s covers that in both modes.
    for e in log {
        let Event::Rx { t, station: A | B, header, .. } = e else { continue };
        let from_d = log.iter().any(|s| {
            matches!(s, Event::Tx { t: start, station: D, header: h, seconds, .. }
                if h == header && start <= t && *t <= start + f64::from(*seconds) + 0.1)
        });
        assert!(from_d, "{e} is no burst of D's: {log:#?}");
    }
}

/// Every burst of `log` has the addressee that its route gives it: the other end on a
/// direct call; on a routed one D for the ends' bursts, and for D's repeats the end
/// the burst travels towards. The one exception is a DiscAck that answers a resent
/// Disc after the session ended: its sender has no peer left, so it has no addressee.
fn addressed_along_the_route(log: &[Event], routed: bool) {
    for e in log {
        let Event::Tx { station, header, addressee, .. } = e else { continue };
        if header.kind == Kind::DiscAck && addressee.is_none() {
            continue;
        }
        let want = match *station {
            A | B if routed => D,
            A => B,
            B => A,
            _ if header.up() => A,
            _ => B,
        };
        assert_eq!(*addressee, Some(want), "{e}: {log:#?}");
    }
}

#[test]
fn every_burst_of_a_direct_call_is_for_the_other_end() {
    let (_, log) = run("marginal", None);
    assert!(bursts_missed(&log) > 0, "{log:#?}");
    addressed_along_the_route(&log, false);
}

#[test]
fn every_burst_of_a_routed_call_is_for_its_next_hop_with_resends() {
    let (_, log) = run_routed(1);
    addressed_along_the_route(&log, true);
}

/// Bursts for B that B did not decode in full but C did. A burst counts as decoded at a
/// station when it reports the burst's header with every codeword good between the
/// burst's start and 0.1 s past its end, the bound `carried_by_d_alone` explains.
fn lost_at_b_decoded_at_c(log: &[Event]) -> usize {
    let decoded_at = |s: usize, start: f64, end: f64, header| {
        log.iter().any(|r| {
            matches!(r, Event::Rx { t, station, header: h, codewords_ok, .. }
                if *station == s && h == header && start <= *t && *t <= end + 0.1 && *codewords_ok == usize::from(h.ncw))
        })
    };
    log.iter()
        .filter(|e| {
            let Event::Tx { t, header, seconds, addressee: Some(B), .. } = e else { return false };
            let end = t + f64::from(*seconds);
            !decoded_at(B, *t, end, header) && decoded_at(C, *t, end, header)
        })
        .count()
}

#[test]
fn bystander_loses_bursts_for_b_that_c_decoded_and_c_never_transmits() {
    let (session, log) = run("bystander", None);
    assert_eq!(session.state(), State::Done, "ended at {:.2} s", session.now());
    assert!(!log.iter().any(|e| matches!(e, Event::Tx { station: C, .. })), "C transmitted: {log:#?}");
    assert!(lost_at_b_decoded_at_c(&log) > 0, "{log:#?}");
}

/// Town-car's fading costs some headers. A miss is reported after it starts, and is
/// placed inside a burst from a station that its receiver hears. Noise can cause a miss
/// outside any burst too, so two may be outside. The bound is a count, not a share: a
/// start stamped as late as the report still lands inside a burst for most misses. All
/// of [`SEEDS`] count, because few seeds miss a header and a vardeFM change moves which do.
#[test]
fn town_car_reports_header_misses_inside_bursts_it_hears() {
    let hears = named("town-car").defaults().topology.hears;
    let (mut inside, mut outside) = (0, Vec::new());
    for seed in SEEDS {
        let (_, log) = run("town-car", Some(seed));
        for e in &log {
            let Event::Miss { t, station: to, start_s: start, miss, .. } = e else { continue };
            if miss.stage != MissStage::Header {
                continue;
            }
            assert!(start <= t, "seed {seed}: miss at {t:.2} s starts later, at {start:.2} s");
            let in_burst = log.iter().any(|e| {
                matches!(e, Event::Tx { t, station, seconds, .. }
                    if hears[*to][*station] && t <= start && *start < t + f64::from(*seconds))
            });
            if in_burst {
                inside += 1;
            } else {
                outside.push(format!("seed {seed}: station {to} from {start:.2} s"));
            }
        }
    }
    assert!(inside >= 5, "only {inside} misses inside a burst, outside: {outside:#?}");
    assert!(outside.len() <= 2, "{inside} misses inside a burst, outside: {outside:#?}");
}
