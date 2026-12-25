// SIM=1: the simulated truck's OBD port. Answers read requests in real CAN
// frames, so the reader runs the code it would run on a truck. The values are
// invented; how a Slate answers is not known.
import { FUNCTIONAL_ID, segment, type CanFrame, type CanPort } from './can.ts';

/** full = every value; basic = speed, odometer and charge level only (the rule lets early trucks skip some); silent = nobody home. */
export type SimObd = 'off' | 'full' | 'basic' | 'silent';
export const SIM_OBD: SimObd[] = ['off', 'full', 'basic', 'silent'];

export type SimEcuValues = { speedMph: number; soc: number; odometerMi: number; chargeKw: number };

const REPLY_ID = 0x7e8;
const BASIC = [0xf40d, 0xf45b, 0xf4a6];
const be = (v: number, bytes: number) => Array.from({ length: bytes }, (_, i) => Math.floor(Math.max(0, Math.round(v)) / 256 ** (bytes - 1 - i)) % 256);
const KM = 1.609344;
/** Invented pack: the real cell count is not published. */
const CELLS = 112;

export function simAnswer(did: number, v: SimEcuValues): number[] | null {
  const cell = 3.2 + (v.soc / 100) * 0.12 + (v.chargeKw > 0 ? 0.05 : 0);
  const packV = cell * CELLS;
  switch (did) {
    case 0xf40d: return be(Math.min(255, v.speedMph * KM), 1);
    case 0xf45b: return be((v.soc * 255) / 100, 1);
    case 0xf4a6: return be(v.odometerMi * KM * 10, 4);
    case 0xf4b2: return be((99 * 255) / 100, 1);
    case 0xf4b9: return [...be((cell - 0.004) * 1000, 2), ...be((cell + 0.004) * 1000, 2)];
    case 0xf4d1: return [...be(120 * 20, 2), ...be(v.chargeKw * 20, 2)];
    case 0xf49a: return [0x06, 0, ...be(packV * 64, 2), ...be(((v.chargeKw * 1000) / packV) * 10, 2)];
    default: return null;
  }
}

export class SimEcu implements CanPort {
  mode: SimObd;
  /** Everything the reader sent, for tests. */
  readonly seen: CanFrame[] = [];
  private values: () => SimEcuValues;
  private cb: ((f: CanFrame) => void) | null = null;
  private rest: CanFrame[] = [];

  constructor(mode: SimObd, values: () => SimEcuValues) { this.mode = mode; this.values = values; }

  onFrame(cb: (f: CanFrame) => void) { this.cb = cb; }
  close() { this.cb = null; this.rest = []; }

  send(f: CanFrame) {
    this.seen.push(f);
    if (this.seen.length > 200) this.seen.shift();
    if (this.mode === 'silent' || this.mode === 'off') return;
    if (f.id === REPLY_ID - 8 && f.data[0] === 0x30) { const rest = this.rest; this.rest = []; this.reply(rest); return; }
    if (f.id !== FUNCTIONAL_ID || f.data[0] !== 3 || f.data[1] !== 0x22) return;
    const did = f.data[2] * 256 + f.data[3];
    // Asked as "everyone", a computer without the value stays quiet (UDS).
    const data = this.mode === 'basic' && !BASIC.includes(did) ? null : simAnswer(did, this.values());
    if (!data) return;
    const [first, ...rest] = segment(REPLY_ID, [0x62, f.data[2], f.data[3], ...data]);
    this.rest = rest;
    this.reply([first]);
  }

  private reply(frames: CanFrame[]) { setTimeout(() => { for (const f of frames) this.cb?.(f); }, 5); }
}
