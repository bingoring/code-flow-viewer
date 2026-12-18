import { describe, it, expect, afterEach } from "vitest";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { makeTestHome, type TestHome } from "../../helpers/testHome";
import { scratch } from "../../helpers/scratch";
import { materializeShop } from "../../helpers/exampleRepos";
import { HOST, KEY, login, ORIGIN, PORT } from "../../helpers/appSession";
import { buildApp, type AppDeps } from "../../../src/server/http/app";
import { OpenTokens, WebSessions } from "../../../src/server/http/openTokens";
import { dataDirPaths, ensureDataDir } from "../../../src/server/dataDir";
import { migrate, openDatabase } from "../../../src/server/store/db";
import { WorkspaceRegistry } from "../../../src/server/workspaces/registry";
import { sessionsLister } from "../../../src/server/sessions/listSessions";
import { SessionIndex } from "../../../src/server/sessions/sessionIndex";
import { SessionBuilder } from "../../helpers/sessionBuilder";
import { execFileSync } from "node:child_process";

const s = scratch();
const git = (cwd: string, ...a: string[]): string =>
  execFileSync("git", a, { cwd, env: { ...t.env, GIT_CONFIG_GLOBAL: "/dev/null" }, encoding: "utf8", stdio: "pipe" });
let t: TestHome;
afterEach(() => { t?.cleanup(); s.cleanup(); });

async function setup(registryOverride?: (real: WorkspaceRegistry) => unknown) {
  t = makeTestHome();
  const d = dataDirPaths(t.home);
  ensureDataDir(d);
  const db: DatabaseSync = s.db(openDatabase(d.db));
  migrate(db);
  const registry = new WorkspaceRegistry({ db, dataDir: d, env: t.env });
  const logs: string[] = [];
  const deps: AppDeps = {
    key: KEY, port: () => PORT, tokens: new OpenTokens(), sessions: new WebSessions(),
    health: () => ({ app: "code-flow-viewer", version: "v", instanceId: "i", pid: 1, port: PORT, startedAt: "s", busy: false }),
    status: () => ({ app: "code-flow-viewer", version: "v", instanceId: "i", startedAt: "s", dataDir: "/d", schemaVersion: 2, sessionStartEvents: 0, probeRunning: false, lastProbe: null }),
    assets: new Map(), probe: { run: async () => { throw new Error("unused"); } }, onStopRequested: () => {}, log: (l) => logs.push(l),
    workspaces: {
      registry: (registryOverride ? registryOverride(registry) : registry) as WorkspaceRegistry,
      log: (l) => logs.push(l),
      sessions: sessionsLister({ home: t.home, db, registry, index: new SessionIndex(db) }),
    },
  };
  const app = buildApp(deps);
  const { cookie } = await login(app);
  const post = (url: string, payload?: unknown, headers: Record<string, string> = {}) =>
    app.inject({ method: "POST", url, payload: payload as object, headers: { ...HOST, cookie, origin: ORIGIN, ...headers } });
  const get = (url: string) => app.inject({ url, headers: { ...HOST, cookie } });
  return { app, post, get, logs, base: s.realDir("cfv-routes-") };
}

describe("workspace routes", () => {
  it("R77: POST /api/workspaces registers and GET lists it with repoCount", async () => {
    const { post, get, base } = await setup();
    const root = join(base, "ws");
    materializeShop(root, t.env);
    const res = await post("/api/workspaces", { path: root });
    expect(res.statusCode).toBe(201);
    const body = res.json();
    expect(body.workspace).toEqual({ id: 1, root, name: "ws", registeredAt: expect.any(String), scannedAt: expect.any(String) });
    expect(body.scan.repos).toHaveLength(3);
    expect(body.scan).toMatchObject({ skipped: [], truncated: false });
    const list = await get("/api/workspaces");
    expect(list.json()).toEqual({ workspaces: [{ ...body.workspace, repoCount: 3, analysisCount: 0, flowCount: 0 }] });
  });

  it("R77: a registration conflict is 409 with conflictId", async () => {
    const { post, base } = await setup();
    const root = join(base, "ws");
    materializeShop(root, t.env);
    await post("/api/workspaces", { path: root });
    const res = await post("/api/workspaces", { path: join(root, "example-api") });
    expect([res.statusCode, res.json()]).toEqual([409, { error: "workspace_overlap", conflictId: 1 }]);
  });

  it("2-1 R20: POST /api/workspaces without Origin is 403", async () => {
    const { app, base } = await setup();
    const { cookie } = await login(app);
    const res = await app.inject({ method: "POST", url: "/api/workspaces", payload: { path: base }, headers: { ...HOST, cookie } });
    expect([res.statusCode, res.json()]).toEqual([403, { error: "origin_not_allowed" }]);
  });

  it("R77: a bad body is 400 invalid_body; a bad :id is 400 invalid_id; an unknown id is 404 workspace_not_found", async () => {
    const { post, get } = await setup();
    for (const body of [{}, { path: 1 }, { path: "/x", extra: 1 }, []]) {
      const r = await post("/api/workspaces", body);
      expect([r.statusCode, r.json()]).toEqual([400, { error: "invalid_body" }]);
    }
    for (const id of ["0", "abc", "01", "1.5", "12345678901234567"]) {
      expect((await post(`/api/workspaces/${id}/scan`)).json()).toEqual({ error: "invalid_id" });
      expect((await get(`/api/workspaces/${id}/repos`)).statusCode).toBe(400);
    }
    const r1 = await post("/api/workspaces/7/scan");
    expect([r1.statusCode, r1.json()]).toEqual([404, { error: "workspace_not_found" }]);
    const r2 = await get("/api/workspaces/7/repos");
    expect([r2.statusCode, r2.json()]).toEqual([404, { error: "workspace_not_found" }]);
  });

  it("R77: a JSON body that cannot be parsed, or is empty, is 400 invalid_body on the workspace routes; 2-1 routes keep bad_request", async () => {
    const { post } = await setup();
    const json = { "content-type": "application/json" };
    for (const [url, payload] of [
      ["/api/workspaces", "{bad"],
      ["/api/workspaces", ""],
      ["/api/workspaces/1/scan", "{bad"],
      ["/api/workspaces/1/scan", ""],
    ] as const) {
      const r = await post(url, payload, json);
      expect([url, payload, r.statusCode, r.json()]).toEqual([url, payload, 400, { error: "invalid_body" }]);
    }
    // Other errors still go to the app's error handler, and 2-1 routes answer as before.
    const media = await post("/api/workspaces", "<path>/x</path>", { "content-type": "application/xml" });
    expect([media.statusCode, media.json()]).toEqual([415, { error: "bad_request" }]);
    const probe = await post("/api/analyzer/probe", "{bad", json);
    expect([probe.statusCode, probe.json()]).toEqual([400, { error: "bad_request" }]);
  });

  it("R77: POST /api/workspaces/:id/scan and GET /api/workspaces/:id/repos", async () => {
    const { post, get, base } = await setup();
    const root = join(base, "ws");
    materializeShop(root, t.env);
    await post("/api/workspaces", { path: root });
    const scan = await post("/api/workspaces/1/scan");
    expect(scan.statusCode).toBe(200);
    expect(scan.json().scan.repos).toHaveLength(3);
    const repos = await get("/api/workspaces/1/repos");
    expect(repos.statusCode).toBe(200);
    expect(repos.json().repos.map((r: { displayName: string }) => r.displayName)).toEqual(["example-api", "example-web", "example-worker"]);
  });

  it("R78: an unexpected error is 500 internal_error and the log line has only the path and the code", async () => {
    const { get, logs } = await setup((real) => Object.assign(Object.create(real), {
      list: () => { throw Object.assign(new Error("secret detail"), { code: "EBOOM" }); },
    }));
    const r = await get("/api/workspaces");
    expect([r.statusCode, r.json()]).toEqual([500, { error: "internal_error" }]);
    const all = logs.join("\n");
    expect(all).toContain("/api/workspaces");
    expect(all).toContain("EBOOM");
    expect(all).not.toContain("secret detail");
  });

  it("R64: GET /api/workspaces/:id/sessions returns summaries without file and skippedFiles", async () => {
    const { post, get, base } = await setup();
    const root = join(base, "ws");
    materializeShop(root, t.env);
    await post("/api/workspaces", { path: root });
    const b = new SessionBuilder({ home: t.home, cwd: join(root, "example-api") }).user("hello");
    b.write();
    const res = await get("/api/workspaces/1/sessions");
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.skippedFiles).toBe(0);
    expect(body.sessions).toHaveLength(1);
    expect(body.sessions[0]).toMatchObject({ id: b.sessionId, title: "hello", instructionCount: 1 });
    expect(body.sessions[0]).not.toHaveProperty("file");
    expect((await get("/api/workspaces/9/sessions")).statusCode).toBe(404);
    expect((await get("/api/workspaces/x/sessions")).statusCode).toBe(400);
  });

  it("R56/R63: GET /api/workspaces/:id/sessions lists a session started in a worktree created outside the root after registration", async () => {
    const { post, get, base } = await setup();
    const root = join(base, "ws");
    const shop = materializeShop(root, t.env);
    await post("/api/workspaces", { path: root });
    const wt = join(s.realDir("cfv-routes-out-"), "shop-wt");
    git(shop.api, "worktree", "add", wt, "-b", "late");
    const b = new SessionBuilder({ home: t.home, cwd: wt }).user("in the worktree");
    b.write();
    const res = await get("/api/workspaces/1/sessions");
    expect(res.json().sessions.map((x: { id: string }) => x.id)).toEqual([b.sessionId]);
  });
});
