import { PAGE_KEY_HEADER, PAGE_KEY_META, PAGE_KEY_QUERY } from "../shared/pageKey";

const STORED_AS = "cfv-page-key";

export interface PageWindow {
  location: { hash: string };
  history: { state: unknown; replaceState(state: unknown, unused: string, url: string): void };
  localStorage: { getItem(key: string): string | null; setItem(key: string, value: string): void };
  document: { querySelector(selector: string): { getAttribute(name: string): string | null; remove(): void } | null };
}

/** Only for a browser that keeps nothing: the key then lasts as long as the page. */
let held: string | null = null;

/**
 * R373: keeps the key that /open put in this page, and takes the used link out of the address. A browser sends the cookie
 * to every port of 127.0.0.1, but gives what a page stores only to pages of the same port.
 */
export function takePageKey(win: PageWindow = window): void {
  const meta = win.document.querySelector(`meta[name="${PAGE_KEY_META}"]`);
  const key = meta?.getAttribute("content");
  if (!meta || !key) return;
  meta.remove();
  held = null;
  try {
    win.localStorage.setItem(STORED_AS, key);
  } catch {
    held = key;
  }
  win.history.replaceState(win.history.state, "", `/${win.location.hash}`);
}

/** R373: read again for every request: another tab may have opened a newer server on this port since. */
function pageKey(): string {
  if (held !== null) return held;
  try {
    return localStorage.getItem(STORED_AS) ?? "";
  } catch {
    return "";
  }
}

export const pageHeaders = (): Record<string, string> => ({ [PAGE_KEY_HEADER]: pageKey() });

export const withPageKey = (path: string): string => `${path}?${PAGE_KEY_QUERY}=${encodeURIComponent(pageKey())}`;
