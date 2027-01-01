// Pure Drive-screen rules (tested in ui/test/drive.test.ts).
import type { DriveState, DriverDrive } from '../../../brain/src/drive/types.ts';
import type { State } from '../../../brain/src/types.ts';

export type CardId = 'np' | 'since' | 'trip' | 'tilt' | 'goal';

/**
 * Which context cards, in order (at most 3; the truck in the middle already
 * shows the tilt): tilt first only when it warns; moving = media, since
 * charge, the truck-payoff goal; parked = since charge, the goal, media.
 * The trip card fills a slot one of those leaves empty. `goal`: there is a
 * payoff goal to show (asked back on Drive 2026-11-11, moving too).
 */
export function pickCards(s: State | null, playing: boolean, goal = false): CardId[] {
  const moving = !!s?.drive?.lockout.locked;
  const lvl = s?.drive?.tilt.level;
  const out: CardId[] = [];
  if (lvl === 'warn' || lvl === 'danger') out.push('tilt');
  const rest: CardId[] = moving ? ['np', 'since', 'goal', 'trip'] : ['since', 'goal', 'np', 'trip'];
  for (const c of rest) {
    if (c === 'np' && !playing) continue;
    if (c === 'trip' && !s?.trip) continue;
    if (c === 'goal' && !goal) continue;
    out.push(c);
  }
  return out.slice(0, 3);
}

/** Over the limit by more than the driver's tolerance, with their warning on. */
export function overLimit(mph: number | null, limit: number | null, dd: DriverDrive): boolean {
  return dd.overLimitWarn && mph !== null && limit !== null && mph > limit + dd.overLimitMph;
}

/** The tilt card shows the owner's photo while parked (under 1 mph) and level enough; moving or steep, the live drawing returns. */
export function showTruckPhoto(s: State | null, hasPhoto: boolean): boolean {
  if (!hasPhoto) return false;
  const mph = s?.speedMph ?? 0;
  const lvl = s?.drive?.tilt.level ?? null;
  return mph < 1 && !s?.drive?.lockout.locked && lvl !== 'warn' && lvl !== 'danger';
}

// ---- drive power (the power ring) -------------------------------------------------------
// Until the CAN bus reports the motor's real kW, the power ring shows an estimate
// worked out from speed and how fast it is changing: rolling resistance, air drag and
// the force to speed up, at the wheels, then to the battery. Labelled an estimate.
const MASS_KG = 1750;          // the truck plus a driver
const CRR = 0.012, CDA = 1.0, AIR = 1.2, G = 9.81;
const DRIVE_EFF = 0.88, REGEN_EFF = 0.65;
export const RING_OUT_KW = 150, RING_REGEN_KW = 60;

/** Battery kW: positive = power out, negative = regen. Pure (tested). */
export function estimateDriveKw(mph: number, accelMps2: number): number {
  const v = Math.max(0, mph) * 0.44704;
  if (v < 0.3 && accelMps2 <= 0) return 0;
  const f = (v > 0.3 ? CRR * MASS_KG * G : 0) + 0.5 * AIR * CDA * v * v + MASS_KG * accelMps2;
  const wheelKw = (f * v) / 1000;
  const kw = wheelKw >= 0 ? wheelKw / DRIVE_EFF : wheelKw * REGEN_EFF;
  return Math.max(-RING_REGEN_KW, Math.min(RING_OUT_KW, kw));
}

/**
 * The scene inside the power ring, one per preset theme; a theme of the owner's
 * own gets the road. Pure (tested).
 */
export const RING_MOTIFS = ['night', 'day', 'toolbox', 'synthwave', 'forest', 'tarpit', 'radar', 'sketch', 'atomic', 'glass-night', 'glass-day', 'road'] as const;
export type RingMotif = (typeof RING_MOTIFS)[number];
export function ringMotif(themeId: string | undefined): RingMotif {
  switch (themeId) {
    case 'night': return 'night';
    case 'day': return 'day';
    case 'toolbox-red': return 'toolbox';
    case 'synthwave': return 'synthwave';
    case 'mint-emerald': return 'forest';
    case 'tar-pit': return 'tarpit';
    case 'wopr': return 'radar';
    case 'clean-slate': return 'sketch';
    case 'bel-air': return 'atomic';
    case 'glass-night': return 'glass-night';
    case 'glass-day': return 'glass-day';
    default: return 'road';
  }
}

/** Seconds per loop for the scenes that move with the truck (road, grid, gears); null = stopped. Stepped so a small speed change doesn't restart the loop. Pure. */
export function motionSeconds(mph: number | null): number | null {
  if (mph === null || mph < 2) return null;
  const step = Math.max(5, Math.round(mph / 5) * 5);
  return Math.max(0.35, Math.min(4, Math.round((90 / step) * 10) / 10));
}

// ── Speed trend (the ▲/▼ by the digital speed) ───────────────────────────────
// A forum poster wanted an analog speedo mostly to see whether speed is climbing
// or dropping on a hill. This gives the digital one that: today's speed against
// the reading about 3 s ago, from the live updates the screen already gets.

export type SpeedPoint = { t: number; mph: number | null };
export type SpeedTrend = 'up' | 'down' | null;
/** Compare with the reading at least this old… */
export const TREND_MS = 3000;
/** …but not older than this: a gap in the updates is not a trend. */
export const TREND_MAX_MS = 8000;
/** Less change than this is steady (GPS speed wobbles by a few tenths). */
export const TREND_MPH = 0.7;

/** Add a reading (newest last), dropping ones too old to matter. A repeat of the same `t` is ignored. Pure. */
export function pushSpeed(hist: SpeedPoint[], t: number, mph: number | null): SpeedPoint[] {
  if (hist.length && hist[hist.length - 1].t >= t) return hist;
  return [...hist.filter((p) => t - p.t <= TREND_MAX_MS), { t, mph }];
}

/** Rising, falling or nothing: nothing when steady, parked, or the speed (now or then) is unknown. Pure. */
export function speedTrend(hist: SpeedPoint[]): SpeedTrend {
  const cur = hist[hist.length - 1];
  if (!cur || cur.mph === null) return null;
  let ref: SpeedPoint | null = null;
  for (let i = hist.length - 2; i >= 0; i--) if (cur.t - hist[i].t >= TREND_MS) { ref = hist[i]; break; }
  if (!ref || ref.mph === null || cur.t - ref.t > TREND_MAX_MS) return null;
  if (cur.mph < 1 && ref.mph < 1) return null;
  const d = cur.mph - ref.mph;
  return d >= TREND_MPH ? 'up' : d <= -TREND_MPH ? 'down' : null;
}

// ── Simple mode (per driver, Settings › Drive) ───────────────────────────────
// The forum build's "Lite" version, after a driver said the full one was too much:
// the Drive screen shows only speed, charge, range and the next stop, and the rail
// or dock keeps only these. Settings stays so simple mode can be turned off again.
export const SIMPLE_RAIL = ['drive', 'map', 'media', 'charge', '@wopr', '@sim', '@settings', '@driver'];
export const simpleRail = (order: string[], simple: boolean): string[] => (simple ? order.filter((id) => SIMPLE_RAIL.includes(id)) : order);

/**
 * "Full pack ≈ 210 mi · last 600 mi": a full charge's miles from recent real trips
 * (brain drive/fullPack.ts). Without enough driving it says so; never a made-up number. Pure.
 */
export function fullPackLine(d: Pick<DriveState, 'fullPack' | 'fullPackWhy'> | null | undefined): string {
  const f = d?.fullPack ?? null;
  if (!f) return d ? 'Full pack: not enough real driving yet' : 'Full pack: not known yet';
  return `Full pack ≈ ${f.mi} mi · last ${f.basisMi} mi`;
}
