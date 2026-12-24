import { afterEach, expect, it, vi } from "vitest";

const render = vi.hoisted(() => vi.fn());
vi.mock("react-dom/client", () => ({ createRoot: () => ({ render }) }));

afterEach(() => vi.unstubAllGlobals());

it("R373: the entry of the screen takes the key out of the page before its first request, and sends it with the event stream", async () => {
  const kept = new Map<string, string>();
  const localStorage = { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) };
  const document = {
    querySelector: () => ({ getAttribute: () => "the-key", remove: () => {} }),
    getElementById: () => ({}),
    visibilityState: "visible",
    addEventListener: () => {},
  };
  const history = { state: null, replaceState: vi.fn() };
  const sources: string[] = [];
  class EventSource {
    constructor(url: string) {
      sources.push(url);
    }
    addEventListener(): void {}
    close(): void {}
  }
  for (const [name, value] of Object.entries({ localStorage, document, history, EventSource, location: { hash: "" } })) vi.stubGlobal(name, value);
  vi.stubGlobal("window", globalThis);
  await import("../../src/web/main");
  expect(sources).toEqual(["/api/events?page=the-key"]);
  expect(history.replaceState).toHaveBeenCalledTimes(1);
  expect(render).toHaveBeenCalledTimes(1);
});
