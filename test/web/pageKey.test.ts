import { afterEach, describe, expect, it, vi } from "vitest";
import { pageHeaders, takePageKey, withPageKey, type PageWindow } from "../../src/web/pageKey";

afterEach(() => vi.unstubAllGlobals());

function windowAt(href: string, kept: Map<string, string> | "refuses" = new Map()) {
  const replaceState = vi.fn();
  const refuse = (): never => {
    throw new DOMException("denied", "SecurityError");
  };
  const localStorage = kept === "refuses" ? { getItem: refuse, setItem: refuse } : { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) };
  const win: PageWindow = { location: { href }, history: { state: { a: 1 }, replaceState }, localStorage };
  vi.stubGlobal("localStorage", localStorage);
  return { win, replaceState };
}

describe("R373: the key of the page", () => {
  it("goes from the address into the storage of this port; the address keeps the rest", () => {
    const kept = new Map<string, string>();
    const { win, replaceState } = windowAt("http://127.0.0.1:47310/?k=a-_9&x=1#/flows/3", kept);
    takePageKey(win);
    expect(replaceState.mock.calls).toEqual([[{ a: 1 }, "", "/?x=1#/flows/3"]]);
    expect(pageHeaders()).toEqual({ "x-cfv-page": "a-_9" });
    expect(withPageKey("/api/events")).toBe("/api/events?page=a-_9");
    // A page without a key, a reload or a second tab, uses the stored one and leaves its address alone.
    const later = windowAt("http://127.0.0.1:47310/#/sessions", kept);
    takePageKey(later.win);
    expect(later.replaceState).not.toHaveBeenCalled();
    expect(pageHeaders()).toEqual({ "x-cfv-page": "a-_9" });
    // Another tab opened a new server on this port.
    kept.set([...kept.keys()][0]!, "newer");
    expect(pageHeaders()).toEqual({ "x-cfv-page": "newer" });
  });

  it("lasts as long as the page in a browser that stores nothing", () => {
    const { win, replaceState } = windowAt("http://127.0.0.1:47310/?k=abc", "refuses");
    takePageKey(win);
    expect(replaceState.mock.calls).toEqual([[{ a: 1 }, "", "/"]]);
    expect(pageHeaders()).toEqual({ "x-cfv-page": "abc" });
  });
});
