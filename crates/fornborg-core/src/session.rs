//! Stations that take host input from outside, optionally driven by a scenario.

use crate::pair::{ConfigError, Event, Pair, PairConfig, Topology};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum State {
    Running,
    /// The scenario reached its goal.
    Done,
    /// The scenario gave up on its goal.
    Failed,
}

/// Plays a part on top of a [`Session`]: feeds the hosts and judges the outcome.
pub trait Scenario {
    /// Short lowercase name that [`crate::scenario`] finds it by, such as "clean".
    fn name(&self) -> &'static str;

    /// What the scenario shows, in a sentence or two for the page.
    fn description(&self) -> &'static str;

    /// The configuration the scenario is meant to run with. A caller may change any
    /// part of it; the scenario still runs, only perhaps to another outcome.
    fn defaults(&self) -> PairConfig;

    /// Called once, before the first step.
    fn start(&mut self, pair: &mut Pair);

    /// Called after every step with its events. Anything but [`State::Running`] ends the
    /// session; the scenario is not called again.
    fn react(&mut self, pair: &mut Pair, events: &[Event]) -> State;
}

pub struct Session {
    pair: Pair,
    scenario: Option<Box<dyn Scenario>>,
    state: State,
}

impl Session {
    /// Builds the modem, which takes a while. Without a scenario the session runs until
    /// dropped, driven only by [`Session::host_line`] and [`Session::host_data`].
    pub fn new(cfg: &PairConfig, mut scenario: Option<Box<dyn Scenario>>) -> Result<Self, ConfigError> {
        let mut pair = Pair::new(cfg)?;
        if let Some(s) = &mut scenario {
            s.start(&mut pair);
        }
        Ok(Self { pair, scenario, state: State::Running })
    }

    pub fn state(&self) -> State {
        self.state
    }

    /// Simulated time, seconds.
    pub fn now(&self) -> f64 {
        self.pair.now()
    }

    /// See [`Pair::topology`].
    pub fn topology(&self) -> &Topology {
        self.pair.topology()
    }

    /// See [`Pair::host_line`].
    pub fn host_line(&mut self, station: usize, line: &str) {
        self.pair.host_line(station, line);
    }

    /// See [`Pair::host_data`].
    pub fn host_data(&mut self, station: usize, data: &[u8]) {
        self.pair.host_data(station, data);
    }

    /// See [`Pair::set_audio`].
    pub fn set_audio(&mut self, on: bool) {
        self.pair.set_audio(on);
    }

    /// See [`Pair::take_audio`].
    pub fn take_audio(&mut self) -> Vec<f32> {
        self.pair.take_audio()
    }

    /// Advances one step and lets the scenario react to its events. Does nothing once
    /// the scenario has ended the session.
    pub fn step(&mut self) -> Vec<Event> {
        if self.state != State::Running {
            return Vec::new();
        }
        let events = self.pair.step();
        if let Some(s) = &mut self.scenario {
            self.state = s.react(&mut self.pair, &events);
        }
        events
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::Cell;
    use std::rc::Rc;

    /// Ends the session on its first reaction; counts its reactions.
    struct EndsAtOnce(Rc<Cell<u32>>);

    impl Scenario for EndsAtOnce {
        fn name(&self) -> &'static str {
            "ends-at-once"
        }

        fn description(&self) -> &'static str {
            ""
        }

        fn defaults(&self) -> PairConfig {
            PairConfig::default()
        }

        fn start(&mut self, _: &mut Pair) {}

        fn react(&mut self, _: &mut Pair, _: &[Event]) -> State {
            self.0.set(self.0.get() + 1);
            State::Done
        }
    }

    #[test]
    fn an_ended_session_neither_steps_nor_calls_its_scenario_again() {
        let reactions = Rc::new(Cell::new(0));
        let scenario = Box::new(EndsAtOnce(reactions.clone()));
        let mut session = Session::new(&PairConfig::default(), Some(scenario)).unwrap();
        session.step();
        assert_eq!(session.state(), State::Done);
        let now = session.now();
        session.step();
        assert_eq!(session.now(), now);
        assert_eq!(reactions.get(), 1);
    }
}
