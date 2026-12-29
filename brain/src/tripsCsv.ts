// Every drive as a spreadsheet: GET /api/trips.csv (the forum build's SD-card log, without the SD card). Pure.
import { chargeEfficiency } from './charges/pricing.ts';
import { packCostPerKwh } from './drive/sinceCharge.ts';
import type { DriveScore } from './drive/score.ts';
import type { ChargeSession, Settings, Trip } from './types.ts';

export const TRIP_CSV_HEADER = ['trip', 'date', 'start', 'end', 'driver', 'from', 'to', 'miles', 'minutes', 'kwh', 'mi_per_kwh', 'cost_usd', 'cost_per_mile', 'score', 'hard_brakes', 'hard_starts', 'gentle_pct', 'towing', 'source'];

const cell = (v: string | number | boolean | null | undefined): string => {
  if (v === null || v === undefined) return '';
  const s = String(v);
  // Quote anything with a comma, quote or newline; defuse a leading =, +, - or @ (spreadsheet formulas).
  const safe = /^[=+\-@]/.test(s) && typeof v === 'string' ? `'${s}` : s;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

/** kWh a trip used: the city/highway split when known, else the estimate made when it closed. */
export const tripKwh = (t: Trip): number | null =>
  t.cityKwh !== null || t.highwayKwh !== null ? (t.cityKwh ?? 0) + (t.highwayKwh ?? 0) : t.kwhEst;

/**
 * What one kWh in the pack cost when the trip started: the last charge that ended before it (charging
 * loss included), else the flat home rate grossed up for home charging loss; null when neither is known.
 */
export function perKwhAt(startedAt: string, charges: ChargeSession[], s: Pick<Settings, 'packKwh' | 'homeRate'>): number | null {
  const t0 = Date.parse(startedAt);
  let best: ChargeSession | null = null;
  for (const c of charges) {
    if (!c.endedAt || Date.parse(c.endedAt) > t0 || c.cost === null || c.kwh === null) continue;
    if (!best || Date.parse(c.endedAt) > Date.parse(best.endedAt!)) best = c;
  }
  const fromCharge = best ? packCostPerKwh(best, s.packKwh, s.homeRate) : null;
  if (fromCharge !== null) return fromCharge;
  const flat = s.homeRate.flatPerKwh;
  return flat !== null && flat !== undefined ? flat / chargeEfficiency('home', s.homeRate) : null;
}

export function tripsCsv(trips: Trip[], o: { charges: ChargeSession[]; settings: Pick<Settings, 'packKwh' | 'homeRate'>; score: (t: Trip) => DriveScore; driverName: (id: string | null) => string | null; tz?: string }): string {
  const lines = [TRIP_CSV_HEADER.join(',')];
  // The priced charges by end time, once, so each trip finds the last one before it by binary search
  // instead of walking every charge (perKwhAt still picks; it just gets that one charge).
  const priced = o.charges.filter((c) => c.endedAt && c.cost !== null && c.kwh !== null)
    .map((c) => ({ c, end: Date.parse(c.endedAt!) })).sort((a, b) => a.end - b.end);
  const lastBefore = (iso: string): ChargeSession[] => {
    const t0 = Date.parse(iso);
    let lo = 0, hi = priced.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (priced[mid].end <= t0) lo = mid + 1; else hi = mid; }
    return lo > 0 ? [priced[lo - 1].c] : [];
  };
  const local = (iso: string | null) => (iso ? new Date(iso).toLocaleString('en-US', { timeZone: o.tz, hour12: false }) : null);
  for (const t of trips) {
    const kwh = tripKwh(t);
    const per = perKwhAt(t.startedAt, lastBefore(t.startedAt), o.settings);
    const cost = kwh !== null && per !== null ? Math.round(kwh * per * 100) / 100 : null;
    const sc = o.score(t);
    lines.push([
      t.id, t.startedAt.slice(0, 10), local(t.startedAt), local(t.endedAt), o.driverName(t.driverId),
      t.from?.name ?? null, t.to?.name ?? null,
      Math.round(t.miles * 100) / 100, Math.round(t.durationS / 6) / 10,
      kwh === null ? null : Math.round(kwh * 100) / 100,
      kwh && kwh > 0 ? Math.round((t.miles / kwh) * 100) / 100 : null,
      cost, cost !== null && t.miles > 0 ? Math.round((cost / t.miles) * 1000) / 1000 : null,
      sc.score, sc.score === null ? null : sc.hardBrakes, sc.score === null ? null : sc.hardStarts, sc.gentlePct,
      t.towing ? 'yes' : 'no', t.source,
    ].map(cell).join(','));
  }
  return lines.join('\r\n') + '\r\n';
}
