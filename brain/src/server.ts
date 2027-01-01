// HTTP + WebSocket per docs/contract.md.
import { tripEnergy } from './drive/energy.ts';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import Fastify, { type FastifyInstance } from 'fastify';
import fastifyStatic from '@fastify/static';
import fastifyWebsocket from '@fastify/websocket';
import type { WebSocket } from 'ws';
import type { Brain } from './brain.ts';
import { config } from './config.ts';
import { maskDriver, maskSettings, SettingsError, validateVehicle } from './settings.ts';
import { summarize, type Period } from './charges/summary.ts';
import { ChargeInputError, parseSessionInput, toCsv } from './charges/store.ts';
import { sessionOnPeak } from './charges/peak.ts';
import type { ChargeSession } from './types.ts';
import { mediaSourceOf, NowPlayingHub, parseMediaMessage } from './media.ts';
import { registerTrackB } from './trackb.ts';
import { registerRoadTripRoutes } from './roadtrip/routes.ts';
import { SkyService } from './sky/sky.ts';
import { tripBundle } from './globe/scene.ts';
import { addElevation, withMiles } from './roadtrip/route.ts';
import { PlaceInputError } from './stops/service.ts';
import { ImportError } from './import/phone.ts';
import { VehicleError, type MenuLevel } from './gas/vehicles.ts';
import { HaError, NOT_CONFIGURED } from './ha/client.ts';
import { HaPanel } from './ha/panel.ts';
import type { TimelineItem } from './types.ts';
import { registerDriveRoutes } from './drive/routes.ts';
import { RoutingError } from './roadtrip/routing.ts';
import { DEFAULT_DC_PER_KWH, busiestWeek, compareCars, roadMiles, simulateStored, simulateWeek, topDays, type GasCar, type StoredDrive, type WeekSim } from './weekSim.ts';
import type { Trip } from './types.ts';
import type { CompareVehicle } from './types.ts';
import { kvGet, kvSet } from './db.ts';
import { batteryHealth, homeKw, hoursToLimit, lowTires, tpmsReset } from './vehicle.ts';
import { parseTimeline, storeTimeline, TimelineError } from './import/timeline.ts';
import { dayRanges } from './import/phone.ts';
import { trackerPoints, type TrackerPoint } from './ha/client.ts';
import { registerMapsRoutes } from './maps/routes.ts';
import { clientIp } from './clientIp.ts';
import { PHONE_TRIP_SCORE, TripScores } from './tripScores.ts';
import { registerVehiclePhoto } from './drive/photo.ts';
import { registerDriverPhotos } from './drive/driverPhoto.ts';
import { mountOps } from './ops/routes.ts';
import { registerGoalRoutes } from './goal/routes.ts';
import { FamilyCars } from './cars/familyCars.ts';
import { tripsCsv } from './tripsCsv.ts';

const optStr = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null);
const srcOf = (v: unknown) => (v === 'phone' || v === 'truck' ? v : null);

/** Local day "YYYY-MM-DD" -> [start, end) ISO; null when not a date. */
export function dayBounds(day: string): [string, string] | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!m) return null;
  const a = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  const b = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + 1);
  return [a.toISOString(), b.toISOString()];
}

/** Header carrying a human-readable note with GET /api/chargers (e.g. "no API keys yet"). */
export const CHARGER_MESSAGE_HEADER = 'x-slate-message';

export async function buildServer(brain: Brain): Promise<FastifyInstance> {
  const scores = new TripScores((id) => brain.trips.samples(id), 20_000, { load: (id) => brain.trips.score(id), save: (id, k, s) => brain.trips.saveScore(id, k, s) });
  const app = Fastify({ logger: false, bodyLimit: 256 * 1024 });
  // Track D first: its login gate (an onRequest hook) has to cover every route below.
  await mountOps(app, brain);
  await app.register(fastifyWebsocket, { options: { maxPayload: 64 * 1024 } });

  // ---- WebSocket ------------------------------------------------------------
  const clients = new Set<WebSocket>();
  let wsTimer: NodeJS.Timeout | null = null;
  let lastWs = 0;
  const broadcast = () => {
    if (wsTimer) return;
    wsTimer = setTimeout(() => {
      wsTimer = null; lastWs = Date.now();
      if (!clients.size) return;
      const msg = JSON.stringify({ type: 'state', data: brain.getState() });
      for (const c of clients) if (c.readyState === 1) c.send(msg);
    }, Math.max(0, 100 - (Date.now() - lastWs))); // at most 10/s
  };
  brain.on('change', broadcast);

  // Now playing: each cockpit socket (per source) and the brain's Spotify poller report; when a socket goes away, so do its reports.
  const nowPlaying = new NowPlayingHub((np) => brain.setNowPlaying(np));
  const socketIds = new WeakMap<WebSocket, number>();
  let nextSocketId = 0;

  app.get('/ws', { websocket: true }, (socket, req) => {
    clients.add(socket);
    socketIds.set(socket, ++nextSocketId);
    socket.send(JSON.stringify({ type: 'state', data: brain.getState() }));
    socket.on('message', (raw: Buffer) => {
      let m: Record<string, unknown>;
      try { m = JSON.parse(raw.toString()); } catch { return; }
      if (m.type === 'relay' && typeof m.id === 'string' && typeof m.on === 'boolean') {
        const r = brain.setRelay(m.id, m.on);
        if (!r.ok) socket.send(JSON.stringify({ type: 'error', message: r.error }));
      } else if (m.type === 'soc' && typeof m.value === 'number' && m.value >= 0 && m.value <= 100) {
        brain.setManualSoc(m.value);
      } else if (m.type === 'media') {
        const np = parseMediaMessage(m), src = mediaSourceOf(m);
        if (np === undefined || src === undefined) return;
        nowPlaying.report(`ws${socketIds.get(socket)}:${src}`, np); // a screen with nothing playing doesn't clear another's
      } else if (m.type === 'gps') {
        brain.onTabletFix(m, clientIp(req), String(req.headers['user-agent'] ?? '')); // the dash tablet's own GPS (tabletGps.ts)
      }
    });
    const gone = () => {
      clients.delete(socket);
      nowPlaying.dropPrefix(`ws${socketIds.get(socket)}:`);
    };
    socket.on('close', gone);
    socket.on('error', gone);
  });

  // ---- API -------------------------------------------------------------------
  app.get('/api/health', async () => brain.health());
  app.get('/api/state', async () => brain.getState());

  app.get('/api/settings', async () => maskSettings(brain.settings.get()));
  app.put('/api/settings', async (req, reply) => {
    try { return maskSettings(brain.settings.update(req.body)); }
    catch (e) {
      if (e instanceof SettingsError) return reply.code(400).send({ error: e.message });
      throw e;
    }
  });

  app.get<{ Querystring: { lat?: string; lon?: string; soc?: string } }>('/api/chargers', async (req, reply) => {
    const st = brain.getState();
    const lat = req.query.lat !== undefined && req.query.lat !== '' ? Number(req.query.lat) : st.gps?.lat;
    const lon = req.query.lon !== undefined && req.query.lon !== '' ? Number(req.query.lon) : st.gps?.lon;
    const soc = req.query.soc !== undefined && req.query.soc !== '' ? Number(req.query.soc) : st.soc;
    if (lat === undefined || lon === undefined || !Number.isFinite(lat) || !Number.isFinite(lon)) {
      reply.header(CHARGER_MESSAGE_HEADER, 'No location yet: waiting for a GPS fix.');
      return [];
    }
    const r = await brain.finder.find(lat, lon, soc === null || soc === undefined || !Number.isFinite(soc) ? null : soc, brain.finderSettings());
    if (r.message) reply.header(CHARGER_MESSAGE_HEADER, encodeURIComponent(r.message));
    return r.chargers;
  });

  app.get<{ Querystring: { limit?: string; driver?: string; source?: string } }>('/api/trips', async (req) => {
    const limit = Math.max(1, Math.min(500, Number(req.query.limit ?? 50) || 50));
    return brain.trips.list(limit, { driver: optStr(req.query.driver), source: srcOf(req.query.source) });
  });
  // "Simulate my week": a driver's phone history as if driven in the Slate (weekSim.ts). Read only.
  //   ?source=ha (default): the tracker's fixes from Home Assistant (?tracker= or the driver's), last ~10 days there.
  //   ?source=stored: the driver's phone trips TA keeps (Google Timeline import, nightly Home Assistant import).
  //   ?from=YYYY-MM-DD (local; default last Sunday) &days=7 &startSoc= &chargeTo=
  const simParams = (driverId: string | null, q: { startSoc?: string; chargeTo?: string; dcPerKwh?: string }) => {
    const st = brain.settings.get();
    const v = brain.compareVehicle(driverId);
    const g = brain.gas.status(v.fuel);
    const pct = (x: string | undefined, d: number) => { const n = Number(x); return Number.isFinite(n) && n > 0 && n <= 100 ? n : d; };
    // Public fast charging: ?dcPerKwh=, else the average of what this truck has paid at public chargers.
    const paid = brain.charges.store.list(null, null, null).filter((c) => c.place === 'public' && c.cost !== null && c.kwh !== null && c.kwh > 0 && !c.simulated);
    const dcAvg = paid.length ? paid.reduce((s, c) => s + c.cost!, 0) / paid.reduce((s, c) => s + c.kwh!, 0) : null;
    const dcq = Number(q.dcPerKwh);
    const asked = Number.isFinite(dcq) && dcq > 0 && dcq < 5;
    const dcPerKwh = asked ? dcq : dcAvg === null ? DEFAULT_DC_PER_KWH : Math.round(dcAvg * 1000) / 1000;
    const dcEstimated = !asked && dcAvg === null;
    return {
      packKwh: st.packKwh, eff: { city: brain.drive.range.eff('city'), highway: brain.drive.range.eff('highway') }, highwayMph: st.drive.highwayMph,
      // Night charge: as asked, else the truck's charge limit (Vehicle settings), as the truck itself would stop.
      startSoc: pct(q.startSoc, st.vehicle.chargeLimitPct), chargeTo: pct(q.chargeTo, st.vehicle.chargeLimitPct), homeRate: st.homeRate, compare: v, homeKw: homeKw(st.vehicle.chargeAmps),
      gasPrice: g.today?.price ?? (g.manualPrice > 0 ? g.manualPrice : null), dcPerKwh, dcEstimated,
    };
  };
  // The gas cars a simulated week is compared against: the driver's compare vehicle, then
  // the extra ones kept for this screen. Each at its own grade's price: ?gas=regular:3.71,premium:4.51,
  // else today's Home Assistant price for that grade, else the regular price plus a typical spread.
  const SPREAD: Record<string, number> = { regular: 0, midgrade: 0.45, premium: 0.8, diesel: 0.6 };
  const withCars = (sim: WeekSim, driverId: string | null, gasQ: string | undefined): WeekSim & { compare: ReturnType<typeof compareCars> } => {
    const given = new Map<string, number>();
    for (const part of (gasQ ?? '').split(',')) {
      const [k, v] = part.split(':'); const n = Number(v);
      if (k && Number.isFinite(n) && n > 0 && n < 20) given.set(k.trim(), n);
    }
    const regular = given.get('regular') ?? brain.gas.status('regular').today?.price ?? (brain.settings.get().gas.manualPrice || null);
    const priced = (fuel: string): { gasPrice: number | null; priceEstimated: boolean } => {
      const g = given.get(fuel);
      if (g !== undefined) return { gasPrice: g, priceEstimated: false };
      const today = brain.gas.status(fuel as 'regular').today?.price;
      if (today !== undefined) return { gasPrice: today, priceEstimated: false };
      if (regular === null) return { gasPrice: null, priceEstimated: false };
      return { gasPrice: Math.round((regular + (SPREAD[fuel] ?? 0)) * 100) / 100, priceEstimated: fuel !== 'regular' };
    };
    // The driver's own compare vehicle first; a saved one that is the same car isn't listed twice.
    const main = brain.compareVehicle(driverId);
    const same = (a: CompareVehicle, b: CompareVehicle) => (a.id !== null && a.id === b.id) || (a.label === b.label && a.mpgCity === b.mpgCity && a.mpgHighway === b.mpgHighway);
    const cars: GasCar[] = [main, ...weekVehicles().filter((v) => !same(v, main))].map((v) => ({ vehicle: v, ...priced(v.fuel) }));
    return { ...sim, compare: compareCars(sim, cars) };
  };
  const weekVehicles = () => kvGet<CompareVehicle[]>(brain.db, 'weekSim.vehicles') ?? [];
  app.get('/api/trips/week-vehicles', async () => weekVehicles());
  app.put('/api/trips/week-vehicles', async (req, reply) => {
    const body = req.body;
    if (!Array.isArray(body) || body.length > 6) return reply.code(400).send({ error: 'a list of up to 6 vehicles' });
    try {
      const list = body.map((v, i) => validateVehicle(v, `vehicle ${i + 1}`));
      kvSet(brain.db, 'weekSim.vehicles', list);
      return list;
    } catch (e) { return reply.code(400).send({ error: (e as Error).message }); }
  });
  // The truck's Vehicle settings menu, as TA follows it (vehicle.ts).
  app.get('/api/vehicle/status', async () => {
    const st = brain.settings.get();
    const tpms = brain.getState().tpms;
    return {
      ...st.vehicle,
      homeKw: homeKw(st.vehicle.chargeAmps),
      hoursFrom10: hoursToLimit(st.packKwh, st.vehicle, 10),
      battery: batteryHealth(brain.charges.store.list(null, null, null), st.packKwh),
      tpms, low: lowTires(tpms, st.vehicle.tpmsBaseline, 30),
    };
  });
  // Tire pressure, Reset system: after checking and filling all four tires.
  app.post('/api/vehicle/tpms-reset', async (_req, reply) => {
    const base = tpmsReset(brain.getState().tpms);
    if (!base) return reply.code(409).send({ error: 'Not every tire has a pressure reading right now: check the tire sensors, then try again.' });
    brain.settings.setTpmsBaseline(base);
    return base;
  });
  // The truck's fault codes: asks the truck box's OBD reader to clear them. Refused without a reader, or moving.
  app.post('/api/truck/codes/clear', async (_req, reply) => {
    const r = brain.clearTruckCodes();
    if (!r.ok) return reply.code(r.status).send({ error: r.error });
    return { ok: true };
  });
  // A stored phone trip: Home Assistant imports link their stops (straight-line miles); Timeline drives don't.
  const storedDrive = (t: Trip): StoredDrive => ({ startedAt: Date.parse(t.startedAt), endedAt: Date.parse(t.endedAt ?? t.startedAt), miles: t.miles, straight: t.from !== null || t.to !== null });
  const localDay = (v: string | undefined): Date | null | 'bad' => {
    if (!v) return null;
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
    return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : 'bad';
  };
  app.get<{ Querystring: { source?: string; tracker?: string; driver?: string; from?: string; days?: string; dates?: string; startSoc?: string; chargeTo?: string; dcPerKwh?: string; gas?: string } }>('/api/trips/simulate-week', async (req, reply) => {
    const q = req.query;
    const st = brain.settings.get();
    const driver = st.drivers.find((d) => d.id === (q.driver ?? st.drivers[0]?.id)) ?? null;
    const nDays = Math.min(31, Math.max(1, Number(q.days ?? 7) || 7));
    const f = localDay(q.from);
    if (f === 'bad') return reply.code(400).send({ error: 'from must be YYYY-MM-DD' });
    const now = new Date();
    const start = f ?? new Date(now.getFullYear(), now.getMonth(), now.getDate() - now.getDay() - 7);
    const end = new Date(start.getFullYear(), start.getMonth(), start.getDate() + nDays);
    let days = dayRanges(start, end);
    const p = simParams(driver?.id ?? null, q);
    // ?dates=YYYY-MM-DD,... : any days (say the top 7 of six months), simulated back to back as one week.
    if (q.dates) {
      const picked = q.dates.split(',').map((s) => localDay(s.trim()));
      if (picked.length > 31 || picked.some((d) => d === null || d === 'bad')) return reply.code(400).send({ error: 'dates must be up to 31 YYYY-MM-DD, comma separated' });
      days = (picked as Date[]).sort((a, b) => a.getTime() - b.getTime()).map((d) => [d, new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1)] as [Date, Date]);
    }
    if (q.source === 'stored') {
      if (!driver) return reply.code(400).send({ error: 'driver is required' });
      const stored = brain.trips.between(days[0][0].toISOString(), days[days.length - 1][1].toISOString(), { driver: driver.id, source: 'phone' });
      return withCars(simulateStored(stored.map(storedDrive), days, p, `${driver.name}: stored phone trips`), driver.id, q.gas);
    }
    const tracker = q.tracker ?? driver?.tracker ?? null;
    if (!tracker || !/^(device_tracker|person)\.[a-z0-9_]+$/.test(tracker)) return reply.code(400).send({ error: 'tracker must be device_tracker.x or person.x (or set the driver\'s phone tracker in Settings)' });
    const points: TrackerPoint[] = [];
    try {
      for (const [a, b] of days) points.push(...trackerPoints(await brain.ha.history(tracker, a, b)).points);
    } catch (e) { return reply.code(502).send({ error: `Home Assistant: ${(e as Error).message}` }); }
    return withCars(simulateWeek(points, days, p, tracker), driver?.id ?? null, q.gas);
  });
  // The 7 days with the most driving in the driver's stored phone trips (default: the last 6 months).
  app.get<{ Querystring: { driver?: string; months?: string } }>('/api/trips/busiest-week', async (req, reply) => {
    const st = brain.settings.get();
    const driver = st.drivers.find((d) => d.id === (req.query.driver ?? st.drivers[0]?.id));
    if (!driver) return reply.code(400).send({ error: 'no such driver' });
    const months = Math.min(24, Math.max(1, Number(req.query.months ?? 6) || 6));
    const now = new Date();
    const from = new Date(now.getFullYear(), now.getMonth() - months, now.getDate());
    const to = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
    const stored = brain.trips.between(from.toISOString(), to.toISOString(), { driver: driver.id, source: 'phone' });
    const best = busiestWeek(stored.map(storedDrive).map((d) => ({ ...d, miles: roadMiles(d) })), from, to);
    return { driver: driver.id, months, trips: stored.length, best };
  });
  // The n separate days with the most driving (default 7 in 6 months): a made-up hardest week.
  app.get<{ Querystring: { driver?: string; months?: string; n?: string; by?: string } }>('/api/trips/top-days', async (req, reply) => {
    const st = brain.settings.get();
    const driver = st.drivers.find((d) => d.id === (req.query.driver ?? st.drivers[0]?.id));
    if (!driver) return reply.code(400).send({ error: 'no such driver' });
    const months = Math.min(24, Math.max(1, Number(req.query.months ?? 6) || 6));
    const n = Math.min(31, Math.max(1, Number(req.query.n ?? 7) || 7));
    const now = new Date();
    const from = new Date(now.getFullYear(), now.getMonth() - months, now.getDate());
    const to = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
    const stored = brain.trips.between(from.toISOString(), to.toISOString(), { driver: driver.id, source: 'phone' });
    const by = req.query.by === 'highway' || req.query.by === 'city' ? req.query.by : 'miles';
    const hwyMph = brain.settings.get().drive.highwayMph;
    return { driver: driver.id, months, trips: stored.length, top: topDays(stored.map(storedDrive).map((d) => ({ ...d, miles: roadMiles(d) })), from, to, n, by, hwyMph) };
  });
  // Google Maps Timeline export (JSON) -> the driver's phone trips (import/timeline.ts). Needs the login.
  app.post<{ Querystring: { driver?: string } }>('/api/import/google-timeline', { bodyLimit: 300 * 1024 * 1024 }, async (req, reply) => {
    const st = brain.settings.get();
    const driver = st.drivers.find((d) => d.id === (req.query.driver ?? st.drivers[0]?.id));
    if (!driver || driver.guest) return reply.code(400).send({ error: 'pick a driver (not Guest)' });
    try {
      const drives = parseTimeline(req.body);
      return { driver: driver.id, ...storeTimeline(brain.trips, brain.db, driver.id, drives) };
    } catch (e) { if (e instanceof TimelineError) return reply.code(400).send({ error: e.message }); throw e; }
  });
  // Every drive as a spreadsheet: miles, kWh, cost (charging loss included), drive score. ?driver= &days= (default all)
  // Simulated (SIM=1) trips are left out unless ?sim=1: on the NAS they were thousands of the sim's drives.
  app.get<{ Querystring: { driver?: string; days?: string; sim?: string } }>('/api/trips.csv', async (req, reply) => {
    const st = brain.settings.get();
    const days = Number(req.query.days);
    const from = Number.isFinite(days) && days > 0 ? new Date(Date.now() - days * 86_400_000).toISOString() : null;
    const trips = brain.trips.between(from, null, { driver: optStr(req.query.driver), real: req.query.sim !== '1' }).filter((t) => t.endedAt);
    const names = new Map(st.drivers.map((d) => [d.id, d.name]));
    // Scores are remembered per trip and worked out a few at a time, so the brain keeps answering while
    // a long history is scored; a second tap while this sheet is building shares its result (tripScores.ts).
    const csv = await scores.once(`csv|${req.query.driver ?? ''}|${req.query.days ?? ''}|${req.query.sim ?? ''}`, async () => {
      const byTrip = await scores.many(trips);
      return tripsCsv(trips, {
        charges: brain.charges.store.list(null, null, null), settings: st,
        score: (t) => byTrip.get(t.id) ?? PHONE_TRIP_SCORE,
        driverName: (id) => (id ? names.get(id) ?? id : null),
      });
    });
    return reply.header('content-type', 'text/csv; charset=utf-8').header('content-disposition', 'attachment; filename="truck-drives.csv"').send(csv);
  });
  app.get<{ Params: { id: string } }>('/api/trips/:id', async (req, reply) => {
    const t = brain.trips.get(Number(req.params.id));
    if (!t) return reply.code(404).send({ error: 'no such trip' });
    // The drive score and coaching tips (drive/score.ts); phone trips have no speed samples to score.
    const score = t.source === 'truck' && t.endedAt ? scores.get(t) : null;
    return { ...t, points: brain.trips.points(t.id), score };
  });
  // The trip's energy for review after the drive: measured pack power where the truck box sent it, the physics model elsewhere.
  app.get<{ Params: { id: string } }>('/api/trips/:id/energy', async (req, reply) => {
    const id = Number(req.params.id);
    const t = brain.trips.get(id);
    if (!t) return reply.code(404).send({ error: 'no such trip' });
    const load = brain.trips.load(id) ?? { lb: null, note: null };
    return { tripId: id, load, model: brain.settings.get().energyModel, ...tripEnergy(brain.trips.samples(id), brain.settings.get().energyModel, load.lb ?? 0) };
  });
  app.put<{ Params: { id: string } }>('/api/trips/:id/load', async (req, reply) => {
    const b = (req.body ?? {}) as { lb?: unknown; note?: unknown };
    const lb = b.lb === null || b.lb === undefined || b.lb === '' ? null : Number(b.lb);
    if (lb !== null && !(Number.isFinite(lb) && lb >= 0 && lb <= 5000)) return reply.code(400).send({ error: 'lb is 0-5000 (passengers and cargo beyond the driver), or null' });
    const note = typeof b.note === 'string' && b.note.trim() ? b.note.trim().slice(0, 80) : null;
    return brain.trips.setLoad(Number(req.params.id), lb === null ? null : Math.round(lb), note) ? { lb, note } : reply.code(404).send({ error: 'no such trip' });
  });

  // ---- drivers ---------------------------------------------------------------
  const settingsErr = (e: unknown, reply: { code: (n: number) => { send: (b: unknown) => unknown } }) => {
    if (e instanceof SettingsError) return reply.code(400).send({ error: e.message });
    throw e;
  };
  app.get('/api/drivers', async () => brain.settings.get().drivers.map(maskDriver));
  app.post('/api/drivers', async (req, reply) => {
    try { return reply.code(201).send(maskDriver(brain.settings.addDriver(req.body ?? {}))); } catch (e) { return settingsErr(e, reply); }
  });
  app.put<{ Params: { id: string } }>('/api/drivers/:id', async (req, reply) => {
    try { const d = brain.settings.updateDriver(req.params.id, req.body ?? {}); return d ? maskDriver(d) : reply.code(404).send({ error: 'no such driver' }); } catch (e) { return settingsErr(e, reply); }
  });
  app.delete<{ Params: { id: string } }>('/api/drivers/:id', async (req, reply) => {
    try { return brain.settings.deleteDriver(req.params.id) ? reply.code(204).send() : reply.code(404).send({ error: 'no such driver' }); } catch (e) { return settingsErr(e, reply); }
  });
  app.post('/api/driver', async (req, reply) => {
    const id = (req.body as { id?: unknown } | null)?.id;
    if (typeof id !== 'string') return reply.code(400).send({ error: 'id is required' });
    const r = brain.setDriver(id);
    return r.ok ? brain.getState().driver : reply.code(404).send({ error: r.error });
  });
  app.post('/api/driver/dismiss', async () => { brain.dismissSuggestion(); return { ok: true }; });

  // ---- network ---------------------------------------------------------------
  app.get('/api/network', async () => ({ status: brain.net.status, candidates: brain.net.cands }));
  app.post('/api/network/connect', async (req, reply) => {
    const id = (req.body as { id?: unknown } | null)?.id;
    if (typeof id !== 'string') return reply.code(400).send({ error: 'id is required (e.g. "hotspot:jeff")' });
    if (!brain.net.pick(id)) return reply.code(404).send({ error: `no network "${id}" (GET /api/network lists them)` });
    await brain.net.tick();
    return { status: brain.net.status, candidates: brain.net.cands };
  });
  app.post('/api/network/auto', async () => { brain.net.pick(null); await brain.net.tick(); return { status: brain.net.status, candidates: brain.net.cands }; });

  // ---- stops, places, timeline -------------------------------------------------
  const isoOrNull = (v?: string) => (v && Number.isFinite(Date.parse(v)) ? new Date(v).toISOString() : null);
  app.get<{ Querystring: { from?: string; to?: string; driver?: string; source?: string; limit?: string } }>('/api/stops', async (req) =>
    brain.stops.stops.list({ from: isoOrNull(req.query.from), to: isoOrNull(req.query.to), driver: optStr(req.query.driver), source: srcOf(req.query.source), limit: Math.max(1, Math.min(2000, Number(req.query.limit ?? 200) || 200)) }));
  app.put<{ Params: { id: string } }>('/api/stops/:id/name', async (req, reply) => {
    try {
      const r = brain.stops.nameFromStop(Number(req.params.id), req.body ?? {}, brain.activeDriver().id);
      return r ?? reply.code(404).send({ error: 'no such stop' });
    } catch (e) { if (e instanceof PlaceInputError) return reply.code(400).send({ error: e.message }); throw e; }
  });
  app.get<{ Querystring: { date?: string; driver?: string } }>('/api/timeline', async (req, reply) => {
    const date = req.query.date ?? new Date().toLocaleDateString('en-CA');
    const b = dayBounds(date);
    if (!b) return reply.code(400).send({ error: 'date must be YYYY-MM-DD' });
    const driver = optStr(req.query.driver);
    const items: TimelineItem[] = [
      ...brain.stops.stops.overlapping(b[0], b[1], driver).map((s) => ({ kind: 'stop' as const, ...s })),
      ...brain.trips.overlapping(b[0], b[1], { driver }).map((t) => ({ kind: 'trip' as const, ...t })),
    ].sort((x, y) => Date.parse(x.kind === 'stop' ? x.arrivedAt : x.startedAt) - Date.parse(y.kind === 'stop' ? y.arrivedAt : y.startedAt) || (x.kind === 'stop' ? -1 : 1));
    return { date, items };
  });
  app.get<{ Querystring: { driver?: string } }>('/api/places', async (req) => brain.stops.placesWithVisits(optStr(req.query.driver)));
  app.get<{ Querystring: { q?: string } }>('/api/geocode/search', async (req, reply) => {
    const q = String(req.query.q ?? '').trim();
    if (q.length < 3) return reply.code(400).send({ error: 'type at least 3 letters' });
    const r = brain.stops.searchAddress(q);
    return r ? { results: await r } : reply.code(503).send({ error: 'address search is off (GEOCODE_DISABLED)' });
  });
  app.get<{ Querystring: { driver?: string } }>('/api/places/suggestions', async (req) => brain.stops.suggestions(optStr(req.query.driver)));
  app.post('/api/places', async (req, reply) => {
    try { return reply.code(201).send(brain.stops.createPlace(req.body ?? {}, brain.activeDriver().id).place); }
    catch (e) { if (e instanceof PlaceInputError) return reply.code(400).send({ error: e.message }); throw e; }
  });
  app.put<{ Params: { id: string } }>('/api/places/:id', async (req, reply) => {
    try { return brain.stops.updatePlace(Number(req.params.id), req.body ?? {}) ?? reply.code(404).send({ error: 'no such place' }); }
    catch (e) { if (e instanceof PlaceInputError) return reply.code(400).send({ error: e.message }); throw e; }
  });
  app.delete<{ Params: { id: string } }>('/api/places/:id', async (req, reply) =>
    brain.stops.deletePlace(Number(req.params.id)) ? reply.code(204).send() : reply.code(404).send({ error: 'no such place' }));

  // ---- phone history import ----------------------------------------------------
  app.get('/api/import/phone', async () => brain.importer.status());
  app.get('/api/import/phone/auto', async () => ({ enabled: brain.phoneAutoImport }));
  app.put('/api/import/phone/auto', async (req, reply) => {
    const on = (req.body as { enabled?: unknown } | null)?.enabled;
    if (typeof on !== 'boolean') return reply.code(400).send({ error: 'enabled must be true or false' });
    brain.setPhoneAutoImport(on);
    return { enabled: on };
  });
  app.post('/api/import/phone', async (req, reply) => {
    try { return reply.code(202).send(brain.importer.start(req.body ?? {})); }
    catch (e) { if (e instanceof ImportError) return reply.code(e.status).send({ error: e.message }); throw e; }
  });

  // ---- Home Assistant, gas, compare vehicle --------------------------------------
  app.get('/api/ha/status', async () => {
    if (!brain.ha.configured()) return { configured: false, reachable: false, message: NOT_CONFIGURED };
    try { await brain.ha.get('/api/'); return { configured: true, reachable: true, message: null }; }
    catch (e) { return { configured: true, reachable: false, message: (e as Error).message }; }
  });
  app.get('/api/ha/gasbuddy', async () => brain.gas.find());
  // The Home screen (garage + HA tiles). Control is limited to its own entities.
  const haPanel = new HaPanel(brain.db, brain.ha);
  const haFail = (e: unknown, reply: { code: (n: number) => { send: (b: unknown) => unknown } }) => {
    if (e instanceof HaError) return reply.code(e.status && e.status >= 400 && e.status < 600 ? e.status : 502).send({ error: e.message });
    throw e;
  };
  // The family's cars, read from Traccar (docs/plans/plan-family-cars.md). ?refresh=1 skips the 30 s cache.
  const familyCars = new FamilyCars(() => brain.settings.get().familyCars ?? { url: null, user: null });
  app.get('/api/cars', async (req) => familyCars.report((req.query as { refresh?: string }).refresh === '1'));
  app.get('/api/ha/panel', async (_req, reply) => { try { return await haPanel.view(); } catch (e) { return haFail(e, reply); } });
  app.put('/api/ha/panel', async (req, reply) => { try { return haPanel.save(req.body); } catch (e) { return haFail(e, reply); } });
  app.get('/api/ha/garage', async (_req, reply) => { try { return await haPanel.garage(); } catch (e) { return haFail(e, reply); } });
  // A still from one of the Home screen's cameras (only those), through the brain so HA's token never reaches the tablet.
  app.get<{ Querystring: { entity?: string } }>('/api/ha/camera', async (req, reply) => {
    try {
      const img = await haPanel.cameraImage(String(req.query.entity ?? ''));
      return reply.header('cache-control', 'no-store').type(img.type).send(Buffer.from(img.body));
    } catch (e) { return haFail(e, reply); }
  });
  app.post('/api/ha/act', async (req, reply) => {
    const b = (req.body ?? {}) as { entity?: unknown; action?: unknown };
    if (typeof b.entity !== 'string' || typeof b.action !== 'string') return reply.code(400).send({ error: 'send {entity, action}' });
    try { return await haPanel.act(b.entity, b.action); } catch (e) { return haFail(e, reply); }
  });
  app.get<{ Querystring: { q?: string } }>('/api/ha/entities', async (req, reply) => { try { return await haPanel.search(String(req.query.q ?? '')); } catch (e) { return haFail(e, reply); } });
  app.get<{ Querystring: { dashboard?: string } }>('/api/ha/dashboard', async (req, reply) => { try { return { entities: await haPanel.fromDashboard(String(req.query.dashboard ?? '')) }; } catch (e) { return haFail(e, reply); } });
  app.get<{ Querystring: { driver?: string } }>('/api/gas', async (req) => brain.gas.status(brain.compareVehicle(optStr(req.query.driver) ?? brain.activeDriver().id).fuel));
  app.post('/api/gas/refresh', async () => { await brain.gas.poll(); return brain.gas.status(brain.compareVehicle(brain.activeDriver().id).fuel); });
  const vehErr = (e: unknown, reply: { code: (n: number) => { send: (b: unknown) => unknown } }) => {
    if (e instanceof VehicleError) return reply.code(e.status).send({ error: e.message });
    throw e;
  };
  app.get<{ Params: { level: string }; Querystring: { year?: string; make?: string; model?: string } }>('/api/vehicles/menu/:level', async (req, reply) => {
    const level = req.params.level as MenuLevel;
    if (!['year', 'make', 'model', 'options'].includes(level)) return reply.code(404).send({ error: 'level is year, make, model or options' });
    try { return await brain.vehicles.menu(level, req.query); } catch (e) { return vehErr(e, reply); }
  });
  app.get<{ Params: { id: string } }>('/api/vehicles/:id', async (req, reply) => {
    try { return await brain.vehicles.vehicle(Number(req.params.id)); } catch (e) { return vehErr(e, reply); }
  });

  // ---- charge sessions -----------------------------------------------------------
  const range = (q: { from?: string; to?: string }) => [isoOrNull(q.from), isoOrNull(q.to)] as const;
  const withPeak = (list: ChargeSession[]) => { const rate = brain.settings.get().homeRate; return list.map((s) => ({ ...s, onPeak: s.place === 'home' ? sessionOnPeak(s, rate)?.name ?? null : null })); };
  app.get<{ Querystring: { from?: string; to?: string; driver?: string } }>('/api/charges', async (req) => withPeak(brain.charges.store.list(...range(req.query), optStr(req.query.driver))));
  app.get<{ Querystring: { from?: string; to?: string; driver?: string } }>('/api/charges.csv', async (req, reply) => {
    reply.header('content-type', 'text/csv; charset=utf-8').header('content-disposition', 'attachment; filename="charges.csv"');
    return toCsv(brain.charges.store.list(...range(req.query), optStr(req.query.driver)).reverse());
  });
  app.get<{ Querystring: { period?: string; driver?: string } }>('/api/charges/summary', async (req) => {
    const period: Period = req.query.period === 'year' ? 'year' : 'month';
    const driver = optStr(req.query.driver);
    const vehicle = brain.compareVehicle(driver);
    // Phone trips are someone's phone, not the truck: they never count here.
    return summarize(brain.charges.store.list(null, null, driver), brain.trips.between(null, null, { driver, source: 'truck' }), period, { vehicle, priceFor: brain.gas.priceFor(vehicle.fuel) });
  });
  const gpsNow = () => { const g = brain.getState().gps; return g?.fix ? { lat: g.lat, lon: g.lon } : null; };
  app.post('/api/charges', async (req, reply) => {
    try { return reply.code(201).send(brain.charges.createManual(parseSessionInput(req.body ?? {}), brain.settings.get(), gpsNow(), brain.activeDriver().id)); }
    catch (e) { if (e instanceof ChargeInputError) return reply.code(400).send({ error: e.message }); throw e; }
  });
  app.put<{ Params: { id: string } }>('/api/charges/:id', async (req, reply) => {
    try {
      const s = brain.charges.update(Number(req.params.id), parseSessionInput(req.body ?? {}));
      return s ?? reply.code(404).send({ error: 'no such session' });
    } catch (e) { if (e instanceof ChargeInputError) return reply.code(400).send({ error: e.message }); throw e; }
  });
  app.delete<{ Params: { id: string } }>('/api/charges/:id', async (req, reply) => {
    return brain.charges.delete(Number(req.params.id)) ? reply.code(204).send() : reply.code(404).send({ error: 'no such session' });
  });

  registerGoalRoutes(app, brain.goal, () => brain.refreshGoal());
  registerDriveRoutes(app, brain.drive);
  registerMapsRoutes(app, config.dataDir, brain.db, () => { const g = brain.getState().gps; return g?.fix ? { lat: g.lat, lon: g.lon } : null; });
  registerRoadTripRoutes(app, brain.roadTrip, brain.samples);
  // Route planning: the local GraphHopper, the public OSRM fallback, the towing cap (roadtrip/routing.ts).
  app.get('/api/routing', async () => brain.routing.status());
  app.put('/api/routing', async (req, reply) => {
    try { brain.routing.patch(req.body); return await brain.routing.status(); } catch (e) { if (e instanceof RoutingError) return reply.code(400).send({ error: e.message }); throw e; }
  });
  app.get('/api/traffic', async () => brain.traffic.view());
  const sky = new SkyService();
  // God's Eye View scene bundles: IMPORT in God's Eye's Scenes panel.
  const sendBundle = (reply: { header: (k: string, v: string) => unknown; type: (t: string) => { send: (b: string) => unknown } }, name: string, b: unknown) => {
    reply.header('content-disposition', `attachment; filename="${name.replace(/[^a-z0-9-]+/gi, '-').toLowerCase()}.gevbundle.json"`);
    return reply.type('application/json').send(JSON.stringify(b));
  };
  app.get('/api/roadtrip/scene.gevbundle.json', async (_req, reply) => {
    const d = brain.roadTrip.sceneData();
    if (!d) return reply.code(404).send({ error: 'Plan a trip first.' });
    return sendBundle(reply, d.title, tripBundle({ title: d.title, route: d.route, stops: d.stops, attribution: 'Truck Assistant road-trip plan' }));
  });
  app.get<{ Params: { id: string } }>('/api/trips/:id/scene.gevbundle.json', async (req, reply) => {
    const t = brain.trips.get(Number(req.params.id));
    if (!t) return reply.code(404).send({ error: 'no such trip' });
    const pts = brain.trips.points(t.id).map((p) => ({ lat: p.lat, lon: p.lon }));
    if (pts.length < 2) return reply.code(409).send({ error: 'This trip has no GPS track to replay.' });
    // Heights from Open-Meteo so the line sits on the ground in hilly country (none: at 0 m).
    const r = await addElevation({ points: withMiles(pts.length > 2000 ? pts.filter((_, i) => i % Math.ceil(pts.length / 2000) === 0) : pts), miles: 0, minutes: 0, source: 'osrm', elevation: false });
    const route = r.points.map((p) => ({ lat: p.lat, lon: p.lon, elevM: p.elevM }));
    const name = `Trip ${new Date(t.startedAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}${t.from?.name && t.to?.name ? `: ${t.from.name} to ${t.to.name}` : ''}`;
    const stops = [{ id: 'start', name: t.from?.name ?? 'Start', ...route[0], kind: 'start' as const }, { id: 'end', name: t.to?.name ?? 'End', ...route[route.length - 1], kind: 'end' as const }];
    return sendBundle(reply, name, tripBundle({ title: name, route, stops, attribution: 'Truck Assistant trip log', flyAlong: true }));
  });
  app.get('/api/hazards', async () => brain.hazards.view());
  // Camp mode's sky: ISS passes over the truck, and the plane overhead.
  app.get('/api/sky/passes', async (_req, reply) => {
    const g = brain.getState().gps;
    if (!g?.fix) return reply.code(409).send({ error: 'No GPS fix yet.' });
    try { return { passes: await sky.passes(g.lat, g.lon) }; } catch (e) { return reply.code(502).send({ error: (e as Error).message }); }
  });
  app.get('/api/sky/overhead', async (_req, reply) => {
    const g = brain.getState().gps;
    if (!g?.fix) return reply.code(409).send({ error: 'No GPS fix yet.' });
    try { return { aircraft: await sky.overhead(g.lat, g.lon) }; } catch (e) { return reply.code(502).send({ error: (e as Error).message }); }
  });
  app.post('/api/hazards/refresh', async () => { await brain.hazards.tick(Date.now(), true); return brain.hazards.view(); });
  // DEMO: the invented AZ511 cameras' pictures (DEMO_FOOTAGE/traffic-<id>.jpg, else a drawn placeholder).
  app.get<{ Params: { id: string } }>('/api/traffic/demo-cam/:id', async (req, reply) => {
    const id = String(req.params.id).replace(/\.svg$/, '').replace(/[^0-9]/g, '');
    const dir = process.env.DEMO_FOOTAGE;
    const jpg = dir ? path.join(dir, `traffic-${id}.jpg`) : null;
    if (config.demo && jpg && existsSync(jpg)) return reply.type('image/jpeg').send(readFileSync(jpg));
    const t = new Date().toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', second: '2-digit' });
    return reply.type('image/svg+xml').header('cache-control', 'no-store').send(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 180"><rect width="320" height="180" fill="#2a3138"/><path d="M0 180 L140 70 L180 70 L320 180Z" fill="#3b444c"/><path d="M160 72 L160 180" stroke="#e9c46a" stroke-width="3" stroke-dasharray="12 10"/><text x="10" y="22" fill="#dfe6ea" font-family="sans-serif" font-size="14">Demo camera ${id}</text><text x="10" y="170" fill="#9fb0ba" font-family="monospace" font-size="12">${t}</text></svg>`);
  });
  app.post('/api/traffic/refresh', async () => { await brain.traffic.tick(); return brain.traffic.view(); });
  await registerVehiclePhoto(app, brain.settings, config.dataDir);
  await registerDriverPhotos(app, brain.settings, config.dataDir);
  // ---- Track B: media sources, WOPR, charging receipts (brain/src/trackb.ts) ----
  // Kept on the app for the Parked routes (Plex video shares Track B's Plex connection).
  (app as unknown as { trackb: Awaited<ReturnType<typeof registerTrackB>> }).trackb = await registerTrackB(app, brain, nowPlaying);
  // …and the now-playing hub, for the dash tablet's own apps (parkedRoutes.ts, tablet.ts).
  (app as unknown as { nowPlaying: NowPlayingHub }).nowPlaying = nowPlaying;

  // ---- UI --------------------------------------------------------------------
  const uiBuilt = existsSync(path.join(config.uiDir, 'index.html'));
  if (uiBuilt) {
    await app.register(fastifyStatic, { root: config.uiDir, index: ['index.html'], wildcard: true });
    const settingsPage = (_: unknown, reply: { sendFile: (f: string) => unknown }) => reply.sendFile('settings.html');
    app.get('/settings', settingsPage as never);
    app.get('/settings/', settingsPage as never);
  } else {
    const msg = `Cockpit UI not built (looked in ${config.uiDir}). Run "npm run build" at the repo root, or use "npm run dev".`;
    app.get('/', async (_req, reply) => reply.code(503).type('text/plain').send(msg));
    app.get('/settings', async (_req, reply) => reply.code(503).type('text/plain').send(msg));
    console.warn(`[ui] ${msg}`);
  }

  app.setErrorHandler((err: Error & { statusCode?: number }, _req, reply) => {
    console.error('[http]', err);
    const code = (err as { statusCode?: number }).statusCode ?? 500;
    reply.code(code).send({ error: code >= 500 ? 'internal error' : err.message });
  });

  return app;
}
