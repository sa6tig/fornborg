use fornborg_core::{Demo, Detector, Event, PairConfig, State, UnknownMode, A, CAP_S, TEXT};
use vardefm_engine::HostOut;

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
fn a_failed_connect_ends_the_run_when_a_gives_up() {
    let cfg =
        PairConfig { mode: "wide".into(), cnr_db: Some(4.0), detector: Detector::SchmidlCox, ..PairConfig::default() };
    let (demo, log) = run(&cfg);
    assert!(demo.received().is_empty(), "connect was expected to fail");
    assert_eq!(demo.state(), State::Failed);
    let a_gave_up = log
        .iter()
        .find_map(|e| match e {
            Event::Host { t, station: A, out: HostOut::Line(l) } if l == "DISCONNECTED" => Some(*t),
            _ => None,
        })
        .unwrap();
    assert!(demo.now() - a_gave_up < 1.0, "A gave up at {a_gave_up:.2} s, run ended at {:.2} s", demo.now());
    assert!(demo.now() < CAP_S / 2.0);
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
