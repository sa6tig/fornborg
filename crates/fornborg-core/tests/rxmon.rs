//! The monitor on a simulated channel: guards the stopgap copy of vardeFM's call-sign parser
//! (`calls.rs`) against the payload vardeFM's own stations send.

use fornborg_core::{
    Calls, Clean, Kind, RxMon, RxMonEvent, Scenario, Session, State, Variant, CALL_A, CALL_B, CHANNELS, D,
};

/// The first burst the monitor decodes from the left channel of the session's monitor
/// audio, which carries what A transmits, within the first `until_s` seconds.
fn first_heard_from_a(scenario: Box<dyn Scenario>, until_s: f64) -> Option<(Kind, Option<Calls>)> {
    let cfg = scenario.defaults();
    let mut session = Session::new(&cfg, Some(scenario)).unwrap();
    session.set_audio(true);
    let mut mon = RxMon::new(&cfg.mode, cfg.detector, 48_000).unwrap();
    while session.state() == State::Running && session.now() < until_s {
        session.step();
        let left: Vec<f32> = session.take_audio().as_chunks::<CHANNELS>().0.iter().map(|f| f[0]).collect();
        for e in mon.push(&left).events {
            if let RxMonEvent::Burst(b) = e {
                return Some((b.header.kind, b.calls));
            }
        }
    }
    None
}

#[test]
fn a_direct_connect_request_on_the_channel_gives_the_configured_call_signs() {
    let heard = first_heard_from_a(Box::new(Clean::default()), 3.0);
    let calls = Calls { src: CALL_A.into(), dst: CALL_B.into(), digis: vec![] };
    assert_eq!(heard, Some((Kind::ConnectReq, Some(calls))));
}

#[test]
fn a_routed_connect_request_on_the_channel_gives_the_digipeater_too() {
    let scenario = Variant::digipeater();
    let digi = scenario.defaults().topology.digi[D].clone().unwrap();
    let heard = first_heard_from_a(Box::new(scenario), 3.0);
    let calls = Calls { src: CALL_A.into(), dst: CALL_B.into(), digis: vec![digi] };
    assert_eq!(heard, Some((Kind::ConnectReq, Some(calls))));
}
