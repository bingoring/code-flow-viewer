import { afterEach, describe, expect, it, vi } from "vitest";
import { getJson } from "../../src/web/api";

afterEach(() => vi.unstubAllGlobals());
const stub = (impl: (url: string, init?: RequestInit) => Promise<Response>) => {
  const f = vi.fn(impl);
  vi.stubGlobal("fetch", f);
  return f;
};

describe("R130: getJson", () => {
  it("R130: 200 gives the parsed body, and the path, cookie mode and signal reach fetch", async () => {
    const f = stub(async () => new Response(JSON.stringify({ a: 1 }), { status: 200 }));
    const c = new AbortController();
    expect(await getJson("/api/x", c.signal)).toEqual({ kind: "ok", value: { a: 1 } });
    expect(f).toHaveBeenCalledWith("/api/x", { credentials: "same-origin", headers: { "x-cfv-page": "" }, signal: c.signal });
  });
  it.each([
    [401, "no_session"],
    [404, "not_found"],
  ])("R130: status %i is %s", async (status, kind) => {
    stub(async () => new Response("{}", { status }));
    expect(await getJson("/api/x")).toEqual({ kind });
  });
  it.each([500, 400])("R130, R323: status %i is an error, with the time it came", async (status) => {
    vi.useFakeTimers({ now: 1_000 });
    stub(async () => new Response("{}", { status }));
    expect(await getJson("/api/x")).toEqual({ kind: "error", at: 1_000 });
    vi.useRealTimers();
  });
  it("R130: a rejected fetch is an error", async () => {
    stub(async () => {
      throw new TypeError("network");
    });
    expect(await getJson("/api/x")).toEqual({ kind: "error", at: expect.any(Number) });
  });
  it("R130: an already aborted signal is an error", async () => {
    stub(async (_u, init) => {
      init?.signal?.throwIfAborted();
      return new Response("{}");
    });
    const c = new AbortController();
    c.abort();
    expect(await getJson("/api/x", c.signal)).toEqual({ kind: "error", at: expect.any(Number) });
  });
  it("R130: a body that is not JSON is an error", async () => {
    stub(async () => new Response("<html>", { status: 200 }));
    expect(await getJson("/api/x")).toEqual({ kind: "error", at: expect.any(Number) });
  });
});
