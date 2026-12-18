//! JavaScript wrapper around a [`fornborg_core::Session`] that plays [`fornborg_core::Clean`].

#![forbid(unsafe_code)]

use fornborg_core::{Clean, Detector, Event, PairConfig, Session, State, CHANNELS};
use serde::Serialize;
use wasm_bindgen::prelude::*;

/// An [`Event`] as the page reads it. Mirrored by `JsEvent` in `web/src/messages.ts`.
/// `text` is the event's log line.
#[derive(Serialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
enum JsEvent {
    Host { t: f64, station: usize, text: String },
    Tx { t: f64, station: usize, burst: String, level: u8, ncw: u8, seconds: f32, text: String },
    Rx { t: f64, station: usize, burst: String, ncw: u8, ok: usize, snr_db: f32, text: String },
}

impl From<&Event> for JsEvent {
    fn from(e: &Event) -> Self {
        let text = e.to_string();
        match *e {
            Event::Host { t, station, .. } => JsEvent::Host { t, station, text },
            Event::Tx { t, station, header: h, seconds } => {
                JsEvent::Tx { t, station, burst: format!("{:?}", h.kind), level: h.level, ncw: h.ncw, seconds, text }
            }
            Event::Rx { t, station, header: h, codewords_ok, snr_db } => {
                JsEvent::Rx { t, station, burst: format!("{:?}", h.kind), ncw: h.ncw, ok: codewords_ok, snr_db, text }
            }
        }
    }
}

#[wasm_bindgen(js_name = Demo)]
pub struct JsDemo(Session);

#[wasm_bindgen(js_class = Demo)]
impl JsDemo {
    /// `mode`: "narrow" or "wide". `cnr_db`: carrier-to-noise ratio of the channel.
    /// `detector`: "sc" (Schmidl-Cox) or "mf" (matched filter), for both receivers.
    /// Builds the modem, which takes a while.
    #[wasm_bindgen(constructor)]
    pub fn new(mode: &str, seed: u32, cnr_db: f32, detector: &str) -> Result<JsDemo, JsError> {
        if !cnr_db.is_finite() {
            return Err(JsError::new("CNR must be a finite number of dB"));
        }
        let detector: Detector = detector.parse().map_err(|e: String| JsError::new(&e))?;
        let cfg = PairConfig { mode: mode.into(), seed: seed.into(), cnr_db: Some(cnr_db), detector };
        Ok(JsDemo(Session::new(&cfg, Some(Box::new(Clean::default())))?))
    }

    /// Runs up to `steps` steps of 10 ms; returns their events as a JSON array.
    pub fn step(&mut self, steps: u32) -> String {
        let mut events = Vec::new();
        for _ in 0..steps {
            if self.0.state() != State::Running {
                break;
            }
            events.extend(self.0.step().iter().map(JsEvent::from));
        }
        // invariant: JsEvent holds only strings and finite-or-null numbers, which always serialize.
        serde_json::to_string(&events).expect("events serialize")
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

    /// Turns the monitor receiver on or off. Off drops the audio not yet taken.
    pub fn set_audio(&mut self, on: bool) {
        self.0.set_audio(on);
    }

    /// The monitor audio of the steps since the last call, at 48 kHz, as a
    /// `Float32Array` of frames of `audio_channels()` samples: left is what A
    /// transmits, right what B transmits. Its first frame is at `now()` before those
    /// steps ran.
    pub fn take_audio(&mut self) -> Vec<f32> {
        self.0.take_audio()
    }

    /// Samples per frame of `take_audio`.
    pub fn audio_channels(&self) -> u32 {
        CHANNELS as u32
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::Value;

    #[test]
    fn every_burst_is_one_tx_and_one_rx_in_the_json() {
        let mut demo = JsDemo(Session::new(&PairConfig::default(), Some(Box::new(Clean::default()))).unwrap());
        let mut events: Vec<Value> = Vec::new();
        while demo.0.state() == State::Running {
            events.extend(serde_json::from_str::<Vec<Value>>(&demo.step(100)).unwrap());
        }
        let of = |kind: &str| events.iter().filter(|e| e["kind"] == kind).collect::<Vec<_>>();
        let (tx, rx) = (of("tx"), of("rx"));
        assert!(!tx.is_empty());
        // At the default 20 dB every burst decodes, so each one is received once, by the other station.
        assert_eq!(tx.len(), rx.len());
        for (t, r) in tx.iter().zip(&rx) {
            assert_eq!(t["burst"], r["burst"]);
            assert_eq!(t["ncw"], r["ncw"]);
            assert_ne!(t["station"], r["station"]);
            assert_eq!(r["ok"], r["ncw"]);
            assert!(r["t"].as_f64() >= Some(t["t"].as_f64().unwrap() + t["seconds"].as_f64().unwrap()));
        }
        assert!(events.iter().all(|e| e["text"].as_str().is_some_and(|s| !s.is_empty())));
    }
}
