// The truck's own fault codes (feature 5): parsed from a truck-box OBD reader's topics, kept apart from
// "no reader", and cleared only when a reader has reported and the truck is parked.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { applyTruckbox, clearRefusal, parseTruckbox } from '../src/truckbox.ts';
import type { State } from '../src/types.ts';

const blank = (): State => ({
  ts: '', speedMph: null, soc: null, socSource: null, rangeMi: null, gear: null, gps: null, ignition: null, reverse: null, turnSignals: { left: null, right: null },
  cabinTempF: null, aux12v: null, tilt: null, tpms: null, relays: {}, dashW: null, fiveSwitch: [null, null, null, null, null], trip: null, truckbox: true, nowPlaying: null,
  driver: null, driverSuggestion: null, place: null, network: null as unknown as State['network'], drive: null, chargePeak: null, obd: null, truckCodes: null,
});
const tilt = () => ({ pitch: null, roll: null });

describe('truck fault codes from the truck box', () => {
  it('parses stored and pending lists, comma or space separated, dropping junk', () => {
    expect(parseTruckbox('sensor/obd_dtcs/state', 'p0aa6, U0100 xyz')).toEqual({ dtcs: { pending: false, codes: ['P0AA6', 'U0100'] } });
    expect(parseTruckbox('sensor/obd_pending_dtcs/state', 'C0035')).toEqual({ dtcs: { pending: true, codes: ['C0035'] } });
  });
  it('an empty report is "no codes"; unavailable is "no reader"', () => {
    expect(parseTruckbox('sensor/obd_dtcs/state', '')).toEqual({ dtcs: { pending: false, codes: [] } });
    expect(parseTruckbox('sensor/obd_dtcs/state', 'none')).toEqual({ dtcs: { pending: false, codes: [] } });
    expect(parseTruckbox('sensor/obd_dtcs/state', 'unavailable')).toEqual({ dtcs: { pending: false, codes: null } });
  });
  it('each list replaces only its own half of State.truckCodes', () => {
    const s = blank(), t = tilt();
    expect(s.truckCodes).toBeNull();
    applyTruckbox(s, parseTruckbox('sensor/obd_dtcs/state', 'P0AA6')!, t);
    applyTruckbox(s, parseTruckbox('sensor/obd_pending_dtcs/state', 'U0100')!, t);
    expect(s.truckCodes?.codes).toEqual([{ code: 'P0AA6', pending: false }, { code: 'U0100', pending: true }]);
    applyTruckbox(s, parseTruckbox('sensor/obd_dtcs/state', '')!, t);
    expect(s.truckCodes?.codes).toEqual([{ code: 'U0100', pending: true }]);
    applyTruckbox(s, parseTruckbox('sensor/obd_pending_dtcs/state', '')!, t);
    expect(s.truckCodes).not.toBeNull(); // a reader reported: no codes, not unknown
    expect(s.truckCodes?.codes).toEqual([]);
    applyTruckbox(s, parseTruckbox('sensor/obd_dtcs/state', 'unavailable')!, t);
    expect(s.truckCodes).toBeNull();
  });
  it('the truck box going offline makes the codes unknown again', () => {
    const s = blank(), t = tilt();
    applyTruckbox(s, parseTruckbox('sensor/obd_dtcs/state', 'P0AA6')!, t);
    applyTruckbox(s, parseTruckbox('status', 'offline')!, t);
    expect(s.truckCodes).toBeNull();
  });
  it('clearing is refused without a reader or while moving', () => {
    expect(clearRefusal(false, 0)?.status).toBe(409);
    expect(clearRefusal(false, 0)?.error).toMatch(/No OBD reader/);
    expect(clearRefusal(true, 25)?.error).toMatch(/Park first/);
    expect(clearRefusal(true, 1)?.status).toBe(409);
    expect(clearRefusal(true, 0.4)).toBeNull();
    expect(clearRefusal(true, null)).toBeNull(); // no GPS fix (a garage): parked, as elsewhere
  });
});

describe('POST /api/truck/codes/clear', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tcodes-'));
  process.env.DATA_DIR = dir;
  process.env.MQTT_DISABLED = '1';
  process.env.GEOCODE_DISABLED = '1';
  const { openDb } = await import('../src/db.ts');
  const { SettingsStore } = await import('../src/settings.ts');
  const { Brain } = await import('../src/brain.ts');
  const { buildServer } = await import('../src/server.ts');
  const brain = new Brain(openDb(dir), new SettingsStore(dir));
  const app = await buildServer(brain);
  // The truck box's MQTT path, without a broker.
  const inner = brain as unknown as { onTruckbox(sub: string, p: string): void; s: State };
  const clear = () => app.inject({ method: 'POST', url: '/api/truck/codes/clear' });

  it('409 when no reader has reported', async () => {
    const r = await clear();
    expect(r.statusCode).toBe(409);
    expect(r.json().error).toMatch(/No OBD reader/);
    expect(brain.getState().truckCodes).toBeNull();
  });
  it('409 while moving, once a reader has reported', async () => {
    inner.onTruckbox('sensor/obd_dtcs/state', 'P0AA6');
    expect(brain.getState().truckCodes?.codes).toEqual([{ code: 'P0AA6', pending: false }]);
    inner.s.speedMph = 30;
    const r = await clear();
    expect(r.statusCode).toBe(409);
    expect(r.json().error).toMatch(/Park first/);
  });
  it('parked, it asks the truck box (503 here: no MQTT broker)', async () => {
    inner.s.speedMph = 0;
    const r = await clear();
    expect(r.statusCode).toBe(503);
    expect(r.json().error).toMatch(/MQTT/);
  });
});
