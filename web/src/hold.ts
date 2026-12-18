import type { FromWorker, JsEvent } from "./messages";

export type End = Extract<FromWorker, { kind: "end" }>;

/// Simulated seconds by which a float sum of steps may miss the sample clock.
const SLACK_S = 1e-6;
/// Real milliseconds without progress after which held items count as stuck:
/// several times the player's lead plus output latency.
export const STALL_MS = 1000;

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

  push(events: JsEvent[], now: number) {
    if (events.length === 0) return;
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
    if (this.events.length > 0 || this.end === undefined || this.end.simS > played + SLACK_S) return { events };
    const end = this.end;
    this.end = undefined;
    return { events, end };
  }
}
