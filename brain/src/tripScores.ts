// Drive scores for many trips without stalling the brain (the drives spreadsheet, /api/trips.csv).
// Scoring a trip reads all of its 2 s speed samples; doing every trip in the history in one go
// held the event loop for minutes on the NAS (2026-12-29: two SPREADSHEET taps froze the API).
// So: each finished trip's score is worked out once and remembered, a long run hands the event
// loop back every few trips, and a second request for the same sheet shares the first one's work.
import { scoreDrive, type DriveScore } from './drive/score.ts';
import type { EnergySample } from './drive/energy.ts';
import type { Trip } from './types.ts';

export const PHONE_TRIP_SCORE: DriveScore = { score: null, why: 'Phone trip', hardStarts: 0, hardBrakes: 0, gentlePct: null, regenKwh: null, tips: [] };

/** Yield to the event loop (timers, sockets, other requests) before carrying on. */
const breathe = () => new Promise<void>((r) => setImmediate(r));

export class TripScores {
  /** Trip id → its score and what it was worked out from (a trip that changes is scored again). */
  private cache = new Map<number, { key: string; score: DriveScore }>();
  private inflight = new Map<string, Promise<unknown>>();

  private samples: (id: number) => EnergySample[];
  private maxCached: number;
  constructor(samples: (id: number) => EnergySample[], maxCached = 20_000) { this.samples = samples; this.maxCached = maxCached; }

  /** What a score depends on: a merged or edited trip gets a new end, length or towing flag. */
  private static keyOf(t: Trip): string { return `${t.endedAt ?? ''}|${t.miles}|${t.towing ? 1 : 0}`; }

  /** One trip's score: phone trips aren't scored; an open (unfinished) truck trip isn't remembered. */
  get(t: Trip): DriveScore {
    if (t.source !== 'truck') return PHONE_TRIP_SCORE;
    const key = TripScores.keyOf(t);
    const hit = this.cache.get(t.id);
    if (hit && hit.key === key) return hit.score;
    const score = scoreDrive(this.samples(t.id), { miles: t.miles, towing: t.towing });
    if (t.endedAt) {
      if (this.cache.size >= this.maxCached) this.cache.delete(this.cache.keys().next().value!);
      this.cache.set(t.id, { key, score });
    }
    return score;
  }

  /** Scores for a list of trips, handing the event loop back after every `chunk` trips scored fresh. */
  async many(trips: Trip[], chunk = 5): Promise<Map<number, DriveScore>> {
    const out = new Map<number, DriveScore>();
    let fresh = 0;
    for (const t of trips) {
      const cached = t.source === 'truck' && this.cache.get(t.id)?.key === TripScores.keyOf(t);
      out.set(t.id, this.get(t));
      if (!cached && t.source === 'truck' && ++fresh % chunk === 0) await breathe();
    }
    return out;
  }

  /** Run `make` once per key at a time: a request that arrives while the same one is building waits for it. */
  once<T>(key: string, make: () => Promise<T>): Promise<T> {
    const running = this.inflight.get(key) as Promise<T> | undefined;
    if (running) return running;
    const p = make().finally(() => this.inflight.delete(key));
    this.inflight.set(key, p);
    return p;
  }
}
