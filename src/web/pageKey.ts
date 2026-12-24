import { PAGE_KEY_HANDOVER, PAGE_KEY_HEADER, PAGE_KEY_QUERY } from "../shared/pageKey";

const STORED_AS = "cfv-page-key";

export interface PageWindow {
  location: { href: string };
  history: { state: unknown; replaceState(state: unknown, unused: string, url: string): void };
  localStorage: { getItem(key: string): string | null; setItem(key: string, value: string): void };
}

/** Only for a browser that keeps nothing: the key then lasts as long as the page. */
let held: string | null = null;

/**
 * R373: keeps the key that /open put in the address of this page, and takes it out of the address. A browser sends the
 * cookie to every port of 127.0.0.1, but gives what a page stores only to pages of the same port.
 */
export function takePageKey(win: PageWindow = window): void {
  const url = new URL(win.location.href);
  const key = url.searchParams.get(PAGE_KEY_HANDOVER);
  if (key === null) return;
  held = key;
  try {
    win.localStorage.setItem(STORED_AS, key);
  } catch {
    // held above
  }
  url.searchParams.delete(PAGE_KEY_HANDOVER);
  win.history.replaceState(win.history.state, "", url.pathname + url.search + url.hash);
}

/** R373: read again for every request: another tab may have opened a newer server on this port since. */
function pageKey(): string {
  try {
    return localStorage.getItem(STORED_AS) ?? held ?? "";
  } catch {
    return held ?? "";
  }
}

export const pageHeaders = (): Record<string, string> => ({ [PAGE_KEY_HEADER]: pageKey() });

export const withPageKey = (path: string): string => `${path}?${PAGE_KEY_QUERY}=${encodeURIComponent(pageKey())}`;
