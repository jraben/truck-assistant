// The OBD reader: asks the truck for each value in turn and keeps the answers.
// It sends nothing but reads (can.ts refuses the rest), one at a time, and stops
// while `active` is false so a parked truck's 12V battery isn't kept awake.
// 11-bit ids only: a truck on 29-bit ids or Ethernet would read as "no answer".
import { flowControl, isReplyId, readOnlyPort, READ_DATA, readRequest, Reassembler, type CanFrame, type CanPort } from './can.ts';
import { decodeAnswer, DIDS, NO_VALUES, type DidDef, type ZevValues } from './zev.ts';

export type ObdStatus = 'answering' | 'silent' | 'paused' | 'starting';
export type ObdState = ZevValues & {
  status: ObdStatus;
  at: string | null;            // last answer of any kind
  missing: string[];            // asked for, not answered: "Battery health"
  simulated: boolean;
};

const CYCLE_MS = 2000;
const ANSWER_MS = 200;
/** "Response pending" (7F 22 78) buys the truck this much longer. */
const PENDING_MS = 5000;
/** After this many misses a value is unknown, and is asked for only now and then. */
const MISSES = 3;
const RETRY_CYCLES = 30;

type Slot = { misses: number; values: Partial<ZevValues> | null };

export class ObdReader {
  private port: CanPort;
  private opts: { active: () => boolean; simulated: boolean; onUpdate: (s: ObdState) => void };
  private slots = new Map<number, Slot>(DIDS.map((d) => [d.did, { misses: 0, values: null }]));
  private rx = new Map<number, Reassembler>();
  private waiting: { def: DidDef; done: (v: Partial<ZevValues> | null) => void; extend: () => void } | null = null;
  private cancel: (() => void) | null = null;
  private timer: NodeJS.Timeout | null = null;
  private busy = false;
  private stopped = false;
  private cycle = 0;
  private lastAt: string | null = null;
  private status: ObdStatus = 'starting';

  constructor(port: CanPort, opts: ObdReader['opts']) {
    this.port = readOnlyPort(port);
    this.opts = opts;
    this.port.onFrame((f) => this.onFrame(f));
  }

  start() { void this.poll(); this.timer = setInterval(() => void this.poll(), CYCLE_MS); }

  /** Ask for everything again on the next pass, missing values too. */
  retryNow() { this.cycle = 0; }

  stop() {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    this.cancel?.();
    this.port.close();
  }

  state(): ObdState {
    const s: ObdState = { ...NO_VALUES, status: this.status, at: this.lastAt, missing: [], simulated: this.opts.simulated };
    for (const d of DIDS) {
      const slot = this.slots.get(d.did)!;
      if (slot.values) Object.assign(s, slot.values);
      else if (slot.misses >= MISSES) s.missing.push(d.label);
    }
    return s;
  }

  private async poll() {
    if (this.busy || this.stopped) return;
    if (!this.opts.active()) {
      if (this.status !== 'paused') {
        // Off and unplugged: old readings are not "now". Ask for everything afresh next time.
        for (const s of this.slots.values()) { s.values = null; s.misses = 0; }
        this.cycle = 0; this.status = 'paused';
        this.opts.onUpdate(this.state());
      }
      return;
    }
    this.busy = true;
    try {
      const retry = this.cycle++ % RETRY_CYCLES === 0;
      for (const def of DIDS) {
        const slot = this.slots.get(def.did)!;
        if (slot.misses >= MISSES && !retry) continue;
        const v = await this.ask(def);
        if (this.stopped) return;
        if (v) { slot.values = v; slot.misses = 0; this.lastAt = new Date().toISOString(); }
        else if (++slot.misses >= MISSES) slot.values = null;
      }
      const all = [...this.slots.values()];
      this.status = all.some((s) => s.values) ? 'answering' : all.every((s) => s.misses >= MISSES) ? 'silent' : 'starting';
      this.opts.onUpdate(this.state());
    } catch (e) { console.error('[obd]', e); } finally { this.busy = false; }
  }

  private ask(def: DidDef): Promise<Partial<ZevValues> | null> {
    return new Promise((resolve, reject) => {
      let t: NodeJS.Timeout;
      const done = (v: Partial<ZevValues> | null) => { clearTimeout(t); this.waiting = null; this.cancel = null; resolve(v); };
      t = setTimeout(() => done(null), ANSWER_MS);
      const extend = () => { clearTimeout(t); t = setTimeout(() => done(null), PENDING_MS); };
      this.waiting = { def, done, extend };
      this.cancel = () => done(null);
      this.rx.clear();
      try { this.port.send(readRequest(def.did)); } catch (e) { done(null); reject(e as Error); }
    });
  }

  private onFrame(f: CanFrame) {
    const w = this.waiting;
    if (!w || !isReplyId(f.id)) return;
    let r = this.rx.get(f.id);
    if (!r) this.rx.set(f.id, (r = new Reassembler()));
    const m = r.push(f.data);
    if (m.more) { this.port.send(flowControl(f.id)); return; }
    if (!m.payload) return;
    // One computer saying no doesn't end the wait: another may still answer.
    if (m.payload[0] === 0x7f) { if (m.payload[1] === READ_DATA && m.payload[2] === 0x78) w.extend(); return; }
    const v = decodeAnswer(w.def, m.payload);
    if (v) w.done(v);
  }
}
