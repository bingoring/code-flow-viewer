// test/server/http/app.test.ts
import { describe, it, expect, beforeEach, vi } from "vitest";
import { readFileSync } from "node:fs";
import { buildApp, type AppDeps } from "../../../src/server/http/app";
import { OpenTokens, WebSessions } from "../../../src/server/http/openTokens";
import { ProbeBusyError } from "../../../src/server/analyzer/probe";
import { HOST, KEY, login, ORIGIN, PORT } from "../../helpers/appSession";

const probeResult = { startedAt: "s", finishedAt: "f", claudePath: "/c", claudeVersion: "2.1.330", outcome: "ok" as const, detail: null, durationMs: 1, toolCalls: 2, login: null };
let deps: AppDeps; let logs: string[];

beforeEach(() => {
  logs = [];
  deps = {
    key: KEY, port: () => PORT, tokens: new OpenTokens(), sessions: new WebSessions(), stopping: () => false,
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

  it("R384: a stop asked for an idle server is refused while it is busy", async () => {
    let busy = true;
    const health = deps.health;
    const app = buildApp({ ...deps, health: () => ({ ...health(), busy }) });
    const stop = async (url: string): Promise<unknown[]> => {
      const res = await app.inject({ method: "POST", url, headers: { ...HOST, "x-cfv-key": KEY } });
      await new Promise((r) => setImmediate(r));
      return [res.statusCode, res.json(), vi.mocked(deps.onStopRequested).mock.calls.length];
    };
    expect(await stop("/cli/stop?unless=busy")).toEqual([409, { error: "busy" }, 0]);
    expect(await stop("/cli/stop")).toEqual([200, { stopping: true }, 1]); // forced, and what an older command sends
    busy = false;
    expect(await stop("/cli/stop?unless=busy")).toEqual([200, { stopping: true }, 2]);
  });

  it("R397: the CLI routes give nothing once the server stops; the key is still asked for first", async () => {
    let stopping = false;
    const app = buildApp({ ...deps, stopping: () => stopping });
    const ask = async (key: string): Promise<unknown[]> =>
      Promise.all((["GET /cli/health", "POST /cli/open-token", "POST /cli/stop"] as const).map(async (r) => {
        const [method, url] = r.split(" ") as ["GET" | "POST", string];
        return (await app.inject({ method, url, headers: { ...HOST, "x-cfv-key": key } })).statusCode;
      }));
    expect(await ask(KEY)).toEqual([200, 200, 200]);
    stopping = true;
    expect(await ask(KEY)).toEqual([503, 503, 503]);
    expect(await ask("x".repeat(43))).toEqual([401, 401, 401]);
  });

  it("R16 R18 exchanges a token for a cookie once", async () => {
    const app = buildApp(deps);
    deps.assets.set("/index.html", { body: readFileSync(new URL("../../../src/web/index.html", import.meta.url)), contentType: "text/html" });
    const { res, token, screen } = await login(app);
    // R373: the screen itself, with the page key in it and in no address.
    expect([res.statusCode, res.headers.location, res.headers["content-type"]]).toEqual([200, undefined, "text/html; charset=utf-8"]);
    expect(res.body.match(/<head>[\s\S]*<meta name="cfv-page-key" content="[A-Za-z0-9_-]{43}"><title>code-flow-viewer<\/title>/)).not.toBeNull();
    expect((await app.inject({ url: "/", headers: { ...HOST, ...screen } })).body).not.toContain("cfv-page-key");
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
    expect(head.headers["content-security-policy"]).toBe("default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
    const get = await app.inject({ url: `/open?token=${token}`, headers: HOST });
    expect(get.statusCode).toBe(200);
    expect((await app.inject({ method: "HEAD", url: "/", headers: { ...HOST, cookie: String(get.headers["set-cookie"]).split(";")[0]! } })).statusCode).toBe(200);
  });

  it("R19 requires the cookie elsewhere", async () => {
    const app = buildApp(deps);
    expect((await app.inject({ url: "/", headers: HOST })).statusCode).toBe(401);
    expect((await app.inject({ url: "/api/status", headers: HOST })).json()).toEqual({ error: "no_session" });
    const { screen } = await login(app);
    expect((await app.inject({ url: "/api/status", headers: { ...HOST, ...screen } })).json()).toEqual(deps.status());
    const page = await app.inject({ url: "/", headers: { ...HOST, ...screen } });
    expect(page.headers["content-type"]).toBe("text/html; charset=utf-8");
    expect((await app.inject({ url: "/assets/app.js", headers: { ...HOST, ...screen } })).headers["content-type"]).toBe("text/javascript; charset=utf-8");
  });

  it("R373: the cookie alone, which a browser sends to every port of 127.0.0.1, opens no API route", async () => {
    const app = buildApp(deps);
    const { screen } = await login(app);
    const { cookie } = screen;
    const status = (headers: Record<string, string>, query = "") => app.inject({ url: `/api/status${query}`, headers: { ...HOST, ...headers } });
    const page = screen["x-cfv-page"];
    for (const res of [await status({ cookie }), await status({ cookie, "x-cfv-page": "" }), await status({ cookie, "x-cfv-page": "x".repeat(43) }), await status({ "x-cfv-page": page }), await status({ cookie }, `?page=${page}`)]) {
      expect([res.statusCode, res.json()]).toEqual([401, { error: "no_session" }]);
    }
    const post = await app.inject({ method: "POST", url: "/api/analyzer/probe", headers: { ...HOST, cookie, origin: ORIGIN } });
    expect(post.statusCode).toBe(401);
    expect(deps.probe.run).not.toHaveBeenCalled();
    // What the cookie does open does not tell the key.
    const html = await app.inject({ url: "/", headers: { ...HOST, cookie } });
    expect(html.statusCode).toBe(200);
    expect(html.body + JSON.stringify(html.headers)).not.toContain(page);
    // A second tab of the same browser has the cookie of its own /open, and the key is the same.
    const second = (await login(app)).screen;
    expect(second.cookie).not.toBe(cookie);
    expect((await status({ cookie: second.cookie, "x-cfv-page": page })).statusCode).toBe(200);
  });

  it("R372: a cookie of the same name in front of ours, set by a page of another port, does not end the session", async () => {
    const app = buildApp(deps);
    const { screen } = await login(app);
    const res = await app.inject({ url: "/api/status", headers: { ...HOST, ...screen, cookie: `cfv_session=x; ${screen.cookie}` } });
    expect(res.statusCode).toBe(200);
  });

  it("R20 checks Origin on state-changing requests and maps busy to 409", async () => {
    const app = buildApp(deps); const { screen } = await login(app);
    const post = (origin?: string) => app.inject({ method: "POST", url: "/api/analyzer/probe", headers: { ...HOST, ...screen, ...(origin ? { origin } : {}) } });
    expect((await post()).statusCode).toBe(403);
    expect((await post("http://127.0.0.1:9999")).statusCode).toBe(403);
    expect((await post(ORIGIN)).json()).toEqual(probeResult);
    const busyApp = buildApp({ ...deps, probe: { run: async () => { throw new ProbeBusyError(); } } });
    const busyLogin = await login(busyApp);
    const busy = await busyApp.inject({ method: "POST", url: "/api/analyzer/probe", headers: { ...HOST, ...busyLogin.screen, origin: ORIGIN } });
    expect(busy.statusCode).toBe(409);
    expect(busy.json()).toEqual({ error: "probe_running" });
  });

  it("R21 R22 adds security headers everywhere and no CORS", async () => {
    const app = buildApp(deps); const { screen } = await login(app);
    for (const r of [
      await app.inject({ url: "/nope", headers: { ...HOST, ...screen } }),
      await app.inject({ url: "/cli/health", headers: { ...HOST, "x-cfv-key": KEY } }),
      await app.inject({ url: "/api/status", headers: HOST }),
      await app.inject({ method: "OPTIONS", url: "/api/status", headers: { ...HOST, ...screen, origin: "http://evil.test" } }),
    ]) {
      expect(r.headers["content-security-policy"]).toBe("default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
      expect(r.headers["x-content-type-options"]).toBe("nosniff");
      expect(r.headers["referrer-policy"]).toBe("no-referrer");
      expect(r.headers["x-frame-options"]).toBe("DENY");
      expect(r.headers["access-control-allow-origin"]).toBeUndefined();
    }
    expect((await app.inject({ url: "/api/status", headers: { ...HOST, ...screen } })).headers["cache-control"]).toBe("no-store");
    expect((await app.inject({ url: "/cli/health", headers: { ...HOST, "x-cfv-key": KEY } })).headers["cache-control"]).toBe("no-store");
    expect((await app.inject({ method: "OPTIONS", url: "/api/status", headers: { ...HOST, ...screen, origin: ORIGIN } })).statusCode).toBe(404);
  });

  it("R23 never logs secrets", async () => {
    const app = buildApp(deps); const { token, screen } = await login(app);
    await app.inject({ url: "/api/status", headers: { ...HOST, ...screen } });
    // A question mark that something on the way wrote as %3F makes the token a part of the path.
    for (const mark of ["?", "%3F", "%3f"]) await app.inject({ url: `/open${mark}token=${token}`, headers: HOST });
    const all = logs.join("\n");
    for (const secret of [KEY, token, screen.cookie.split("=")[1]!, screen["x-cfv-page"]]) expect(all).not.toContain(secret);
    for (const l of logs) expect(l).toMatch(/^(GET|POST|OPTIONS) \/\S* \d{3} \d+ms$/);
  });

  it("R33 answers 503 when web assets are missing", async () => {
    const app = buildApp({ ...deps, assets: new Map() }); const { screen } = await login(app);
    const res = await app.inject({ url: "/", headers: { ...HOST, ...screen } });
    expect(res.statusCode).toBe(503);
    expect(res.body).toContain("pnpm build");
  });

  it("R227, R466: GET /api/status carries activeRun as the slot reports it", async () => {
    const run = { runId: "r", workspaceId: 1, sessionId: "s", kind: "explain" as const };
    for (const activeRun of [run, null]) {
      const app = buildApp({ ...deps, status: () => ({ ...deps.status(), activeRun }) }); const { screen } = await login(app);
      expect((await app.inject({ url: "/api/status", headers: { ...HOST, ...screen } })).json().activeRun).toEqual(activeRun);
    }
  });
});
