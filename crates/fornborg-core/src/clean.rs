//! The clean scenario: A calls B, sends a fixed text and disconnects.

use crate::pair::{Event, Pair, A, B};
use crate::session::{Scenario, State};
use vardefm_engine::HostOut;

/// Ends [`State::Done`] when both ends disconnected and B received exactly [`Clean::TEXT`];
/// [`State::Failed`] when both ends disconnected with B short of it, A gave up
/// before B ever connected, or [`Clean::CAP_S`] passed.
#[derive(Default)]
pub struct Clean {
    disconnected: [bool; 2],
    /// B has reported CONNECTED. Until then B has nothing to disconnect from.
    b_connected: bool,
    /// What B's host received.
    received: Vec<u8>,
}

impl Clean {
    pub const TEXT: &[u8] = b"Fornborg demo. LA1AAA calling LA2BBB over a simulated FM channel. \
This text travels as OFDM bursts, LDPC coded, with the link layer acknowledging every codeword \
and resending what was lost. When B has it all, A disconnects. 73 de LA1AAA.";

    /// A run that has not finished by then has failed.
    pub const CAP_S: f64 = 120.0;
}

impl Scenario for Clean {
    fn start(&mut self, pair: &mut Pair) {
        pair.host_line(A, "MYCALL LA1AAA");
        pair.host_line(B, "MYCALL LA2BBB");
        pair.host_line(B, "LISTEN ON");
        pair.host_line(A, "CONNECT LA1AAA LA2BBB");
    }

    fn react(&mut self, pair: &mut Pair, events: &[Event]) -> State {
        for e in events {
            let Event::Host { station, out, .. } = e else { continue };
            match out {
                HostOut::Line(l) if *station == A && l.starts_with("CONNECTED ") => {
                    pair.host_data(A, Self::TEXT);
                    pair.host_line(A, "DISCONNECT");
                }
                HostOut::Line(l) if *station == B && l.starts_with("CONNECTED ") => self.b_connected = true,
                HostOut::Line(l) if l == "DISCONNECTED" => self.disconnected[*station] = true,
                HostOut::Data(d) if *station == B => self.received.extend_from_slice(d),
                _ => {}
            }
        }
        if self.disconnected == [true; 2] {
            if self.received == Self::TEXT {
                State::Done
            } else {
                State::Failed
            }
        } else if (self.disconnected[A] && !self.b_connected) || pair.now() >= Self::CAP_S {
            State::Failed
        } else {
            State::Running
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::pair::PairConfig;

    // A real run cannot be made to lose the link after B connected, so these feed
    // made-up host events.
    fn line(station: usize, l: &str) -> Event {
        Event::Host { t: 0.0, station, out: HostOut::Line(l.into()) }
    }

    fn data(d: &[u8]) -> Event {
        Event::Host { t: 0.0, station: B, out: HostOut::Data(d.to_vec()) }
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
