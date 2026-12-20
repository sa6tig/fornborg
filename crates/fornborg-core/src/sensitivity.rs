//! Trials of the whole receiver over a noisy FM channel: one burst sent, heard through
//! the channel, and fed to a fresh `Receiver` as a sound card would deliver it. A trial
//! succeeds only if the receiver returns the burst with the header and every codeword
//! sent. Detection, the header and every decoding pass all count, so this is not the
//! decoder-only rate vardeFM records in `perf/levels.toml`, which starts from the known
//! burst position and decodes in the first pass only.
//!
//! A [`Run`] repeats trials at one level and CNR and tests whether the frame error rate
//! is below or above [`TARGET_FER`], looking at the tally only after [`LOOKS`] trials. A
//! [`Knee`] search bisects CNR with such runs to find where the rate crosses the target.

use std::sync::Arc;

use vardefm_dsp::prng::Prng;
use vardefm_modem::{Burst, Header, Kind, Modem, OfdmParams, Receiver, RxBurst, LEVELS};
use vardefm_sim::{transmit, FmChannelConfig};

use crate::pair::TXDELAY_S;

/// Codewords per trial burst, or fewer where a level's burst holds fewer. The same as
/// vardeFM's level evaluation, so a burst's length matches the recorded points'.
pub const CODEWORDS: usize = 4;

/// The receiver gets the audio in chunks of this many seconds, as from a sound card.
const CHUNK_S: f32 = 0.01;
/// Silence pushed after the channel's audio, so a burst at its very end completes.
const TAIL_S: f32 = 1.0;

/// What became of a trial's burst.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Outcome {
    /// Header and every codeword as sent.
    Received,
    /// The receiver returned no burst: it found none, or its header did not decode.
    Missed,
    /// The receiver returned bursts, but none with the header sent.
    WrongHeader,
    /// The header arrived, but `failed` of the burst's codewords did not.
    Codewords { failed: usize },
}

impl Outcome {
    pub fn received(self) -> bool {
        self == Outcome::Received
    }
}

/// One trial, as the page shows it.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Trial {
    pub outcome: Outcome,
    /// The receiver's SNR estimate of the burst, dB; None where it returned none.
    pub snr_db: Option<f32>,
}

/// The frame error rate a run tests against.
pub const TARGET_FER: f64 = 0.1;
/// The trial counts at which a run checks its tally; the last is the cap.
pub const LOOKS: [u32; 4] = [50, 100, 200, 400];
/// Width of the Wilson score interval, in standard deviations. Each of the four looks
/// may err with chance 0.05 / 4 = 0.0125, two-sided, so by Bonferroni's inequality a run
/// gives a wrong verdict with chance of about 5 %. The standard normal quantile of
/// 1 - 0.0125 / 2 is 2.4977. The bound is only approximate, since Wilson's coverage is
/// not exact at 50 trials near 10 %, but a wrong verdict errs on one side only, which
/// leaves room: at a true FER of 10 %, `verdict_rates` measures a verdict in about 4 % of
/// runs, where checking a 95 % interval after every trial gives one in about 43 %.
pub const Z: f64 = 2.498;

/// What a run concludes about its frame error rate.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Verdict {
    /// Below [`TARGET_FER`].
    Below,
    /// Above [`TARGET_FER`].
    Above,
    /// Neither, after the last look.
    Undecided,
}

/// Trials run and bursts lost.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Tally {
    pub trials: u32,
    pub lost: u32,
}

impl Tally {
    pub fn add(&mut self, received: bool) {
        self.trials += 1;
        self.lost += u32::from(!received);
    }

    /// The Wilson score interval of the frame error rate at [`Z`]; (0, 1) before any trial.
    pub fn interval(&self) -> (f64, f64) {
        if self.trials == 0 {
            return (0.0, 1.0);
        }
        let n = f64::from(self.trials);
        let p = f64::from(self.lost) / n;
        let z2 = Z * Z;
        let denom = 1.0 + z2 / n;
        let centre = (p + z2 / (2.0 * n)) / denom;
        let half = Z * (p * (1.0 - p) / n + z2 / (4.0 * n * n)).sqrt() / denom;
        ((centre - half).max(0.0), (centre + half).min(1.0))
    }

    /// The verdict, given only when the trial count is one of [`LOOKS`]: below or above
    /// once the interval excludes [`TARGET_FER`], undecided at the last look otherwise.
    pub fn verdict(&self) -> Option<Verdict> {
        if !LOOKS.contains(&self.trials) {
            return None;
        }
        let (lo, hi) = self.interval();
        if hi < TARGET_FER {
            Some(Verdict::Below)
        } else if lo > TARGET_FER {
            Some(Verdict::Above)
        } else if Some(&self.trials) == LOOKS.last() {
            Some(Verdict::Undecided)
        } else {
            None
        }
    }
}

/// Trials at one level and CNR, run one by one with [`Probe::step`] until a verdict.
#[derive(Clone, Debug, PartialEq)]
pub struct Run {
    level: u8,
    cnr_db: f32,
    seed: u32,
    tally: Tally,
}

impl Run {
    pub fn level(&self) -> u8 {
        self.level
    }

    pub fn cnr_db(&self) -> f32 {
        self.cnr_db
    }

    pub fn seed(&self) -> u32 {
        self.seed
    }

    pub fn tally(&self) -> Tally {
        self.tally
    }

    /// The verdict, once given; a run with one is finished.
    pub fn verdict(&self) -> Option<Verdict> {
        self.tally.verdict()
    }
}

/// A trial the probe refuses to run.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ProbeError {
    UnknownMode(String),
    UnknownLevel(u8),
    /// The channel refuses this CNR; `FmChannelConfig::check`'s message.
    Channel(String),
    /// The run has its verdict already.
    Finished,
}

impl std::fmt::Display for ProbeError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::UnknownMode(mode) => write!(f, "unknown mode {mode:?}: must be narrow or wide"),
            Self::UnknownLevel(level) => write!(f, "no level {level}: must be 0 to {}", LEVELS.len() - 1),
            Self::Channel(e) => write!(f, "{e}"),
            Self::Finished => write!(f, "the run has its verdict already"),
        }
    }
}

impl std::error::Error for ProbeError {}

/// The modem and channel of one mode, ready to run trials. Building it constructs the
/// modem's LDPC codes; keep it for every trial of the mode.
pub struct Probe {
    modem: Arc<Modem>,
    channel: FmChannelConfig,
}

impl Probe {
    pub fn new(mode: &str) -> Result<Self, ProbeError> {
        let unknown = || ProbeError::UnknownMode(mode.into());
        let params = OfdmParams::by_name(mode).ok_or_else(unknown)?;
        let channel = FmChannelConfig::by_name(mode).ok_or_else(unknown)?;
        let mut modem = Modem::new(params, TXDELAY_S);
        // One thread: the browser has one, and natively the trials stay comparable.
        modem.decode_threads = 1;
        Ok(Self { modem: Arc::new(modem), channel })
    }

    /// Codewords in a trial burst at `level`.
    pub fn codewords(&self, level: u8) -> Result<usize, ProbeError> {
        if usize::from(level) >= LEVELS.len() {
            return Err(ProbeError::UnknownLevel(level));
        }
        Ok(CODEWORDS.min(self.modem.max_ncw(level)))
    }

    /// The burst of trial `trial` of run `seed` at `level`: random codewords drawn from
    /// both, so every trial of a run sends other data.
    pub fn burst(&self, level: u8, seed: u32, trial: u32) -> Result<Burst, ProbeError> {
        let ncw = self.codewords(level)?;
        let mut rng = Prng::new(mix(seed, trial));
        let n = Modem::payload_bytes(level);
        // invariant: `ncw` is at most `CODEWORDS`, which fits a u8.
        let header = Header { kind: Kind::Data, session: 0x42, level, ncw: ncw as u8, ..Default::default() };
        let payload = (0..ncw).map(|_| (0..n).map(|_| rng.next_u32() as u8).collect()).collect();
        Ok(Burst { header, payload })
    }

    /// Trial `trial` of run `seed`: the burst at `level` through the channel at `cnr_db`.
    /// Every trial and every CNR gets its own noise, as in vardeFM's own evaluations: runs
    /// at two CNRs are independent samples, so a search for the crossing never steers by
    /// one noise draw. The trial counts as received if any burst the receiver returns has
    /// the header and every codeword sent, as a user would see it; a false burst found in
    /// the noise before it does not spoil it.
    pub fn trial(&self, level: u8, cnr_db: f32, seed: u32, trial: u32) -> Result<Trial, ProbeError> {
        let sent = self.burst(level, seed, trial)?;
        let heard = self.hear(&sent, cnr_db, seed, trial)?;
        let mut rx = Receiver::new(self.modem.clone());
        let chunk = (self.channel.fs * CHUNK_S) as usize;
        let mut got = Vec::new();
        for c in heard.chunks(chunk) {
            got.extend(rx.push(c));
        }
        let silence = vec![0.0; chunk];
        for _ in 0..(TAIL_S / CHUNK_S).round() as usize {
            got.extend(rx.push(&silence));
        }
        Ok(judge(&sent, &got))
    }

    /// What the receiver of trial `trial` of run `seed` hears: the channel's audio, one
    /// channel at [`Probe::fs_hz`], full scale 1, silence before and after the burst
    /// included. [`Probe::trial`] feeds exactly this to its receiver.
    pub fn heard(&self, level: u8, cnr_db: f32, seed: u32, trial: u32) -> Result<Vec<f32>, ProbeError> {
        let sent = self.burst(level, seed, trial)?;
        self.hear(&sent, cnr_db, seed, trial)
    }

    /// The sample rate of [`Probe::heard`], Hz.
    pub fn fs_hz(&self) -> f32 {
        self.channel.fs
    }

    fn hear(&self, sent: &Burst, cnr_db: f32, seed: u32, trial: u32) -> Result<Vec<f32>, ProbeError> {
        let channel = self.channel(cnr_db, seed, trial)?;
        Ok(transmit(&channel, &self.modem.modulate(sent)))
    }

    /// The channel of trial `trial` of run `seed` at `cnr_db`, checked: `transmit` panics
    /// on a channel that `check` refuses.
    fn channel(&self, cnr_db: f32, seed: u32, trial: u32) -> Result<FmChannelConfig, ProbeError> {
        if !cnr_db.is_finite() {
            return Err(ProbeError::Channel(format!("CNR must be a finite number of dB, not {cnr_db}")));
        }
        let channel = FmChannelConfig {
            cnr_db: Some(cnr_db),
            seed: (u64::from(mix(seed, trial)) << 32) | u64::from(cnr_db.to_bits()),
            ..self.channel.clone()
        };
        channel.check().map_err(ProbeError::Channel)?;
        Ok(channel)
    }

    /// A run of trials at `level` and `cnr_db`, none run yet. Refuses a level or CNR that
    /// no trial could run at.
    pub fn start(&self, level: u8, cnr_db: f32, seed: u32) -> Result<Run, ProbeError> {
        self.codewords(level)?;
        self.channel(cnr_db, seed, 0)?;
        Ok(Run { level, cnr_db, seed, tally: Tally::default() })
    }

    /// Runs the next trial of `run` and adds it to the tally. Refuses a finished run.
    pub fn step(&self, run: &mut Run) -> Result<Trial, ProbeError> {
        if run.verdict().is_some() {
            return Err(ProbeError::Finished);
        }
        let t = self.trial(run.level, run.cnr_db, run.seed, run.tally.trials)?;
        run.tally.add(t.outcome.received());
        Ok(t)
    }

    /// A knee search at `level`, its bracket set around `around_db`, the level's recorded
    /// point; nothing run yet. Every run of the search uses `seed`, so each CNR it probes sends
    /// the same data, each with its own noise.
    pub fn start_knee(&self, level: u8, around_db: f32, seed: u32) -> Result<Knee, ProbeError> {
        if !around_db.is_finite() {
            return Err(ProbeError::Channel(format!("CNR must be a finite number of dB, not {around_db}")));
        }
        let bracket = Bracket::around(around_db);
        // A starting bracket is wider than `KNEE_STEP_DB`, so its first probe is its midpoint.
        let cnr_db = (bracket.lo_db + bracket.hi_db) / 2.0;
        Ok(Knee { bracket, run: self.start(level, cnr_db, seed)?, end: None })
    }

    /// Runs the next trial of `knee`'s search. A trial that ends a run moves the bracket, and
    /// the next call starts the run at the next CNR; a trial that ends the search sets
    /// [`Knee::end`]. Refuses a search that has ended.
    pub fn step_knee(&self, knee: &mut Knee) -> Result<Trial, ProbeError> {
        if knee.end.is_some() {
            return Err(ProbeError::Finished);
        }
        if knee.run.verdict().is_some() {
            let Next::Probe(cnr_db) = knee.bracket.next() else {
                return Err(ProbeError::Finished);
            };
            knee.run = self.start(knee.run.level, cnr_db, knee.run.seed)?;
        }
        let t = self.step(&mut knee.run)?;
        if let Some(verdict) = knee.run.verdict() {
            knee.end = knee.bracket.tell(knee.run.cnr_db, verdict).or(match knee.bracket.next() {
                Next::Probe(_) => None,
                Next::End(end) => Some(end),
            });
        }
        Ok(t)
    }
}

/// Width of the bracket, dB, at which a knee search stops halving it. It is the spacing of
/// vardeFM's recorded points in `perf/levels.toml` and the margin its own check allows a
/// recorded point, so the knee is told to the same grain as the curves it is drawn beside.
/// Finer gains little: the recorded curves fall from about 20 % to about 5 % within 0.25 dB of
/// their crossing, so a probe nearer the knee than that sits where the sequential test is
/// likely to run all 400 trials and end undecided.
pub const KNEE_STEP_DB: f32 = 0.25;
/// The starting bracket, dB below and above the point a search starts around: the level's
/// recorded decoder-only point. The whole receiver loses bursts the decoder alone would keep,
/// so its knee lies right of that point. `knee_per_level` (seed 1) found it at most 0.35 dB right
/// of the point at levels 2 to 6 and wide level 1, 1.1 dB at narrow level 1, 1.4 dB at wide
/// level 0 and 2.0 dB at narrow level 0, which detection and the header limit; none left of it
/// by more than 0.05 dB. The bracket leaves 2 dB below and 4 dB above those. 8 dB on the 0.25 dB
/// grid halves to [`KNEE_STEP_DB`] in five verdicts, fewer when a run ends undecided.
pub const KNEE_BELOW_DB: f32 = 2.0;
/// The starting bracket's reach above the recorded point, dB; see [`KNEE_BELOW_DB`].
pub const KNEE_ABOVE_DB: f32 = 6.0;
/// The times a search moves its bracket on by its whole starting width when the verdicts all
/// point past one of its ends, before it gives up. A safety net: the starting bracket holds
/// every knee `knee_per_level` measured.
pub const KNEE_MOVES: u32 = 2;

/// How a knee search ended.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum KneeEnd {
    /// The frame error rate is above the target at `lo_db` and below it at `hi_db`, at most
    /// [`KNEE_STEP_DB`] apart; the knee is their midpoint.
    Crossing { lo_db: f32, hi_db: f32 },
    /// The run at `cnr_db` ended undecided after the full 400 trials: its rate is too near
    /// the target to tell apart, so the knee is reported there. On the recorded curves the
    /// rates the test cannot tell from 10 % at 400 trials (about 7 % to 14 %) span well under
    /// [`KNEE_STEP_DB`], so halving on around it would cost more full runs and say no more.
    Undecided { cnr_db: f32 },
    /// The bracket moved [`KNEE_MOVES`] times and the verdict at `cnr_db`, its far end, still
    /// points past it: the knee lies above `cnr_db` if `verdict` is above, below it if below.
    Beyond { cnr_db: f32, verdict: Verdict },
}

impl KneeEnd {
    /// The CNR of the knee, dB; None where the search found none.
    pub fn knee_db(self) -> Option<f32> {
        match self {
            Self::Crossing { lo_db, hi_db } => Some((lo_db + hi_db) / 2.0),
            Self::Undecided { cnr_db } => Some(cnr_db),
            Self::Beyond { .. } => None,
        }
    }
}

/// A search for the CNR at which the frame error rate crosses [`TARGET_FER`]: bisection, a run
/// with its sequential test at each CNR it probes, stepped one trial at a time with
/// [`Probe::step_knee`]. A verdict of above moves the bracket's lower end up to the CNR probed,
/// below moves its upper end down. Once the bracket is [`KNEE_STEP_DB`] wide, any end no verdict
/// has confirmed is probed itself, so a knee outside the starting bracket is never reported
/// inside it. Each verdict errs with a chance of about 5 %, most of it near the knee, where an
/// error moves the result least.
#[derive(Clone, Debug, PartialEq)]
pub struct Knee {
    bracket: Bracket,
    run: Run,
    end: Option<KneeEnd>,
}

impl Knee {
    /// The run of the CNR probed last: the one running, or the one whose verdict last moved
    /// the bracket.
    pub fn run(&self) -> &Run {
        &self.run
    }

    /// The bracket, dB: the knee lies between its ends.
    pub fn bracket(&self) -> (f32, f32) {
        (self.bracket.lo_db, self.bracket.hi_db)
    }

    /// How the search ended; None while it runs.
    pub fn end(&self) -> Option<KneeEnd> {
        self.end
    }
}

/// Where a knee search stands, apart from its trials.
#[derive(Clone, Debug, PartialEq)]
struct Bracket {
    lo_db: f32,
    hi_db: f32,
    /// A verdict of above at `lo_db` confirms the lower end.
    lo_held: bool,
    /// A verdict of below at `hi_db` confirms the upper end.
    hi_held: bool,
    moves: u32,
}

/// What a knee search does next.
#[derive(Clone, Copy, Debug, PartialEq)]
enum Next {
    Probe(f32),
    End(KneeEnd),
}

impl Bracket {
    /// The starting bracket around `cnr_db`, its ends on the [`KNEE_STEP_DB`] grid so that every
    /// midpoint is too.
    fn around(cnr_db: f32) -> Self {
        let c = (cnr_db / KNEE_STEP_DB).round() * KNEE_STEP_DB;
        Self { lo_db: c - KNEE_BELOW_DB, hi_db: c + KNEE_ABOVE_DB, lo_held: false, hi_held: false, moves: 0 }
    }

    fn next(&self) -> Next {
        if self.hi_db - self.lo_db > KNEE_STEP_DB {
            Next::Probe((self.lo_db + self.hi_db) / 2.0)
        } else if !self.hi_held {
            Next::Probe(self.hi_db)
        } else if !self.lo_held {
            Next::Probe(self.lo_db)
        } else {
            Next::End(KneeEnd::Crossing { lo_db: self.lo_db, hi_db: self.hi_db })
        }
    }

    /// Takes the verdict of the run at `cnr_db`; returns how the search ends, if this ends it.
    fn tell(&mut self, cnr_db: f32, verdict: Verdict) -> Option<KneeEnd> {
        let width = KNEE_BELOW_DB + KNEE_ABOVE_DB;
        match verdict {
            Verdict::Undecided => return Some(KneeEnd::Undecided { cnr_db }),
            Verdict::Above if cnr_db >= self.hi_db => {
                if self.moves == KNEE_MOVES {
                    return Some(KneeEnd::Beyond { cnr_db, verdict });
                }
                *self =
                    Self { lo_db: cnr_db, hi_db: cnr_db + width, lo_held: true, hi_held: false, moves: self.moves + 1 };
            }
            Verdict::Below if cnr_db <= self.lo_db => {
                if self.moves == KNEE_MOVES {
                    return Some(KneeEnd::Beyond { cnr_db, verdict });
                }
                *self =
                    Self { lo_db: cnr_db - width, hi_db: cnr_db, lo_held: false, hi_held: true, moves: self.moves + 1 };
            }
            Verdict::Above => (self.lo_db, self.lo_held) = (cnr_db, true),
            Verdict::Below => (self.hi_db, self.hi_held) = (cnr_db, true),
        }
        None
    }
}

/// What became of `sent`, given every burst the receiver returned: a whole copy of it
/// counts as received wherever it comes; without one, the first burst with the header
/// sent decides; without that, any burst at all means a wrong header.
fn judge(sent: &Burst, got: &[RxBurst]) -> Trial {
    let whole = |b: &&RxBurst| {
        b.header == sent.header
            && b.payload.len() == sent.payload.len()
            && b.payload.iter().zip(&sent.payload).all(|(got, want)| got.as_ref() == Some(want))
    };
    let heard = got.iter().find(whole).or_else(|| got.iter().find(|b| b.header == sent.header));
    let Some(burst) = heard.or(got.first()) else {
        return Trial { outcome: Outcome::Missed, snr_db: None };
    };
    let outcome = if burst.header != sent.header {
        Outcome::WrongHeader
    } else {
        let failed = sent.payload.iter().zip(&burst.payload).filter(|(want, got)| got.as_ref() != Some(*want)).count()
            + sent.payload.len().saturating_sub(burst.payload.len());
        if failed == 0 {
            Outcome::Received
        } else {
            Outcome::Codewords { failed }
        }
    };
    Trial { outcome, snr_db: Some(burst.snr_db) }
}

/// A seed for trial `trial` of run `seed`, never the same for two trials of one run.
fn mix(seed: u32, trial: u32) -> u32 {
    seed.wrapping_mul(0x9e37_79b9) ^ trial.wrapping_add(1)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rx(header: Header, payload: Vec<Option<Vec<u8>>>) -> RxBurst {
        RxBurst { header, payload, snr_db: 7.0, end_sample: 0, level: Default::default() }
    }

    #[test]
    fn a_false_burst_before_the_real_one_does_not_spoil_the_trial() {
        let sent = Probe::new("narrow").unwrap().burst(1, 1, 0).unwrap();
        let other = Header { session: 0x17, ..sent.header };
        let whole: Vec<_> = sent.payload.iter().cloned().map(Some).collect();
        let got = [rx(other, vec![None]), rx(sent.header, whole.clone())];
        assert_eq!(judge(&sent, &got).outcome, Outcome::Received);
        assert_eq!(judge(&sent, &got[..1]).outcome, Outcome::WrongHeader);
        assert_eq!(judge(&sent, &[]).outcome, Outcome::Missed);
        let partial = rx(sent.header, vec![None; whole.len()]);
        assert_eq!(judge(&sent, &[partial.clone(), rx(sent.header, whole.clone())]).outcome, Outcome::Received);
        assert_eq!(judge(&sent, &[rx(other, vec![]), partial]).outcome, Outcome::Codewords { failed: whole.len() });
        let mut one_lost = whole;
        one_lost[2] = None;
        assert_eq!(judge(&sent, &[rx(sent.header, one_lost)]).outcome, Outcome::Codewords { failed: 1 });
    }

    #[test]
    fn every_level_is_received_on_a_clean_channel() {
        for mode in ["narrow", "wide"] {
            let p = Probe::new(mode).unwrap();
            for level in 0..LEVELS.len() as u8 {
                let t = p.trial(level, 40.0, 1, 0).unwrap();
                assert_eq!(t.outcome, Outcome::Received, "{mode} level {level}");
            }
        }
    }

    #[test]
    fn a_burst_far_below_its_knee_is_lost() {
        let p = Probe::new("narrow").unwrap();
        assert!(!p.trial(6, 0.0, 1, 0).unwrap().outcome.received());
    }

    #[test]
    fn a_trial_repeats_exactly_and_the_next_one_sends_other_data() {
        let p = Probe::new("narrow").unwrap();
        assert_eq!(p.trial(1, 4.0, 7, 3).unwrap(), p.trial(1, 4.0, 7, 3).unwrap());
        assert_ne!(p.burst(1, 7, 3).unwrap(), p.burst(1, 7, 4).unwrap());
        assert_ne!(p.burst(1, 7, 3).unwrap(), p.burst(1, 8, 3).unwrap());
    }

    #[test]
    fn unknown_modes_and_levels_are_refused() {
        assert!(matches!(Probe::new("bogus"), Err(ProbeError::UnknownMode(_))));
        let p = Probe::new("wide").unwrap();
        assert_eq!(p.trial(7, 10.0, 1, 0), Err(ProbeError::UnknownLevel(7)));
    }

    /// A tally of `lost` bursts in `trials`.
    fn tally(trials: u32, lost: u32) -> Tally {
        Tally { trials, lost }
    }

    fn close(a: (f64, f64), b: (f64, f64)) -> bool {
        (a.0 - b.0).abs() < 1e-6 && (a.1 - b.1).abs() < 1e-6
    }

    /// Wilson at z = 2.498, by hand: with k lost of n, p = k/n, the interval is
    /// (p + z²/2n ± z sqrt(p(1-p)/n + z²/4n²)) / (1 + z²/n). With k = 0 it is
    /// (0, z²/(n + z²)): 6.240004 / 56.240004 = 0.110953 at n = 50 and
    /// 6.240004 / 106.240004 = 0.058735 at n = 100.
    #[test]
    fn the_interval_is_wilson_s_at_z() {
        assert_eq!(tally(0, 0).interval(), (0.0, 1.0));
        assert!(close(tally(50, 0).interval(), (0.0, 0.110953)), "{:?}", tally(50, 0).interval());
        assert!(close(tally(100, 0).interval(), (0.0, 0.058735)), "{:?}", tally(100, 0).interval());
        // 15 of 50: p = 0.3, centre 0.322191, half 0.154248.
        assert!(close(tally(50, 15).interval(), (0.167942, 0.476439)), "{:?}", tally(50, 15).interval());
        // 40 of 400: p = 0.1, centre 0.106144, half 0.037685.
        assert!(close(tally(400, 40).interval(), (0.068459, 0.143830)), "{:?}", tally(400, 40).interval());
        assert!(close(tally(50, 50).interval(), (1.0 - 0.110953, 1.0)), "{:?}", tally(50, 50).interval());
    }

    #[test]
    fn a_verdict_is_given_only_at_a_look() {
        // 0 of 49 or 0 of 99 would clear the target, but neither is a look.
        assert_eq!(tally(49, 0).verdict(), None);
        assert_eq!(tally(99, 0).verdict(), None);
        assert_eq!(tally(1, 1).verdict(), None);
        assert_eq!(tally(0, 0).verdict(), None);
        // 30 of 60 is far above, but 60 is no look.
        assert_eq!(tally(60, 30).verdict(), None);
    }

    #[test]
    fn a_rate_clear_of_the_target_at_a_look_gets_its_verdict() {
        // 0 of 50: the upper bound 0.111 is still above 10 %; 0 of 100 clears it.
        assert_eq!(tally(50, 0).verdict(), None);
        assert_eq!(tally(100, 0).verdict(), Some(Verdict::Below));
        // 15 of 50: lower bound 0.168.
        assert_eq!(tally(50, 15).verdict(), Some(Verdict::Above));
        // 10 of 50: lower bound 0.096, not yet.
        assert_eq!(tally(50, 10).verdict(), None);
        // 25 of 400: upper bound 0.09996.
        assert_eq!(tally(400, 25).verdict(), Some(Verdict::Below));
        // 60 of 400: lower bound 0.1108.
        assert_eq!(tally(400, 60).verdict(), Some(Verdict::Above));
    }

    #[test]
    fn a_rate_near_the_target_is_undecided_only_at_the_cap() {
        assert_eq!(tally(200, 20).verdict(), None);
        assert_eq!(tally(400, 40).verdict(), Some(Verdict::Undecided));
        assert_eq!(LOOKS.last(), Some(&400));
    }

    #[test]
    fn a_run_steps_through_its_trials_in_order_and_repeats_exactly() {
        let p = Probe::new("narrow").unwrap();
        let (mut a, mut b) = (p.start(1, 4.0, 7).unwrap(), p.start(1, 4.0, 7).unwrap());
        for i in 0..3 {
            let t = p.step(&mut a).unwrap();
            assert_eq!(t, p.trial(1, 4.0, 7, i).unwrap());
            assert_eq!(t, p.step(&mut b).unwrap());
        }
        assert_eq!(a, b);
        assert_eq!(a.tally().trials, 3);
    }

    #[test]
    fn a_finished_run_is_refused_and_left_as_it_was() {
        let p = Probe::new("narrow").unwrap();
        let mut run = p.start(0, 20.0, 1).unwrap();
        run.tally = tally(100, 0);
        assert_eq!(run.verdict(), Some(Verdict::Below));
        assert_eq!(p.step(&mut run), Err(ProbeError::Finished));
        assert_eq!(run.tally(), tally(100, 0));
    }

    #[test]
    fn a_run_at_a_bad_level_or_cnr_is_refused_up_front() {
        let p = Probe::new("narrow").unwrap();
        assert_eq!(p.start(7, 10.0, 1), Err(ProbeError::UnknownLevel(7)));
        for cnr in [f32::NAN, f32::INFINITY, f32::NEG_INFINITY] {
            assert!(matches!(p.start(0, cnr, 1), Err(ProbeError::Channel(_))), "{cnr}");
        }
    }

    /// Runs a bracket around `around` to its end against a channel whose rate crosses the
    /// target at `knee`, telling apart only CNRs more than 0.05 dB from it. Returns the end
    /// and the CNRs probed.
    fn search(around: f32, knee: f32) -> (KneeEnd, Vec<f32>) {
        let mut b = Bracket::around(around);
        let mut probed = Vec::new();
        loop {
            let c = match b.next() {
                Next::Probe(c) => c,
                Next::End(end) => return (end, probed),
            };
            assert!(!probed.contains(&c), "{c} probed twice: {probed:?}");
            probed.push(c);
            let v = if c < knee - 0.05 {
                Verdict::Above
            } else if c > knee + 0.05 {
                Verdict::Below
            } else {
                Verdict::Undecided
            };
            if let Some(end) = b.tell(c, v) {
                return (end, probed);
            }
        }
    }

    #[test]
    fn a_knee_in_the_starting_bracket_is_found_to_the_step_in_five_or_six_verdicts() {
        for i in 0..=800 {
            let knee = 3.0 - KNEE_BELOW_DB + i as f32 * 0.01;
            let (end, probed) = search(3.04, knee);
            assert!(probed.iter().all(|c| (c / KNEE_STEP_DB).fract() == 0.0), "{probed:?}");
            match end {
                KneeEnd::Crossing { lo_db, hi_db } => {
                    assert!(lo_db < knee && knee < hi_db && hi_db - lo_db == KNEE_STEP_DB, "{knee}: {end:?}");
                }
                // Rounding puts a CNR 0.05 dB from the knee a hair either side of the oracle's line.
                KneeEnd::Undecided { cnr_db } => assert!((cnr_db - knee).abs() <= 0.051, "{knee}: {end:?}"),
                KneeEnd::Beyond { .. } => panic!("{knee}: {end:?}"),
            }
            assert!(probed.len() <= 6, "{knee}: {probed:?}");
        }
    }

    #[test]
    fn a_knee_outside_the_starting_bracket_moves_it_rather_than_being_reported_inside() {
        let width = KNEE_BELOW_DB + KNEE_ABOVE_DB;
        let reach = KNEE_MOVES as f32 * width;
        for knee in [8.1, 9.13, 3.0 + KNEE_ABOVE_DB + reach - 0.1, -0.4, 3.0 - KNEE_BELOW_DB - reach + 0.1] {
            let (end, probed) = search(3.0, knee);
            let found = end.knee_db().unwrap_or_else(|| panic!("{knee}: {end:?} after {probed:?}"));
            assert!((found - knee).abs() <= KNEE_STEP_DB / 2.0, "{knee}: {end:?}");
        }
        let (end, _) = search(3.0, 3.0 + KNEE_ABOVE_DB + reach + 0.1);
        assert_eq!(end, KneeEnd::Beyond { cnr_db: 3.0 + KNEE_ABOVE_DB + reach, verdict: Verdict::Above });
        let (end, _) = search(3.0, 3.0 - KNEE_BELOW_DB - reach - 0.1);
        assert_eq!(end, KneeEnd::Beyond { cnr_db: 3.0 - KNEE_BELOW_DB - reach, verdict: Verdict::Below });
    }

    #[test]
    fn an_undecided_run_ends_the_search_at_its_cnr() {
        let (end, probed) = search(3.0, 5.0);
        assert_eq!(end, KneeEnd::Undecided { cnr_db: 5.0 });
        assert_eq!(end.knee_db(), Some(5.0));
        assert_eq!(probed, [5.0]);
    }

    #[test]
    fn a_knee_search_starts_the_next_run_at_the_bisected_cnr_on_the_step_after_a_verdict() {
        let p = Probe::new("narrow").unwrap();
        let mut knee = p.start_knee(0, 38.1, 9).unwrap();
        assert_eq!(knee.bracket(), (36.0, 44.0));
        assert_eq!((knee.run().cnr_db(), knee.run().seed(), knee.run().level()), (40.0, 9, 0));
        // At 40 dB every burst arrives, so the 100th trial ends the run below the target.
        knee.run.tally = tally(99, 0);
        let t = p.step_knee(&mut knee).unwrap();
        assert_eq!(t, p.trial(0, 40.0, 9, 99).unwrap());
        assert_eq!(knee.run().verdict(), Some(Verdict::Below));
        assert_eq!((knee.bracket(), knee.end()), ((36.0, 40.0), None));
        let t = p.step_knee(&mut knee).unwrap();
        assert_eq!(t, p.trial(0, 38.0, 9, 0).unwrap());
        assert_eq!((knee.run().cnr_db(), knee.run().tally().trials), (38.0, 1));
    }

    #[test]
    fn a_knee_search_ends_on_the_verdict_that_closes_its_bracket_and_refuses_more() {
        let p = Probe::new("narrow").unwrap();
        let mut knee = p.start_knee(0, 30.0, 1).unwrap();
        knee.bracket = Bracket { lo_db: 29.75, hi_db: 30.0, lo_held: true, hi_held: false, moves: 0 };
        knee.run = p.start(0, 30.0, 1).unwrap();
        knee.run.tally = tally(99, 0);
        p.step_knee(&mut knee).unwrap();
        assert_eq!(knee.end(), Some(KneeEnd::Crossing { lo_db: 29.75, hi_db: 30.0 }));
        assert_eq!(knee.end().and_then(KneeEnd::knee_db), Some(29.875));
        assert_eq!(p.step_knee(&mut knee), Err(ProbeError::Finished));
        assert!(matches!(p.start_knee(0, f32::NAN, 1), Err(ProbeError::Channel(_))));
        assert_eq!(p.start_knee(7, 5.0, 1), Err(ProbeError::UnknownLevel(7)));
    }

    #[test]
    fn heard_is_what_the_trial_s_receiver_hears() {
        let p = Probe::new("wide").unwrap();
        let sent = p.burst(3, 5, 2).unwrap();
        assert_eq!(p.heard(3, 12.0, 5, 2).unwrap(), p.hear(&sent, 12.0, 5, 2).unwrap());
        assert_ne!(p.heard(3, 12.0, 5, 2).unwrap(), p.heard(3, 12.5, 5, 2).unwrap());
        assert_eq!(p.fs_hz(), 48_000.0);
    }

    /// Finds the knee of every level of both modes with the search the page runs, and reports
    /// it beside the recorded decoder-only point, with the verdicts and trials it took.
    /// `cargo test --release -p fornborg-core knee_per_level -- --ignored --nocapture`
    #[test]
    #[ignore]
    fn knee_per_level() {
        let points = [
            ("narrow", [3.04, 4.17, 5.42, 6.26, 8.07, 12.73, 16.13]),
            ("wide", [4.86, 6.15, 8.01, 10.91, 14.95, 20.61, 24.18]),
        ];
        for (mode, cnrs) in points {
            let p = Probe::new(mode).unwrap();
            for (level, recorded) in cnrs.into_iter().enumerate() {
                let t0 = std::time::Instant::now();
                let mut knee = p.start_knee(level as u8, recorded, 1).unwrap();
                let (mut trials, mut verdicts) = (0, Vec::new());
                while knee.end().is_none() {
                    p.step_knee(&mut knee).unwrap();
                    trials += 1;
                    if let Some(v) = knee.run().verdict() {
                        verdicts.push(format!("{:.2} {v:?} n={}", knee.run().cnr_db(), knee.run().tally().trials));
                    }
                }
                let end = knee.end().unwrap();
                println!(
                    "{mode} level {level}: recorded {recorded:.2} dB, knee {:?} ({end:?}), {trials} trials in {:?}: {}",
                    end.knee_db(),
                    t0.elapsed(),
                    verdicts.join(", ")
                );
            }
        }
    }

    /// Verdicts of simulated runs whose bursts are lost with a fixed chance, by the rule
    /// of [`Tally::verdict`] and by checking a 95 % interval after every trial instead.
    /// `cargo test --release -p fornborg-core verdict_rates -- --ignored --nocapture`
    #[test]
    #[ignore]
    fn verdict_rates() {
        const RUNS: u32 = 4000;
        // The Wilson interval of `Tally::interval`, at 95 % rather than at `Z`.
        let wilson95 = |t: &Tally| {
            let (n, z) = (f64::from(t.trials), 1.96);
            let p = f64::from(t.lost) / n;
            let d = 1.0 + z * z / n;
            let c = (p + z * z / (2.0 * n)) / d;
            let h = z * (p * (1.0 - p) / n + z * z / (4.0 * n * n)).sqrt() / d;
            (c - h, c + h)
        };
        for fer in [0.05, 0.07, 0.10, 0.13, 0.15] {
            let mut rng = Prng::new(1);
            // Below, above, undecided.
            let mut looks = [0u32; 3];
            let mut every = [0u32; 3];
            for _ in 0..RUNS {
                let mut t = Tally::default();
                let mut e = Tally::default();
                let mut e_done = false;
                while t.verdict().is_none() || !e_done {
                    let received = f64::from(rng.next_u32()) / 4_294_967_296.0 >= fer;
                    if t.verdict().is_none() {
                        t.add(received);
                    }
                    if !e_done {
                        e.add(received);
                        let (lo, hi) = wilson95(&e);
                        let i = if hi < TARGET_FER {
                            Some(0)
                        } else if lo > TARGET_FER {
                            Some(1)
                        } else if Some(&e.trials) == LOOKS.last() {
                            Some(2)
                        } else {
                            None
                        };
                        if let Some(i) = i {
                            every[i] += 1;
                            e_done = true;
                        }
                    }
                }
                looks[t.verdict().map_or(2, |v| v as usize)] += 1;
            }
            let pct = |c: [u32; 3]| c.map(|k| format!("{:.1} %", 100.0 * f64::from(k) / f64::from(RUNS)));
            println!(
                "FER {fer}: below, above, undecided checked at LOOKS {:?}, after every trial {:?}",
                pct(looks),
                pct(every)
            );
        }
    }

    /// Times trials, and counts burst errors at each level's recorded decoder-only
    /// point and 1 dB above it.
    /// `cargo test --release -p fornborg-core trial_timing -- --ignored --nocapture`
    #[test]
    #[ignore]
    fn trial_timing() {
        let n: u32 = std::env::var("TRIALS").ok().and_then(|v| v.parse().ok()).unwrap_or(40);
        let points = [
            ("narrow", [3.04, 4.17, 5.42, 6.26, 8.07, 12.73, 16.13]),
            ("wide", [4.86, 6.15, 8.01, 10.91, 14.95, 20.61, 24.18]),
        ];
        for (mode, cnrs) in points {
            let t0 = std::time::Instant::now();
            let p = Probe::new(mode).unwrap();
            println!("{mode}: probe built in {:?}", t0.elapsed());
            for (level, cnr) in cnrs.into_iter().enumerate() {
                for dcnr in [0.0, 1.0] {
                    let cnr = cnr + dcnr;
                    let t0 = std::time::Instant::now();
                    let outs: Vec<Outcome> = (0..n).map(|t| p.trial(level as u8, cnr, 1, t).unwrap().outcome).collect();
                    let lost = outs.iter().filter(|o| !o.received()).count();
                    let missed = outs.iter().filter(|o| **o == Outcome::Missed).count();
                    println!(
                        "{mode} level {level} at {cnr:.2} dB: {:?} per trial, FER {lost}/{n} ({missed} missed)",
                        t0.elapsed() / n
                    );
                }
            }
        }
    }
}
