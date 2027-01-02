// Slate's own phone app, opened from the dash tablet.
//
// Listed on Google Play since late December 2026 but not yet released to devices
// (slateforums.com thread 17820: "not available for your device"), so its package
// id can't be looked up from outside its testers. Until it is, the button opens a
// Play search for it; once it's out, set SLATE_APP_PACKAGE and the same button
// launches the app, falling back to its Play page if it isn't installed.

/** Slate's Android package, once the app is public. null = not released yet. */
export const SLATE_APP_PACKAGE: string | null = null;

const PLAY_SEARCH = 'https://play.google.com/store/search?q=Slate%20Auto&c=apps';
const playPage = (pkg: string) => `https://play.google.com/store/apps/details?id=${pkg}`;

/** Where the "Slate app" button goes. On Android an intent opens the app itself (or Play). Pure. */
export function slateAppLink(android: boolean, pkg: string | null = SLATE_APP_PACKAGE): string {
  if (!pkg) return android ? 'market://search?q=Slate%20Auto&c=apps' : PLAY_SEARCH;
  if (!android) return playPage(pkg);
  return `intent:#Intent;action=android.intent.action.MAIN;category=android.intent.category.LAUNCHER;package=${pkg};S.browser_fallback_url=${encodeURIComponent(playPage(pkg))};end`;
}
