// Simple mode's Drive screen (a driver's Settings › Drive › Simple mode): the four things
// a driver needs, big, and nothing else. Speed (with its trend and the limit), charge,
// range, and the next stop when a road trip is on (the truck has no turn-by-turn of its
// own: Waze or CoMaps give the turns). Two buttons below, Media and Charge.
import type { State } from '../../../brain/src/types.ts';
import { V, whyGps, whySoc } from '../components/common.tsx';
import type { WP } from '../components/drive.tsx';
import { fmtTime } from '../lib/fmt.ts';
import { driverDrive, useActiveDriver } from './hooks.ts';
import { overLimit } from './logic.ts';
import { LimitSign } from './Speedo.tsx';
import { SpeedTrendArrow } from './SpeedTrend.tsx';

function NextStop({ s }: { s: State | null }) {
  const rt = s?.roadTrip ?? null;
  const n = rt?.nextStop ?? null;
  if (!rt) return null;
  return (
    <div class="sd-next" aria-label={n ? `Next stop ${n.name}` : `Heading to ${rt.to}`}>
      <span class="lbl">{n ? 'Next stop' : 'Heading to'}</span>
      <b class="ellip">{n ? n.name : rt.to}</b>
      {n && <span class="dimtxt num">arrive {fmtTime(n.arriveAt)} · {Math.round(n.arriveSoc)}%</span>}
    </div>
  );
}

export function SimpleDrive({ s, go }: WP) {
  const { driver } = useActiveDriver();
  const mph = s?.speedMph ?? null;
  const limit = s?.drive?.speedLimit?.mph ?? null;
  const over = overLimit(mph, limit, driverDrive(driver));
  const soc = s?.soc ?? null;
  const range = s?.drive?.range.current ?? s?.rangeMi ?? null;
  const tone = soc === null ? '' : soc < 15 ? 'bad' : soc < 30 ? 'warn' : 'ok';
  return (
    <div class="simple-drive">
      <section class="sd-speed" aria-label="Speed">
        <span class="sd-speednum">
          <b class={`num ${over ? 'over' : ''}`}><V v={mph === null ? null : String(Math.round(mph))} why={whyGps(s)} /></b>
          <SpeedTrendArrow s={s} />
        </span>
        <span class="sp-unit">MPH</span>
        <LimitSign limit={limit} over={over} size={0.8} />
      </section>
      <section class="sd-side" aria-label="Charge and range">
        <button type="button" class={`sd-big ${tone}`} onClick={() => go('charge')}>
          <span class="lbl">Charge</span>
          <b class="num"><V v={soc === null ? null : `${Math.round(soc)}%`} why={whySoc(s)} /></b>
        </button>
        <div class="sd-big">
          <span class="lbl">Range</span>
          <b class="num">{range === null ? <V v={null} why={whySoc(s)} /> : <>{Math.round(range)}<small> mi</small></>}</b>
        </div>
        <NextStop s={s} />
      </section>
      <nav class="sd-dock" aria-label="Apps">
        <button type="button" class="btn" onClick={() => go('media')}>Media</button>
        <button type="button" class="btn" onClick={() => go('charge')}>Charge</button>
      </nav>
    </div>
  );
}
