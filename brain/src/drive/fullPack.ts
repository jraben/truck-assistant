// How far a full pack goes, from the truck's own recent driving (the forum build's
// "last ~600 miles" figure). One efficiency number guesses; this one follows how
// the truck has actually been driven and gets better the more it is driven. Pure.
import { tripKwh } from '../tripsCsv.ts';
import type { Trip } from '../types.ts';
import { plausible } from './range.ts';

/** Look back over about this many miles of driving. */
export const FULL_PACK_BASIS_MI = 600;
/** Under this many usable miles the figure would be a guess: say so instead. */
export const FULL_PACK_MIN_MI = 50;

export type FullPack = { mi: number; miPerKwh: number; basisMi: number; trips: number };

/** Only finished, real (not SIM=1) truck trips with a believable kWh count. */
const usable = (t: Trip): { miles: number; kwh: number } | null => {
  if (t.source !== 'truck' || t.simulated || !t.endedAt) return null;
  const kwh = tripKwh(t);
  return kwh !== null && plausible(t.miles, kwh) ? { miles: t.miles, kwh } : null;
};

/**
 * `trips` newest first. Walks back until about 600 miles are covered and divides
 * those miles by the kWh they used. null when there isn't enough real driving yet.
 */
export function fullPackRange(trips: Trip[], packKwh: number): FullPack | null {
  if (!(packKwh > 0)) return null;
  let miles = 0, kwh = 0, n = 0;
  for (const t of trips) {
    if (miles >= FULL_PACK_BASIS_MI) break;
    const u = usable(t);
    if (!u) continue;
    miles += u.miles; kwh += u.kwh; n++;
  }
  if (miles < FULL_PACK_MIN_MI || !(kwh > 0)) return null;
  const eff = miles / kwh;
  return { mi: Math.round(packKwh * eff), miPerKwh: Math.round(eff * 100) / 100, basisMi: Math.round(miles), trips: n };
}

/** Why there's no figure, in words (null figure only). */
export function fullPackWhy(trips: Trip[]): string {
  const real = trips.filter((t) => usable(t));
  if (!real.length) return 'Not enough real driving yet: it needs about 50 miles of truck trips';
  const mi = Math.round(real.reduce((n, t) => n + t.miles, 0));
  return `Not enough real driving yet: ${mi} of about ${FULL_PACK_MIN_MI} miles`;
}
