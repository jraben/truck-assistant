// "Since last charge" (docs/drive-v2.md §3). Pure.
import { chargeEfficiency } from '../charges/pricing.ts';
import type { ChargeSession, Settings } from '../types.ts';
import type { SinceCharge } from './types.ts';

export type SinceTrip = { startedAt: string; endedAt: string | null; miles: number; cityMiles: number | null; highwayMiles: number | null };

/** The charge that counts: the most recently ended session. */
export function lastEndedCharge(sessions: ChargeSession[]): ChargeSession | null {
  let best: ChargeSession | null = null;
  for (const s of sessions) if (s.endedAt && (!best || Date.parse(s.endedAt) > Date.parse(best.endedAt!))) best = s;
  return best;
}

/**
 * Miles, kWh, mi/kWh, % used and cost per mile since `charge` ended.
 * - miles: truck trips that started at or after the charge ended.
 * - kWh: from the SoC drop when the SoC now is a real reading (CAN) and the
 *   charge's end SoC is known, and the result is believable (1-8 mi/kWh);
 *   else city miles / city mi/kWh + highway miles / highway mi/kWh (+ unsplit at city).
 * - % used: the SoC drop, or kWh as a share of the pack when estimated.
 * - cost per mile: what the charge cost per kWh that reached the pack x kWh used / miles; null without
 *   both cost and kWh. Charging loss counts: the pack got the SoC rise's share of the pack when both SoCs
 *   are known, else the kWh paid for less the loss (home or fast charging, `rate`).
 * - missed: the miles-only estimate is more than one full pack, so a charge since then
 *   was never logged. kWh, mi/kWh, % used and cost per mile are then null rather than
 *   a number like "1234% used"; miles are still true.
 */
export function sinceCharge(charge: ChargeSession, trips: SinceTrip[], now: { soc: number | null; socReal: boolean; packKwh: number; eff: { city: number; highway: number }; rate?: Settings['homeRate'] | null }): SinceCharge {
  const since = charge.endedAt!;
  const t0 = Date.parse(since);
  let miles = 0, city = 0, hwy = 0, rest = 0;
  for (const t of trips) {
    if (Date.parse(t.startedAt) < t0 || !(t.miles > 0)) continue;
    miles += t.miles;
    const c = t.cityMiles ?? 0, h = t.highwayMiles ?? 0;
    city += c; hwy += h; rest += Math.max(0, t.miles - c - h);
  }
  const est = (city + rest) / now.eff.city + hwy / now.eff.highway;
  let kwh = est, kwhSource: SinceCharge['kwhSource'] = 'miles';
  let pctUsed: number | null = now.packKwh > 0 ? (est / now.packKwh) * 100 : null;
  if (now.socReal && charge.endSoc !== null && now.soc !== null) {
    const drop = Math.max(0, charge.endSoc - now.soc);
    const k = (drop / 100) * now.packKwh;
    if (miles === 0 ? drop === 0 : k > 0 && miles / k >= 1 && miles / k <= 8) { kwh = k; kwhSource = 'soc'; pctUsed = drop; }
  }
  if (kwhSource === 'miles' && now.packKwh > 0 && est > now.packKwh) {
    return { since, sessionId: charge.id, miles: Math.round(miles * 10) / 10, kwh: null, kwhSource, miPerKwh: null, pctUsed: null, costPerMile: null, missed: true };
  }
  const perKwh = packCostPerKwh(charge, now.packKwh, now.rate ?? null);
  return {
    since, sessionId: charge.id,
    miles: Math.round(miles * 10) / 10,
    kwh: Math.round(kwh * 10) / 10,
    kwhSource,
    miPerKwh: kwh > 0 && miles > 0 ? Math.round((miles / kwh) * 100) / 100 : null,
    pctUsed: pctUsed === null ? null : Math.round(pctUsed * 10) / 10,
    costPerMile: perKwh !== null && miles > 0 ? Math.round(((perKwh * kwh) / miles) * 1000) / 1000 : null,
    missed: false,
  };
}

/** What one kWh that reached the pack cost on this charge, charging loss included; null without cost and kWh. Pure. */
export function packCostPerKwh(c: Pick<ChargeSession, 'cost' | 'kwh' | 'place' | 'startSoc' | 'endSoc'>, packKwh: number, rate: Settings['homeRate'] | null): number | null {
  if (c.cost === null || c.kwh === null || !(c.kwh > 0)) return null;
  const drawnEff = c.kwh * chargeEfficiency(c.place, rate);
  const rise = c.startSoc !== null && c.endSoc !== null && c.endSoc > c.startSoc && packKwh > 0 ? ((c.endSoc - c.startSoc) / 100) * packKwh : null;
  // The SoC rise is the pack's own count, when it's believable against what was paid for (40-100% of it).
  const intoPack = rise !== null && rise <= c.kwh && rise >= c.kwh * 0.4 ? rise : drawnEff;
  return c.cost / intoPack;
}
