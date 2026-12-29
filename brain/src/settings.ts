import { DEFAULT_ENERGY_MODEL, type EnergyModel } from './drive/energy.ts';
import { defaultVehicle, validateVehicle as validateVehicleSettings } from './vehicle.ts';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { validateRailOrder } from './rail.ts';
import type { ChargingPrefs, CompareVehicle, Driver, Layout, PayoffGoal, Settings, WifiNet } from './types.ts';
import { STATE_IDS } from './traffic/states.ts';
import { DEFAULT_LAYOUT, migrateCamsLayout, migrateChargeLayout, migrateRoadTripLayout, migrateTrafficLayout } from './layout.ts';
import { defaultAlertOn } from './charges/peak.ts';
import { driverPhotoOf } from './drive/driverPhoto.ts';
import { defaultDrive, defaultDriverDrive, defaultTruck, DriveSettingsError, migrateDriveLayout, validateDrive, validateDriverDrive, validateTruck } from './drive/settings.ts';
import { defaultThemeSettings, isOldDefaultTheme, migrateTheme, ThemeError, validateThemeSettings } from './themes.ts';

export const RELAY_IDS = ['relay_1', 'relay_2', 'relay_3', 'relay_4', 'relay_5', 'relay_6'] as const;

export { DEFAULT_LAYOUT } from './layout.ts';

export const GUEST_ID = 'guest';

export function defaultCharging(): ChargingPrefs {
  return {
    networks: ['Tesla', 'Electrify America'],
    avoidNetworks: [],
    minKw: 50,
    connector: 'NACS',
    maxDetourMi: 10,
    wantAmenities: ['restroom', 'food'],
    arriveMinSoc: 15,
  };
}

const initialsOf = (name: string) => name.trim().split(/\s+/).map((w) => w[0] ?? '').join('').slice(0, 2).toUpperCase() || '?';

/** A driver with default prefs. */
export function newDriver(id: string, name: string, opts: Partial<Pick<Driver, 'initials' | 'color' | 'tracker' | 'guest'>> = {}): Driver {
  return {
    id, name,
    initials: opts.initials ?? initialsOf(name),
    color: opts.color ?? '#4fc3d9',
    guest: opts.guest ?? false,
    tracker: opts.tracker ?? null,
    theme: defaultThemeSettings(),
    layout: structuredClone(DEFAULT_LAYOUT),
    charging: defaultCharging(),
    favouritePlaceIds: [],
    compareVehicle: null,
    hotspot: null,
    btTetherMac: null,
    drive: defaultDriverDrive(),
    railOrder: null,
    photo: null,
  };
}

export const customVehicle = (mpg: number): CompareVehicle => ({ id: null, label: 'Custom', mpgCity: mpg, mpgHighway: mpg, mpgCombined: mpg, fuel: 'regular' });

/** Jeff's build (29,290.78) + destination (1,450). Taxes, title and registration are not in it. */
export const DEFAULT_PAYOFF_TARGET = 30740.78;
export const defaultPayoffGoal = (): PayoffGoal => ({ target: DEFAULT_PAYOFF_TARGET, startDate: null, includeHomeCharging: true });

export const guestDriver = () => newDriver(GUEST_ID, 'Guest', { initials: 'G', color: '#8a99a5', guest: true });

/** The family, seeded only when settings have no drivers at all. */
export function seedDrivers(): Driver[] {
  return [
    newDriver('jeff', 'Jeff', { initials: 'J', color: '#4fc3d9', tracker: 'person.jeff' }),
    newDriver('sam', 'Sam', { initials: 'S', color: '#f2b33d', tracker: 'person.sam' }),
    newDriver('jordan', 'Jordan', { initials: 'JO', color: '#ff3fb4', tracker: 'person.jordan' }),
    guestDriver(),
  ];
}

export function defaultSettings(): Settings {
  return {
    truckId: 'slate',
    packKwh: 52.7,
    efficiencyMiPerKwh: 3.5,
    energyModel: { ...DEFAULT_ENERGY_MODEL },
    relays: {
      relay_1: 'Bed lights', relay_2: 'Light bar', relay_3: 'Rock lights',
      relay_4: 'Air compressor', relay_5: 'Bed fridge', relay_6: 'Inverter',
    },
    // Typical draws for those loads; the owner sets their own on /settings.
    relayWatts: { relay_1: 36, relay_2: 120, relay_3: 48, relay_4: 360, relay_5: 45, relay_6: 60 },
    tabletWatts: 12,
    stackWatts: 25,
    tabletGps: true,
    tabletSleep: { minutes: 2, never: false, minBattery: 30 },
    keys: {},
    homeAssistant: { bridge: true, url: null },
    familyCars: { url: null, user: null },
    homeRate: { flatPerKwh: null, tou: [], fixedPerSession: 0, demandPerKw: null },
    homeLocation: null,
    compareVehicle: customVehicle(22),
    gas: { source: 'manual', manualPrice: 3.5, haEntities: [], pick: 'cheapest' },
    placesFeed: { url: null },
    homeWifi: null,
    saveDataOnHotspot: true,
    askDriver: false,
    truck: defaultTruck(),
    drive: defaultDrive(),
    payoffGoal: defaultPayoffGoal(),
    vehicle: defaultVehicle(),
    drivers: seedDrivers(),
  };
}

const MASK = '•';
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Keys come back as "••••abcd" so the page can show that one is set without revealing it. */
export function maskKey(k: string | undefined): string | undefined {
  if (!k) return undefined;
  return MASK.repeat(4) + k.slice(-4);
}

const KEY_NAMES = ['afdc', 'openChargeMap', 'placesFeed', 'googlePlaces', 'firms', 'flightAware'] as const;

const maskWifi = (w: WifiNet | null): WifiNet | null => (w ? (w.password ? { ssid: w.ssid, password: maskKey(w.password) } : { ssid: w.ssid }) : null);

/** A driver as the API returns it: hotspot password masked. */
export const maskDriver = (d: Driver): Driver => ({ ...d, hotspot: maskWifi(d.hotspot) });

export function maskSettings(s: Settings): Settings {
  const keys: Settings['keys'] = {};
  for (const k of KEY_NAMES) if (s.keys[k]) keys[k] = maskKey(s.keys[k]);
  if (s.keys.traffic511) keys.traffic511 = Object.fromEntries(Object.entries(s.keys.traffic511).map(([st, v]) => [st, maskKey(v) ?? ""]));
  const homeAssistant = { ...s.homeAssistant };
  if (homeAssistant.token) homeAssistant.token = maskKey(homeAssistant.token); else delete homeAssistant.token;
  const familyCars = { ...s.familyCars };
  if (familyCars.password) familyCars.password = maskKey(familyCars.password); else delete familyCars.password;
  return { ...s, keys, homeAssistant, familyCars, homeWifi: maskWifi(s.homeWifi), drivers: s.drivers.map(maskDriver) };
}

/** A Wi-Fi patch: a masked or missing password keeps the stored one (same network); "" clears it; null removes the network. */
function mergeWifi(base: WifiNet | null, patch: unknown): WifiNet | null {
  if (patch === null) return null;
  if (!isObj(patch)) return base;
  const ssid = typeof patch.ssid === 'string' ? patch.ssid : base?.ssid ?? '';
  const pw = patch.password;
  let password: string | undefined;
  if (pw === '' || pw === null) password = undefined;
  else if (typeof pw === 'string' && !pw.includes(MASK)) password = pw;
  else password = base && base.ssid === ssid ? base.password : undefined;
  return password ? { ssid, password } : { ssid };
}

function deepMerge(base: unknown, patch: unknown): unknown {
  if (!isObj(base) || !isObj(patch)) return patch === undefined ? base : structuredClone(patch);
  const out: Record<string, unknown> = { ...base };
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined) continue;
    out[k] = isObj(v) && isObj(base[k]) ? deepMerge(base[k], v) : structuredClone(v);
  }
  return out;
}

export class SettingsError extends Error {}

/**
 * Old settings.json (before driver profiles) had theme, layout, charging and
 * gasPrice at the top. They move into the first driver (Jeff) and gas.manualPrice.
 * Pure: takes the parsed file, returns the new shape (unvalidated). Seeds the
 * family only when there are no drivers; always makes sure a Guest exists.
 */
export function migrateSettings(raw: unknown): Record<string, unknown> {
  const r: Record<string, unknown> = isObj(raw) ? structuredClone(raw) : {};
  if (typeof r.gasPrice === 'number' && !isObj(r.gas)) r.gas = { source: 'manual', manualPrice: r.gasPrice, haEntities: [], pick: 'cheapest' };
  delete r.gasPrice;
  if (typeof r.compareMpg === 'number' && !isObj(r.compareVehicle)) r.compareVehicle = customVehicle(r.compareMpg);
  delete r.compareMpg;
  const legacy: Record<string, unknown> = {};
  for (const k of ['theme', 'layout', 'charging'] as const) if (k in r) { legacy[k] = r[k]; delete r[k]; }
  if (!Array.isArray(r.drivers) || r.drivers.length === 0) {
    const drivers = seedDrivers();
    const jeff = drivers[0];
    if (legacy.theme !== undefined) jeff.theme = migrateTheme(legacy.theme) as Driver['theme'];
    if (isObj(legacy.layout) && Array.isArray(legacy.layout.views)) jeff.layout = legacy.layout as unknown as Layout;
    if (isObj(legacy.charging)) jeff.charging = deepMerge(jeff.charging, legacy.charging) as ChargingPrefs;
    r.drivers = drivers;
  } else if (!r.drivers.some((d) => isObj(d) && d.id === GUEST_ID)) {
    r.drivers = [...r.drivers, guestDriver()];
  }
  return r;
}

/** Was this file written before driver profiles? */
export const isPreDriverFile = (raw: unknown) => isObj(raw) && (!Array.isArray(raw.drivers) || 'gasPrice' in raw || 'compareMpg' in raw || 'theme' in raw || 'charging' in raw);

function applyKeys(base: Settings['keys'], v: unknown): Settings['keys'] {
  if (!isObj(v)) throw new SettingsError('keys must be an object');
  const keys = { ...base };
  for (const [k, val] of Object.entries(v)) {
    if (k === 'traffic511') {
      if (!isObj(val)) continue;
      const m = { ...(base.traffic511 ?? {}) };
      for (const [st, sv] of Object.entries(val)) {
        if (!STATE_IDS.includes(st)) continue;
        if (sv === null || sv === '') delete m[st];
        else if (typeof sv === 'string' && !sv.includes(MASK)) m[st] = sv.trim();
      }
      if (Object.keys(m).length) keys.traffic511 = m; else delete keys.traffic511;
      continue;
    }
    if (!(KEY_NAMES as readonly string[]).includes(k)) continue;
    const key = k as (typeof KEY_NAMES)[number];
    if (val === null || val === '') delete keys[key];
    else if (typeof val === 'string' && !val.includes(MASK)) keys[key] = val.trim();
  }
  return keys;
}

/**
 * Partial merge for PUT /api/settings. Objects merge, arrays and scalars replace.
 * keys and homeAssistant.token: a masked value (contains the mask dot) means
 * "unchanged"; "" or null deletes it. drivers are edited through /api/drivers
 * and ignored here. Throws SettingsError (a 400) on anything invalid, leaving
 * the stored settings alone.
 */
export function mergeSettings(base: Settings, patch: unknown): Settings {
  if (!isObj(patch)) throw new SettingsError('body must be a JSON object');
  const p: Record<string, unknown> = { ...patch };
  for (const k of ['theme', 'layout', 'charging'] as const) {
    if (k in p) throw new SettingsError(`${k} is per driver now: PUT /api/drivers/<id>`);
  }
  if (typeof p.gasPrice === 'number') p.gas = { ...(isObj(p.gas) ? p.gas : {}), manualPrice: p.gasPrice };
  delete p.gasPrice;
  if (typeof p.compareMpg === 'number') p.compareVehicle = customVehicle(p.compareMpg);
  delete p.compareMpg;
  delete p.drivers;
  // The tire-pressure baseline is set only by Reset system (/api/vehicle/tpms-reset): a Settings save
  // carries the page's copy, which may be older than a reset made since.
  if (isObj(p.vehicle)) { const v = { ...p.vehicle }; delete v.tpmsBaseline; p.vehicle = v; }
  // The truck photo is set only by /api/vehicle/photo (it names a file in DATA_DIR).
  if (isObj(p.truck)) { const t = { ...p.truck }; delete t.photo; p.truck = t; }
  let keys = base.keys;
  if ('keys' in p) { keys = applyKeys(base.keys, p.keys); delete p.keys; }
  let token = base.homeAssistant.token;
  if (isObj(p.homeAssistant) && 'token' in p.homeAssistant) {
    const t = p.homeAssistant.token;
    if (t === null || t === '') token = undefined;
    else if (typeof t === 'string' && !t.includes(MASK)) token = t.trim();
    const ha = { ...p.homeAssistant };
    delete ha.token;
    p.homeAssistant = ha;
  }
  let carPw = base.familyCars?.password;
  if (isObj(p.familyCars) && 'password' in p.familyCars) {
    const t = p.familyCars.password;
    if (t === null || t === '') carPw = undefined;
    else if (typeof t === 'string' && !t.includes(MASK)) carPw = t;
    const fc = { ...p.familyCars };
    delete fc.password;
    p.familyCars = fc;
  }
  const next = deepMerge({ ...base, keys: undefined, drivers: undefined }, p) as Settings;
  if (carPw) next.familyCars.password = carPw; else delete next.familyCars.password;
  next.keys = keys;
  next.drivers = structuredClone(base.drivers);
  if (token) next.homeAssistant.token = token; else delete next.homeAssistant.token;
  if ('homeWifi' in p) next.homeWifi = mergeWifi(base.homeWifi, p.homeWifi);
  return validate(next);
}

/** Partial merge for PUT /api/drivers/:id. id and guest never change; layout is replaced whole (null = default). */
export function mergeDriver(base: Driver, patch: unknown): Driver {
  if (!isObj(patch)) throw new SettingsError('body must be a JSON object');
  const p: Record<string, unknown> = { ...patch };
  delete p.id; delete p.guest;
  delete p.photo; // set only by /api/drivers/:id/photo (it names a file in DATA_DIR)
  if ('theme' in p) p.theme = migrateTheme(p.theme);
  let layout: Layout = base.layout;
  if ('layout' in p) {
    layout = p.layout === null ? structuredClone(DEFAULT_LAYOUT) : (structuredClone(p.layout) as Layout);
    // The settings page may not send the marker back; a layout that had the Road trip screen offered keeps it offered.
    if (base.layout.roadTripAdded && layout && typeof layout === 'object') layout.roadTripAdded = true;
    if (base.layout.trafficAdded && layout && typeof layout === 'object') layout.trafficAdded = true;
    delete p.layout;
  }
  const hotspot = 'hotspot' in p ? mergeWifi(base.hotspot, p.hotspot) : base.hotspot;
  delete p.hotspot;
  const next = deepMerge({ ...base, layout: undefined, hotspot: undefined }, p) as Driver;
  next.layout = layout;
  next.hotspot = hotspot;
  return validateDriver(next, base.id);
}

function num(v: unknown, name: string, min: number, max: number): number {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max) throw new SettingsError(`${name} must be a number from ${min} to ${max}`);
  return v;
}
function strList(v: unknown, name: string): string[] {
  if (!Array.isArray(v) || v.some((x) => typeof x !== 'string')) throw new SettingsError(`${name} must be a list of strings`);
  return v.map((x: string) => x.trim()).filter(Boolean);
}
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$|^24:00$/;
const ENTITY = /^[a-z_]+\.[a-z0-9_]+$/;
const HEXC = /^#[0-9a-f]{6}$/i;

export function validateCharging(c: unknown, where = 'charging'): ChargingPrefs {
  if (!isObj(c)) throw new SettingsError(`${where} must be an object`);
  const x = c as unknown as ChargingPrefs;
  x.networks = strList(x.networks, `${where}.networks`);
  x.avoidNetworks = strList(x.avoidNetworks, `${where}.avoidNetworks`);
  x.wantAmenities = strList(x.wantAmenities, `${where}.wantAmenities`).map((a) => a.toLowerCase());
  num(x.minKw, `${where}.minKw`, 0, 1000);
  num(x.maxDetourMi, `${where}.maxDetourMi`, 0.5, 500);
  num(x.arriveMinSoc, `${where}.arriveMinSoc`, 0, 100);
  if (!['NACS', 'CCS', 'J1772', 'any'].includes(x.connector)) throw new SettingsError(`${where}.connector must be NACS, CCS, J1772 or any`);
  return x;
}

export function validateLayout(l: unknown, where = 'layout'): Layout {
  if (!isObj(l) || !Array.isArray(l.views)) throw new SettingsError(`${where} must be {views: [...]}`);
  for (const v of l.views as Layout['views']) {
    if (!isObj(v) || typeof v.id !== 'string' || typeof v.label !== 'string' || !Array.isArray(v.widgets)) throw new SettingsError(`each ${where} view needs id, label and widgets`);
    for (const w of v.widgets) {
      if (!isObj(w) || typeof w.type !== 'string') throw new SettingsError(`${where} ${v.id}: widget type missing`);
      for (const k of ['col', 'row', 'w', 'h'] as const) if (!Number.isInteger(w[k]) || w[k] < 1 || w[k] > 24) throw new SettingsError(`${where} ${v.id}/${w.type}: ${k} must be a whole number 1-24`);
    }
  }
  return l as unknown as Layout;
}

export function validateVehicle(v: unknown, where = 'compareVehicle'): CompareVehicle {
  if (!isObj(v)) throw new SettingsError(`${where} must be {id, label, mpgCity, mpgHighway, mpgCombined, fuel}`);
  const id = v.id === null || v.id === undefined ? null : v.id;
  if (id !== null && (!Number.isInteger(id) || (id as number) <= 0)) throw new SettingsError(`${where}.id must be a fueleconomy.gov vehicle id or null`);
  const label = typeof v.label === 'string' && v.label.trim() ? v.label.trim().slice(0, 80) : 'Custom';
  const mpgCity = num(v.mpgCity, `${where}.mpgCity`, 1, 200), mpgHighway = num(v.mpgHighway, `${where}.mpgHighway`, 1, 200), mpgCombined = num(v.mpgCombined, `${where}.mpgCombined`, 1, 200);
  if (!['regular', 'midgrade', 'premium', 'diesel'].includes(v.fuel as string)) throw new SettingsError(`${where}.fuel must be regular, midgrade, premium or diesel`);
  const tankGal = v.tankGal === undefined || v.tankGal === null || v.tankGal === '' ? null : num(v.tankGal, `${where}.tankGal`, 3, 100);
  return { id: id as number | null, label, mpgCity, mpgHighway, mpgCombined, fuel: v.fuel as CompareVehicle['fuel'], ...(tankGal === null ? {} : { tankGal }) };
}

const YMD = /^(\d{4})-(\d{2})-(\d{2})$/;
/** A real calendar day "YYYY-MM-DD"? */
export function isDay(v: unknown): v is string {
  const m = typeof v === 'string' ? YMD.exec(v) : null;
  if (!m) return false;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return d.getFullYear() === Number(m[1]) && d.getMonth() === Number(m[2]) - 1 && d.getDate() === Number(m[3]);
}

export function validatePayoffGoal(g: unknown): PayoffGoal {
  if (g === undefined || g === null) return defaultPayoffGoal();
  if (!isObj(g)) throw new SettingsError('payoffGoal must be {target, startDate, includeHomeCharging}');
  const target = num(g.target, 'payoffGoal.target', 1, 10_000_000);
  const sd = g.startDate === '' || g.startDate === undefined ? null : g.startDate;
  if (sd !== null && !isDay(sd)) throw new SettingsError('payoffGoal.startDate must be YYYY-MM-DD (the day the truck was delivered) or empty');
  if (g.includeHomeCharging !== undefined && typeof g.includeHomeCharging !== 'boolean') throw new SettingsError('payoffGoal.includeHomeCharging must be true or false');
  return { target: Math.round(target * 100) / 100, startDate: sd as string | null, includeHomeCharging: g.includeHomeCharging !== false };
}

/** Wi-Fi network: SSID 1-32 bytes; WPA password 8-63 characters, or none (open network). */
export function validateWifi(w: unknown, where: string): WifiNet | null {
  if (w === null || w === undefined) return null;
  if (!isObj(w)) throw new SettingsError(`${where} must be {ssid, password} or null`);
  const ssid = typeof w.ssid === 'string' ? w.ssid.trim() : '';
  if (!ssid) return null;
  if (Buffer.byteLength(ssid) > 32) throw new SettingsError(`${where}.ssid is longer than 32 bytes`);
  if (w.password !== undefined && w.password !== null && w.password !== '') {
    if (typeof w.password !== 'string' || w.password.length < 8 || w.password.length > 63) throw new SettingsError(`${where}.password must be 8 to 63 characters (WPA)`);
    return { ssid, password: w.password };
  }
  return { ssid };
}

export function validateDriver(d: unknown, idHint: string | number = '?'): Driver {
  if (!isObj(d)) throw new SettingsError(`driver ${idHint} must be an object`);
  const x = d as unknown as Driver;
  const where = `driver ${typeof x.id === 'string' ? x.id : idHint}`;
  if (typeof x.id !== 'string' || !/^[a-z0-9][a-z0-9-]{0,31}$/.test(x.id)) throw new SettingsError(`${where}: id must be lowercase letters, digits and -`);
  if (typeof x.name !== 'string' || !x.name.trim()) throw new SettingsError(`${where}: name is required`);
  x.name = x.name.trim().slice(0, 30);
  x.initials = typeof x.initials === 'string' && x.initials.trim() ? x.initials.trim().slice(0, 3).toUpperCase() : initialsOf(x.name);
  if (typeof x.color !== 'string' || !HEXC.test(x.color)) throw new SettingsError(`${where}: color must be #rrggbb`);
  x.color = x.color.toLowerCase();
  x.guest = x.id === GUEST_ID;
  if (x.tracker === undefined || x.tracker === '') x.tracker = null;
  if (x.tracker !== null && (typeof x.tracker !== 'string' || !/^(person|device_tracker)\.[a-z0-9_]+$/.test(x.tracker))) throw new SettingsError(`${where}: tracker must look like person.jeff or device_tracker.jeffs_iphone`);
  try { x.theme = validateThemeSettings(x.theme); } catch (e) { if (e instanceof ThemeError) throw new SettingsError(`${where}: ${e.message}`); throw e; }
  x.layout = migrateCamsLayout(migrateChargeLayout(migrateDriveLayout(validateLayout(x.layout, `${where} layout`))));
  x.charging = validateCharging(x.charging, `${where} charging`);
  if (!Array.isArray(x.favouritePlaceIds) || x.favouritePlaceIds.some((n) => !Number.isInteger(n))) x.favouritePlaceIds = [];
  if (x.guest) x.favouritePlaceIds = [];
  x.compareVehicle = x.compareVehicle === undefined || x.compareVehicle === null ? null : validateVehicle(x.compareVehicle, `${where} compareVehicle`);
  x.hotspot = validateWifi(x.hotspot, `${where} hotspot`);
  if (x.btTetherMac === undefined || x.btTetherMac === '') x.btTetherMac = null;
  if (x.btTetherMac !== null) {
    if (typeof x.btTetherMac !== 'string' || !/^([0-9a-f]{2}[:-]){5}[0-9a-f]{2}$/i.test(x.btTetherMac.trim())) throw new SettingsError(`${where}: btTetherMac must look like AA:BB:CC:DD:EE:FF`);
    x.btTetherMac = x.btTetherMac.trim().replace(/-/g, ':').toUpperCase();
  }
  try { x.drive = validateDriverDrive(x.drive, `${where} drive`); } catch (e) { if (e instanceof DriveSettingsError) throw new SettingsError(e.message); throw e; }
  try { x.railOrder = validateRailOrder(x.railOrder, x.layout); } catch (e) { throw new SettingsError(`${where}: ${(e as Error).message}`); }
  x.photo = driverPhotoOf(x.photo, x.id);
  return x;
}

export function validate(s: Settings): Settings {
  if (typeof s.truckId !== 'string' || !/^[a-z0-9_-]{1,32}$/i.test(s.truckId)) throw new SettingsError('truckId: letters, digits, - and _ only');
  num(s.packKwh, 'packKwh', 1, 500);
  num(s.efficiencyMiPerKwh, 'efficiencyMiPerKwh', 0.5, 10);
  s.energyModel = validateEnergyModel(s.energyModel);
  if (!isObj(s.relays)) throw new SettingsError('relays must be an object');
  for (const id of RELAY_IDS) {
    const v = s.relays[id];
    s.relays[id] = typeof v === 'string' && v.trim() ? v.trim().slice(0, 40) : defaultSettings().relays[id];
  }
  if (!isObj(s.relayWatts)) s.relayWatts = { ...defaultSettings().relayWatts };
  for (const id of RELAY_IDS) {
    const w = s.relayWatts[id];
    if (w === undefined || w === null) { s.relayWatts[id] = defaultSettings().relayWatts[id]; continue; }
    num(w, `relayWatts.${id}`, 0, 3000);
    s.relayWatts[id] = Math.round(w);
  }
  for (const k of Object.keys(s.relayWatts)) if (!(RELAY_IDS as readonly string[]).includes(k)) delete s.relayWatts[k];
  try { s.vehicle = validateVehicleSettings(s.vehicle); } catch (e) { throw new SettingsError((e as Error).message); }
  if (s.tabletWatts === undefined || s.tabletWatts === null) s.tabletWatts = defaultSettings().tabletWatts;
  num(s.tabletWatts, 'tabletWatts', 0, 100);
  s.tabletWatts = Math.round(s.tabletWatts);
  if (typeof s.tabletGps !== 'boolean') s.tabletGps = true;
  {
    const d = defaultSettings().tabletSleep;
    const t = (s.tabletSleep && typeof s.tabletSleep === 'object' ? s.tabletSleep : {}) as Partial<typeof d>;
    s.tabletSleep = {
      minutes: t.minutes === undefined ? d.minutes : Math.round(num(t.minutes, 'tabletSleep.minutes', 0, 120)),
      never: typeof t.never === 'boolean' ? t.never : d.never,
      minBattery: t.minBattery === undefined ? d.minBattery : Math.round(num(t.minBattery, 'tabletSleep.minBattery', 5, 90)),
    };
  }
  if (s.stackWatts === undefined || s.stackWatts === null) s.stackWatts = defaultSettings().stackWatts;
  num(s.stackWatts, 'stackWatts', 0, 300);
  s.stackWatts = Math.round(s.stackWatts);
  const fc = s.familyCars;
  if (!isObj(fc)) s.familyCars = { url: null, user: null };
  else {
    const u = typeof fc.url === 'string' ? fc.url.trim() : '';
    if (u && !/^https?:\/\/[^\s/]+/i.test(u)) throw new SettingsError('familyCars.url must start with http:// or https:// (e.g. http://192.168.1.219:3952)');
    fc.url = u || null;
    fc.user = typeof fc.user === 'string' && fc.user.trim() ? fc.user.trim() : null;
    if (typeof fc.password !== 'string' || !fc.password) delete fc.password;
  }
  const ha = s.homeAssistant;
  if (!isObj(ha) || typeof ha.bridge !== 'boolean') throw new SettingsError('homeAssistant.bridge must be true or false');
  const ent = ha.homeChargerEnergyEntity as string | null | undefined;
  if (ent && !ENTITY.test(String(ent))) throw new SettingsError('homeAssistant.homeChargerEnergyEntity must look like sensor.wall_charger_session_energy');
  if (!ent) delete ha.homeChargerEnergyEntity;
  const pw = ha.homeChargerPowerEntity as string | null | undefined;
  if (pw && !ENTITY.test(String(pw))) throw new SettingsError('homeAssistant.homeChargerPowerEntity must look like sensor.wall_charger_power');
  if (!pw) delete ha.homeChargerPowerEntity;
  if (ha.url === undefined || ha.url === '') ha.url = null;
  if (ha.url !== null) {
    if (typeof ha.url !== 'string' || !/^https?:\/\/[^\s/]+/i.test(ha.url.trim())) throw new SettingsError('homeAssistant.url must start with http:// or https:// (e.g. http://homeassistant.local:8123)');
    ha.url = ha.url.trim().replace(/\/+$/, '');
  }
  if (ha.token !== undefined && (typeof ha.token !== 'string' || !ha.token)) delete ha.token;
  const r = s.homeRate;
  if (!isObj(r)) throw new SettingsError('homeRate must be an object');
  if (r.flatPerKwh !== null) num(r.flatPerKwh, 'homeRate.flatPerKwh', 0, 5);
  num(r.fixedPerSession, 'homeRate.fixedPerSession', 0, 100);
  // Blank (null) means the default (charges/pricing.ts).
  for (const k of ['homeLossPct', 'dcLossPct'] as const) {
    if (r[k] === null || r[k] === undefined) delete r[k];
    else num(r[k], `homeRate.${k}`, 0, 30);
  }
  if (!Array.isArray(r.tou)) throw new SettingsError('homeRate.tou must be a list');
  r.tou.forEach((t, i) => {
    if (!isObj(t) || typeof t.name !== 'string') throw new SettingsError(`homeRate.tou[${i}].name must be text`);
    if (!HHMM.test(t.start) || !HHMM.test(t.end)) throw new SettingsError(`homeRate.tou[${i}] start and end must be HH:MM, 24-hour`);
    if (!Array.isArray(t.days) || t.days.some((d) => !Number.isInteger(d) || d < 0 || d > 6)) throw new SettingsError(`homeRate.tou[${i}].days must be 0 (Sun) to 6 (Sat)`);
    num(t.perKwh, `homeRate.tou[${i}].perKwh`, 0, 5);
    if (t.months !== undefined && t.months !== null) {
      if (!Array.isArray(t.months) || t.months.some((m) => !Number.isInteger(m) || m < 1 || m > 12)) throw new SettingsError(`homeRate.tou[${i}].months must be 1 (Jan) to 12 (Dec)`);
      if (!t.months.length) delete t.months;
    } else delete t.months;
    if (t.demandPerKw === undefined || t.demandPerKw === null || (t.demandPerKw as unknown) === '') delete t.demandPerKw;
    else num(t.demandPerKw, `homeRate.tou[${i}].demandPerKw`, 0, 500);
  });
  for (const t of r.tou) {
    if (t.alertOnCharging === undefined || t.alertOnCharging === null) t.alertOnCharging = defaultAlertOn(t, r);
    else if (typeof t.alertOnCharging !== 'boolean') throw new SettingsError(`homeRate.tou "${t.name}": alertOnCharging must be true or false`);
  }
  if (r.demandPerKw === undefined || (r.demandPerKw as unknown) === '') r.demandPerKw = null;
  if (r.demandPerKw !== null) num(r.demandPerKw, 'homeRate.demandPerKw', 0, 500);
  if (s.homeLocation !== null && s.homeLocation !== undefined) {
    if (!isObj(s.homeLocation)) throw new SettingsError('homeLocation must be {lat, lon} or null');
    num(s.homeLocation.lat, 'homeLocation.lat', -90, 90);
    num(s.homeLocation.lon, 'homeLocation.lon', -180, 180);
    s.homeLocation = { lat: s.homeLocation.lat, lon: s.homeLocation.lon };
  } else s.homeLocation = null;
  s.compareVehicle = validateVehicle(s.compareVehicle, 'compareVehicle');
  const g = s.gas;
  if (!isObj(g)) throw new SettingsError('gas must be an object');
  if (g.source !== 'manual' && g.source !== 'ha') throw new SettingsError('gas.source must be manual or ha');
  num(g.manualPrice, 'gas.manualPrice', 0, 50);
  g.haEntities = strList(g.haEntities, 'gas.haEntities');
  for (const e of g.haEntities) if (!ENTITY.test(e)) throw new SettingsError(`gas.haEntities: "${e}" must look like sensor.shell_regular_gas`);
  if (g.pick !== 'cheapest' && g.pick !== 'average') throw new SettingsError('gas.pick must be cheapest or average');
  s.homeWifi = validateWifi(s.homeWifi, 'homeWifi');
  if (typeof s.saveDataOnHotspot !== 'boolean') s.saveDataOnHotspot = true;
  if (typeof s.askDriver !== 'boolean') s.askDriver = false;
  if (!isObj(s.placesFeed)) s.placesFeed = { url: null };
  const fu = s.placesFeed.url as unknown;
  if (fu === undefined || fu === '' || fu === null) s.placesFeed.url = null;
  else if (typeof fu !== 'string' || !/^https?:\/\/\S+$/i.test(fu.trim())) throw new SettingsError('placesFeed.url must start with http:// or https://');
  else s.placesFeed.url = fu.trim();
  s.payoffGoal = validatePayoffGoal(s.payoffGoal);
  try { s.truck = validateTruck(s.truck); s.drive = validateDrive(s.drive); } catch (e) { if (e instanceof DriveSettingsError) throw new SettingsError(e.message); throw e; }
  if (!Array.isArray(s.drivers)) throw new SettingsError('drivers must be a list');
  s.drivers = s.drivers.map((d, i) => validateDriver(d, i));
  if (new Set(s.drivers.map((d) => d.id)).size !== s.drivers.length) throw new SettingsError('two drivers have the same id');
  if (!s.drivers.some((d) => d.guest)) s.drivers.push(guestDriver());
  return s;
}

/** Defaults + a migrated file, validated. Pure (for tests and the store). */
export function loadSettings(migrated: Record<string, unknown>): Settings {
  const base = defaultSettings();
  const merged = deepMerge({ ...base, drivers: undefined }, { ...migrated, drivers: undefined }) as Settings;
  const raw = Array.isArray(migrated.drivers) ? migrated.drivers : base.drivers;
  merged.drivers = raw.map((d) => {
    if (!isObj(d)) return d as unknown as Driver;
    const def = newDriver(String(d.id ?? 'x'), String(d.name ?? 'Driver'));
    const out = deepMerge({ ...def, layout: undefined }, { ...d, layout: undefined }) as Driver;
    out.layout = isObj(d.layout) ? (structuredClone(d.layout) as unknown as Layout) : def.layout;
    if (d.theme !== undefined) out.theme = migrateTheme(d.theme) as Driver['theme'];
    // The Glass look (2026-11-22), once per driver (drive.lookV marks it done): the old default theme and the
    // Classic Drive screen were never picked, only defaults, so they move to Glass. A picked theme stays.
    if (!(isObj(d.drive) && d.drive.lookV === 1)) {
      if (isOldDefaultTheme(out.theme)) out.theme = defaultThemeSettings();
      if (isObj(out.drive) && (out.drive as Record<string, unknown>).layout === 'classic') (out.drive as Record<string, unknown>).layout = 'glass';
    }
    return out;
  });
  return validate(merged);
}

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 24) || 'driver';

type Listener = (s: Settings, prev: Settings) => void;

/** settings.json in DATA_DIR. Written atomically (temp + rename) so a power cut can't leave half a file. */
export class SettingsStore {
  private file: string;
  private s: Settings;
  private listeners: Listener[] = [];

  constructor(dataDir: string) {
    mkdirSync(dataDir, { recursive: true });
    this.file = path.join(dataDir, 'settings.json');
    this.s = defaultSettings();
    let raw: unknown;
    try {
      raw = JSON.parse(readFileSync(this.file, 'utf8'));
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') console.warn(`[settings] ${this.file} unreadable, using defaults: ${(e as Error).message}`);
      this.write();
      return;
    }
    try {
      this.s = loadSettings(migrateSettings(raw));
      // Once, at load: saved layouts get the Road trip screen (a layout saved later without it keeps that choice).
      const before = JSON.stringify(this.s.drivers.map((d) => d.layout));
      for (const d of this.s.drivers) d.layout = migrateTrafficLayout(migrateRoadTripLayout(d.layout));
      if (JSON.stringify(this.s.drivers.map((d) => d.layout)) !== before) { console.log('[settings] added the Road trip screen to saved layouts'); this.write(); }
      if (isPreDriverFile(raw)) {
        writeFileSync(this.file + '.pre-drivers.bak', JSON.stringify(raw, null, 2), { mode: 0o600 });
        console.log('[settings] moved settings.json to driver profiles (old copy kept as settings.json.pre-drivers.bak)');
        this.write();
      }
    } catch (e) {
      console.warn(`[settings] ${this.file} invalid, using defaults: ${(e as Error).message}`);
    }
  }

  get(): Settings { return this.s; }

  update(patch: unknown): Settings {
    return this.commit(mergeSettings(structuredClone(this.s), patch));
  }

  /** Tire pressure, Reset system: the only way the baseline changes. */
  setTpmsBaseline(base: Settings['vehicle']['tpmsBaseline']): Settings {
    return this.commit({ ...structuredClone(this.s), vehicle: { ...this.s.vehicle, tpmsBaseline: base } });
  }

  driver(id: string | null | undefined): Driver | undefined { return id ? this.s.drivers.find((d) => d.id === id) : undefined; }

  addDriver(input: unknown): Driver {
    if (!isObj(input)) throw new SettingsError('body must be a JSON object');
    if (typeof input.name !== 'string' || !input.name.trim()) throw new SettingsError('name is required');
    const taken = new Set(this.s.drivers.map((d) => d.id));
    let id = slug(input.name), n = 2;
    while (taken.has(id)) id = `${slug(input.name)}-${n++}`;
    const d = mergeDriver(newDriver(id, input.name.trim()), { initials: input.initials, color: input.color ?? '#4fc3d9', tracker: input.tracker ?? null });
    const named = this.s.drivers.filter((x) => !x.guest), guests = this.s.drivers.filter((x) => x.guest);
    this.commit({ ...structuredClone(this.s), drivers: structuredClone([...named, d, ...guests]) });
    return d;
  }

  updateDriver(id: string, patch: unknown): Driver | null {
    const cur = this.driver(id);
    if (!cur) return null;
    const d = mergeDriver(structuredClone(cur), patch);
    this.commit({ ...structuredClone(this.s), drivers: this.s.drivers.map((x) => (x.id === id ? d : structuredClone(x))) });
    return this.driver(id)!;
  }

  deleteDriver(id: string): boolean {
    const cur = this.driver(id);
    if (!cur) return false;
    if (cur.guest) throw new SettingsError('the Guest profile is built in and stays');
    if (this.s.drivers.filter((d) => !d.guest).length <= 1) throw new SettingsError('keep at least one named driver');
    this.commit({ ...structuredClone(this.s), drivers: structuredClone(this.s.drivers.filter((x) => x.id !== id)) });
    return true;
  }

  /** Record (or clear) a driver's photo; the file itself is written by the caller. */
  setDriverPhoto(id: string, photo: Driver['photo']): Driver['photo'] {
    if (!this.driver(id)) throw new SettingsError('no such driver');
    const next = this.commit({ ...structuredClone(this.s), drivers: this.s.drivers.map((d) => (d.id === id ? { ...structuredClone(d), photo } : structuredClone(d))) });
    return next.drivers.find((d) => d.id === id)!.photo;
  }

  /** Record (or clear) the truck photo; the file itself is written by the caller. */
  setTruckPhoto(photo: Settings['truck']['photo']): Settings {
    return this.commit({ ...structuredClone(this.s), truck: { ...structuredClone(this.s.truck), photo } });
  }

  onChange(l: Listener) { this.listeners.push(l); }

  private commit(next: Settings): Settings {
    const prev = this.s;
    this.s = validate(next);
    this.write();
    for (const l of this.listeners) { try { l(this.s, prev); } catch (e) { console.error('[settings] listener', e); } }
    return this.s;
  }

  private write() {
    const tmp = this.file + '.tmp';
    writeFileSync(tmp, JSON.stringify(this.s, null, 2), { mode: 0o600 });
    renameSync(tmp, this.file);
  }
}

/** The energy model: any missing number takes its default; out-of-range ones are refused. */
export function validateEnergyModel(v: unknown): EnergyModel {
  const d = DEFAULT_ENERGY_MODEL;
  const o = (isObj(v) ? v : {}) as Record<string, unknown>;
  const lim: Record<keyof EnergyModel, [number, number]> = { curbLb: [1000, 12000], driverLb: [0, 500], cdA: [0.2, 3], crr: [0.004, 0.03], driveEff: [0.5, 1], regenEff: [0, 1], auxKw: [0, 10] };
  const out = { ...d };
  for (const k of Object.keys(lim) as (keyof EnergyModel)[]) {
    if (o[k] === undefined || o[k] === null) continue;
    num(o[k], `energyModel.${k}`, lim[k][0], lim[k][1]);
    out[k] = o[k] as number;
  }
  return out;
}
