//! The pair's monitor audio stays as it is.

use fornborg_core::{Clean, Scenario, Session, State, CHANNELS};

/// Clean at its defaults makes monitor audio with exactly these frame counts and,
/// within a part in 10^4, these levels. Like the pinned log in `scenarios.rs`, it pins
/// what no outcome test sees: the placing of each station on the channels, the gain
/// and the channel noise. Not a hash of the samples: their last bits differ between
/// platforms. A vardeFM change may move these numbers; then check the run still sounds
/// right and replace them with the new ones.
#[test]
fn clean_makes_the_pinned_monitor_audio_at_its_defaults() {
    let mut session = Session::new(&Clean::default().defaults(), Some(Box::new(Clean::default()))).unwrap();
    session.set_audio(true);
    let mut audio = Vec::new();
    while session.state() == State::Running {
        session.step();
        audio.extend(session.take_audio());
    }
    let frames = audio.as_chunks::<CHANNELS>().0;
    let sounding = |ch: usize| frames.iter().filter(|f| f[ch] != 0.0).count();
    let rms = |ch: usize| (frames.iter().map(|f| f64::from(f[ch]).powi(2)).sum::<f64>() / frames.len() as f64).sqrt();
    assert_eq!((frames.len(), [sounding(0), sounding(1)]), (378_240, [146_592, 130_848]));
    for (ch, pinned) in [(0, 0.039_032_48), (1, 0.035_050_27)] {
        assert!((rms(ch) / pinned - 1.0).abs() < 1e-4, "channel {ch}: rms {} against {pinned}", rms(ch));
    }
}
