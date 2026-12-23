// test/server/http/app.test.ts
import { describe, it, expect, beforeEach, vi } from "vitest";
import { buildApp, type AppDeps } from "../../../src/server/http/app";
import { OpenTokens, WebSessions } from "../../../src/server/http/openTokens";
import { ProbeBusyError } from "../../../src/server/analyzer/probe";
import { HOST, KEY, login, ORIGIN, PORT } from "../../helpers/appSession";

const probeResult = { startedAt: "s", finishedAt: "f", claudePath: "/c", claudeVersion: "2.1.330", outcome: "ok" as const, detail: null, durationMs: 1, toolCalls: 2, login: null };
let deps: AppDeps; let logs: string[];

beforeEach(() => {
  logs = [];
  deps = {
    key: KEY, port: () => PORT, tokens: new OpenTokens(), sessions: new WebSessions(),
    health: () => ({ app: "code-flow-viewer", version: "v", instanceId: "i", pid: 1, port: PORT, startedAt: "s", busy: false }),
    status: () => ({ app: "code-flow-viewer", version: "v", instanceId: "i", startedAt: "s", dataDir: "/d", schemaVersion: 1, sessionStartEvents: 0, probeRunning: false, lastProbe: null, activeRun: null }),
    assets: new Map([["/index.html", { body: Buffer.from("<!doctype html><title>x</title>"), contentType: "text/html; charset=utf-8" }], ["/assets/app.js", { body: Buffer.from("1"), contentType: "text/javascript; charset=utf-8" }]]),
    probe: { run: vi.fn(async () => probeResult) }, onStopRequested: vi.fn(), log: (l) => logs.push(l),
  };
});

describe("buildApp", () => {
  it("R14 rejects foreign Host on every route", async () => {
    const app = buildApp(deps);
    const foreign = await app.inject({ url: "/cli/health", headers: { host: `evil.test:${PORT}`, "x-cfv-key": KEY } });
    expect([foreign.statusCode, foreign.json()]).toEqual([403, { error: "host_not_allowed" }]);
    expect((await app.inject({ url: "/cli/health", headers: { host: `localhost:${PORT}`, "x-cfv-key": KEY } })).statusCode).toBe(200);
  });

  it("R15 guards the CLI routes with the key and refuses Origin", async () => {
    const app = buildApp(deps);
    const noKey = await app.inject({ url: "/cli/health", headers: HOST });
    expect([noKey.statusCode, noKey.json()]).toEqual([401, { error: "bad_key" }]);
    expect((await app.inject({ url: "/cli/health", headers: { ...HOST, "x-cfv-key": "x".repeat(43) } })).statusCode).toBe(401);
    const withOrigin = await app.inject({ url: "/cli/health", headers: { ...HOST, "x-cfv-key": KEY, origin: ORIGIN } });
    expect([withOrigin.statusCode, withOrigin.json()]).toEqual([403, { error: "origin_not_allowed" }]);
    const ok = await app.inject({ url: "/cli/health", headers: { ...HOST, "x-cfv-key": KEY } });
    expect(ok.json()).toEqual(deps.health());
    const tok = await app.inject({ method: "POST", url: "/cli/open-token", headers: { ...HOST, "x-cfv-key": KEY } });
    expect(tok.json().url).toMatch(/^http:\/\/127\.0\.0\.1:47310\/open\?token=[A-Za-z0-9_-]{43}$/);
    const stop = await app.inject({ method: "POST", url: "/cli/stop", headers: { ...HOST, "x-cfv-key": KEY } });
    expect(stop.json()).toEqual({ stopping: true });
    await new Promise((r) => setImmediate(r));
    expect(deps.onStopRequested).toHaveBeenCalledTimes(1);
  });

  it("R16 R18 exchanges a token for a cookie once", async () => {
    const app = buildApp(deps);
    const { res, token } = await login(app);
    expect(res.statusCode).toBe(303);
    expect(res.headers.location).toBe("/");
    expect(res.headers["cache-control"]).toBe("no-store");
    expect(String(res.headers["set-cookie"])).toMatch(/^cfv_session=[A-Za-z0-9_-]{43}; HttpOnly; SameSite=Strict; Path=\/$/);
    const again = await app.inject({ url: `/open?token=${token}`, headers: HOST });
    expect(again.statusCode).toBe(401);
    expect(again.body).toContain("/code-flow-viewer:open");
  });

  it("R17 /open is GET only: HEAD is 404 and leaves the token unused", async () => {
    const app = buildApp(deps);
    const token = new URL((await app.inject({ method: "POST", url: "/cli/open-token", headers: { ...HOST, "x-cfv-key": KEY } })).json().url).searchParams.get("token")!;
    const head = await app.inject({ method: "HEAD", url: `/open?token=${token}`, headers: HOST });
    expect(head.statusCode).toBe(404);
    expect(head.headers["set-cookie"]).toBeUndefined();
    expect(head.headers["content-security-policy"]).toBe("default-src 'self'");
    const get = await app.inject({ url: `/open?token=${token}`, headers: HOST });
    expect(get.statusCode).toBe(303);
    expect((await app.inject({ method: "HEAD", url: "/", headers: { ...HOST, cookie: String(get.headers["set-cookie"]).split(";")[0]! } })).statusCode).toBe(200);
  });

  it("R19 requires the cookie elsewhere", async () => {
    const app = buildApp(deps);
    expect((await app.inject({ url: "/", headers: HOST })).statusCode).toBe(401);
    expect((await app.inject({ url: "/api/status", headers: HOST })).json()).toEqual({ error: "no_session" });
    const { cookie } = await login(app);
    expect((await app.inject({ url: "/api/status", headers: { ...HOST, cookie } })).json()).toEqual(deps.status());
    const page = await app.inject({ url: "/", headers: { ...HOST, cookie } });
    expect(page.headers["content-type"]).toBe("text/html; charset=utf-8");
    expect((await app.inject({ url: "/assets/app.js", headers: { ...HOST, cookie } })).headers["content-type"]).toBe("text/javascript; charset=utf-8");
  });

  it("R20 checks Origin on state-changing requests and maps busy to 409", async () => {
    const app = buildApp(deps); const { cookie } = await login(app);
    const post = (origin?: string) => app.inject({ method: "POST", url: "/api/analyzer/probe", headers: { ...HOST, cookie, ...(origin ? { origin } : {}) } });
    expect((await post()).statusCode).toBe(403);
    expect((await post("http://127.0.0.1:9999")).statusCode).toBe(403);
    expect((await post(ORIGIN)).json()).toEqual(probeResult);
    const busyApp = buildApp({ ...deps, probe: { run: async () => { throw new ProbeBusyError(); } } });
    const busyLogin = await login(busyApp);
    const busy = await busyApp.inject({ method: "POST", url: "/api/analyzer/probe", headers: { ...HOST, cookie: busyLogin.cookie, origin: ORIGIN } });
    expect(busy.statusCode).toBe(409);
    expect(busy.json()).toEqual({ error: "probe_running" });
  });

  it("R21 R22 adds security headers everywhere and no CORS", async () => {
    const app = buildApp(deps); const { cookie } = await login(app);
    for (const r of [
      await app.inject({ url: "/nope", headers: { ...HOST, cookie } }),
      await app.inject({ url: "/cli/health", headers: { ...HOST, "x-cfv-key": KEY } }),
      await app.inject({ url: "/api/status", headers: HOST }),
      await app.inject({ method: "OPTIONS", url: "/api/status", headers: { ...HOST, cookie, origin: "http://evil.test" } }),
    ]) {
      expect(r.headers["content-security-policy"]).toBe("default-src 'self'");
      expect(r.headers["x-content-type-options"]).toBe("nosniff");
      expect(r.headers["referrer-policy"]).toBe("no-referrer");
      expect(r.headers["access-control-allow-origin"]).toBeUndefined();
    }
    expect((await app.inject({ url: "/api/status", headers: { ...HOST, cookie } })).headers["cache-control"]).toBe("no-store");
    expect((await app.inject({ url: "/cli/health", headers: { ...HOST, "x-cfv-key": KEY } })).headers["cache-control"]).toBe("no-store");
    expect((await app.inject({ method: "OPTIONS", url: "/api/status", headers: { ...HOST, cookie, origin: ORIGIN } })).statusCode).toBe(404);
  });

  it("R23 never logs secrets", async () => {
    const app = buildApp(deps); const { token, cookie } = await login(app);
    await app.inject({ url: "/api/status", headers: { ...HOST, cookie } });
    const all = logs.join("\n");
    for (const secret of [KEY, token, cookie.split("=")[1]!]) expect(all).not.toContain(secret);
    for (const l of logs) expect(l).toMatch(/^(GET|POST|OPTIONS) \/\S* \d{3} \d+ms$/);
  });

  it("R33 answers 503 when web assets are missing", async () => {
    const app = buildApp({ ...deps, assets: new Map() }); const { cookie } = await login(app);
    const res = await app.inject({ url: "/", headers: { ...HOST, cookie } });
    expect(res.statusCode).toBe(503);
    expect(res.body).toContain("pnpm build");
  });

  it("R227: GET /api/status carries activeRun as the runner reports it", async () => {
    const run = { runId: "r", workspaceId: 1, sessionId: "s" };
    for (const activeRun of [run, null]) {
      const app = buildApp({ ...deps, status: () => ({ ...deps.status(), activeRun }) }); const { cookie } = await login(app);
      expect((await app.inject({ url: "/api/status", headers: { ...HOST, cookie } })).json().activeRun).toEqual(activeRun);
    }
  });
});
