// A full pack's miles from the truck's own recent driving (drive/fullPack.ts).
import { describe, expect, it } from 'vitest';
import { FULL_PACK_BASIS_MI, fullPackRange, fullPackWhy } from '../src/drive/fullPack.ts';
import type { Trip } from '../src/types.ts';

let n = 0;
const trip = (miles: number, kwh: number | null, extra: Partial<Trip> = {}): Trip => ({
  id: ++n, startedAt: '2026-12-01T10:00:00.000Z', endedAt: '2026-12-01T11:00:00.000Z', miles, durationS: 3600,
  startSoc: null, endSoc: null, kwhEst: kwh, start: { lat: 0, lon: 0 }, end: null, driverId: 'jeff', source: 'truck',
  from: null, to: null, cityMiles: null, highwayMiles: null, cityKwh: null, highwayKwh: null, simulated: false, ...extra,
});

describe('full pack from recent driving', () => {
  it('divides recent miles by the kWh they used and scales to the pack', () => {
    const r = fullPackRange([trip(100, 30), trip(100, 25)], 52.7);
    expect(r).toEqual({ mi: Math.round(52.7 * (200 / 55)), miPerKwh: 3.64, basisMi: 200, trips: 2 });
  });
  it('prefers the measured city/highway split over the estimate', () => {
    const r = fullPackRange([trip(80, 40, { cityKwh: 10, highwayKwh: 10 })], 50)!;
    expect(r.miPerKwh).toBe(4);
  });
  it('stops once about 600 miles are covered (newest first)', () => {
    const recent = Array.from({ length: 7 }, () => trip(100, 25));   // 4 mi/kWh
    const old = Array.from({ length: 10 }, () => trip(100, 50));     // 2 mi/kWh, long ago
    const r = fullPackRange([...recent, ...old], 50)!;
    expect(r.basisMi).toBe(FULL_PACK_BASIS_MI);
    expect(r.trips).toBe(6);
    expect(r.miPerKwh).toBe(4);
  });
  it('leaves out simulated, phone, open and implausible trips', () => {
    const r = fullPackRange([
      trip(500, 100, { simulated: true }), trip(500, 100, { source: 'phone' }), trip(500, 100, { endedAt: null }),
      trip(500, 1), trip(500, null), trip(60, 20),
    ], 50)!;
    expect(r.trips).toBe(1);
    expect(r.basisMi).toBe(60);
  });
  it('is null, with a reason, under about 50 miles: never a made-up figure', () => {
    expect(fullPackRange([], 50)).toBeNull();
    expect(fullPackRange([trip(30, 10)], 50)).toBeNull();
    expect(fullPackWhy([])).toMatch(/Not enough real driving yet/);
    expect(fullPackWhy([trip(30, 10)])).toMatch(/30 of about 50/);
    expect(fullPackRange([trip(100, 25)], 0)).toBeNull();
  });
});
