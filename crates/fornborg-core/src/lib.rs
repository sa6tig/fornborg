//! vardeFM's simulated two-station pair, free of I/O, for the browser demo.

#![forbid(unsafe_code)]

mod clean;
mod pair;
mod session;

pub use clean::{Clean, CAP_S, TEXT};
pub use pair::{Event, Pair, PairConfig, UnknownMode, A, B, CHANNELS, KEYUP_S, MONITOR_GAIN, STEP};
pub use session::{Scenario, Session, State};
pub use vardefm_modem::Detector;
