//! The clean scenario: A calls B, sends a fixed text and disconnects. The
//! scenarios in `scenarios.rs` run the same call under other conditions, or with another text.

use crate::pair::{Event, Pair, PairConfig, A, B, C, CALL_A, CALL_B};
use crate::session::{Scenario, State};
use vardefm_engine::HostOut;

/// Sends the text and has the cap it was made with ([`Clean::TEXT`] and [`Clean::CAP_S`]
/// by default). Ends [`State::Done`] when both ends disconnected and B received exactly
/// the text; [`State::Failed`] when both ends disconnected with B short of it, A gave up
/// before B ever connected, or the cap passed.
pub struct Clean {
    text: Vec<u8>,
    /// Simulated seconds.
    cap_s: f64,
    /// B turns its listener on, so it answers A's connect.
    b_listens: bool,
    /// The digipeater A connects through; None for a direct connect.
    via: Option<&'static str>,
    /// A silent third station C takes its call sign from the topology.
    bystander: bool,
    disconnected: [bool; 2],
    /// B has reported CONNECTED. Until then B has nothing to disconnect from.
    b_connected: bool,
    /// What B's host received.
    received: Vec<u8>,
}

impl Default for Clean {
    fn default() -> Self {
        Self::with_text(Self::TEXT.to_vec(), Self::CAP_S)
    }
}

impl Clean {
    /// The call with `text` to send and `cap_s` simulated seconds to finish in.
    pub(crate) fn with_text(text: Vec<u8>, cap_s: f64) -> Self {
        Self {
            text,
            cap_s,
            b_listens: true,
            via: None,
            bystander: false,
            disconnected: [false; 2],
            b_connected: false,
            received: Vec::new(),
        }
    }

    pub const TEXT: &[u8] = b"Fornborg demo. LA1AAA calling LA2BBB over a simulated FM channel. \
This text travels as OFDM bursts, LDPC coded, with the link layer acknowledging every codeword \
and resending what was lost. When B has it all, A disconnects. 73 de LA1AAA.";

    /// A run of [`Clean::TEXT`] that has not finished by then, simulated seconds, has failed.
    pub const CAP_S: f64 = 120.0;

    /// The same call, with B never turning its listener on.
    pub(crate) fn b_not_listening() -> Self {
        Self { b_listens: false, ..Self::default() }
    }

    /// The same call, connected through the digipeater whose call is `digi`.
    pub(crate) fn via(digi: &'static str) -> Self {
        Self { via: Some(digi), ..Self::default() }
    }

    /// The same call, overheard by station C under its call sign in the topology. C never
    /// listens for a connect and so never transmits.
    pub(crate) fn overheard() -> Self {
        Self { bystander: true, ..Self::default() }
    }

    pub(crate) fn call(&mut self, pair: &mut Pair) {
        pair.host_line(A, &format!("MYCALL {CALL_A}"));
        pair.host_line(B, &format!("MYCALL {CALL_B}"));
        if self.bystander {
            if let Some(call) = pair.topology().calls.get(C).cloned() {
                pair.host_line(C, &format!("MYCALL {call}"));
            }
        }
        if self.b_listens {
            pair.host_line(B, "LISTEN ON");
        }
        match self.via {
            Some(digi) => pair.host_line(A, &format!("CONNECT {CALL_A} {CALL_B} VIA {digi}")),
            None => pair.host_line(A, &format!("CONNECT {CALL_A} {CALL_B}")),
        }
    }

    pub(crate) fn follow(&mut self, pair: &mut Pair, events: &[Event]) -> State {
        for e in events {
            let Event::Host { station, out, .. } = e else { continue };
            match out {
                HostOut::Line(l) if *station == A && l.starts_with("CONNECTED ") => {
                    pair.host_data(A, &self.text);
                    pair.host_line(A, "DISCONNECT");
                }
                HostOut::Line(l) if *station == B && l.starts_with("CONNECTED ") => self.b_connected = true,
                HostOut::Line(l) if l == "DISCONNECTED" && matches!(*station, A | B) => {
                    self.disconnected[*station] = true
                }
                HostOut::Data(d) if *station == B => self.received.extend_from_slice(d),
                _ => {}
            }
        }
        if self.disconnected == [true; 2] {
            if self.received == self.text {
                State::Done
            } else {
                State::Failed
            }
        } else if (self.disconnected[A] && !self.b_connected) || pair.now() >= self.cap_s {
            State::Failed
        } else {
            State::Running
        }
    }
}

impl Scenario for Clean {
    fn name(&self) -> &'static str {
        "clean"
    }

    fn description(&self) -> &'static str {
        "A calls B over a good channel, sends a text and disconnects."
    }

    fn defaults(&self) -> PairConfig {
        PairConfig::default()
    }

    fn start(&mut self, pair: &mut Pair) {
        self.call(pair);
    }

    fn react(&mut self, pair: &mut Pair, events: &[Event]) -> State {
        self.follow(pair, events)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // A real run cannot be made to lose the link after B connected, so these feed
    // made-up host events.
    fn line(station: usize, l: &str) -> Event {
        Event::Host { t: 0.0, station, name: ["A", "B"][station].into(), out: HostOut::Line(l.into()) }
    }

    fn data(d: &[u8]) -> Event {
        Event::Host { t: 0.0, station: B, name: "B".into(), out: HostOut::Data(d.to_vec()) }
    }

    fn pair() -> Pair {
        Pair::new(&PairConfig::default()).unwrap()
    }

    const B_CONNECTED: &str = "CONNECTED LA1AAA LA2BBB NARROW";

    #[test]
    fn a_giving_up_after_b_connected_keeps_the_run_going_until_b_disconnects() {
        let (mut p, mut c) = (pair(), Clean::default());
        assert_eq!(c.react(&mut p, &[line(B, B_CONNECTED)]), State::Running);
        assert_eq!(c.react(&mut p, &[line(A, "DISCONNECTED")]), State::Running);
        assert_eq!(c.react(&mut p, &[line(B, "DISCONNECTED")]), State::Failed);
    }

    #[test]
    fn a_giving_up_before_b_connected_fails_the_run() {
        let (mut p, mut c) = (pair(), Clean::default());
        assert_eq!(c.react(&mut p, &[line(A, "DISCONNECTED")]), State::Failed);
    }

    #[test]
    fn b_connecting_in_the_step_a_gives_up_keeps_the_run_going() {
        let (mut p, mut c) = (pair(), Clean::default());
        assert_eq!(c.react(&mut p, &[line(B, B_CONNECTED), line(A, "DISCONNECTED")]), State::Running);
    }

    #[test]
    fn both_disconnected_is_done_only_with_the_whole_text() {
        let mut p = pair();
        let mut c = Clean::default();
        c.react(&mut p, &[line(B, B_CONNECTED), data(Clean::TEXT)]);
        assert_eq!(c.react(&mut p, &[line(B, "DISCONNECTED"), line(A, "DISCONNECTED")]), State::Done);

        let mut c = Clean::default();
        c.react(&mut p, &[line(B, B_CONNECTED), data(&Clean::TEXT[..10])]);
        assert_eq!(c.react(&mut p, &[line(B, "DISCONNECTED"), line(A, "DISCONNECTED")]), State::Failed);
    }
}
