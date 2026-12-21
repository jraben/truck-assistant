import type { Layout } from '../../../brain/src/types.ts';

/** Default labels renamed on 2026-12-21 (a label the driver changed by hand is left alone). */
const RENAMED: Record<string, [string, string]> = {
  home: ['Home', 'House'],   // the HA house view, so it isn't confused with the Drive home screen
  trips: ['Trips', 'Past trips'],
};

/**
 * The 2026-12-21 cleanup for a saved layout: the renamed labels, and the next appointment moves off
 * Media (it now sits on the Drive screen), Now Playing taking its cell. Pure; returns the same object
 * when nothing changes.
 */
export function withCleanupView(layout: Layout): Layout {
  let changed = false;
  const views = layout.views.map((v) => {
    let out = v;
    const r = RENAMED[v.id];
    if (r && v.label === r[0]) out = { ...out, label: r[1] };
    if (v.id === 'media' && v.widgets.some((w) => w.type === 'nextAppointment')) {
      const appt = v.widgets.find((w) => w.type === 'nextAppointment')!;
      const widgets = v.widgets.filter((w) => w !== appt).map((w) =>
        w.type === 'nowPlaying' && w.col === appt.col && w.w === appt.w && w.row + w.h === appt.row ? { ...w, h: w.h + appt.h } : w);
      out = { ...out, widgets };
    }
    if (out !== v) changed = true;
    return out;
  });
  return changed ? { ...layout, views } : layout;
}
