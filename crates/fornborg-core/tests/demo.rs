use fornborg_core::{Demo, Detector, Event, PairConfig, State, UnknownMode, A, B, KEYUP_S, STEP, TEXT};

fn run(cfg: &PairConfig) -> (Demo, Vec<Event>) {
    let mut demo = Demo::new(cfg).unwrap();
    let mut log = Vec::new();
    while demo.state() == State::Running {
        log.extend(demo.step());
    }
    (demo, log)
}

#[test]
fn b_gets_the_text_and_both_disconnect() {
    for mode in ["narrow", "wide"] {
        for detector in Detector::ALL {
            let (demo, log) = run(&PairConfig { mode: mode.into(), detector, ..PairConfig::default() });
            let d = detector.name();
            assert_eq!(demo.received(), TEXT, "{mode} {d}");
            assert_eq!(demo.state(), State::Done, "{mode} {d}: ended at {:.2} s; log: {log:#?}", demo.now());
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
    let (demo, _) = run(&PairConfig { seed: u32::MAX.into(), ..PairConfig::default() });
    assert_eq!(demo.state(), State::Done);
}

#[test]
fn unknown_mode_is_an_error() {
    let cfg = PairConfig { mode: "bogus".into(), ..PairConfig::default() };
    assert_eq!(Demo::new(&cfg).err(), Some(UnknownMode("bogus".into())));
}

/// The modem's sample rate, Hz.
const FS: f64 = 48_000.0;

/// Runs with audio on until `until_s` or the end; returns each step's events and audio.
fn run_with_audio(cfg: &PairConfig, until_s: f64) -> Vec<(Vec<Event>, Vec<f32>)> {
    let mut demo = Demo::new(cfg).unwrap();
    demo.set_audio(true);
    let mut steps = Vec::new();
    while demo.state() == State::Running && demo.now() < until_s {
        let events = demo.step();
        steps.push((events, demo.take_audio()));
    }
    steps
}

#[test]
fn audio_on_gives_one_step_of_samples_per_step() {
    let steps = run_with_audio(&PairConfig::default(), 2.0);
    assert!(steps.iter().all(|(_, audio)| audio.len() == STEP));
}

#[test]
fn audio_is_silent_until_the_first_carrier_is_up() {
    let steps = run_with_audio(&PairConfig::default(), 2.0);
    let Some(Event::Tx { t, .. }) = steps.iter().flat_map(|(e, _)| e).find(|e| matches!(e, Event::Tx { .. })) else {
        panic!("no burst in the first 2 s")
    };
    let first_sound = steps.iter().flat_map(|(_, a)| a).position(|&x| x != 0.0).unwrap();
    // In whole samples: `KEYUP_S` is an f32, a little above 0.05 once widened.
    let open = ((t + f64::from(KEYUP_S)) * FS).round() as usize;
    assert!(first_sound >= open, "sound at sample {first_sound}, squelch opens at {open}");
}

#[test]
fn each_station_s_bursts_are_heard() {
    let steps = run_with_audio(&PairConfig::default(), 4.0);
    let audio: Vec<f32> = steps.iter().flat_map(|(_, a)| a.iter().copied()).collect();
    let events: Vec<&Event> = steps.iter().flat_map(|(e, _)| e).collect();
    for station in [A, B] {
        let Some(Event::Tx { t, seconds, .. }) =
            events.iter().find(|e| matches!(e, Event::Tx { station: s, .. } if *s == station))
        else {
            panic!("station {station} sent nothing in the first 4 s")
        };
        // From the squelch opening to the end of the burst.
        let start = ((t + f64::from(KEYUP_S)) * FS) as usize;
        let window = &audio[start..((t + f64::from(*seconds)) * FS) as usize];
        let rms = (window.iter().map(|x| f64::from(x * x)).sum::<f64>() / window.len() as f64).sqrt();
        // About 0.06 at the default 20 dB; a click or a dropped station would be far below.
        assert!(rms > 0.02, "station {station}: RMS {rms}");
    }
}

#[test]
fn audio_off_gives_no_samples() {
    let mut demo = Demo::new(&PairConfig::default()).unwrap();
    for _ in 0..100 {
        demo.step();
    }
    assert!(demo.take_audio().is_empty());
    demo.set_audio(true);
    demo.step();
    assert_eq!(demo.take_audio().len(), STEP);
    demo.step();
    demo.set_audio(false);
    assert!(demo.take_audio().is_empty());
}

#[test]
fn audio_at_0_db_stays_within_full_scale() {
    for mode in ["narrow", "wide"] {
        let steps = run_with_audio(&PairConfig { mode: mode.into(), cnr_db: Some(0.0), ..PairConfig::default() }, 10.0);
        let peak = steps.iter().flat_map(|(_, a)| a).fold(0f32, |p, x| p.max(x.abs()));
        assert!(peak > 0.1 && peak < 1.0, "{mode}: peak {peak}");
    }
}
