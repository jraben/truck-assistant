// State of charge until CAN is known: a manual anchor (the slider) that decays
// by GPS miles / efficiency / pack size. Unknown stays null; nothing is guessed.

export type SocSource = 'manual' | 'estimate' | 'can';

export const clampSoc = (v: number) => Math.max(0, Math.min(100, v));

/** SoC after driving `miles`: miles / (mi/kWh) is kWh used, as a share of the pack. */
export function socAfterMiles(soc: number, miles: number, effMiPerKwh: number, packKwh: number): number {
  if (!(effMiPerKwh > 0) || !(packKwh > 0) || !(miles > 0)) return soc;
  return clampSoc(soc - (miles / effMiPerKwh / packKwh) * 100);
}

/** Range = soc% x packKwh x efficiency. Null in, null out. */
export function rangeMi(soc: number | null, packKwh: number, effMiPerKwh: number): number | null {
  if (soc === null || !(packKwh > 0) || !(effMiPerKwh > 0)) return null;
  return (soc / 100) * packKwh * effMiPerKwh;
}

/** Percent of pack used to cover `miles` (for reachability). */
export function socForMiles(miles: number, effMiPerKwh: number, packKwh: number): number {
  return (miles / effMiPerKwh / packKwh) * 100;
}

export type SocSnapshot = { value: number | null; source: SocSource | null; updatedAt: string | null };
export type SocChange = { prev: number | null; next: number; source: SocSource; prevAt: string | null; at: string };

export class SocModel {
  value: number | null = null;
  source: SocSource | null = null;
  updatedAt: string | null = null;
  /** When the value last moved by an anchor (manual/CAN) or a whole-percent step. */
  private onAnchor?: (c: SocChange) => void;
  /** The low point live readings are measured from, and whether a charge is under way (setCanLive). */
  private live: { value: number; at: string } | null = null;
  private rising = false;

  constructor(init?: SocSnapshot, onAnchor?: (c: SocChange) => void) {
    if (init && typeof init.value === 'number' && Number.isFinite(init.value)) {
      this.value = clampSoc(init.value);
      // A value carried over a restart is no longer a fresh reading.
      this.source = init.source === 'can' || init.source === 'manual' || init.source === 'estimate' ? 'estimate' : null;
      this.updatedAt = init.updatedAt;
      // The truck's own last reading: a higher one after a restart was a charge.
      if (init.source === 'can' && init.updatedAt) this.live = { value: this.value, at: init.updatedAt };
    }
    this.onAnchor = onAnchor;
  }

  setManual(v: number, now = new Date()) { this.live = null; this.rising = false; this.anchor(v, 'manual', now); }
  setCan(v: number, now = new Date()) { this.anchor(v, 'can', now); }

  /**
   * A reading straight from the truck, every couple of seconds. The value moves
   * each time, but listeners hear only of a rise: once it reaches 2 points (a
   * charge began), then each further step of it. One reading at a time would
   * never look like a charge. The first reading after a guess tells us nothing
   * about charging, so it only sets the start point.
   */
  setCanLive(v: number, now = new Date()) {
    if (!Number.isFinite(v)) return;
    const next = clampSoc(Math.round(v * 10) / 10), at = now.toISOString();
    this.value = next; this.source = 'can'; this.updatedAt = at;
    const from = this.live;
    if (!from) { this.live = { value: next, at }; return; }
    if (next <= from.value) {
      // While charging, a flicker down of under a point is rounding, not driving.
      if (!this.rising || next < from.value - 1) { this.live = { value: next, at }; this.rising = false; }
      return;
    }
    if (!this.rising && next - from.value < 2) return;
    this.rising = true;
    this.live = { value: next, at };
    this.onAnchor?.({ prev: from.value, next, source: 'can', prevAt: from.at, at });
  }

  /** The truck stopped answering: carry on from its last reading as an estimate. */
  canLost() { if (this.source === 'can') this.source = 'estimate'; }

  private anchor(v: number, source: SocSource, now: Date) {
    if (!Number.isFinite(v)) return;
    const prev = this.value, prevAt = this.updatedAt;
    this.value = clampSoc(Math.round(v * 10) / 10);
    this.source = source;
    this.updatedAt = now.toISOString();
    this.onAnchor?.({ prev, next: this.value, source, prevAt, at: this.updatedAt });
  }

  /** Decay by driven miles. A CAN reading is never overridden by the model. */
  addMiles(miles: number, effMiPerKwh: number, packKwh: number, now = new Date(), opts: { canFollows?: boolean } = {}) {
    // canFollows (DEMO): the simulated truck has no CAN bus, so its "CAN" reading follows the miles instead.
    if (this.value === null || (this.source === 'can' && !opts.canFollows) || !(miles > 0)) return;
    const next = socAfterMiles(this.value, miles, effMiPerKwh, packKwh);
    if (next === this.value) return;
    this.value = next;
    if (!(opts.canFollows && this.source === 'can')) this.source = 'estimate';
    this.updatedAt = now.toISOString();
  }

  snapshot(): SocSnapshot { return { value: this.value, source: this.source, updatedAt: this.updatedAt }; }
}
