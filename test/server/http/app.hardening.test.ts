import { once } from "node:events";
import { connect } from "node:net";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildApp, type AppDeps } from "../../../src/server/http/app";
import { OpenTokens, WebSessions } from "../../../src/server/http/openTokens";
import { ProbeBusyError } from "../../../src/server/analyzer/probe";
import { screenHeaders } from "../../helpers/appSession";

const KEY = "k".repeat(43);
let port = 0;
let deps: AppDeps;
let logs: string[];
let app: ReturnType<typeof buildApp>;

function makeDeps(): AppDeps {
  return {
    key: KEY, port: () => port, tokens: new OpenTokens(), sessions: new WebSessions(), stopping: () => false,
    health: () => ({ app: "code-flow-viewer", version: "v", instanceId: "i", pid: 1, port, startedAt: "s", busy: false }),
    status: () => ({ app: "code-flow-viewer", version: "v", instanceId: "i", startedAt: "s", dataDir: "/d", schemaVersion: 1, sessionStartEvents: 0, probeRunning: false, lastProbe: null, activeRun: null }),
    assets: new Map([["/index.html", { body: Buffer.from("<title>x</title>"), contentType: "text/html; charset=utf-8" }]]),
    probe: { run: vi.fn(async () => { throw new ProbeBusyError(); }) }, onStopRequested: vi.fn(), log: (l) => logs.push(l),
  };
}

async function start(d: AppDeps) {
  app = buildApp(d);
  await app.listen({ port: 0, host: "127.0.0.1" });
  port = (app.server.address() as AddressInfo).port;
}

type RawResponse = { status: number; headers: Record<string, string>; body: string };

function parseRaw(data: string): RawResponse {
  const [head = "", ...rest] = data.split("\r\n\r\n");
  const [statusLine = "", ...hl] = head.split("\r\n");
  const headers: Record<string, string> = {};
  for (const h of hl) { const i = h.indexOf(":"); headers[h.slice(0, i).toLowerCase()] = h.slice(i + 1).trim(); }
  return { status: Number(statusLine.split(" ")[1]), headers, body: rest.join("\r\n\r\n") };
}

// Sends a hand-written request so nothing normalizes the target. Resolves with whatever arrived before
// the socket closed: a server that rejects a request may reset the connection right after answering.
function raw(lines: string[]): Promise<RawResponse> {
  return new Promise((resolve) => {
    const s = connect(port, "127.0.0.1");
    let data = "";
    s.on("data", (c) => (data += c));
    s.on("error", () => {});
    s.on("close", () => resolve(parseRaw(data)));
    s.write(lines.join("\r\n") + "\r\n\r\n");
  });
}

const good = () => `Host: 127.0.0.1:${port}`;
const origin = () => `Origin: http://127.0.0.1:${port}`;
const SEC = { "content-security-policy": "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'", "x-frame-options": "DENY", "x-content-type-options": "nosniff", "referrer-policy": "no-referrer" };

async function cookie() {
  const t = new URL((await app.inject({ method: "POST", url: "/cli/open-token", headers: { host: `127.0.0.1:${port}`, "x-cfv-key": KEY } })).json().url).search;
  const res = await app.inject({ url: `/open${t}`, headers: { host: `127.0.0.1:${port}` } });
  const screen = screenHeaders(res.headers["set-cookie"], res.body);
  return { res, screen, cookie: screen.cookie };
}

beforeEach(() => { logs = []; deps = makeDeps(); });
afterEach(async () => { await app.close(); });

describe("request classification (R15)", () => {
  it("does not let an encoded CLI path pass with only a cookie", async () => {
    await start(deps); const { cookie: c } = await cookie();
    const health = await raw([`GET /%63li/health HTTP/1.1`, good(), `Cookie: ${c}`, `Connection: close`]);
    expect(health.status).toBe(401);
    expect(JSON.parse(health.body)).toEqual({ error: "bad_key" });
    expect(health.headers["cache-control"]).toBe("no-store");
    const stop = await raw([`POST /%63li/stop HTTP/1.1`, good(), origin(), `Cookie: ${c}`, `Content-Length: 0`, `Connection: close`]);
    expect([stop.status, JSON.parse(stop.body)]).toEqual([403, { error: "origin_not_allowed" }]);
    const tok = await raw([`POST /%63li/open-token HTTP/1.1`, good(), `Cookie: ${c}`, `Content-Length: 0`, `Connection: close`]);
    expect(tok.status).toBe(401);
    await new Promise((r) => setImmediate(r));
    expect(deps.onStopRequested).not.toHaveBeenCalled();
  });

  it("rejects absolute-form targets with bad_url after the Host check", async () => {
    await start(deps); const { cookie: c } = await cookie();
    const abs = await raw([`GET http://evil.test/cli/health HTTP/1.1`, good(), `Cookie: ${c}`, `Connection: close`]);
    expect([abs.status, JSON.parse(abs.body)]).toEqual([400, { error: "bad_url" }]);
    expect(abs.headers).toMatchObject(SEC);
    const foreign = await raw([`GET http://evil.test/cli/health HTTP/1.1`, `Host: evil.test:${port}`, `Connection: close`]);
    expect([foreign.status, JSON.parse(foreign.body)]).toEqual([403, { error: "host_not_allowed" }]);
    expect(logs.join("\n")).not.toContain("evil.test");
  });
});

describe("framework-generated responses (R14, R21, R23)", () => {
  it("checks Host and adds headers for an undecodable URL", async () => {
    await start(deps);
    const foreign = await raw([`GET /%zz HTTP/1.1`, `Host: evil.test:${port}`, `Connection: close`]);
    expect([foreign.status, JSON.parse(foreign.body)]).toEqual([403, { error: "host_not_allowed" }]);
    expect(foreign.headers).toMatchObject(SEC);
    const bad = await raw([`GET /cli/%zz?token=SECRETTOKEN HTTP/1.1`, good(), `Connection: close`]);
    expect([bad.status, JSON.parse(bad.body)]).toEqual([400, { error: "bad_url" }]);
    expect(bad.headers).toMatchObject(SEC);
    expect(bad.body).not.toContain("SECRETTOKEN");
    expect(logs.length).toBe(2);
    expect(logs.join("\n")).not.toContain("SECRETTOKEN");
    for (const l of logs) expect(l).toMatch(/^GET \/\S* \d{3} \d+ms$/);
  });

  it("still runs the hooks for a request that finishes arriving while the server is closing", async () => {
    // A: a request held in its handler keeps the server closing; B: a request whose headers are half sent.
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let entered!: () => void;
    const inHandler = new Promise<void>((r) => (entered = r));
    deps.probe = { run: async () => { entered(); await gate; return { startedAt: "", finishedAt: "", claudePath: null, claudeVersion: null, outcome: "ok", detail: null, durationMs: 0, toolCalls: 0, login: null }; } };
    await start(deps);
    const a = raw([`POST /api/analyzer/probe HTTP/1.1`, good(), origin(), `Cookie: cfv_session=${deps.sessions.create()}`, `x-cfv-page: ${deps.sessions.pageKey}`, `Content-Length: 0`, `Connection: close`]);
    await inHandler;
    const b = connect(port, "127.0.0.1");
    let data = "";
    b.on("data", (c) => (data += c));
    b.on("error", () => {});
    const bClosed = new Promise<void>((r) => b.on("close", () => r()));
    await once(b, "connect");
    b.write(`GET /cli/health HTTP/1.1\r\nHost: evil.test:${port}\r\n`);
    await new Promise((r) => setTimeout(r, 50));
    const closing = app.close();
    await new Promise((r) => setTimeout(r, 50));
    b.write(`x-cfv-key: ${KEY}\r\nConnection: close\r\n\r\n`);
    await bClosed;
    release();
    expect((await a).status).toBe(200);
    await closing;
    const res = parseRaw(data);
    expect([res.status, JSON.parse(res.body)]).toEqual([403, { error: "host_not_allowed" }]);
    expect(res.headers).toMatchObject(SEC);
  });
});

describe("requests the HTTP parser rejects (R14, R21, R23)", () => {
  it("answers a bad request line, a bad header line and oversized headers with a fixed body and the headers", async () => {
    await start(deps);
    const cases: [number, string[]][] = [
      [400, ["GARBAGE-MARKER"]],
      [400, ["GET /?token=SECRET-MARKER HTTP/1.1", good(), "Bad Header MARKER"]],
      [400, ["GET / HTTP/1.1", "Host: evil.test", "Bad Header MARKER"]], // Host is not trusted here: no Host check
      [431, ["GET / HTTP/1.1", good(), `X-A: MARKER${"a".repeat(20000)}`, "Connection: close"]],
    ];
    for (const [status, lines] of cases) {
      const r = await raw(lines);
      expect(r.status).toBe(status);
      expect(r.body).toBe('{"error":"bad_request"}');
      expect(r.headers).toMatchObject({ ...SEC, "cache-control": "no-store", "content-type": "application/json; charset=utf-8" });
    }
    expect(logs).toHaveLength(cases.length);
    for (const l of logs) expect(l).toMatch(/^client error HPE_[A-Z_]+ (400|431)$/);
    expect(logs.join("\n")).not.toContain("MARKER");
  });

  it("does not write to a socket that is no longer writable, and ignores resets", async () => {
    await start(deps);
    const socket = () => ({ writable: false, destroyed: false, write: vi.fn(), destroy: vi.fn() });
    const closed = socket();
    app.server.emit("clientError", Object.assign(new Error("Parse Error"), { code: "HPE_INVALID_METHOD" }), closed);
    expect(closed.write).not.toHaveBeenCalled();
    expect(closed.destroy).toHaveBeenCalled();
    expect(logs).toEqual(["client error HPE_INVALID_METHOD socket closed"]);
    const reset = { ...socket(), writable: true };
    app.server.emit("clientError", Object.assign(new Error("read ECONNRESET"), { code: "ECONNRESET" }), reset);
    expect(reset.write).not.toHaveBeenCalled();
    expect(logs).toHaveLength(1);
  });
});

describe("fixed bodies and headers (R21, R34)", () => {
  it("answers unhandled errors with 500 internal and logs only name and message", async () => {
    deps.probe = { run: async () => { throw new Error("boom"); } };
    await start(deps); const { screen } = await cookie();
    const res = await app.inject({ method: "POST", url: "/api/analyzer/probe", headers: { host: `127.0.0.1:${port}`, ...screen, origin: `http://127.0.0.1:${port}` } });
    expect([res.statusCode, res.json()]).toEqual([500, { error: "internal" }]);
    expect(res.headers).toMatchObject(SEC);
    expect(logs.some((l) => l.includes("Error") && l.includes("boom"))).toBe(true);
    expect(logs.join("\n")).not.toContain(screen.cookie.split("=")[1]!);
  });

  it("answers unregistered routes with 404 not_found without echoing the URL", async () => {
    await start(deps); const { screen } = await cookie();
    const res = await app.inject({ method: "POST", url: "/zzz-marker", headers: { host: `127.0.0.1:${port}`, ...screen, origin: `http://127.0.0.1:${port}` } });
    expect([res.statusCode, res.json()]).toEqual([404, { error: "not_found" }]);
    expect(res.body).not.toContain("zzz-marker");
  });

  it("adds security headers to 403, 409 and 503 responses and to the page of the link; OPTIONS with foreign Origin is 403", async () => {
    deps.assets = new Map();
    await start(deps); const { res: opened, screen } = await cookie();
    const h = { host: `127.0.0.1:${port}`, ...screen };
    const responses = [
      [403, await app.inject({ url: "/api/status", headers: { host: `evil.test:${port}` } })],
      [409, await app.inject({ method: "POST", url: "/api/analyzer/probe", headers: { ...h, origin: `http://127.0.0.1:${port}` } })],
      [503, await app.inject({ url: "/", headers: h })],
      [503, opened],
      [403, await app.inject({ method: "OPTIONS", url: "/api/status", headers: { ...h, origin: "http://evil.test" } })],
    ] as const;
    for (const [status, r] of responses) { expect(r.statusCode).toBe(status); expect(r.headers).toMatchObject(SEC); }
  });

  it("rejects a foreign Host on every kind of route", async () => {
    await start(deps); const { cookie: c } = await cookie();
    for (const [method, url] of [["GET", "/cli/health"], ["GET", "/api/status"], ["GET", "/open?token=x"], ["GET", "/"], ["GET", "/nope"], ["OPTIONS", "/api/status"]] as const) {
      const r = await app.inject({ method, url, headers: { host: `evil.test:${port}`, cookie: c, "x-cfv-key": KEY } });
      expect([r.statusCode, r.json()]).toEqual([403, { error: "host_not_allowed" }]);
    }
  });
});

describe("in-flight counter (R11)", () => {
  it("returns to 0 when a client aborts after sending a full body while the handler runs", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let entered!: () => void;
    const inHandler = new Promise<void>((r) => (entered = r));
    deps.probe = { run: async () => { entered(); await gate; return { startedAt: "", finishedAt: "", claudePath: null, claudeVersion: null, outcome: "ok", detail: null, durationMs: 0, toolCalls: 0, login: null }; } };
    await start(deps);
    const screen = { cookie: `cfv_session=${deps.sessions.create()}`, "x-cfv-page": deps.sessions.pageKey };
    const ac = new AbortController();
    const req = fetch(`http://127.0.0.1:${port}/api/analyzer/probe`, {
      method: "POST", body: "{}", signal: ac.signal,
      headers: { ...screen, origin: `http://127.0.0.1:${port}`, "content-type": "application/json" },
    }).catch(() => {});
    await inHandler;
    expect(app.inFlight()).toBe(1);
    ac.abort(); await req;
    await new Promise((r) => setTimeout(r, 50));
    release();
    await new Promise((r) => setTimeout(r, 50));
    expect(app.inFlight()).toBe(0);
  });
});
