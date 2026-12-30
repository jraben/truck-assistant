import { describe, expect, it } from 'vitest';
import { PHONE_TRIP_SCORE, TripScores } from '../src/tripScores.ts';
import { tripsCsv } from '../src/tripsCsv.ts';
import type { EnergySample } from '../src/drive/energy.ts';
import type { ChargeSession, Trip } from '../src/types.ts';

const samples = (n: number): EnergySample[] =>
  Array.from({ length: n }, (_, i) => ({ t: new Date(Date.UTC(2026, 11, 29, 17, 0, i * 2)).toISOString(), lat: 33.4, lon: -112, altM: null, speedMph: 40, powerKw: null, techW: null, accW: null, techMeas: false, accMeas: false }));
const trip = (id: number, over: Partial<Trip> = {}): Trip => ({
  id, startedAt: `2026-12-${String(10 + (id % 18)).padStart(2, '0')}T17:00:00.000Z`, endedAt: '2026-12-29T17:10:00.000Z', miles: 5, durationS: 600,
  source: 'truck', towing: false, driverId: null, from: null, to: null, cityKwh: null, highwayKwh: null, kwhEst: 1.5, ...over,
} as Trip);

describe('TripScores', () => {
  it('scores a finished trip once and reuses it', () => {
    let reads = 0;
    const s = new TripScores(() => { reads++; return samples(200); });
    const a = s.get(trip(1));
    const b = s.get(trip(1));
    expect(reads).toBe(1);
    expect(b).toBe(a);
    expect(a.score).not.toBeNull();
  });
  it('scores again when the trip changed (merged, longer, towing)', () => {
    let reads = 0;
    const s = new TripScores(() => { reads++; return samples(200); });
    s.get(trip(1));
    s.get(trip(1, { miles: 9 }));
    expect(reads).toBe(2);
  });
  it('does not read samples for phone trips, and does not remember an open trip', () => {
    let reads = 0;
    const s = new TripScores(() => { reads++; return samples(200); });
    expect(s.get(trip(1, { source: 'phone' } as Partial<Trip>))).toBe(PHONE_TRIP_SCORE);
    s.get(trip(2, { endedAt: null }));
    s.get(trip(2, { endedAt: null }));
    expect(reads).toBe(2);
  });
  it('many() hands the event loop back while scoring a long history', async () => {
    const s = new TripScores(() => samples(200));
    let ticks = 0;
    const timer = setInterval(() => ticks++, 0);
    const trips = Array.from({ length: 40 }, (_, i) => trip(i + 1));
    const out = await s.many(trips, 5);
    clearInterval(timer);
    expect(out.size).toBe(40);
    expect(ticks).toBeGreaterThan(0);
  });
  it('once() shares one build between overlapping requests', async () => {
    const s = new TripScores(() => samples(10));
    let builds = 0;
    const make = async () => { builds++; await new Promise((r) => setTimeout(r, 10)); return 'csv'; };
    const [a, b] = await Promise.all([s.once('k', make), s.once('k', make)]);
    expect([a, b]).toEqual(['csv', 'csv']);
    expect(builds).toBe(1);
    await s.once('k', make);
    expect(builds).toBe(2);
  });
});

/** One CSV line's cells (quoted cells may hold commas). */
const cells = (l: string) => (l.match(/("(?:[^"]|"")*"|[^,]*)(,|$)/g) ?? []).map((c) => c.replace(/,$/, '')).slice(0, -1);

describe('tripsCsv pricing', () => {
  it('prices each trip from the last priced charge that ended before it', () => {
    const charge = (id: number, end: string, cost: number): ChargeSession =>
      ({ id, startedAt: end, endedAt: end, kwh: 10, cost, location: 'home' } as unknown as ChargeSession);
    const charges = [charge(2, '2026-12-20T00:00:00Z', 4), charge(1, '2026-12-05T00:00:00Z', 1), charge(3, '2026-12-25T00:00:00Z', 9)];
    const settings = { packKwh: 60, homeRate: { flatPerKwh: null } } as never;
    const csv = tripsCsv([trip(1, { startedAt: '2026-12-21T00:00:00Z' }), trip(2, { startedAt: '2026-12-01T00:00:00Z' })],
      { charges, settings, score: () => PHONE_TRIP_SCORE, driverName: () => null });
    const rows = csv.trim().split('\r\n').slice(1).map(cells);
    const cost = (r: string[]) => r[11];
    expect(cost(rows[0])).not.toBe(''); // after charge 2 (Dec 20), not charge 3 (Dec 25)
    expect(cost(rows[1])).toBe(''); // before any charge, no flat rate
    const costAfter = (end: string) => tripsCsv([trip(1, { startedAt: '2026-12-21T00:00:00Z' })],
      { charges: [charge(9, end, 4)], settings, score: () => PHONE_TRIP_SCORE, driverName: () => null }).trim().split('\r\n').map(cells)[1][11];
    expect(cost(rows[0])).toBe(costAfter('2026-12-20T00:00:00Z'));
  });
});

describe('TripScores store', () => {
  it('keeps a finished trip\'s score across a restart, and rescoring an edited trip', () => {
    const saved = new Map<number, { key: string; score: ReturnType<TripScores['get']> }>();
    const store = { load: (id: number) => saved.get(id) ?? null, save: (id: number, key: string, score: ReturnType<TripScores['get']>) => { saved.set(id, { key, score }); } };
    let reads = 0;
    const read = () => { reads++; return samples(200); };
    new TripScores(read, 100, store).get(trip(1));
    expect(reads).toBe(1);
    // A new instance (the brain restarted) uses the stored copy.
    new TripScores(read, 100, store).get(trip(1));
    expect(reads).toBe(1);
    // A trip that changed (merged: longer) is scored again.
    new TripScores(read, 100, store).get(trip(1, { miles: 9 }));
    expect(reads).toBe(2);
    // Open trips are never stored.
    new TripScores(read, 100, store).get(trip(2, { endedAt: null }));
    expect(saved.has(2)).toBe(false);
  });
});
