//! The chat scenario: A calls B and the link stays open while both type a line now and then.

use crate::pair::{Event, Pair, PairConfig, A, B, CALL_A, CALL_B};
use crate::session::{Scenario, State};
use vardefm_engine::HostOut;

/// One typed line.
struct Line {
    from: usize,
    /// Simulated seconds from the previous line's delivery (for the first, from the
    /// connection) until the host hands this one to its modem.
    pause_s: f64,
    text: &'static str,
}

const fn line(from: usize, pause_s: f64, text: &'static str) -> Line {
    Line { from, pause_s, text }
}

/// The conversation. One pause is more than twice vardeFM's keepalive interval of 30 s, so
/// the stations have to check on each other with nothing to send.
const LINES: [Line; 8] = [
    line(A, 4.0, "Good evening! How do you copy?\n"),
    line(B, 9.0, "Hi! Solid copy here. Just put the kettle on.\n"),
    line(A, 12.0, "Nice. Any plans for the weekend?\n"),
    line(B, 7.0, "Taking the portable rig up the hill if the rain stops.\n"),
    line(B, 5.0, "Want to join?\n"),
    line(A, 75.0, "Sorry, the phone rang. Yes, count me in!\n"),
    line(B, 10.0, "Great, Saturday at ten then. 73 de LA2BBB\n"),
    line(A, 8.0, "See you there. 73 de LA1AAA\n"),
];

/// Plays the conversation, each line once the one before it has arrived; then A
/// disconnects. Ends [`State::Done`] when both ends disconnected and each received exactly
/// the other's lines; [`State::Failed`] when both ends disconnected short of that, A gave
/// up before B ever connected, or the cap passed.
#[derive(Default)]
pub struct Chat {
    connected: [bool; 2],
    disconnected: [bool; 2],
    /// Lines handed to a modem so far.
    typed: usize,
    /// When the pause before the next line began, simulated seconds; None while the link
    /// is not up or a line is on its way.
    quiet_since: Option<f64>,
    /// By station, what its host received.
    received: [Vec<u8>; 2],
}

impl Chat {
    /// A run that has not finished by then, simulated seconds, has failed.
    pub const CAP_S: f64 = 600.0;

    /// Every line typed so far has arrived in full, and nothing else.
    fn all_arrived(&self) -> bool {
        [A, B].into_iter().all(|to| {
            let sent = LINES[..self.typed].iter().filter(|l| l.from != to).flat_map(|l| l.text.bytes());
            self.received[to].iter().copied().eq(sent)
        })
    }
}

impl Scenario for Chat {
    fn name(&self) -> &'static str {
        "chat"
    }

    fn description(&self) -> &'static str {
        "A calls B and the two chat: the link stays open while each types a short line now and then, and A \
disconnects after the goodbyes. Between lines the channel is silent. In the one long pause the stations \
exchange short keepalive bursts, about every 30 s, to check that the other is still there."
    }

    fn defaults(&self) -> PairConfig {
        PairConfig::default()
    }

    fn start(&mut self, pair: &mut Pair) {
        pair.host_line(A, &format!("MYCALL {CALL_A}"));
        pair.host_line(B, &format!("MYCALL {CALL_B}"));
        pair.host_line(B, "LISTEN ON");
        pair.host_line(A, &format!("CONNECT {CALL_A} {CALL_B}"));
    }

    fn react(&mut self, pair: &mut Pair, events: &[Event]) -> State {
        for e in events {
            let Event::Host { station: station @ (A | B), out, .. } = e else { continue };
            match out {
                HostOut::Line(l) if l.starts_with("CONNECTED ") => self.connected[*station] = true,
                HostOut::Line(l) if l == "DISCONNECTED" => self.disconnected[*station] = true,
                HostOut::Data(d) => self.received[*station].extend_from_slice(d),
                _ => {}
            }
        }
        if self.disconnected == [true; 2] {
            return if self.typed == LINES.len() && self.all_arrived() { State::Done } else { State::Failed };
        }
        if (self.disconnected[A] && !self.connected[B]) || pair.now() >= Self::CAP_S {
            return State::Failed;
        }
        if self.connected != [true; 2] || self.disconnected != [false; 2] {
            return State::Running;
        }
        match self.quiet_since {
            None if self.all_arrived() => {
                self.quiet_since = Some(pair.now());
                if self.typed == LINES.len() {
                    pair.host_line(A, "DISCONNECT");
                }
            }
            Some(since) => {
                if let Some(next) = LINES.get(self.typed).filter(|l| pair.now() - since >= l.pause_s) {
                    pair.host_data(next.from, next.text.as_bytes());
                    self.typed += 1;
                    self.quiet_since = None;
                }
            }
            None => {}
        }
        State::Running
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // A good channel never drops the link mid-chat, so these feed made-up host events.
    fn line(station: usize, l: &str) -> Event {
        Event::Host { t: 0.0, station, name: ["A", "B"][station].into(), out: HostOut::Line(l.into()) }
    }

    #[test]
    fn a_link_lost_before_the_last_line_fails_the_run() {
        let mut pair = Pair::new(&PairConfig::default()).unwrap();
        let mut chat = Chat::default();
        let connected = "CONNECTED LA1AAA LA2BBB NARROW";
        assert_eq!(chat.react(&mut pair, &[line(A, connected), line(B, connected)]), State::Running);
        assert_eq!(chat.react(&mut pair, &[line(A, "DISCONNECTED")]), State::Running);
        assert_eq!(chat.react(&mut pair, &[line(B, "DISCONNECTED")]), State::Failed);
    }

    #[test]
    fn a_run_with_every_line_typed_is_done_only_if_the_last_one_arrived() {
        for (arrived, want) in [(LINES.len() - 1, State::Failed), (LINES.len(), State::Done)] {
            let mut chat = Chat { connected: [true; 2], typed: LINES.len(), ..Chat::default() };
            for l in &LINES[..arrived] {
                chat.received[if l.from == A { B } else { A }].extend_from_slice(l.text.as_bytes());
            }
            let mut pair = Pair::new(&PairConfig::default()).unwrap();
            let ended = [line(A, "DISCONNECTED"), line(B, "DISCONNECTED")];
            assert_eq!(chat.react(&mut pair, &ended), want, "{arrived} lines arrived");
        }
    }
}
