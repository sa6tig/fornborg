//! The pair's monitor audio stays as it is.

use fornborg_core::{Clean, Scenario, Session, State, CHANNELS};

/// FNV-1a over the bits of every sample: a pinned run changes if any sample does.
fn fnv(audio: &[f32]) -> u64 {
    audio.iter().fold(0xcbf2_9ce4_8422_2325, |h, x| (h ^ u64::from(x.to_bits())).wrapping_mul(0x0100_0000_01b3))
}

/// Clean at its defaults makes exactly the monitor audio hashed here. Like the pinned
/// log in `scenarios.rs`, it pins what no outcome test sees: here the placing of each
/// station on the channels, the gain and the channel noise. A vardeFM change may move
/// it; then check the run still sounds right and replace the numbers with the new ones.
#[test]
fn clean_makes_the_pinned_monitor_audio_at_its_defaults() {
    let mut session = Session::new(&Clean::default().defaults(), Some(Box::new(Clean::default()))).unwrap();
    session.set_audio(true);
    let mut audio = Vec::new();
    while session.state() == State::Running {
        session.step();
        audio.extend(session.take_audio());
    }
    let (left, right): (Vec<f32>, Vec<f32>) = audio.as_chunks::<CHANNELS>().0.iter().map(|&[l, r]| (l, r)).unzip();
    assert!(left.iter().any(|&x| x != 0.0) && right.iter().any(|&x| x != 0.0), "a channel is silent");
    assert_eq!((audio.len(), format!("{:016x}", fnv(&audio))), (756_480, "7cbba70c9218f7c4".into()));
}
