import { describe, expect, it } from 'vitest';
import { withCleanupView } from '../src/lib/cleanupView.ts';
import type { Layout } from '../../brain/src/types.ts';

const base = (): Layout => ({
  views: [
    { id: 'media', label: 'Media', widgets: [
      { type: 'media', col: 1, row: 1, w: 9, h: 2 },
      { type: 'nowPlaying', col: 10, row: 1, w: 3, h: 1 },
      { type: 'nextAppointment', col: 10, row: 2, w: 3, h: 1 },
    ] },
    { id: 'home', label: 'Home', widgets: [] },
    { id: 'trips', label: 'Trips', widgets: [] },
  ],
} as unknown as Layout);

describe('withCleanupView', () => {
  it('renames House and Past trips and moves the appointment off Media', () => {
    const l = withCleanupView(base());
    expect(l.views.map((v) => v.label)).toEqual(['Media', 'House', 'Past trips']);
    const media = l.views[0].widgets;
    expect(media.some((w) => w.type === 'nextAppointment')).toBe(false);
    expect(media.find((w) => w.type === 'nowPlaying')).toMatchObject({ row: 1, h: 2 });
  });
  it('keeps a label the driver chose, and is a no-op the second time', () => {
    const b = base();
    b.views[1].label = 'Casa';
    const once = withCleanupView(b);
    expect(once.views[1].label).toBe('Casa');
    expect(withCleanupView(once)).toBe(once);
  });
});
