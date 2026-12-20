mod common;

use fornborg_core::{
    Clean, ConfigError, Detector, Event, Fading, PairConfig, Session, State, A, B, CALL_A, CALL_B, CHANNELS, KEYUP_S,
    STEP,
};
use vardefm_engine::HostOut;

fn clean(cfg: &PairConfig) -> Session {
    Session::new(cfg, Some(Box::new(Clean::default()))).unwrap()
}

/// What B's host received in `log`.
fn received(log: &[Event]) -> Vec<u8> {
    log.iter()
        .filter_map(|e| match e {
            Event::Host { station: B, out: HostOut::Data(d), .. } => Some(d.as_slice()),
            _ => None,
        })
        .flatten()
        .copied()
        .collect()
}

fn run(cfg: &PairConfig) -> (Session, Vec<Event>) {
    common::run(cfg, Box::new(Clean::default()))
}

#[test]
fn b_gets_the_text_and_both_disconnect() {
    for mode in ["narrow", "wide"] {
        for detector in Detector::ALL {
            let (session, log) = run(&PairConfig { mode: mode.into(), detector, ..PairConfig::default() });
            let d = detector.name();
            assert_eq!(received(&log), Clean::TEXT, "{mode} {d}");
            assert_eq!(session.state(), State::Done, "{mode} {d}: ended at {:.2} s; log: {log:#?}", session.now());
        }
    }
}

#[test]
fn a_failed_connect_ends_the_run_when_a_gives_up() {
    for detector in Detector::ALL {
        // Both detectors fail this far below the noise.
        let (session, log) = run(&PairConfig { cnr_db: Some(-10.0), detector, ..PairConfig::default() });
        let d = detector.name();
        let b_connected = log
            .iter()
            .any(|e| matches!(e, Event::Host { station: B, out: HostOut::Line(l), .. } if l.starts_with("CONNECTED ")));
        assert!(!b_connected, "{d}: B connected, so this run does not test a failed connect");
        assert_eq!(session.state(), State::Failed, "{d}");
        let a_gave_up = common::a_gave_up_at(&log).expect("A never reported DISCONNECTED");
        let end = session.now();
        assert!(end - a_gave_up < 1.0, "{d}: A gave up at {a_gave_up:.2} s, run ended at {end:.2} s");
        assert!(end < Clean::CAP_S / 4.0, "{d}: run ended at {end:.2} s, not well before the {} s cap", Clean::CAP_S);
    }
}

#[test]
fn a_session_without_a_scenario_runs_on_and_keeps_off_the_air() {
    let mut session = Session::new(&PairConfig::default(), None).unwrap();
    let mut log = Vec::new();
    while session.now() < Clean::CAP_S + 1.0 {
        log.extend(session.step());
    }
    assert_eq!(session.state(), State::Running);
    // The hosts still get vardeFM's periodic IAMALIVE lines.
    assert!(!log.is_empty());
    assert!(log.iter().all(|e| matches!(e, Event::Host { .. })), "{log:#?}");
}

#[test]
fn a_session_without_a_scenario_runs_on_host_input() {
    let mut session = Session::new(&PairConfig::default(), None).unwrap();
    session.host_line(A, &format!("MYCALL {CALL_A}"));
    session.host_line(A, &format!("CONNECT {CALL_A} {CALL_B}"));
    let mut log = Vec::new();
    while session.now() < 2.0 {
        log.extend(session.step());
    }
    assert!(log.iter().any(|e| matches!(e, Event::Tx { station: A, .. })), "A never keyed up: {log:#?}");
}

/// The page's timeline finds the busy detector's state by matching the end of these
/// log lines (`busySpans` in `web/src/components/timeline-draw.ts`).
#[test]
fn each_station_logs_busy_on_and_off_as_the_timeline_expects() {
    let (_, log) = run(&PairConfig::default());
    for station in [A, B] {
        let lines: Vec<String> = log
            .iter()
            .filter(|e| matches!(e, Event::Host { station: s, out: HostOut::Line(_), .. } if *s == station))
            .map(Event::to_string)
            .collect();
        for state in ["ON", "OFF"] {
            let tail = format!(" host  BUSY {state}");
            assert!(lines.iter().any(|l| l.ends_with(&tail)), "station {station} never logged {tail:?}: {lines:#?}");
        }
    }
}

#[test]
fn one_seed_gives_one_run() {
    let cfg = PairConfig::default();
    assert_eq!(run(&cfg).1, run(&cfg).1);
}

#[test]
fn the_largest_seed_runs() {
    let (session, _) = run(&PairConfig { seed: u32::MAX.into(), ..PairConfig::default() });
    assert_eq!(session.state(), State::Done);
}

#[test]
fn unknown_mode_is_an_error() {
    let cfg = PairConfig { mode: "bogus".into(), ..PairConfig::default() };
    assert_eq!(Session::new(&cfg, None).err(), Some(ConfigError::UnknownMode("bogus".into())));
}

#[test]
fn a_doppler_at_half_the_sample_rate_is_an_error_not_a_panic() {
    let fading = Some(Fading { doppler_hz: (FS / 2.0) as f32, k_factor: 0.0 });
    let cfg = PairConfig { fading, ..PairConfig::default() };
    assert!(matches!(Session::new(&cfg, None).err(), Some(ConfigError::Channel(_))));
}

/// The modem's sample rate, Hz.
const FS: f64 = 48_000.0;

/// Runs with audio on until `until_s` or the end; returns each step's events and audio.
fn run_with_audio(cfg: &PairConfig, until_s: f64) -> Vec<(Vec<Event>, Vec<f32>)> {
    let mut session = clean(cfg);
    session.set_audio(true);
    let mut steps = Vec::new();
    while session.state() == State::Running && session.now() < until_s {
        let events = session.step();
        steps.push((events, session.take_audio()));
    }
    steps
}

#[test]
fn audio_on_gives_one_step_of_frames_per_step() {
    let steps = run_with_audio(&PairConfig::default(), 2.0);
    assert!(steps.iter().all(|(_, audio)| audio.len() == STEP * CHANNELS));
}

#[test]
fn audio_is_silent_until_the_first_carrier_is_up() {
    let steps = run_with_audio(&PairConfig::default(), 2.0);
    let Some(Event::Tx { t, .. }) = steps.iter().flat_map(|(e, _)| e).find(|e| matches!(e, Event::Tx { .. })) else {
        panic!("no burst in the first 2 s")
    };
    let first_sound = steps.iter().flat_map(|(_, a)| a).position(|&x| x != 0.0).unwrap() / CHANNELS;
    // In whole samples: `KEYUP_S` is an f32, a little above 0.05 once widened.
    let open = ((t + f64::from(KEYUP_S)) * FS).round() as usize;
    assert!(first_sound >= open, "sound at sample {first_sound}, squelch opens at {open}");
}

/// RMS of channel `ch` over frames `start..end`.
fn rms(audio: &[f32], ch: usize, start: usize, end: usize) -> f64 {
    let sum: f64 =
        audio[start * CHANNELS..end * CHANNELS].iter().skip(ch).step_by(CHANNELS).map(|x| f64::from(x * x)).sum();
    (sum / (end - start) as f64).sqrt()
}

#[test]
fn each_station_s_first_burst_is_heard_on_its_own_channel_only() {
    let steps = run_with_audio(&PairConfig::default(), 4.0);
    let audio: Vec<f32> = steps.iter().flat_map(|(_, a)| a.iter().copied()).collect();
    let events: Vec<&Event> = steps.iter().flat_map(|(e, _)| e).collect();
    // A's channel is left, B's right.
    for station in [A, B] {
        let Some(Event::Tx { t, seconds, .. }) =
            events.iter().find(|e| matches!(e, Event::Tx { station: s, .. } if *s == station))
        else {
            panic!("station {station} sent nothing in the first 4 s")
        };
        // From the squelch opening to the end of the burst.
        let (start, end) = (((t + f64::from(KEYUP_S)) * FS) as usize, ((t + f64::from(*seconds)) * FS) as usize);
        let own = rms(&audio, station, start, end);
        let other = rms(&audio, 1 - station, start, end);
        // About 0.06 at the default 20 dB; a click or a dropped station would be far below.
        assert!(own > 0.02, "station {station}: RMS {own} on its own channel");
        assert!(other < 0.002, "station {station}: RMS {other} on the other channel");
    }
}

#[test]
fn audio_off_gives_no_samples() {
    let mut session = clean(&PairConfig::default());
    for _ in 0..100 {
        session.step();
    }
    assert!(session.take_audio().is_empty());
    session.set_audio(true);
    session.step();
    assert_eq!(session.take_audio().len(), STEP * CHANNELS);
    session.step();
    session.set_audio(false);
    assert!(session.take_audio().is_empty());
}

#[test]
fn each_channel_at_0_db_stays_within_full_scale() {
    for mode in ["narrow", "wide"] {
        let steps = run_with_audio(&PairConfig { mode: mode.into(), cnr_db: Some(0.0), ..PairConfig::default() }, 10.0);
        let peak = steps.iter().flat_map(|(_, a)| a).fold(0f32, |p, x| p.max(x.abs()));
        assert!(peak > 0.1 && peak < 1.0, "{mode}: peak {peak}");
    }
}
