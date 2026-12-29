// Drive score and coaching, after each drive (from the forum's "Slate Eco Dash", 2026-12).
// Works before the CAN bus is wired: hard starts and hard braking come from the 2 s
// speed samples (trip_samples), which the GPS fills. With pack power (CAN or the truck
// box), regen is measured too. Pure: no IO.
import type { EnergySample } from './energy.ts';

/** Below this many miles there's nothing to coach on (the forum build's "tips start after half a mile"). */
export const SCORE_MIN_MI = 0.5;
/** mph per second. 1 g is 21.9 mph/s. Hard: ~0.3 g speeding up, ~0.35 g slowing down. */
export const HARD_START_MPHS = 6.5;
export const HARD_BRAKE_MPHS = 7.5;
/** Gentle: under ~0.12 g either way. */
export const GENTLE_MPHS = 2.6;
/** Pairs of samples further apart than this (a GPS gap) aren't used. */
const MAX_GAP_S = 6;

export type DriveScore = {
  /** 0-100: 50 is a good everyday drive, 100 the smoothest possible. Null when not scored (`why`). */
  score: number | null;
  why: string | null;
  hardStarts: number;
  hardBrakes: number;
  /** % of the time the speed was changing gently (or steady). */
  gentlePct: number | null;
  /** kWh the motor put back while slowing, when pack power was measured; else null. */
  regenKwh: number | null;
  /** Up to three short tips, most useful first. */
  tips: string[];
};

const r1 = (v: number) => Math.round(v * 10) / 10;

/**
 * Score one drive.
 * - Not scored: under SCORE_MIN_MI, towing (trailer mode: braking and starts are heavier on
 *   purpose), or fewer than ~1 minute of speed samples.
 * - Score: 85, less 12 per hard brake and 8 per hard start per 10 miles, less 1.5 per point the
 *   gentle share falls under 95% (plus 3 per point above it). A drive with one hard stop in 10 mi
 *   and 85% gentle lands near 58; only no hard events and all-gentle reaches 100.
 */
export function scoreDrive(samples: EnergySample[], o: { miles: number; towing?: boolean }): DriveScore {
  const none = (why: string): DriveScore => ({ score: null, why, hardStarts: 0, hardBrakes: 0, gentlePct: null, regenKwh: null, tips: [] });
  if (o.towing) return none('Towing: not scored');
  if (!(o.miles >= SCORE_MIN_MI)) return none('Under half a mile: not scored');
  const pts = samples.filter((s) => s.speedMph !== null && Number.isFinite(s.speedMph)).map((s) => ({ t: Date.parse(s.t) / 1000, v: s.speedMph as number, kw: s.powerKw }));
  let hardStarts = 0, hardBrakes = 0, gentleS = 0, totalS = 0, regenKwh = 0, powerSeen = false;
  let inStart = false, inBrake = false;
  for (let i = 1; i < pts.length; i++) {
    const dt = pts[i].t - pts[i - 1].t;
    if (!(dt > 0) || dt > MAX_GAP_S) { inStart = inBrake = false; continue; }
    const a = (pts[i].v - pts[i - 1].v) / dt;
    // Parked or crawling in a lot: neither counts toward smoothness.
    if (Math.max(pts[i].v, pts[i - 1].v) >= 3) { totalS += dt; if (Math.abs(a) <= GENTLE_MPHS) gentleS += dt; }
    // One event per hard stretch, however many samples it spans.
    if (a >= HARD_START_MPHS) { if (!inStart) hardStarts++; inStart = true; } else inStart = false;
    if (a <= -HARD_BRAKE_MPHS) { if (!inBrake) hardBrakes++; inBrake = true; } else inBrake = false;
    const kw = pts[i].kw;
    if (kw !== null && kw !== undefined && Number.isFinite(kw)) { powerSeen = true; if (kw < 0) regenKwh += (-kw * dt) / 3600; }
  }
  if (totalS < 60) return none('Not enough speed readings: not scored');
  const per10 = 10 / Math.max(o.miles, 1);
  const gentlePct = (gentleS / totalS) * 100;
  const raw = 85 + 3 * Math.max(0, gentlePct - 95) - 1.5 * Math.max(0, 95 - gentlePct) - 12 * hardBrakes * per10 - 8 * hardStarts * per10;
  const score = Math.round(Math.max(0, Math.min(100, raw)));
  const tips: string[] = [];
  if (hardBrakes > 0) tips.push(`${hardBrakes} hard ${hardBrakes === 1 ? 'stop' : 'stops'}: lift off earlier and let regen slow the truck (one-pedal), it puts the energy back in the pack.`);
  if (hardStarts > 0) tips.push(`${hardStarts} quick ${hardStarts === 1 ? 'start' : 'starts'}: easing off the line saves range and tires.`);
  if (gentlePct < 80) tips.push('Lots of speed changes: leave more room ahead so you can hold a steady speed.');
  if (!tips.length) tips.push(score >= 90 ? 'Smooth drive. Nothing to change.' : 'Good drive: steady speed and gentle stops.');
  return { score, why: null, hardStarts, hardBrakes, gentlePct: r1(gentlePct), regenKwh: powerSeen ? Math.round(regenKwh * 100) / 100 : null, tips: tips.slice(0, 3) };
}
