//! JavaScript wrapper around [`fornborg_core::Demo`].

use fornborg_core::{Demo, PairConfig, State};
use wasm_bindgen::prelude::*;

#[wasm_bindgen(js_name = Demo)]
pub struct JsDemo(Demo);

#[wasm_bindgen(js_class = Demo)]
impl JsDemo {
    /// `mode`: "narrow" or "wide". Builds the modem, which takes a while.
    #[wasm_bindgen(constructor)]
    pub fn new(mode: &str, seed: u32) -> Result<JsDemo, JsError> {
        if !matches!(mode, "narrow" | "wide") {
            return Err(JsError::new("mode must be narrow or wide"));
        }
        let cfg = PairConfig { mode: mode.into(), seed: seed.into(), ..PairConfig::default() };
        Ok(JsDemo(Demo::new(&cfg)))
    }

    /// Runs up to `steps` steps of 10 ms; returns their log lines.
    pub fn step(&mut self, steps: u32) -> Vec<String> {
        let mut lines = Vec::new();
        for _ in 0..steps {
            if self.0.state() != State::Running {
                break;
            }
            lines.extend(self.0.step().iter().map(|e| e.to_string()));
        }
        lines
    }

    /// "running", "done" or "failed".
    pub fn state(&self) -> String {
        match self.0.state() {
            State::Running => "running",
            State::Done => "done",
            State::Failed => "failed",
        }
        .into()
    }

    /// Simulated time, seconds.
    pub fn now(&self) -> f64 {
        self.0.now()
    }
}
