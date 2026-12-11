import { useCallback, useState } from 'react';

const KEY = 'vi.blind';

function read(): boolean {
  try {
    return window.sessionStorage.getItem(KEY) === '1';
  } catch {
    return false;
  }
}

/**
 * Blind review (VI-4). The choice lives in component state and is mirrored to
 * sessionStorage so it holds across the review and compare pages for the
 * session, and is gone when the tab closes.
 */
export function useBlindMode(): { blind: boolean; setBlind: (on: boolean) => void; toggleBlind: () => void } {
  const [blind, setBlindState] = useState<boolean>(read);

  const setBlind = useCallback((on: boolean) => {
    setBlindState(on);
    try {
      window.sessionStorage.setItem(KEY, on ? '1' : '0');
    } catch {
      // Storage can be unavailable (private mode): the state still works for this page.
    }
  }, []);

  const toggleBlind = useCallback(() => {
    setBlindState((prev) => {
      const next = !prev;
      try {
        window.sessionStorage.setItem(KEY, next ? '1' : '0');
      } catch {
        // see above
      }
      return next;
    });
  }, []);

  return { blind, setBlind, toggleBlind };
}
