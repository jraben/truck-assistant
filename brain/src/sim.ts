// SIM=1: a truck on a desk. Drives a loop around Phoenix and speaks the same
// truck-box topics and GPS fixes as the real hardware, so everything downstream
// runs the real code path.
//
// Two modes. `auto` is the self-driving loop (park, reverse out, drive a leg,
// arrive, repeat). `manual` is the test panel (/api/sim, ui/src/sim/): gear,
// ignition, target speed, which leg, sensor overrides, and a tow-away for the
// theft alert. Either way the brain only ever sees truck-box topics and fixes.
import { bearingDeg, haversineMi, type LatLon } from './geo.ts';
import type { GpsFix } from './gps.ts';
import { SIM_OBD, type SimObd } from './obd/simEcu.ts';
import { SIM_ROADS } from './simRoads.ts';

type Leg = LatLon[];

/** Home (Arcadia) -> Tempe -> downtown -> home, along real streets (simRoads.ts,
 *  baked by scripts/bake-sim-roads.mjs). Each leg ends at a stop. */
export const SIM_ROUTE: Leg[] = SIM_ROADS.map((r) => r.pts.map(([lat, lon]) => ({ lat, lon })));
export const SIM_HOME = SIM_ROUTE[0][0];
export const SIM_LEG_NAMES = SIM_ROADS.map((r) => r.name);

/** The road's speed from point `seg` of a leg to the next (mph). */
export function roadMph(leg: number, seg: number): number {
  const pts = SIM_ROADS[leg].pts;
  return pts[Math.min(seg, pts.length - 2)][2];
}

/** Corner speeds per point: how fast the turn at each point can be taken (mph),
 *  from the change of heading over the ~20 m either side. Pure (tested). */
export function cornerMph(leg: LatLon[]): number[] {
  const out = leg.map(() => Infinity);
  const reach = 20 / 1609.344;
  for (let i = 1; i < leg.length - 1; i++) {
    let a = i - 1; while (a > 0 && haversineMi(leg[a], leg[i]) < reach) a--;
    let b = i + 1; while (b < leg.length - 1 && haversineMi(leg[i], leg[b]) < reach) b++;
    if (haversineMi(leg[a], leg[i]) < 0.003 || haversineMi(leg[i], leg[b]) < 0.003) continue; // too short to read a heading
    const turn = Math.abs(((bearingDeg(leg[i], leg[b]) - bearingDeg(leg[a], leg[i]) + 540) % 360) - 180);
    out[i] = turn > 60 ? 12 : turn > 35 ? 20 : turn > 20 ? 30 : Infinity;
  }
  return out;
}
const CORNERS = SIM_ROUTE.map(cornerMph);

/** Ambient light for the brightness loop: a day curve from the local clock, with passing shade. */
export function simLux(now: Date, t: number): number {
  const h = now.getHours() + now.getMinutes() / 60;
  const sun = Math.max(0, Math.sin(((h - 6) / 13) * Math.PI));
  const shade = 0.55 + 0.45 * Math.abs(Math.sin(t / 37));
  return Math.round(2 + 30_000 * sun ** 1.5 * shade);
}

type Phase = 'parked' | 'reverse' | 'drive' | 'arrived';
const PHASE_S: Record<Exclude<Phase, 'drive'>, number> = { parked: 200, reverse: 5, arrived: 12 };

export type SimGear = 'park' | 'reverse' | 'drive';
export type Wheel = 'fl' | 'fr' | 'rl' | 'rr';
/** The test panel's controls. */
export type SimControl = {
  mode: 'auto' | 'manual';
  gear: SimGear;
  ignition: boolean;
  targetMph: number;          // in drive
  loop: boolean;              // at the end of a leg, carry on with the next one (else stop there)
  cabinF: number | null;      // overrides; null = the normal curve
  auxV: number | null;
  lowTire: Wheel | null;      // that tire reads 22 psi
  switches: boolean[];        // the Five Switch, 1–5
  obd: SimObd;                // how the simulated OBD port behaves (the brain runs the reader)
  signal: 'left' | 'right' | 'hazard' | null; // the turn-signal stalk
  /** A fault code the truck has stored, reported as if a truck-box OBD reader were fitted while the OBD port is on. */
  dtc?: string | null;
};
/** Plugged in: what kind of charger, its power, where to stop, and how much faster than real time. */
export type SimCharge = { kind: ChargeKind; kw: number; targetPct: number; timeScale: number; auto?: boolean };
/** Ran out: the simulated truck charges itself at a DC fast charger to this level. */
export const SIM_EMPTY_TARGET = 80;
export type ChargeKind = 'home' | 'fast';
/** Home is a 7.2 kW wall charger at 60x (an hour a minute); DC fast is 150 kW at 10x. */
export const SIM_CHARGERS: Record<ChargeKind, { kw: number; timeScale: number }> = {
  home: { kw: 7.2, timeScale: 60 },
  fast: { kw: 150, timeScale: 10 },
};
export type SimStatus = SimControl & {
  leg: number; legs: string[]; speedMph: number; pos: LatLon; headingDeg: number;
  arrived: boolean; towing: boolean; ignitionOn: boolean; reverseOn: boolean; speedup: number;
  charging: SimCharge | null;
};

export class SimError extends Error { status = 400; }

const GEARS: SimGear[] = ['park', 'reverse', 'drive'];
const WHEELS: Wheel[] = ['fl', 'fr', 'rl', 'rr'];

/** Validate a panel patch against the current controls. Pure (tested). */
export function mergeControl(cur: SimControl, patch: Partial<SimControl>): SimControl {
  const c: SimControl = { ...cur, switches: [...cur.switches] };
  const num = (v: unknown, lo: number, hi: number, what: string) => {
    const n = Number(v);
    if (!Number.isFinite(n) || n < lo || n > hi) throw new SimError(`${what}: ${lo} to ${hi}`);
    return n;
  };
  if (patch.mode !== undefined) { if (patch.mode !== 'auto' && patch.mode !== 'manual') throw new SimError('mode: auto or manual'); c.mode = patch.mode; }
  if (patch.gear !== undefined) { if (!GEARS.includes(patch.gear)) throw new SimError('gear: park, reverse or drive'); c.gear = patch.gear; }
  if (patch.ignition !== undefined) c.ignition = !!patch.ignition;
  if (patch.targetMph !== undefined) c.targetMph = num(patch.targetMph, 0, 90, 'targetMph');
  if (patch.loop !== undefined) c.loop = !!patch.loop;
  if (patch.cabinF !== undefined) c.cabinF = patch.cabinF === null ? null : num(patch.cabinF, -20, 180, 'cabinF');
  if (patch.auxV !== undefined) c.auxV = patch.auxV === null ? null : num(patch.auxV, 9, 15.5, 'auxV');
  if (patch.lowTire !== undefined) { if (patch.lowTire !== null && !WHEELS.includes(patch.lowTire)) throw new SimError('lowTire: fl, fr, rl, rr or null'); c.lowTire = patch.lowTire; }
  if (patch.signal !== undefined) { if (patch.signal !== null && !['left', 'right', 'hazard'].includes(patch.signal)) throw new SimError('signal: left, right, hazard or null'); c.signal = patch.signal; }
  if (patch.switches !== undefined) {
    if (!Array.isArray(patch.switches) || patch.switches.length !== 5) throw new SimError('switches: five booleans');
    c.switches = patch.switches.map(Boolean);
  }
  if (patch.obd !== undefined) { if (!SIM_OBD.includes(patch.obd)) throw new SimError(`obd: ${SIM_OBD.join(', ')}`); c.obd = patch.obd; }
  if (patch.dtc !== undefined) { if (patch.dtc !== null && !/^[PCBU][0-3][0-9A-F]{3}$/.test(String(patch.dtc))) throw new SimError('dtc: a code like P0A80, or null'); c.dtc = patch.dtc; }
  // Touching anything but the mode or the OBD port (and its code) takes the wheel from the loop.
  if (patch.mode !== 'auto' && Object.keys(patch).some((k) => k !== 'mode' && k !== 'obd' && k !== 'dtc')) c.mode = 'manual';
  if (c.gear !== 'park') c.ignition = true; // in gear means on
  return c;
}

export class SimTruck {
  private t = 0;
  private phase: Phase = 'parked';
  private phaseT = 0;
  private leg = 0;
  private seg = 0;
  private pos: LatLon = { ...SIM_HOME };
  private speed = 0;
  private heading = 180;
  private relays: Record<string, boolean> = {};
  private timer: NodeJS.Timeout | null = null;
  private ctl: SimControl = { mode: 'auto', gear: 'park', ignition: false, targetMph: 35, loop: true, cabinF: null, auxV: null, lowTire: null, switches: [true, false, false, true, false], signal: null, obd: 'off', dtc: null };
  private ign = false;
  private rev = false;
  private towLeft = 0;          // simulated seconds of being towed still to go
  private arrived = false;
  private plug: SimCharge | null = null; // the brain raises the charge level while this is set
  private empty = false;        // the brain says the battery is at 0%
  private resumeAuto = false;   // charging because it ran out: back to the loop when full enough

  private emit: (sub: string, payload: string) => void;
  private onFix: (f: GpsFix) => void;
  private speedup: number;

  /** DEMO=1: a lived-in truck: the bed fridge running and all four tires where they should be. */
  private demo: boolean;

  /** `auto: false` starts parked in manual: nothing moves until the test panel drives it or turns the loop on. */
  constructor(emit: (sub: string, payload: string) => void, onFix: (f: GpsFix) => void, speedup = 1, opts: { demo?: boolean; auto?: boolean } = {}) {
    this.emit = emit; this.onFix = onFix; this.speedup = speedup; this.demo = !!opts.demo;
    if (opts.auto === false) this.ctl.mode = 'manual';
  }

  start() {
    this.emit('status', 'online');
    for (let i = 1; i <= 6; i++) {
      const on = this.demo && i === 5; // DEMO: the bed fridge stays on
      this.relays[`relay_${i}`] = on; this.emit(`switch/relay_${i}/state`, on ? 'ON' : 'OFF');
    }
    this.ctl.switches.forEach((on, i) => this.emit(`binary_sensor/five_switch_${i + 1}/state`, on ? 'ON' : 'OFF'));
    this.emit('binary_sensor/ignition/state', 'OFF');
    this.emit('binary_sensor/reverse/state', 'OFF');
    this.emitSignal();
    this.tick();
    this.timer = setInterval(() => this.tick(), 1000);
  }

  stop() { if (this.timer) clearInterval(this.timer); }

  /** The turn-signal lamp feeds, steady while on (the truck box's filter holds through the blinks). */
  private emitSignal() {
    const s = this.ctl.signal;
    this.emit('binary_sensor/turn_left/state', s === 'left' || s === 'hazard' ? 'ON' : 'OFF');
    this.emit('binary_sensor/turn_right/state', s === 'right' || s === 'hazard' ? 'ON' : 'OFF');
  }

  /** Relay command: the "truck box" echoes the new state a moment later, like the real one. */
  command(id: string, on: boolean) {
    if (!(id in this.relays)) return;
    setTimeout(() => { this.relays[id] = on; this.emit(`switch/${id}/state`, on ? 'ON' : 'OFF'); }, 150);
  }

  /** The truck box's "clear codes" button: the code goes, and the reader says so a moment later. */
  clearCodes() {
    setTimeout(() => { this.ctl.dtc = null; this.lastCodes = null; }, 300);
  }

  status(): SimStatus {
    return {
      ...this.ctl, switches: [...this.ctl.switches],
      leg: this.leg, legs: SIM_LEG_NAMES, speedMph: Math.round(this.speed * 10) / 10, pos: { ...this.pos }, headingDeg: Math.round(this.heading),
      arrived: this.arrived, towing: this.towLeft > 0, ignitionOn: this.ign, reverseOn: this.rev, speedup: this.speedup,
      charging: this.plug ? { ...this.plug } : null,
    };
  }

  /** Change controls from the test panel. */
  control(patch: Partial<SimControl>): SimStatus {
    const prev = this.ctl;
    let c = mergeControl(prev, patch);
    // Taking over from the loop keeps whatever it was doing, unless told otherwise.
    if (prev.mode === 'auto' && c.mode === 'manual') {
      const keep: Partial<SimControl> = {};
      if (patch.gear === undefined) keep.gear = this.phase === 'drive' ? 'drive' : this.phase === 'reverse' ? 'reverse' : 'park';
      if (patch.ignition === undefined) keep.ignition = this.ign;
      c = mergeControl(c, keep);
    }
    this.ctl = c;
    if (c.signal !== prev.signal) this.emitSignal();
    if (c.switches.some((on, i) => on !== prev.switches[i])) c.switches.forEach((on, i) => this.emit(`binary_sensor/five_switch_${i + 1}/state`, on ? 'ON' : 'OFF'));
    if (prev.mode === 'manual' && c.mode === 'auto') { this.towLeft = 0; this.arrived = false; this.setPhase(this.speed > 1 ? 'drive' : 'parked'); }
    if (c.mode === 'manual') {
      if (c.gear !== 'park' || c.ignition) this.towLeft = 0;
      if (c.gear !== 'park') this.plug = null; // drove off: the cable comes out
      if (patch.gear !== undefined || patch.loop !== undefined) this.arrived = false;
      this.applyManualPins();
    }
    return this.status();
  }

  /** Put the truck at the start of a leg (0 = home). Only while stopped. */
  jump(leg: number): SimStatus {
    if (!Number.isInteger(leg) || leg < 0 || leg >= SIM_ROUTE.length) throw new SimError(`leg: 0 to ${SIM_ROUTE.length - 1}`);
    if (this.speed > 1) throw new SimError('Stop first: park, or wait for 0 mph');
    this.leg = leg; this.seg = 0; this.pos = { ...SIM_ROUTE[leg][0] }; this.arrived = false;
    this.heading = bearingDeg(SIM_ROUTE[leg][0], SIM_ROUTE[leg][1]);
    if (this.ctl.mode === 'auto') this.setPhase('parked');
    return this.status();
  }

  /** Theft test: ignition off, in park, and the truck rolls away at tow speed for `seconds` (simulated). */
  tow(seconds = 90): SimStatus {
    this.control({ mode: 'manual', gear: 'park', ignition: false });
    this.plug = null;
    this.towLeft = Math.max(10, Math.min(600, Number(seconds) || 90));
    return this.status();
  }

  /** Plug in: takes the wheel, parks, switches off. The brain does the charging (it owns the charge level). */
  plugIn(kind: ChargeKind, targetPct = 80): SimStatus {
    if (kind !== 'home' && kind !== 'fast') throw new SimError('kind: home or fast');
    const target = Number(targetPct);
    if (!Number.isFinite(target) || target < 1 || target > 100) throw new SimError('target: 1 to 100');
    if (this.speed > 1) throw new SimError('Stop first: park, or wait for 0 mph');
    this.control({ mode: 'manual', gear: 'park', ignition: false });
    this.towLeft = 0;
    this.plug = { kind, ...SIM_CHARGERS[kind], targetPct: target };
    return this.status();
  }

  unplug(): SimStatus {
    const resume = this.resumeAuto;
    this.plug = null; this.resumeAuto = false;
    if (resume) this.control({ mode: 'auto' });
    return this.status();
  }

  /**
   * The brain's charge level hit 0% (or came back above it). A real truck can't
   * drive on an empty battery, so the simulated one coasts to a stop and plugs
   * into a DC fast charger by itself; a loop that was running carries on after.
   */
  setEmpty(on: boolean) { this.empty = on; }

  private setIgnition(on: boolean) { if (on !== this.ign) { this.ign = on; this.emit('binary_sensor/ignition/state', on ? 'ON' : 'OFF'); } }
  private setReverse(on: boolean) { if (on !== this.rev) { this.rev = on; this.emit('binary_sensor/reverse/state', on ? 'ON' : 'OFF'); } }
  private applyManualPins() { this.setIgnition(this.ctl.ignition); this.setReverse(this.ctl.gear === 'reverse'); }

  private setPhase(p: Phase) {
    this.phase = p; this.phaseT = 0;
    if (p === 'parked') { this.setIgnition(false); this.setReverse(false); }
    if (p === 'reverse') { this.setIgnition(true); this.setReverse(true); }
    if (p === 'drive') { this.setIgnition(true); this.setReverse(false); }
  }

  /** Miles left on the current leg. */
  private remainingLeg(): number {
    const route = SIM_ROUTE[this.leg];
    const target = route[Math.min(this.seg + 1, route.length - 1)];
    return haversineMi(this.pos, target) + route.slice(this.seg + 1).reduce((a, p, i, arr) => (i + 1 < arr.length ? a + haversineMi(p, arr[i + 1]) : a), 0);
  }

  /** Move along the route at the current speed. True when the leg's end was reached. */
  private advance(dt: number): boolean {
    const route = SIM_ROUTE[this.leg];
    let move = (this.speed / 3600) * dt; // miles this tick
    while (move > 0) {
      const nxt = route[this.seg + 1];
      const d = haversineMi(this.pos, nxt);
      this.heading = bearingDeg(this.pos, nxt);
      if (d > move) {
        const f = move / d;
        this.pos = { lat: this.pos.lat + (nxt.lat - this.pos.lat) * f, lon: this.pos.lon + (nxt.lon - this.pos.lon) * f };
        move = 0;
      } else {
        this.pos = { ...nxt }; move -= d; this.seg++;
        if (this.seg >= route.length - 1) return true;
      }
    }
    return false;
  }

  /** The slowest corner in the next 0.12 mi, as a speed to be at now: a corner
   *  `d` miles ahead allows its own mph + 300·d, so the truck brakes into it. */
  private cornerLimit(): number {
    const route = SIM_ROUTE[this.leg], corners = CORNERS[this.leg];
    let d = haversineMi(this.pos, route[Math.min(this.seg + 1, route.length - 1)]);
    let limit = Infinity;
    for (let i = this.seg + 1; i < route.length - 1 && d < 0.12; i++) {
      limit = Math.min(limit, corners[i] + 300 * d); // ~0.1 mi to slow from 45 to 15
      d += haversineMi(route[i], route[i + 1]);
    }
    return limit;
  }

  private approach(want: number, dt: number) {
    this.speed += Math.max(-6, Math.min(4, want - this.speed)) * Math.min(1, dt);
    this.speed = Math.max(0, this.speed);
  }

  private nextLeg() { this.leg = (this.leg + 1) % SIM_ROUTE.length; this.seg = 0; }

  private tick() {
    const dt = this.speedup;
    this.t += dt; this.phaseT += dt;
    if (this.empty && !this.plug && this.towLeft <= 0) this.emptyTick(dt);
    else if (this.ctl.mode === 'manual') this.manualTick(dt); else this.autoTick(dt);

    const driving = this.ign;
    this.onFix({ lat: this.pos.lat, lon: this.pos.lon, speedMph: Math.round(this.speed * 10) / 10, headingDeg: Math.round(this.heading), fix: true, at: new Date() });

    const s = this.t;
    this.emit('sensor/cabin_temp/state', (this.ctl.cabinF ?? 74 + 3 * Math.sin(s / 300)).toFixed(1));
    this.emit('sensor/cabin_humidity/state', (22 + 2 * Math.sin(s / 500)).toFixed(0));
    this.emit('sensor/ambient_lux/state', String(simLux(new Date(), s)));
    this.emit('sensor/aux_battery_v/state', (this.ctl.auxV ?? (driving ? 13.8 + 0.1 * Math.sin(s / 9) : 12.6 + 0.05 * Math.sin(s / 50))).toFixed(2));
    this.emit('sensor/pitch/state', (1.5 * Math.sin(s / 23) + (this.speed > 0 ? 0.4 * Math.sin(s * 1.3) : 0)).toFixed(1));
    this.emit('sensor/roll/state', (-0.8 + 1.2 * Math.sin(s / 31) + (this.speed > 0 ? 0.4 * Math.cos(s * 1.1) : 0)).toFixed(1));
    // Tires every 10 s, or straight away when the panel changed the low one.
    if (s % 10 < dt || this.ctl.lowTire !== this.lastLowTire) {
      this.lastLowTire = this.ctl.lowTire;
      const warm = driving ? 6 : 0;
      ([['fl', 38], ['fr', 38], ['rl', 40], ['rr', this.demo ? 40 : 33]] as const).forEach(([w, psi]) => {
        const p = this.ctl.lowTire === w ? 22 : psi + warm / 6 + 0.3 * Math.sin(s / 60);
        this.emit(`sensor/tpms_${w}_psi/state`, p.toFixed(1));
        this.emit(`sensor/tpms_${w}_temp/state`, (82 + warm + Math.sin(s / 90)).toFixed(0));
      });
    }
    this.emitCodes(s, dt);
  }
  private lastLowTire: Wheel | null = null;
  private lastCodes: string | null = null;

  /** The truck-box OBD reader's code lists: only while the OBD port answers; "unavailable" when it stops. */
  private emitCodes(s: number, dt: number) {
    const on = this.ctl.obd === 'full' || this.ctl.obd === 'basic';
    const now = on ? this.ctl.dtc ?? '' : 'unavailable';
    if (now === this.lastCodes && (!on || s % 10 >= dt)) return;
    this.lastCodes = now;
    this.emit('sensor/obd_dtcs/state', now);
    this.emit('sensor/obd_pending_dtcs/state', on ? '' : 'unavailable');
  }

  /** Out of charge: no power, so coast to a stop, then plug in. */
  private emptyTick(dt: number) {
    this.approach(0, dt);
    if (this.speed > 0 && this.advance(dt)) this.nextLeg();
    if (this.speed > 0.5) return;
    this.speed = 0;
    this.resumeAuto = this.ctl.mode === 'auto';
    this.plugIn('fast', SIM_EMPTY_TARGET);
    this.plug!.auto = true;
    console.log(`[sim] out of charge: DC fast charging to ${SIM_EMPTY_TARGET}%`);
  }

  private manualTick(dt: number) {
    this.applyManualPins();
    if (this.towLeft > 0) {
      this.towLeft -= dt;
      this.approach(15, dt);
      if (this.advance(dt)) this.nextLeg();
      if (this.towLeft <= 0) { this.towLeft = 0; this.speed = 0; }
      return;
    }
    if (this.ctl.gear === 'park') { this.speed = 0; return; }
    if (this.ctl.gear === 'reverse') { this.speed = 2; return; }
    if (this.arrived) { this.speed = 0; return; }
    let want = this.ctl.targetMph;
    const left = this.remainingLeg();
    if (!this.ctl.loop && left < 0.25) want = Math.max(4, want * (left / 0.25));
    this.approach(want, dt);
    if (this.advance(dt)) {
      if (this.ctl.loop) this.nextLeg();
      else { this.arrived = true; this.speed = 0; }
    }
  }

  private autoTick(dt: number) {
    if (this.phase === 'parked') { this.speed = 0; if (this.phaseT >= PHASE_S.parked) this.setPhase('reverse'); }
    else if (this.phase === 'reverse') { this.speed = 2; if (this.phaseT >= PHASE_S.reverse) this.setPhase('drive'); }
    else if (this.phase === 'arrived') {
      this.speed = 0;
      if (this.phaseT >= PHASE_S.arrived) { this.nextLeg(); this.setPhase('parked'); }
    } else {
      const remainingLeg = this.remainingLeg();
      // The road's own speed, a little over or under it, slowing for corners.
      const road = roadMph(this.leg, this.seg);
      let want = Math.min(road * (1.05 + 0.06 * Math.sin(this.t / 40)) + 2 * Math.sin(this.t / 7), this.cornerLimit());
      if (remainingLeg < 0.25) want = Math.max(6, want * (remainingLeg / 0.25));
      if (this.t % 180 < 20 && remainingLeg > 0.5 && road < 45) want = 0; // a red light now and then, never on the freeway
      this.approach(want, dt);
      if (this.advance(dt)) { this.setPhase('arrived'); this.speed = 0; }
    }
  }
}
