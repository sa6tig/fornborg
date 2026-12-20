import { LEAD_S } from "./audio/ring";
import type { FromWorker, JsEvent } from "./messages";

export type End = Extract<FromWorker, { kind: "end" }>;

/// Simulated seconds by which a float sum of steps may miss the sample clock.
const SLACK_S = 1e-6;
/// Real milliseconds without progress after which held items count as stuck.
/// Several times the player's lead, so that buffering the lead at the start or
/// after an underrun never counts as a stall; at least 1 s.
export const STALL_MS = Math.max(1000, 4 * LEAD_S * 1000);

/// What a release lets through, in arrival order: events first, then the end.
export type Released = { events: JsEvent[]; end?: End };

/// Events, and the end of the session, held until the sound has played up to them.
/// The timeline and the log read from what it releases, so they never disagree.
///
/// Times `now` are real milliseconds, such as `performance.now()`.
export class Hold {
  private events: JsEvent[] = [];
  private end: End | undefined;
  /// Highest simulated time released up to.
  private played = -Infinity;
  /// When something was last held into an empty queue, or the played time last advanced.
  private progress = 0;

  /// Throws if `events` go back in time, here or against what is held:
  /// `release` lets through a prefix, so the queue must stay in order of `t`.
  push(events: JsEvent[], now: number) {
    if (events.length === 0) return;
    let last = this.events.at(-1)?.t ?? -Infinity;
    for (const e of events) {
      if (e.t < last) throw new Error(`event at ${e.t} s after one at ${last} s`);
      last = e.t;
    }
    if (this.empty()) this.progress = now;
    this.events.push(...events);
  }

  finish(end: End, now: number) {
    if (this.empty()) this.progress = now;
    this.end = end;
  }

  /// Lets through what starts at or before `played`, simulated seconds. The end
  /// passes only once every event has, and its own time has played.
  release(played: number, now: number): Released {
    if (played > this.played) {
      this.played = played;
      this.progress = now;
    }
    return this.take(played);
  }

  /// Lets everything through.
  releaseAll(): Released {
    return this.take(Infinity);
  }

  /// Whether something is held and the played time has not advanced for `STALL_MS`:
  /// the sound has stopped, or never reached the time of what is held.
  stalled(now: number): boolean {
    return !this.empty() && now - this.progress >= STALL_MS;
  }

  /// Drops everything held, for a new session.
  clear() {
    this.events = [];
    this.end = undefined;
    this.played = -Infinity;
  }

  private empty() {
    return this.events.length === 0 && this.end === undefined;
  }

  private take(played: number): Released {
    const n = this.events.findIndex((e) => e.t > played + SLACK_S);
    const events = this.events.splice(0, n < 0 ? this.events.length : n);
    if (this.events.length > 0 || this.end === undefined || this.end.simS > played + SLACK_S)
      return { events };
    const end = this.end;
    this.end = undefined;
    return { events, end };
  }
}
