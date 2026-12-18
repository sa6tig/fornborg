import type { FromWorker, JsEvent } from "./messages";

export type End = Extract<FromWorker, { kind: "end" }>;

/// Simulated seconds by which a float sum of steps may miss the sample clock.
const SLACK_S = 1e-6;

/// What a release lets through, in arrival order: events first, then the end.
export type Released = { events: JsEvent[]; end?: End };

/// Events, and the end of the session, held until the sound has played up to them.
/// The timeline and the log read from what it releases, so they never disagree.
export class Hold {
  private events: JsEvent[] = [];
  private end: End | undefined;

  push(events: JsEvent[]) {
    this.events.push(...events);
  }

  finish(end: End) {
    this.end = end;
  }

  /// Lets through what starts at or before `played`, simulated seconds. The end
  /// passes only once every event has, and its own time has played.
  release(played: number): Released {
    const n = this.events.findIndex((e) => e.t > played + SLACK_S);
    const events = this.events.splice(0, n < 0 ? this.events.length : n);
    if (this.events.length > 0 || this.end === undefined || this.end.simS > played + SLACK_S) return { events };
    const end = this.end;
    this.end = undefined;
    return { events, end };
  }

  /// Lets everything through.
  releaseAll(): Released {
    return this.release(Infinity);
  }

  /// Drops everything held.
  clear() {
    this.events = [];
    this.end = undefined;
  }
}
