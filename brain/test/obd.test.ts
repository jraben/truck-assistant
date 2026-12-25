import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flowControl, isReadOnly, readOnlyPort, readRequest, Reassembler, segment, type CanFrame, type CanPort } from '../src/obd/can.ts';
import { decodeAnswer, DIDS } from '../src/obd/zev.ts';
import { ObdReader, type ObdState } from '../src/obd/reader.ts';
import { SimEcu, type SimEcuValues } from '../src/obd/simEcu.ts';
import { SocModel, type SocChange } from '../src/soc.ts';
import { ChargeService } from '../src/charges/service.ts';
import { ChargeStore } from '../src/charges/store.ts';
import { openDb } from '../src/db.ts';
import { defaultSettings } from '../src/settings.ts';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const f = (id: number, ...data: number[]): CanFrame => ({ id, data: [...data, ...Array(8 - data.length).fill(0)] });

describe('the read-only guard', () => {
  it('lets reads and flow control through', () => {
    for (const d of DIDS) expect(isReadOnly(readRequest(d.did))).toBe(true);
    expect(isReadOnly(flowControl(0x7e8))).toBe(true);
  });
  it('refuses every other service, on every id', () => {
    for (const id of [0x7df, 0x7e0, 0x7e7]) for (let sid = 0; sid < 256; sid++) {
      if (id === 0x7df && sid === 0x22) continue;
      expect(isReadOnly(f(id, 3, sid, 0xf4, 0x5b)), `${id.toString(16)} ${sid.toString(16)}`).toBe(false);
    }
  });
  it('refuses reads outside the standard values, multi-frame requests, stray bytes and other ids', () => {
    expect(isReadOnly(f(0x7df, 3, 0x22, 0xf1, 0x90))).toBe(false);
    expect(isReadOnly(f(0x7df, 0x10, 0x14, 0x2e, 0xf4))).toBe(false);
    expect(isReadOnly(f(0x7df, 3, 0x22, 0xf4, 0x5b, 0x2e))).toBe(false);
    expect(isReadOnly(f(0x123, 3, 0x22, 0xf4, 0x5b))).toBe(false);
    expect(isReadOnly({ id: 0x7df, data: [3, 0x22, 0xf4] })).toBe(false);
  });
  it('throws before the frame reaches the bus', () => {
    const sent: CanFrame[] = [];
    const port = readOnlyPort({ send: (x) => { sent.push(x); }, onFrame() {}, close() {} });
    expect(() => port.send(f(0x7df, 1, 0x04))).toThrow(/refused/); // clear codes
    expect(sent).toEqual([]);
  });
});

describe('ISO-TP', () => {
  it('round-trips short and long messages', () => {
    for (const n of [1, 7, 8, 9, 20, 130]) {
      const p = Array.from({ length: n }, (_, i) => i % 256);
      const re = new Reassembler();
      let out: number[] | undefined;
      for (const x of segment(0x7e8, p)) out = re.push(x.data).payload ?? out;
      expect(out).toEqual(p);
    }
  });
  it('drops a message with a frame missing', () => {
    const [a, , c] = segment(0x7e8, Array(20).fill(1));
    const re = new Reassembler();
    expect(re.push(a.data).more).toBe(true);
    expect(re.push(c.data)).toEqual({});
  });
});

describe('decoding', () => {
  const def = (did: number) => DIDS.find((d) => d.did === did)!;
  it('scales known bytes', () => {
    expect(decodeAnswer(def(0xf40d), [0x62, 0xf4, 0x0d, 0x32])).toEqual({ speedMph: 31.1 }); // 50 km/h, CSS Electronics' example
    expect(decodeAnswer(def(0xf45b), [0x62, 0xf4, 0x5b, 0xff])).toEqual({ soc: 100 });
    expect(decodeAnswer(def(0xf4a6), [0x62, 0xf4, 0xa6, 0, 0, 0x3e, 0xde])).toEqual({ odometerMi: 1000 }); // 1609.4 km
    expect(decodeAnswer(def(0xf4b9), [0x62, 0xf4, 0xb9, 0x0c, 0xe4, 0x0c, 0xee])).toEqual({ cellMinV: 3.3, cellMaxV: 3.31 });
    expect(decodeAnswer(def(0xf49a), [0x62, 0xf4, 0x9a, 0x02, 0, 0x5a, 0, 0, 0])).toEqual({ packV: 360, packA: null });
  });
  it('is null for another value or the wrong size', () => {
    expect(decodeAnswer(def(0xf45b), [0x62, 0xf4, 0x0d, 0x32])).toBeNull();
    expect(decodeAnswer(def(0xf45b), [0x62, 0xf4, 0x5b])).toBeNull();
  });
});

describe('the reader against the simulated truck', () => {
  let v: SimEcuValues, ecu: SimEcu, reader: ObdReader, last: ObdState, active: boolean;
  const go = (mode: 'full' | 'basic' | 'silent') => {
    ecu = new SimEcu(mode, () => v);
    reader = new ObdReader(ecu, { active: () => active, simulated: true, onUpdate: (s) => { last = s; } });
    reader.start();
  };
  beforeEach(() => { vi.useFakeTimers(); v = { speedMph: 40, soc: 72, odometerMi: 1234, chargeKw: 0 }; active = true; });
  afterEach(() => { reader.stop(); vi.useRealTimers(); });

  it('reads every value, long answers included, and sends only reads', async () => {
    go('full');
    await vi.advanceTimersByTimeAsync(3000);
    expect(last).toMatchObject({ status: 'answering', missing: [], simulated: true });
    expect(last.soc).toBeCloseTo(72, 0);
    expect(last.speedMph).toBeCloseTo(40, 0);
    expect(last.odometerMi).toBeCloseTo(1234, 0);
    expect(last.packV).toBeGreaterThan(300);
    expect(ecu.seen.some((x) => x.id === 0x7e0)).toBe(true);
    expect(ecu.seen.every(isReadOnly)).toBe(true);
  });

  it('leaves what the truck will not say null, and says which', async () => {
    go('basic');
    await vi.advanceTimersByTimeAsync(10_000);
    expect(last).toMatchObject({ status: 'answering', sohPct: null, cellMinV: null, chargeKw: null, packV: null });
    expect(last.missing).toEqual(['Battery health', 'Cell voltage', 'Charge power', 'Pack voltage']);
    expect(last.soc).not.toBeNull();
  });

  it('asks a silent truck only now and then, and notices when it wakes', async () => {
    go('silent');
    await vi.advanceTimersByTimeAsync(20_000);
    expect(last).toMatchObject({ status: 'silent', soc: null, at: null });
    const n = ecu.seen.length;
    await vi.advanceTimersByTimeAsync(20_000);
    expect(ecu.seen.length).toBe(n);
    ecu.mode = 'full';
    await vi.advanceTimersByTimeAsync(60_000);
    expect(last.status).toBe('answering');
  });

  it('goes quiet when the truck is off, and forgets old readings', async () => {
    go('full');
    await vi.advanceTimersByTimeAsync(3000);
    active = false;
    await vi.advanceTimersByTimeAsync(4000);
    expect(last).toMatchObject({ status: 'paused', soc: null, speedMph: null });
    const n = ecu.seen.length;
    await vi.advanceTimersByTimeAsync(600_000);
    expect(ecu.seen.length).toBe(n);
  });

  it('waits when the truck says "response pending", and is not put off by a refusal', async () => {
    let cb: (x: CanFrame) => void = () => {};
    const port: CanPort = {
      onFrame: (c) => { cb = c; }, close() {},
      send: (x) => {
        if (x.data[3] !== 0x5b) return;
        setTimeout(() => cb(f(0x7e9, 3, 0x7f, 0x22, 0x31)), 5);
        setTimeout(() => cb(f(0x7e8, 3, 0x7f, 0x22, 0x78)), 10);
        setTimeout(() => cb(f(0x7e8, 4, 0x62, 0xf4, 0x5b, 0x80)), 2000);
      },
    };
    reader = new ObdReader(port, { active: () => true, simulated: true, onUpdate: (s) => { last = s; } });
    reader.start();
    await vi.advanceTimersByTimeAsync(5000);
    expect(last.soc).toBeCloseTo(50.2, 1);
  });
});

describe('live charge level', () => {
  const at = (s: number) => new Date(Date.UTC(2026, 11, 25, 12, 0, s));
  it('reports a slow rise once it reaches 2 points, then each step, with no gaps', () => {
    const seen: SocChange[] = [];
    const m = new SocModel(undefined, (c) => seen.push(c));
    let s = 0;
    m.setCanLive(50, at(s++));
    for (let v = 50; v <= 60.01; v += 0.4) m.setCanLive(v, at(s++));
    expect(seen[0]).toMatchObject({ prev: 50, next: 52, source: 'can' });
    for (let i = 1; i < seen.length; i++) expect(seen[i].prev).toBe(seen[i - 1].next);
    expect(seen.at(-1)!.next).toBe(60);
  });
  it('ignores rounding flicker and driving', () => {
    const seen: SocChange[] = [];
    const m = new SocModel(undefined, (c) => seen.push(c));
    for (const v of [50, 50.4, 50, 49.6, 48, 48.4, 47]) m.setCanLive(v);
    expect(seen).toEqual([]);
    expect(m.value).toBe(47);
  });
  it('does not take the first real reading after a guess for a charge, but does after a restart', () => {
    const seen: SocChange[] = [];
    const guess = new SocModel({ value: 50, source: 'manual', updatedAt: at(0).toISOString() }, (c) => seen.push(c));
    guess.setCanLive(63);
    expect(seen).toEqual([]);
    const known = new SocModel({ value: 50, source: 'can', updatedAt: at(0).toISOString() }, (c) => seen.push(c));
    known.setCanLive(80);
    expect(seen).toMatchObject([{ prev: 50, next: 80, prevAt: at(0).toISOString() }]);
  });
  it('is an estimate again when the truck stops answering, and decays with miles', () => {
    const m = new SocModel();
    m.setCanLive(50);
    m.canLost();
    expect(m.source).toBe('estimate');
    m.addMiles(35, 3.5, 50);
    expect(m.value).toBe(30);
  });
});

describe('a charge seen over the OBD port', () => {
  it('is logged as one session, from the first reading to the last', () => {
    const db = openDb(mkdtempSync(path.join(tmpdir(), 'obd-')));
    const charges = new ChargeService(new ChargeStore(db));
    const settings = { ...defaultSettings(), homeLocation: { lat: 33.5, lon: -112 } };
    const m = new SocModel(undefined, (c) => charges.onSocAnchor(c, {
      settings, parked: true, gps: { lat: 33.5, lon: -112 }, homeChargerKwh: null, nearestStation: () => null, driverId: null,
    }));
    const t0 = Date.now() - 3600_000;
    for (let i = 0, v = 40; v <= 80.01; i++, v += 0.4) m.setCanLive(v, new Date(t0 + i * 10_000));
    const all = charges.store.list(null, null, null);
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ place: 'home', startSoc: 40, endSoc: 80, source: 'detected' });
    db.close();
  });
});
