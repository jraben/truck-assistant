// The settings portal at /settings. Phone-first; also reachable from the cockpit rail.
import { TabletBattery } from './TabletBattery.tsx';
import { useEffect, useState } from 'preact/hooks';
import type { TouPeriod } from '../../../brain/src/types.ts';
import { activeDriver, api, settingsStore, stateStore, useStore, type Health, type Settings } from '../lib/brain.ts';
import { paintTheme, pickTheme } from '../lib/theme.ts';
import { ChargeForm, CostSessions, CostSummary } from '../components/costs.tsx';
import { GoalSettings } from '../components/goal.tsx';
import { DriversSection } from './DriversSection.tsx';
import { VehiclePicker } from './VehiclePicker.tsx';
import { VersionBar } from '../components/VersionBar.tsx';
import { PageNav } from '../components/PageNav.tsx';
import { CompareVehicles } from './CompareVehicles.tsx';
import { VehicleSection } from './VehicleSection.tsx';
import { GasSection, ImportSection, PlacesSection } from './HaSections.tsx';
import { DriveSection } from './DriveSection.tsx';
import { FamilyCarsSection } from './FamilyCarsSection.tsx';
import { MapsSection } from './MapsSection.tsx';
import { PassengerSetting } from '../drive/Passenger.tsx';
import { NavSection } from './NavSection.tsx';
import { RoutingSection } from './RoutingSection.tsx';
import { TrackBSections } from './TrackBSections.tsx';
import { RemoteSection } from './RemoteSection.tsx';
import { OpsSections } from '../ops/OpsSettings.tsx';
import { PROJECT } from '../../../brain/src/project.ts';
import { TrafficSection } from './TrafficSection.tsx';
import { ContactsSection } from './ContactsSection.tsx';
import { chipLabel, readSections, searchSections, type SectionEntry } from './search.ts';

const RELAYS = ['relay_1', 'relay_2', 'relay_3', 'relay_4', 'relay_5', 'relay_6'];
const DAYS = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];

// familyCars is saved by its own section (FamilyCarsSection), never by the main Save.
type Draft = Omit<Settings, 'keys' | 'drivers' | 'familyCars'>;
type Secrets = { afdc: string; openChargeMap: string; placesFeed: string; googlePlaces: string; haToken: string; homeWifi: string };
const NO_SECRETS: Secrets = { afdc: '', openChargeMap: '', placesFeed: '', googlePlaces: '', haToken: '', homeWifi: '' };

const toDraft = (s: Settings): Draft => {
  const { keys: _k, drivers: _d, familyCars: _f, ...rest } = structuredClone(s);
  delete rest.homeAssistant.token;
  if (rest.homeWifi) delete rest.homeWifi.password;
  return rest;
};

const TABS = [
  { id: 'charging', label: 'Charging & costs' },
  { id: 'drivers', label: 'Drivers & themes' },
  { id: 'truck', label: 'Truck' },
  { id: 'connections', label: 'Home Assistant & places' },
  { id: 'media', label: 'Media & WOPR' },
  { id: 'cameras', label: 'Cameras & remote' },
  { id: 'system', label: 'Logs & system' },
] as const;
type TabId = (typeof TABS)[number]['id'];
/** Tabs whose fields are in the shared draft, so they get the Save bar. */
const DRAFT_TABS: readonly TabId[] = ['charging', 'truck', 'connections'];

/** The tab for the current hash: a tab id, or the tab holding the element with that id. */
function tabFromHash(): TabId {
  const id = location.hash.slice(1);
  const direct = TABS.find((t) => t.id === id);
  if (direct) return direct.id;
  const holder = id ? document.getElementById(id)?.closest('[data-tab]')?.getAttribute('data-tab') : null;
  return (TABS.find((t) => t.id === holder)?.id) ?? (id ? OLD_ANCHORS[id] ?? 'charging' : 'charging');
}
/** Anchors other screens link to, for before the sections have rendered. */
const OLD_ANCHORS: Record<string, TabId> = {
  charge: 'charging', gas: 'charging', drivers: 'drivers', themes: 'drivers', drive: 'truck', passenger: 'truck', maps: 'truck', navigation: 'truck', routing: 'truck', 'set-side': 'truck', 'set-rear': 'truck',
  network: 'connections', ha: 'connections', import: 'connections', places: 'connections',
  wopr: 'media', spotify: 'media', radio: 'media', fm: 'media', plex: 'media', files: 'media', receipts: 'media',
  remote: 'cameras', cameras: 'cameras', dashcam: 'cameras', alerts: 'cameras',
  mileage: 'system', maintenance: 'system', updates: 'system', backups: 'system', security: 'system', setup: 'system', about: 'system',
};

/** "5-10" -> [5..10], "11-4" -> [11,12,1..4], "1,3,5" -> [1,3,5]; blank -> all year. */
export function parseMonths(v: string): number[] | undefined {
  const out = new Set<number>();
  for (const part of v.split(',').map((x) => x.trim()).filter(Boolean)) {
    const m = /^(\d{1,2})\s*-\s*(\d{1,2})$/.exec(part);
    if (m) { let a = +m[1]; const b = +m[2]; if (a < 1 || a > 12 || b < 1 || b > 12) continue; for (let k = 0; k < 12; k++) { out.add(a); if (a === b) break; a = a % 12 + 1; } }
    else if (/^\d{1,2}$/.test(part) && +part >= 1 && +part <= 12) out.add(+part);
  }
  return out.size ? [...out] : undefined;
}
function monthsText(m: number[] | undefined): string {
  if (!m?.length) return '';
  // Show a wrapped run (11,12,1..4) as "11-4" when it is one contiguous run.
  for (const start of m) { const run = [start]; let x = start; while (m.includes(x % 12 + 1) && run.length < m.length) { x = x % 12 + 1; run.push(x); } if (run.length === m.length) return run.length === 1 ? `${start}` : `${start}-${x}`; }
  return m.join(',');
}

function Section({ id, title, help, keywords, children }: { id?: string; title: string; help?: string; keywords?: string; children: preact.ComponentChildren }) {
  return <section class="card" id={id} data-keywords={keywords}><h2>{title}</h2>{help && <p class="help">{help}</p>}{children}</section>;
}

/** Scroll a section to just under the sticky tab row (scrollIntoView would tuck its title under it). */
function scrollToSection(el: Element) {
  const bar = document.querySelector<HTMLElement>('.settings-tabs');
  // Inside the cockpit the page scrolls in the stage, not the window.
  const box = el.closest<HTMLElement>('.page-stage');
  if (box) { box.scrollTo({ top: Math.max(0, el.getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop - (bar?.offsetHeight ?? 0) - 12) }); return; }
  window.scrollTo({ top: Math.max(0, el.getBoundingClientRect().top + window.scrollY - (bar?.offsetHeight ?? 0) - 12) });
}
const scrollTop = () => { const box = document.querySelector<HTMLElement>('.page-stage'); if (box) box.scrollTo({ top: 0 }); else window.scrollTo({ top: 0 }); };
/** The fold key of the section holding element `id` (a section, or something inside one). */
const sectionKeyFor = (id: string) => (document.getElementById(id)?.closest<HTMLElement>('[data-tab] section.card')?.dataset.key) ?? id;

function SecretField({ label, set, value, placeholder, onInput, onClear }: { label: string; set: string | undefined; value: string; placeholder?: string; onInput: (v: string) => void; onClear: () => void }) {
  return (
    <div class="form" style="gap:var(--s1)">
      <label class="f"><span>{label}</span>
        <input type="password" autocomplete="off" value={value} placeholder={set ? `set (${set}); type to replace` : placeholder ?? 'not set'} onInput={(e) => onInput((e.target as HTMLInputElement).value)} />
      </label>
      {set && <button class="btn sm danger" type="button" onClick={onClear}>Remove</button>}
    </div>
  );
}

const KEY_LABELS = { afdc: 'NREL / NLR AFDC key', openChargeMap: 'Open Charge Map key', googlePlaces: 'Google Places key (live stalls, optional)' } as const;

/** `embedded`: shown inside the cockpit (settings/main.tsx), whose top bar, rail and version line replace this page's own. */
export function SettingsApp({ embedded = false }: { embedded?: boolean } = {}) {
  const settings = useStore(settingsStore);
  const state = useStore(stateStore);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [keys, setKeys] = useState<Secrets>(NO_SECRETS);
  const [health, setHealth] = useState<Health | null>(null);
  const [haTest, setHaTest] = useState<{ reachable: boolean; message: string | null } | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [logOpen, setLogOpen] = useState(false);
  const [tab, setTab] = useState<TabId>(() => tabFromHash());
  // Each section folds to its title; tap a title to open it. Only one tab's worth shows at a time.
  const [open, setOpen] = useState<Set<string>>(() => new Set(location.hash ? [location.hash.slice(1)] : []));
  useEffect(() => {
    const root = document.querySelector('.portal');
    if (!root) return;
    root.querySelectorAll<HTMLElement>('[data-tab] section.card').forEach((sec, i) => {
      const key = sec.id || `s${i}`;
      sec.dataset.key = key;
      const pane = sec.closest('[data-tab]');
      const only = pane ? pane.querySelectorAll('section.card').length === 1 : false;
      sec.classList.toggle('folded', !only && !open.has(key));
      const h = sec.querySelector(':scope > h2');
      if (h) { h.setAttribute('role', 'button'); h.setAttribute('tabindex', '0'); h.setAttribute('aria-expanded', String(!sec.classList.contains('folded'))); }
    });
  });
  useEffect(() => {
    const onClick = (e: Event) => {
      if (e instanceof KeyboardEvent && e.key !== 'Enter' && e.key !== ' ') return;
      // The title toggles; on a folded card the help line under it opens it too.
      const t = e.target as HTMLElement;
      const h = t.closest('[data-tab] section.card > h2');
      const sec = (h?.parentElement ?? t.closest('[data-tab] section.card.folded')) as HTMLElement | null;
      if (!sec?.dataset.key) return;
      e.preventDefault();
      const k = sec.dataset.key;
      setOpen((o) => { const n = new Set(o); if (n.has(k)) n.delete(k); else n.add(k); return n; });
    };
    document.addEventListener('click', onClick);
    document.addEventListener('keydown', onClick);
    return () => { document.removeEventListener('click', onClick); document.removeEventListener('keydown', onClick); };
  }, []);

  // /settings#ha, #themes, #spotify … still work: open the tab that holds that section, then scroll to it.
  useEffect(() => {
    const go = () => {
      const t = tabFromHash();
      setTab(t);
      const id = location.hash.slice(1);
      if (id && !TABS.some((x) => x.id === id)) { setOpen((o) => new Set(o).add(sectionKeyFor(id))); setScrollTarget(id); }
      else scrollTop();
    };
    window.addEventListener('hashchange', go);
    return () => window.removeEventListener('hashchange', go);
  }, []);
  useEffect(() => {
    const id = location.hash.slice(1);
    if (draft && id && !TABS.some((x) => x.id === id)) { setTab(tabFromHash()); setOpen((o) => new Set(o).add(sectionKeyFor(id))); setScrollTarget(id); }
  }, [!!draft]);
  // Scroll once the tab is showing and the section unfolded (the fold effect above runs first).
  const [scrollTarget, setScrollTarget] = useState<string | null>(null);
  useEffect(() => {
    if (!scrollTarget) return;
    const el = document.getElementById(scrollTarget) ?? document.querySelector(`[data-key="${CSS.escape(scrollTarget)}"]`);
    setScrollTarget(null);
    if (!el) return;
    const sec = el.closest('section.card') ?? el;
    scrollToSection(el);
    sec.classList.remove('flash'); void (sec as HTMLElement).offsetWidth; sec.classList.add('flash');
  }, [scrollTarget, tab, open]);
  // Keep the current tab in view inside the (phone-width, sideways-scrolling) tab row.
  useEffect(() => {
    const a = document.querySelector<HTMLElement>('.settings-tabs [aria-current="page"]');
    const row = a?.parentElement;
    if (a && row && row.scrollWidth > row.clientWidth) row.scrollLeft = a.offsetLeft - (row.clientWidth - a.offsetWidth) / 2;
  }, [tab, !!draft]);

  const [query, setQuery] = useState('');
  // An "OK, saved" message clears itself; errors stay until the next try.
  useEffect(() => { if (!msg?.ok) return; const id = setTimeout(() => setMsg(null), 4000); return () => clearTimeout(id); }, [msg]);

  // `base` is what this page loaded; Save sends only the fields changed since, so a page left open
  // can't put back values someone (or something) changed in the meantime.
  const [base, setBase] = useState<Draft | null>(null);
  useEffect(() => { if (settings && !draft) { setDraft(toDraft(settings)); setBase(toDraft(settings)); } }, [settings]);
  useEffect(() => { if (settings) paintTheme(pickTheme(activeDriver(settings, state)?.theme, state?.gps?.fix ? state.gps : null)); }, [settings, state?.gps?.fix, state?.driver?.id]);
  useEffect(() => { const f = () => api<Health>('/api/health').then(setHealth).catch(() => setHealth(null)); void f(); const id = setInterval(f, 10_000); return () => clearInterval(id); }, []);

  if (!settings || !draft) return <div class="portal-wrap"><p>Loading settings from the brain…</p></div>;

  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setDraft({ ...draft, [k]: v });
  const setRate = <K extends keyof Draft['homeRate']>(k: K, v: Draft['homeRate'][K]) => setDraft({ ...draft, homeRate: { ...draft.homeRate, [k]: v } });
  const num = (v: string) => (v.trim() === '' ? NaN : Number(v));
  const setTou = (i: number, p: Partial<TouPeriod>) => setRate('tou', draft.homeRate.tou.map((t, j) => (j === i ? { ...t, ...p } : t)));
  const haReady = !!(settings.homeAssistant.url && settings.homeAssistant.token);

  const save = async () => {
    setBusy(true); setMsg(null);
    try {
      const body: Record<string, unknown> = {};
      const was = (base ?? {}) as Record<string, unknown>;
      for (const [k, v] of Object.entries(draft)) {
        // The truck look, drive settings and goal have their own Save; never re-send them from here.
        if (k === 'truck' || k === 'drive' || k === 'payoffGoal') continue;
        if (JSON.stringify(v) !== JSON.stringify(was[k])) body[k] = v;
      }
      if (keys.haToken.trim()) body.homeAssistant = { ...draft.homeAssistant, token: keys.haToken.trim() };
      // no password typed = keep the stored one (for the same network)
      if ('homeWifi' in body || keys.homeWifi) body.homeWifi = draft.homeWifi?.ssid.trim() ? { ssid: draft.homeWifi.ssid.trim(), password: keys.homeWifi || settings.homeWifi?.password } : null;
      const k: Record<string, string> = {};
      for (const n of ['afdc', 'openChargeMap', 'placesFeed', 'googlePlaces'] as const) if (keys[n].trim()) k[n] = keys[n].trim();
      if (Object.keys(k).length) body.keys = k;
      const n = await api<Settings>('/api/settings', { method: 'PUT', body: JSON.stringify(body) });
      settingsStore.set(n); setDraft(toDraft(n)); setBase(toDraft(n)); setKeys(NO_SECRETS); setHaTest(null);
      setMsg({ ok: true, text: 'Saved. The cockpit picks it up within a few seconds.' });
    } catch (e) { setMsg({ ok: false, text: (e as Error).message }); }
    finally { setBusy(false); }
  };

  const clear = async (patch: Record<string, unknown>) => {
    try { const n = await api<Settings>('/api/settings', { method: 'PUT', body: JSON.stringify(patch) }); settingsStore.set(n); setMsg({ ok: true, text: 'Removed.' }); }
    catch (e) { setMsg({ ok: false, text: (e as Error).message }); }
  };
  const testHa = async () => { setHaTest(null); try { setHaTest(await api('/api/ha/status')); } catch (e) { setHaTest({ reachable: false, message: (e as Error).message }); } };

  const gps = state?.gps?.fix ? state.gps : null;

  // Only the fields Save would send count as changes (the truck look, drive and goal save themselves).
  const dirty = Object.values(keys).some((v) => v.trim() !== '')
    || Object.entries(draft).some(([k, v]) => k !== 'truck' && k !== 'drive' && k !== 'payoffGoal' && JSON.stringify(v) !== JSON.stringify((base as Record<string, unknown> | null)?.[k]));
  const undo = () => { setDraft(toDraft(settings)); setBase(toDraft(settings)); setKeys(NO_SECRETS); setMsg(null); };

  const hits = query.trim() ? searchSections(readSections(document), query) : [];
  const jump = (e: SectionEntry) => {
    setQuery('');
    setTab(e.tab as TabId);
    setOpen((o) => new Set(o).add(e.key));
    if (e.id) history.replaceState(null, '', `#${e.id}`);
    setScrollTarget(e.id || e.key);
  };
  const tabLabel = (id: string) => TABS.find((t) => t.id === id)?.label ?? id;
  const chips = health ? [
    { ...chipLabel('mqtt', health.mqtt), raw: `MQTT: ${health.mqtt}`, href: undefined },
    { ...chipLabel('gps', health.gps), raw: `GPS: ${health.gps}`, href: undefined },
    { ...chipLabel('ha', health.ha), raw: `Home Assistant: ${health.ha}`, href: health.ha === 'connected' ? undefined : '#ha' },
  ] : [];

  return (
    <div class="portal-wrap portal">
      <div class="portal-head">
        {!embedded && <h1>{PROJECT.shortName} · <span class="nowrap">SETTINGS</span></h1>}
        {!embedded && <PageNav current="/settings" />}
        <div class="portal-chips" role="status">
          <span class="pill" title={health ? `Brain v${health.version}, up ${Math.round(health.uptimeS / 60)} min` : 'The brain did not answer /api/health'}><span class={`dot ${health ? 'ok' : 'bad'}`} />{health ? `brain v${health.version}` : 'brain unreachable'}</span>
          {chips.map((c) => c.href
            ? <a class="pill" href={c.href} title={`${c.raw} (open its settings)`}><span class={`dot ${c.level}`} />{c.text}</a>
            : <span class="pill" title={c.raw}><span class={`dot ${c.level}`} />{c.text}</span>)}
        </div>
        {!embedded && <VersionBar inline />}
      </div>

      <div class="set-search" role="search">
        <input type="search" value={query} placeholder="Search settings: timeline, Wi-Fi, Spotify, password…" aria-label="Search settings"
          onInput={(e) => setQuery((e.target as HTMLInputElement).value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && hits[0]) { e.preventDefault(); jump(hits[0].entry); (e.target as HTMLInputElement).blur(); } else if (e.key === 'Escape') setQuery(''); }} />
        {query.trim() && <div class="set-results">
          {hits.length ? hits.map((h) => (
            <button type="button" onClick={() => jump(h.entry)}>
              <span class="t">{h.entry.title}<span class="tag dim">{tabLabel(h.entry.tab)}</span></span>
              {h.snippet && <span class="s">{h.snippet}</span>}
            </button>
          )) : <p class="help">Nothing matches “{query.trim()}”. Try a shorter or different word, or browse the tabs below.</p>}
        </div>}
      </div>

      <nav class="settings-tabs" aria-label="Settings sections">
        {/* Tabs swap in place (replaceState): they used to add a history entry each, so Back
            walked through tabs and Settings felt like a trap. Back now leaves Settings. */}
        {TABS.map((t) => <a href={`#${t.id}`} aria-current={tab === t.id ? 'page' : undefined}
          onClick={(e) => { e.preventDefault(); history.replaceState(null, '', `#${t.id}`); setTab(t.id); scrollTop(); }}>{t.label}</a>)}
      </nav>

      <div data-tab="charging" hidden={tab !== 'charging'}>

      <Section id="charge" title="Log a charge" help="Just unplugged at a public charger? Enter what you paid. Home charges are logged and priced by themselves.">
        {logOpen ? <ChargeForm session={null} onDone={() => setLogOpen(false)} /> : <button class="btn big primary" type="button" onClick={() => setLogOpen(true)}>+ Log a charge</button>}
        <CostSummary s={state} go={() => {}} />
        <CostSessions s={state} go={() => {}} />
      </Section>

      <Section id="home-rate" keywords="time of use tou on-peak off-peak tariff utility bill price kwh demand" title="Home electricity" help="Prices home charging. Time-of-use periods are matched by when the session started; times outside every period use the flat rate.">
        <div class="form">
          <div class="fields">
            <label class="f"><span>Flat $/kWh</span><input type="number" step="0.001" value={draft.homeRate.flatPerKwh ?? ''} placeholder="not set" onInput={(e) => { const v = (e.target as HTMLInputElement).value; setRate('flatPerKwh', v === '' ? null : Number(v)); }} /></label>
            <label class="f"><span>Fixed $ per session</span><input type="number" step="0.01" value={draft.homeRate.fixedPerSession} onInput={(e) => setRate('fixedPerSession', num((e.target as HTMLInputElement).value))} /></label>
            <label class="f"><span>Demand charge $/kW</span><input type="number" step="0.00001" min="0" value={draft.homeRate.demandPerKw ?? ''} placeholder="none" onInput={(e) => { const v = (e.target as HTMLInputElement).value; setRate('demandPerKw', v === '' ? null : Number(v)); }} /></label>
          </div>
          <div class="fields">
            <label class="f"><span>Home charging loss %</span><input type="number" step="1" min="0" max="30" value={draft.homeRate.homeLossPct ?? ''} placeholder="10" onInput={(e) => { const v = (e.target as HTMLInputElement).value; setRate('homeLossPct', v === '' ? null : Number(v)); }} /></label>
            <label class="f"><span>Fast charging loss %</span><input type="number" step="1" min="0" max="30" value={draft.homeRate.dcLossPct ?? ''} placeholder="6" onInput={(e) => { const v = (e.target as HTMLInputElement).value; setRate('dcLossPct', v === '' ? null : Number(v)); }} /></label>
          </div>
          <p class="help">Demand charge: your plan's on-peak demand charge, $/kW. Charging loss: the share of what you pay for that never reaches the pack (heat in the charger and cables). It goes into cost per mile and the drives spreadsheet. Blank uses 10% at home and 6% at fast chargers.</p>
          <div style="overflow-x:auto">
            <table class="tou">
              <tbody>
                {draft.homeRate.tou.map((t, i) => (
                  <tr>
                    <td><input type="text" value={t.name} placeholder="on-peak" onInput={(e) => setTou(i, { name: (e.target as HTMLInputElement).value })} /></td>
                    <td><div class="daypick">{DAYS.map((d, di) => <button type="button" aria-pressed={t.days.includes(di)} onClick={() => setTou(i, { days: t.days.includes(di) ? t.days.filter((x) => x !== di) : [...t.days, di].sort() })}>{d}</button>)}</div></td>
                    <td><input type="text" inputMode="numeric" value={t.start} placeholder="16:00" style="width:90px" onInput={(e) => setTou(i, { start: (e.target as HTMLInputElement).value })} /></td>
                    <td><input type="text" inputMode="numeric" value={t.end} placeholder="19:00" style="width:90px" onInput={(e) => setTou(i, { end: (e.target as HTMLInputElement).value })} /></td>
                    <td><input type="number" step="0.001" value={t.perKwh} style="width:100px" onInput={(e) => setTou(i, { perKwh: num((e.target as HTMLInputElement).value) })} /></td>
                    <td><input type="text" value={monthsText(t.months)} placeholder="all year" title="Months it applies, e.g. 5-10 (summer) or 11-4 (winter)" style="width:90px" onChange={(e) => setTou(i, { months: parseMonths((e.target as HTMLInputElement).value) })} /></td>
                    <td><input type="number" step="0.001" value={t.demandPerKw ?? ''} placeholder="$/kW" title="Demand charge while this period applies (overrides the plan-wide one)" style="width:90px" onInput={(e) => { const v = (e.target as HTMLInputElement).value; setTou(i, { demandPerKw: v === '' ? null : Number(v) }); }} /></td>
                    <td><label class="check" title="Alert (phone + red banner) if the truck charges at home in this period"><input type="checkbox" checked={t.alertOnCharging ?? (draft.homeRate.flatPerKwh === null || t.perKwh > draft.homeRate.flatPerKwh)} onChange={(e) => setTou(i, { alertOnCharging: (e.target as HTMLInputElement).checked })} /> alert</label></td>
                    <td><button class="btn sm danger" type="button" onClick={() => setRate('tou', draft.homeRate.tou.filter((_, j) => j !== i))}>Remove</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div><button class="btn sm" type="button" onClick={() => setRate('tou', [...draft.homeRate.tou, { name: 'on-peak', days: [1, 2, 3, 4, 5], start: '16:00', end: '19:00', perKwh: 0.25 }])}>+ Add time-of-use period</button></div>
          <p class="help">A period like 21:00–06:00 crosses midnight and belongs to the day it starts on. "alert": charging at home during the period sends a phone alert (Cameras &amp; remote → Alerts → "Charging during on-peak") and shows a red banner; plugged in during the 30 minutes before it gets a heads-up.</p>
        </div>
      </Section>

      <Section id="payoff" title="Truck payoff goal" help="Pay off the truck with what it saves on gas, tracked day by day for good.">
        <GoalSettings value={settings.payoffGoal} onSaved={(g) => settingsStore.set({ ...settings, payoffGoal: g })} />
      </Section>

      <Section id="gas" keywords="mpg fuel gasbuddy savings vehicle vehicles car truck corvette tank gallons compare" title="Gas comparison" help="What the gas vehicle you'd otherwise drive would have cost for the same miles. A driver can pick their own vehicle in Drivers.">
        <VehiclePicker value={draft.compareVehicle} onChange={(v) => set('compareVehicle', v)} />
        <h3 class="sub">Also compare with</h3>
        <p class="help" style="margin:0">More gas vehicles for Trips, WEEK to compare side by side, each with its own mpg, fuel and tank. They save as you add or edit them.</p>
        <CompareVehicles />
        <h3 class="sub">Gas price</h3>
        <GasSection gas={draft.gas} onChange={(g) => set('gas', g)} haReady={haReady} />
      </Section>

      <Section id="charger-keys" keywords="api key nrel afdc openchargemap ocm google places chargers stations" title="Charger API keys" help="Free keys: developer.nlr.gov/signup (AFDC; NREL is now the National Laboratory of the Rockies, and old NREL keys still work) and openchargemap.org (My Profile → API keys). Google Places is optional and billed: it adds live free-stall counts, no prices; enable Places API (New) in Google Cloud and paste the key. It is asked at most every 5 minutes. Stored on the truck only, never shown again in full.">
        <div class="fields form">
          {(['afdc', 'openChargeMap', 'googlePlaces'] as const).map((k) => (
            <SecretField label={KEY_LABELS[k]} set={settings.keys[k]} value={keys[k]} onInput={(v) => setKeys({ ...keys, [k]: v })} onClear={() => void clear({ keys: { [k]: '' } })} />
          ))}
        </div>
      </Section>

      <TrafficSection settings={settings} />
      <ContactsSection />

      </div>

      <div data-tab="drivers" hidden={tab !== 'drivers'}>
      <DriversSection settings={settings} />
      </div>

      <div data-tab="truck" hidden={tab !== 'truck'}>
      <Section id="vehicle" keywords="vehicle settings charge limit 80% 100% max charge current amps tire pressure tpms reset parking brake diagnostic battery health state of health distance since last update ready" title="Vehicle settings" help="The truck's own menu (Charging, Tire pressure, Parking brake, Diagnostic mode), followed here so TA's numbers match. Set the same choices on the truck's screen: TA can't change the truck itself yet.">
        <VehicleSection value={draft.vehicle} packKwh={draft.packKwh} onChange={(v) => set('vehicle', v)} />
      </Section>

      <Section id="truck-basics" keywords="battery pack range efficiency home location gps tablet sleep screen who's driving" title="Battery, range & home" help="Pack size, efficiency (how range is worked out), home location and the tablet's sleep: the truck's, whoever is driving.">
        <div class="fields form">
          <label class="f"><span>Truck id (MQTT prefix)</span><input type="text" value={draft.truckId} onInput={(e) => set('truckId', (e.target as HTMLInputElement).value)} /></label>
          <label class="f"><span>Usable pack kWh</span><input type="number" step="0.1" value={draft.packKwh} onInput={(e) => set('packKwh', num((e.target as HTMLInputElement).value))} /></label>
          <label class="f"><span>Efficiency mi/kWh</span><input type="number" step="0.05" value={draft.efficiencyMiPerKwh} onInput={(e) => set('efficiencyMiPerKwh', num((e.target as HTMLInputElement).value))} /></label>
        </div>
        <p class="help">Pack size is a guess until delivery (52.7 kWh was announced; 65 kWh has been reported). Range = charge % × pack × efficiency.</p>
        <div class="row wrap">
          <span class="lbl">Home location</span>
          <span class="num">{draft.homeLocation ? `${draft.homeLocation.lat.toFixed(5)}, ${draft.homeLocation.lon.toFixed(5)}` : 'not set'}</span>
          <button class="btn sm" type="button" disabled={!gps} title={gps ? '' : 'No GPS fix on the truck'} onClick={() => gps && set('homeLocation', { lat: gps.lat, lon: gps.lon })}>Use truck's position</button>
          {draft.homeLocation && <button class="btn sm" type="button" onClick={() => set('homeLocation', null)}>Clear</button>}
        </div>
        <p class="help">Charging within 150 m of home is priced from your home rate below.</p>
        <label class="check"><input type="checkbox" checked={draft.tabletGps !== false} onChange={(e) => set('tabletGps', (e.target as HTMLInputElement).checked)} /> Use the dash tablet’s GPS when there’s no GPS puck</label>
        <p class="help">The dash page sends the tablet’s own location, so a USB GPS puck is optional for driving. A puck, when fitted, always wins. One-time setup on the tablet: in Chrome open chrome://flags, find “Insecure origins treated as secure”, add the dash’s address (e.g. http://10.42.0.1:8080), relaunch, and allow location when asked. The tablet’s location stops when its screen sleeps (below), so parked features (theft and tow alerts, where the truck is) still need a puck or the LTE-M watch.{health?.gps === 'tablet' ? ' Using the tablet’s GPS now.' : ''}</p>
        <label class="check"><input type="checkbox" checked={draft.askDriver === true} onChange={(e) => set('askDriver', (e.target as HTMLInputElement).checked)} /> Ask “Who’s driving?” when the truck starts</label>
        <p class="help">Off: the cockpit never asks. If exactly one driver’s phone is at the truck (Home Assistant) it picks them quietly; otherwise the last driver stays. Tap the driver badge at the bottom of the rail to change it any time.</p>
        <h3 class="sub">Dash tablet when the truck turns off</h3>
        {(() => {
          const ts = draft.tabletSleep ?? { minutes: 2, never: false, minBattery: 30 };
          const setTs = (p: Partial<typeof ts>) => set('tabletSleep', { ...ts, ...p });
          return <>
            <div class="row wrap">
              <label class="check"><input type="radio" name="tablet-sleep" checked={!ts.never} onChange={() => setTs({ never: false })} /> Sleep the screen after</label>
              <input type="number" min="0" max="120" step="1" style="width:5em" disabled={ts.never} value={ts.minutes} onInput={(e) => setTs({ minutes: num((e.target as HTMLInputElement).value) })} />
              <span>minutes (0 = right away)</span>
            </div>
            <div class="row wrap">
              <label class="check"><input type="radio" name="tablet-sleep" checked={ts.never} onChange={() => setTs({ never: true })} /> Keep it on (camping, waiting in the truck) until its battery is down to</label>
              <input type="number" min="5" max="90" step="5" style="width:5em" disabled={!ts.never} value={ts.minBattery} onInput={(e) => setTs({ minBattery: num((e.target as HTMLInputElement).value) })} />
              <span>%</span>
            </div>
            <p class="help">With the truck off the tablet runs on its own battery. Tasker on the tablet reads this when the power drops, so a change applies from the next time you turn the truck off; it waits 2 minutes if the truck’s computer doesn’t answer. Setup: deploy/android/README.md, step 6.</p>
          </>;
        })()}
        <TabletBattery />
      </Section>

      <Section id="relays" keywords="upfit relay watts power loads switches" title="Relay names & power" help="The six upfit relays in the truck box, and what each load draws when on (from its label or manual). Nothing measures current, so the Control screen's watts are these numbers.">
        <div class="fields form">
          {RELAYS.map((id, i) => (
            <div class="row" style="gap:var(--s1);align-items:flex-end">
              <label class="f grow"><span>Relay {i + 1}</span><input type="text" value={draft.relays[id]} onInput={(e) => set('relays', { ...draft.relays, [id]: (e.target as HTMLInputElement).value })} /></label>
              <label class="f" style="width:120px"><span>Watts</span><input type="number" min={0} max={3000} step={1} value={draft.relayWatts?.[id] ?? 0} onInput={(e) => set('relayWatts', { ...draft.relayWatts, [id]: Number((e.target as HTMLInputElement).value) || 0 })} /></label>
            </div>
          ))}
          <label class="f" style="width:200px"><span>Dash tablet watts (while charging)</span><input type="number" min={0} max={100} step={1} value={draft.tabletWatts ?? 12} onInput={(e) => set('tabletWatts', Number((e.target as HTMLInputElement).value) || 0)} /></label>
          <label class="f" style="width:240px"><span>Rest of the dash (Pi, screen, cameras) watts</span><input type="number" min={0} max={300} step={1} value={draft.stackWatts ?? 25} onInput={(e) => set('stackWatts', Number((e.target as HTMLInputElement).value) || 0)} /></label>
        </div>
      </Section>

      <Section id="energy-model" keywords="regen drag weight efficiency consumption" title="Trip energy model" help="Trips → a trip → Energy shows power used and regenerated along the route. Until the truck box can read the pack's own power (CAN), it is worked out from speed, hills and weight with these numbers. They start as estimates: they show where the energy went better than exactly how much.">
        <div class="fields form">
          {([
            ['curbLb', 'Truck, empty (lb)', 1], ['driverLb', 'Driver (lb)', 1], ['cdA', 'Drag area CdA (m²)', 0.01], ['crr', 'Rolling resistance', 0.001],
            ['driveEff', 'Battery → wheels', 0.01], ['regenEff', 'Regen recovered', 0.01], ['auxKw', 'Truck systems (kW)', 0.05],
          ] as const).map(([k, label, step]) => (
            <label class="f" style="width:170px"><span>{label}</span><input type="number" step={step} value={draft.energyModel?.[k] ?? ''} onInput={(e) => { const v = Number((e.target as HTMLInputElement).value); set('energyModel', { ...draft.energyModel, [k]: v }); }} /></label>
          ))}
        </div>
      </Section>

      <PassengerSetting />
      <DriveSection settings={settings} />
      <FamilyCarsSection settings={settings} />
      <MapsSection />
      <NavSection />
      <RoutingSection />
      </div>

      <div data-tab="connections" hidden={tab !== 'connections'}>
      <Section id="network" keywords="wifi wi-fi hotspot internet bluetooth tethering ssid data" title="Getting online" help="The cockpit has no modem: it joins home Wi-Fi in the driveway, else the active driver's phone hotspot (set per driver in Drivers), else another driver's, else Bluetooth tethering. The truck's own Wi-Fi (slate-truck) is separate and stays on for the truck box.">
        <div class="fields form">
          <label class="f"><span>Home Wi-Fi name (SSID)</span><input type="text" value={draft.homeWifi?.ssid ?? ''} placeholder="not set" onInput={(e) => { const v = (e.target as HTMLInputElement).value; set('homeWifi', v ? { ssid: v } : null); }} /></label>
          <SecretField label="Home Wi-Fi password" set={settings.homeWifi?.password} value={keys.homeWifi} onInput={(v) => setKeys({ ...keys, homeWifi: v })} onClear={() => void clear({ homeWifi: settings.homeWifi ? { ssid: settings.homeWifi.ssid, password: '' } : null })} />
        </div>
        <label class="check"><input type="checkbox" checked={draft.saveDataOnHotspot} onChange={(e) => set('saveDataOnHotspot', (e.target as HTMLInputElement).checked)} /> Save data on a phone: pause radar animation and internet radio</label>
        <p class="help">Data used over each driver's phone is shown on the cockpit (tap the network label in the top strip).</p>
      </Section>

      <Section id="ha" keywords="hass mqtt token presence zones wall charger emporia" title="Home Assistant" help="Two links. MQTT discovery gives HA a 'Slate Truck' device (charge level, range, location, speed, trip, current place, driver, charging cost). The URL and token let the brain read HA: phone presence for the driver suggestion, zones for stop names, phone history, and GasBuddy prices.">
        <label class="check"><input type="checkbox" checked={draft.homeAssistant.bridge} onChange={(e) => set('homeAssistant', { ...draft.homeAssistant, bridge: (e.target as HTMLInputElement).checked })} /> Publish to Home Assistant (MQTT)</label>
        <div class="fields form">
          <label class="f"><span>Home Assistant URL</span><input type="url" value={draft.homeAssistant.url ?? ''} placeholder="http://homeassistant.local:8123" onInput={(e) => set('homeAssistant', { ...draft.homeAssistant, url: (e.target as HTMLInputElement).value || null })} /></label>
          <SecretField label="Long-lived access token" set={settings.homeAssistant.token} value={keys.haToken} placeholder="HA profile → Security → Long-lived access tokens" onInput={(v) => setKeys({ ...keys, haToken: v })} onClear={() => void clear({ homeAssistant: { token: '' } })} />
        </div>
        <div class="row wrap">
          <button class="btn sm" type="button" disabled={!haReady} onClick={() => void testHa()}>Test connection</button>
          {haTest && <span class={haTest.reachable ? 'okmsg' : 'err'}>{haTest.reachable ? 'Home Assistant answered.' : haTest.message}</span>}
          {!haReady && <span class="dimtxt" style="font-size:var(--fs-body-sm)">Enter both, then Save.</span>}
        </div>
        <label class="f"><span>Wall charger session-energy entity (optional)</span>
          <input type="text" value={draft.homeAssistant.homeChargerEnergyEntity ?? ''} placeholder="sensor.emporia_charger_session_energy" onInput={(e) => set('homeAssistant', { ...draft.homeAssistant, homeChargerEnergyEntity: (e.target as HTMLInputElement).value || undefined })} />
        </label>
        <label class="f"><span>Wall charger power entity (optional)</span>
          <input type="text" value={draft.homeAssistant.homeChargerPowerEntity ?? ''} placeholder="sensor.wall_charger_power" onInput={(e) => set('homeAssistant', { ...draft.homeAssistant, homeChargerPowerEntity: (e.target as HTMLInputElement).value || undefined })} />
        </label>
        <p class="help">Session energy is read from HA's mqtt_statestream (base_topic: homeassistant) when the bridge is up; used for home session kWh instead of the charge-level estimate. The power sensor (W or kW, by its unit) is read every 30 s: over 500 W during an on-peak period with alerts on is "charging on-peak". The token is stored on the truck only and never shown again in full.</p>
      </Section>

      <Section id="import" keywords="google maps timeline takeout location history export json upload file phone history past drives" title="Import trips (phone & Google Timeline)" help="Real drives before the truck arrives, for Trips and WEEK: a Google Maps Timeline export (months at once), or a driver's phone locations from Home Assistant (the last ~10 days).">
        <ImportSection settings={settings} haReady={haReady} />
      </Section>

      <Section id="places" keywords="saved places stops names zones feed openstreetmap" title="Places" help="Stops are named, first match wins: your saved places, then Home Assistant zones, then the places feed, then OpenStreetMap (© OpenStreetMap contributors), else 'Unnamed stop'.">
        <PlacesSection />
        <h3 class="sub">Places feed (optional)</h3>
        <div class="fields form">
          <label class="f"><span>Feed URL</span><input type="url" value={draft.placesFeed.url ?? ''} placeholder="https://… returns [{name, lat, lon, radiusM?}]" onInput={(e) => set('placesFeed', { url: (e.target as HTMLInputElement).value || null })} /></label>
          <SecretField label="Basic auth (user:password)" set={settings.keys.placesFeed} value={keys.placesFeed} onInput={(v) => setKeys({ ...keys, placesFeed: v })} onClear={() => void clear({ keys: { placesFeed: '' } })} />
        </div>
      </Section>

      </div>

      <div data-tab="media" hidden={tab !== 'media'}>
      <div id="media" />
      <TrackBSections settings={settings} />
      </div>

      <div data-tab="cameras" hidden={tab !== 'cameras'}>
      <RemoteSection />
      </div>

      <div data-tab="system" hidden={tab !== 'system'}>
      <OpsSections />
      </div>

      {/* Only while there's something to save (on any tab, so a change isn't lost by switching), or to say how it went. */}
      {(dirty || busy || (msg && DRAFT_TABS.includes(tab))) && <div class="savebar">
        {(dirty || busy) && <>
          <button class="btn big primary" type="button" disabled={busy} onClick={() => void save()}>{busy ? 'Saving…' : 'Save truck settings'}</button>
          <button class="btn big" type="button" disabled={busy} onClick={undo}>Undo changes</button>
          {!msg && <span class="dimtxt">Unsaved changes</span>}
        </>}
        {msg && <span class={msg.ok ? 'okmsg' : 'err'}>{msg.text}</span>}
      </div>}
    </div>
  );
}
