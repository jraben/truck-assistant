// The ▲/▼ beside the digital speed (logic.ts speedTrend): speeding up or slowing down,
// nothing when steady. Fed by the live state's timestamp, so it moves only with real updates.
import { useRef } from 'preact/hooks';
import type { State } from '../../../brain/src/types.ts';
import { pushSpeed, speedTrend, type SpeedPoint, type SpeedTrend } from './logic.ts';

export function useSpeedTrend(s: State | null): SpeedTrend {
  const hist = useRef<SpeedPoint[]>([]);
  const t = s ? Date.parse(s.ts) : NaN;
  if (Number.isFinite(t)) hist.current = pushSpeed(hist.current, t, s?.speedMph ?? null);
  return speedTrend(hist.current);
}

export function SpeedTrendArrow({ s }: { s: State | null }) {
  const tr = useSpeedTrend(s);
  // Always takes its space, so the number beside it doesn't shift when it comes and goes.
  return (
    <span class={`spd-trend ${tr ?? ''}`} role={tr ? 'img' : undefined} aria-label={tr === 'up' ? 'speeding up' : tr === 'down' ? 'slowing down' : undefined} aria-hidden={tr ? undefined : true}>
      {tr === 'up' ? '▲' : tr === 'down' ? '▼' : ''}
    </span>
  );
}
