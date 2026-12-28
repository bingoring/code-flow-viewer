import { afterEach, describe, expect, it, vi } from "vitest";
import { pageHeaders, takePageKey, withPageKey, type PageWindow } from "../../src/web/pageKey";

afterEach(() => vi.unstubAllGlobals());

/** A page with `key` in it, as /open gives it, or without one. */
function windowWith(key: string | null, hash: string, kept: Map<string, string> | "refuses" = new Map()) {
  const replaceState = vi.fn();
  const refuse = (): never => {
    throw new DOMException("denied", "SecurityError");
  };
  const localStorage = kept === "refuses" ? { getItem: refuse, setItem: refuse } : { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) };
  const meta = { getAttribute: (name: string) => (name === "content" ? key : null), remove: vi.fn() };
  const win: PageWindow = {
    location: { hash },
    history: { state: { a: 1 }, replaceState },
    localStorage,
    document: { querySelector: (s) => (s === 'meta[name="cfv-page-key"]' && key !== null ? meta : null) },
  };
  vi.stubGlobal("localStorage", localStorage);
  return { win, replaceState, meta };
}

describe("R373: the key of the page", () => {
  it("goes from the page into the storage of this port; the used link leaves the address", () => {
    const kept = new Map<string, string>();
    const { win, replaceState, meta } = windowWith("a-_9", "#/flows/3", kept);
    takePageKey(win);
    expect(replaceState.mock.calls).toEqual([[{ a: 1 }, "", "/#/flows/3"]]);
    expect(meta.remove).toHaveBeenCalledTimes(1);
    expect(pageHeaders()).toEqual({ "x-cfv-page": "a-_9" });
    expect(withPageKey("/api/events")).toBe("/api/events?page=a-_9");
    // A page without a key, a reload or a second tab, uses the stored one and leaves its address alone.
    const later = windowWith(null, "#/sessions", kept);
    takePageKey(later.win);
    expect(later.replaceState).not.toHaveBeenCalled();
    expect(pageHeaders()).toEqual({ "x-cfv-page": "a-_9" });
    // Another tab opened a new server on this port.
    kept.set([...kept.keys()][0]!, "newer");
    expect(pageHeaders()).toEqual({ "x-cfv-page": "newer" });
  });

  it("lasts as long as the page in a browser that stores nothing", () => {
    const { win, replaceState } = windowWith("abc", "", "refuses");
    takePageKey(win);
    expect(replaceState.mock.calls).toEqual([[{ a: 1 }, "", "/"]]);
    expect(pageHeaders()).toEqual({ "x-cfv-page": "abc" });
    // One that still reads, but keeps nothing new: what it has is of an earlier server.
    vi.stubGlobal("localStorage", { getItem: () => "old" });
    expect(pageHeaders()).toEqual({ "x-cfv-page": "abc" });
    const later = windowWith("def", "");
    takePageKey(later.win);
    expect(pageHeaders()).toEqual({ "x-cfv-page": "def" });
  });
});
