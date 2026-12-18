//! vardeFM's simulated two-station pair, free of I/O, for the browser demo.

mod pair;
mod script;

pub use pair::{Event, Pair, PairConfig, A, B, STEP};
pub use script::{Demo, State, CAP_S, TEXT};
