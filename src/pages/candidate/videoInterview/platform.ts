// Video interviews (Wave 3): which unblock instructions to show. Pure, so the
// unit tests run it without a browser.
export type Platform = 'ios' | 'android' | 'desktop';

/**
 * iPhone, iPad and iPod are iOS. Since iPadOS 13, Safari on iPad sends a Mac
 * user agent, so a "Macintosh" agent that reports touch points is an iPad.
 * Android is checked after iOS; no Android agent contains the iOS words.
 */
export function detectPlatform(userAgent: string, maxTouchPoints: number): Platform {
  if (/iPhone|iPad|iPod/i.test(userAgent)) return 'ios';
  if (/Macintosh/i.test(userAgent) && maxTouchPoints > 1) return 'ios';
  if (/Android/i.test(userAgent)) return 'android';
  return 'desktop';
}

export function currentPlatform(): Platform {
  if (typeof navigator === 'undefined') return 'desktop';
  return detectPlatform(navigator.userAgent, navigator.maxTouchPoints ?? 0);
}
