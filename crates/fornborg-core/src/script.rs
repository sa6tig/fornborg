//! The demo: A calls B, sends a fixed text and disconnects.

use crate::pair::{Event, Pair, PairConfig, UnknownMode, A, B};
use vardefm_engine::HostOut;

pub const TEXT: &[u8] = b"Fornborg demo. LA1AAA calling LA2BBB over a simulated FM channel. \
This text travels as OFDM bursts, LDPC coded, with the link layer acknowledging every codeword \
and resending what was lost. When B has it all, A disconnects. 73 de LA1AAA.";

/// A run that has not finished by then has failed.
pub const CAP_S: f64 = 120.0;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum State {
    Running,
    /// Both ends disconnected and B received exactly `TEXT`.
    Done,
    /// Both ends disconnected with B short of `TEXT`, A gave up before B ever
    /// connected, or `CAP_S` passed.
    Failed,
}

pub struct Demo {
    pair: Pair,
    disconnected: [bool; 2],
    /// B has reported CONNECTED. Without it, A's DISCONNECTED ends the run: B was
    /// never connected and will report nothing.
    b_connected: bool,
    /// What B's host received.
    received: Vec<u8>,
    state: State,
}

impl Demo {
    pub fn new(cfg: &PairConfig) -> Result<Self, UnknownMode> {
        let mut pair = Pair::new(cfg)?;
        pair.host_line(A, "MYCALL LA1AAA");
        pair.host_line(B, "MYCALL LA2BBB");
        pair.host_line(B, "LISTEN ON");
        pair.host_line(A, "CONNECT LA1AAA LA2BBB");
        Ok(Self { pair, disconnected: [false; 2], b_connected: false, received: Vec::new(), state: State::Running })
    }

    pub fn state(&self) -> State {
        self.state
    }

    pub fn received(&self) -> &[u8] {
        &self.received
    }

    pub fn now(&self) -> f64 {
        self.pair.now()
    }

    /// Advances one step and reacts to its host events. Does nothing once finished.
    pub fn step(&mut self) -> Vec<Event> {
        if self.state != State::Running {
            return Vec::new();
        }
        let events = self.pair.step();
        for e in &events {
            let Event::Host { station, out, .. } = e else { continue };
            match out {
                HostOut::Line(l) if *station == A && l.starts_with("CONNECTED ") => {
                    self.pair.host_data(A, TEXT);
                    self.pair.host_line(A, "DISCONNECT");
                }
                HostOut::Line(l) if *station == B && l.starts_with("CONNECTED ") => self.b_connected = true,
                HostOut::Line(l) if l == "DISCONNECTED" => self.disconnected[*station] = true,
                HostOut::Data(d) if *station == B => self.received.extend_from_slice(d),
                _ => {}
            }
        }
        if self.disconnected == [true; 2] {
            self.state = if self.received == TEXT { State::Done } else { State::Failed };
        } else if (self.disconnected[A] && !self.b_connected) || self.pair.now() >= CAP_S {
            self.state = State::Failed;
        }
        events
    }
}
