// Drive scores for many trips without stalling the brain (the drives spreadsheet, /api/trips.csv).
// Scoring a trip reads all of its 2 s speed samples; doing every trip in the history in one go
// held the event loop for minutes on the NAS (2026-12-29: two SPREADSHEET taps froze the API).
// So: each finished trip's score is worked out once and remembered (in memory, and in the trips
// table so a restart doesn't start over), a long run hands the event loop back every few trips and
// at least every ~15 ms, and a second request for the same sheet shares the first one's work.
// 2026-12-30: still 8-15 s API replies after #84 on the NAS, whose ~6,000 trips were the simulated
// truck's: the sheet now leaves simulated trips out unless ?sim=1 (server.ts).
import { scoreDrive, type DriveScore } from './drive/score.ts';
import type { EnergySample } from './drive/energy.ts';
import type { Trip } from './types.ts';

export const PHONE_TRIP_SCORE: DriveScore = { score: null, why: 'Phone trip', hardStarts: 0, hardBrakes: 0, gentlePct: null, regenKwh: null, tips: [] };

/** Yield to the event loop (timers, sockets, other requests) before carrying on. */
const breathe = () => new Promise<void>((r) => setImmediate(r));
/** Longest stretch of scoring between yields. */
const SLICE_MS = 15;

/** Where finished trips' scores are kept between restarts (TripStore.score/saveScore). */
export type ScoreStore = { load(id: number): { key: string; score: DriveScore } | null; save(id: number, key: string, score: DriveScore): void };

export class TripScores {
  /** Trip id → its score and what it was worked out from (a trip that changes is scored again). */
  private cache = new Map<number, { key: string; score: DriveScore }>();
  private inflight = new Map<string, Promise<unknown>>();

  private samples: (id: number) => EnergySample[];
  private maxCached: number;
  private store: ScoreStore | null;
  constructor(samples: (id: number) => EnergySample[], maxCached = 20_000, store: ScoreStore | null = null) { this.samples = samples; this.maxCached = maxCached; this.store = store; }

  private remember(id: number, key: string, score: DriveScore) {
    if (this.cache.size >= this.maxCached) this.cache.delete(this.cache.keys().next().value!);
    this.cache.set(id, { key, score });
  }

  /** Already worked out (memory, then the stored copy)? */
  private known(t: Trip, key: string): DriveScore | null {
    const hit = this.cache.get(t.id);
    if (hit && hit.key === key) return hit.score;
    if (!t.endedAt || !this.store) return null;
    try {
      const s = this.store.load(t.id);
      if (s && s.key === key) { this.remember(t.id, key, s.score); return s.score; }
    } catch { /* a bad stored copy is just worked out again */ }
    return null;
  }

  /** What a score depends on: a merged or edited trip gets a new end, length or towing flag. */
  private static keyOf(t: Trip): string { return `${t.endedAt ?? ''}|${t.miles}|${t.towing ? 1 : 0}`; }

  /** One trip's score: phone trips aren't scored; an open (unfinished) truck trip isn't remembered. */
  get(t: Trip): DriveScore {
    if (t.source !== 'truck') return PHONE_TRIP_SCORE;
    const key = TripScores.keyOf(t);
    const k = this.known(t, key);
    if (k) return k;
    const score = scoreDrive(this.samples(t.id), { miles: t.miles, towing: t.towing });
    if (t.endedAt) {
      this.remember(t.id, key, score);
      try { this.store?.save(t.id, key, score); } catch (e) { console.error('[trips] save score', e); }
    }
    return score;
  }

  /** Scores for a list of trips, handing the event loop back after every `chunk` trips scored fresh, and whenever SLICE_MS has gone by. */
  async many(trips: Trip[], chunk = 5): Promise<Map<number, DriveScore>> {
    const out = new Map<number, DriveScore>();
    let fresh = 0, since = Date.now();
    for (const t of trips) {
      const cached = t.source !== 'truck' || this.known(t, TripScores.keyOf(t)) !== null;
      out.set(t.id, this.get(t));
      if (cached && Date.now() - since < SLICE_MS) continue;
      if ((!cached && ++fresh % chunk === 0) || Date.now() - since >= SLICE_MS) { await breathe(); since = Date.now(); }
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
