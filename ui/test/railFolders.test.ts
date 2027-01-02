import { describe, expect, it } from 'vitest';
import { foldEntries, type RailEntry, type RailFolder } from '../src/components/Rail.tsx';

const e = (id: string): RailEntry => ({ id, label: id, icon: null });
const F: RailFolder[] = [{ id: '@f-truck', label: 'Truck', icon: null, ids: ['control', 'cams', 'trips'] }, { id: '@f-home', label: 'Home', icon: null, ids: ['home', 'family'] }];
const shape = (xs: ReturnType<typeof foldEntries>) => xs.map((x) => ('folder' in x ? `${x.folder.id}[${x.members.map((m) => m.id).join(',')}]` : x.id));

describe('dock folders', () => {
  it('puts each folder where its first member was, in the driver\'s order', () => {
    expect(shape(foldEntries(['gauges', 'cams', 'media', 'home', 'control', 'family', '@driver'].map(e), F)))
      .toEqual(['gauges', '@f-truck[cams,control]', 'media', '@f-home[home,family]', '@driver']);
  });
  it('a folder with one member is just that screen; screens in no folder stay on the dock', () => {
    expect(shape(foldEntries(['trips', 'media', 'newview'].map(e), F))).toEqual(['trips', 'media', 'newview']);
  });
});
