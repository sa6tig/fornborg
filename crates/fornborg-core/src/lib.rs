//! vardeFM's simulated two-station pair, free of I/O, for the browser demo.

#![forbid(unsafe_code)]

mod pair;
mod script;

pub use pair::{Event, Pair, PairConfig, UnknownMode, A, B, CHANNELS, KEYUP_S, MONITOR_GAIN, STEP};
pub use script::{Demo, State, CAP_S, TEXT};
pub use vardefm_modem::Detector;
