import { describe, expect, it } from 'vitest';
import { slateAppLink } from '../src/lib/slateApp.ts';

describe('Slate app link', () => {
  it('searches Play until the package is known', () => {
    expect(slateAppLink(true, null)).toBe('market://search?q=Slate%20Auto&c=apps');
    expect(slateAppLink(false, null)).toContain('play.google.com/store/search');
  });
  it('launches the app on the tablet once known, falling back to its Play page', () => {
    const l = slateAppLink(true, 'com.example.slate');
    expect(l).toMatch(/^intent:#Intent;/);
    expect(l).toContain('package=com.example.slate;');
    expect(l).toContain(encodeURIComponent('https://play.google.com/store/apps/details?id=com.example.slate'));
    expect(slateAppLink(false, 'com.example.slate')).toBe('https://play.google.com/store/apps/details?id=com.example.slate');
  });
});
