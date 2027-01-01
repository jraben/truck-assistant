import { describe, expect, it } from 'vitest';
import { fullPackLine, pushSpeed, simpleRail, speedTrend, type SpeedPoint } from '../src/drive/logic.ts';

const run = (pts: [number, number | null][]): SpeedPoint[] => pts.reduce<SpeedPoint[]>((h, [t, mph]) => pushSpeed(h, t, mph), []);

describe('speed trend arrow', () => {
  it('rises and falls against the reading about 3 s ago', () => {
    expect(speedTrend(run([[0, 40], [1000, 40.5], [2000, 41], [3000, 41.5]]))).toBe('up');
    expect(speedTrend(run([[0, 40], [1000, 39.5], [2000, 39], [3000, 38.6]]))).toBe('down');
  });
  it('is nothing when steady (under 0.7 mph either way)', () => {
    expect(speedTrend(run([[0, 40], [1000, 40.2], [2000, 39.9], [3000, 40.4]]))).toBeNull();
  });
  it('is nothing until 3 s of readings, when parked, or with the speed unknown', () => {
    expect(speedTrend(run([[0, 40], [1000, 45]]))).toBeNull();
    expect(speedTrend(run([[0, 0], [3000, 0.5]]))).toBeNull();
    expect(speedTrend(run([[0, 40], [3000, null]]))).toBeNull();
    expect(speedTrend(run([[0, null], [3000, 40]]))).toBeNull();
  });
  it('a gap in the updates is not a trend; old readings are dropped', () => {
    expect(speedTrend(run([[0, 20], [9000, 40]]))).toBeNull();
    const h = run([[0, 20], [5000, 30], [10_000, 31], [14_000, 33]]);
    expect(h.map((p) => p.t)).toEqual([10_000, 14_000]);
    expect(speedTrend(h)).toBe('up');
  });
  it('ignores a repeat of the same update', () => {
    const h = run([[0, 40], [3000, 42]]);
    expect(pushSpeed(h, 3000, 50)).toBe(h);
  });
});

describe('simple mode rail', () => {
  it('keeps only the essentials, in the driver’s order', () => {
    const order = ['media', 'cams', 'drive', 'control', 'charge', 'map', '@wopr', '@settings', '@driver'];
    expect(simpleRail(order, true)).toEqual(['media', 'drive', 'charge', 'map', '@wopr', '@settings', '@driver']);
    expect(simpleRail(order, false)).toBe(order);
  });
});

describe('full pack line', () => {
  it('shows the figure, or says why not: never a made-up number', () => {
    expect(fullPackLine({ fullPack: { mi: 210, miPerKwh: 3.98, basisMi: 604, trips: 31 }, fullPackWhy: null })).toBe('Full pack ≈ 210 mi · last 604 mi');
    expect(fullPackLine({ fullPack: null, fullPackWhy: 'Not enough real driving yet' })).toMatch(/not enough real driving/);
    expect(fullPackLine(null)).toMatch(/not known/);
  });
});
