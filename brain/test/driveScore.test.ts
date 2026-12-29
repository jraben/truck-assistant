import { describe, expect, it } from 'vitest';
import { scoreDrive } from '../src/drive/score.ts';
import { packCostPerKwh } from '../src/drive/sinceCharge.ts';
import { chargeEfficiency, kwhFromSoc } from '../src/charges/pricing.ts';
import { perKwhAt, tripsCsv } from '../src/tripsCsv.ts';
import type { EnergySample } from '../src/drive/energy.ts';
import type { ChargeSession, Trip } from '../src/types.ts';

/** 2 s samples from a list of speeds. */
const run = (speeds: number[], powerKw: number | null = null): EnergySample[] =>
  speeds.map((v, i) => ({ t: new Date(Date.UTC(2026, 11, 29, 17, 0, i * 2)).toISOString(), lat: 33.4, lon: -112, altM: null, speedMph: v, powerKw, techW: null, accW: null, techMeas: false, accMeas: false }));
const cruise = (n: number, v = 40) => Array.from({ length: n }, () => v);
const ramp = (from: number, to: number, step: number) => { const o: number[] = []; for (let v = from; step > 0 ? v <= to : v >= to; v += step) o.push(v); return o; };

describe('scoreDrive', () => {
  it('a smooth drive scores high with a nothing-to-change tip', () => {
    const s = scoreDrive(run([...ramp(0, 40, 4), ...cruise(200), ...ramp(40, 0, -4)]), { miles: 5 });
    expect(s.hardBrakes).toBe(0);
    expect(s.hardStarts).toBe(0);
    expect(s.score).toBeGreaterThanOrEqual(90);
  });
  it('counts one hard stop per stretch, not per sample, and coaches regen', () => {
    const s = scoreDrive(run([...ramp(0, 40, 4), ...cruise(100), 40, 22, 4, 0, ...ramp(0, 40, 4), ...cruise(100)]), { miles: 3 });
    expect(s.hardBrakes).toBe(1);
    expect(s.tips[0]).toMatch(/regen/);
    expect(s.score!).toBeLessThan(85);
  });
  it('quick starts count', () => {
    const s = scoreDrive(run([0, 15, 30, ...cruise(150, 30)]), { miles: 2 });
    expect(s.hardStarts).toBe(1);
  });
  it('is not scored when towing, short, or without speeds', () => {
    expect(scoreDrive(run(cruise(100)), { miles: 5, towing: true })).toMatchObject({ score: null, why: expect.stringMatching(/Towing/) });
    expect(scoreDrive(run(cruise(100)), { miles: 0.3 }).score).toBeNull();
    expect(scoreDrive(run(cruise(10)), { miles: 1 }).score).toBeNull();
  });
  it('measures regen only when pack power was recorded', () => {
    expect(scoreDrive(run(cruise(100)), { miles: 1 }).regenKwh).toBeNull();
    expect(scoreDrive(run(cruise(100), -18), { miles: 1 }).regenKwh).toBeCloseTo(1, 1);
  });
});

const charge = (p: Partial<ChargeSession>): ChargeSession => ({ id: 1, startedAt: '2026-12-28T05:00:00Z', endedAt: '2026-12-28T09:00:00Z', place: 'home', network: null, stationName: null, lat: null, lon: null, kwh: 20, cost: 2, costSource: 'home-rate', startSoc: null, endSoc: null, maxKw: null, note: null, source: 'detected', driverId: null, simulated: false, ...p });

describe('charging loss', () => {
  it('defaults to 10% home and 6% fast, and follows Settings', () => {
    expect(chargeEfficiency('home', null)).toBeCloseTo(0.9);
    expect(chargeEfficiency('public', null)).toBeCloseTo(0.94);
    expect(chargeEfficiency('home', { homeLossPct: 15 })).toBeCloseTo(0.85);
    expect(kwhFromSoc(20, 80, 50, chargeEfficiency('home', { homeLossPct: 20 }))).toBeCloseTo(37.5);
  });
  it('costs a kWh in the pack more than a kWh paid for', () => {
    // $2 for 20 kWh at the wall, no SoCs: 18 kWh reached the pack.
    expect(packCostPerKwh(charge({}), 52.7, null)).toBeCloseTo(2 / 18);
    // A fast charge: 6% loss.
    expect(packCostPerKwh(charge({ place: 'public', kwh: 30, cost: 12 }), 52.7, null)).toBeCloseTo(12 / (30 * 0.94));
    // Both SoCs known and believable: the pack's own count wins.
    expect(packCostPerKwh(charge({ startSoc: 50, endSoc: 80 }), 50, null)).toBeCloseTo(2 / 15);
    expect(packCostPerKwh(charge({ cost: null }), 50, null)).toBeNull();
  });
  it('prices a trip from the last charge before it, else the flat home rate plus loss', () => {
    const rate = { flatPerKwh: 0.12, tou: [], fixedPerSession: 0 };
    expect(perKwhAt('2026-12-29T17:00:00Z', [charge({})], { packKwh: 52.7, homeRate: rate })).toBeCloseTo(2 / 18);
    expect(perKwhAt('2026-12-27T17:00:00Z', [charge({})], { packKwh: 52.7, homeRate: rate })).toBeCloseTo(0.12 / 0.9);
  });
});

describe('tripsCsv', () => {
  it('writes one row per trip with cost and score, quoting and defusing text', () => {
    const t = { id: 7, startedAt: '2026-12-29T17:00:00Z', endedAt: '2026-12-29T17:20:00Z', miles: 10, durationS: 1200, startSoc: null, endSoc: null, kwhEst: 3, start: null, end: null, driverId: 'jeff', source: 'truck', from: { stopId: 1, name: 'Home, AZ' }, to: { stopId: 2, name: '=cmd' }, cityMiles: null, highwayMiles: null, cityKwh: null, highwayKwh: null, simulated: false, towing: false } as unknown as Trip;
    const csv = tripsCsv([t], { charges: [charge({})], settings: { packKwh: 52.7, homeRate: { flatPerKwh: null, tou: [], fixedPerSession: 0 } }, score: () => ({ score: 64, why: null, hardStarts: 1, hardBrakes: 0, gentlePct: 88.2, regenKwh: null, tips: [] }), driverName: () => 'Jeff', tz: 'America/Phoenix' });
    const [head, row] = csv.trim().split('\r\n');
    expect(head.split(',')).toContain('cost_per_mile');
    expect(row).toContain('"Home, AZ"');
    expect(row).toContain("'=cmd");
    expect(row).toContain(',0.33,'); // 3 kWh x $2/18 kWh
    expect(row).toContain(',64,0,1,88.2,no,truck');
  });
});
