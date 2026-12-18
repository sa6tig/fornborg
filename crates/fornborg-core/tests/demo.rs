use fornborg_core::{Demo, Event, PairConfig, State, TEXT};

fn run(cfg: &PairConfig) -> (Demo, Vec<Event>) {
    let mut demo = Demo::new(cfg);
    let mut log = Vec::new();
    while demo.state() == State::Running {
        log.extend(demo.step());
    }
    (demo, log)
}

#[test]
fn b_gets_the_text_and_both_disconnect() {
    let (demo, log) = run(&PairConfig::default());
    assert_eq!(demo.state(), State::Done, "ended at {:.2} s; log: {log:#?}", demo.now());
    assert_eq!(demo.received(), TEXT);
}

#[test]
fn one_seed_gives_one_run() {
    let cfg = PairConfig::default();
    assert_eq!(run(&cfg).1, run(&cfg).1);
}
