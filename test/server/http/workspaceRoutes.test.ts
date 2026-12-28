import { describe, it, expect, afterEach } from "vitest";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { makeTestHome, type TestHome } from "../../helpers/testHome";
import { scratch } from "../../helpers/scratch";
import { materializeShop } from "../../helpers/exampleRepos";
import { HOST, KEY, login, ORIGIN, PORT } from "../../helpers/appSession";
import { buildApp, type AppDeps } from "../../../src/server/http/app";
import type { WorkspaceRouteDeps } from "../../../src/server/http/workspaceRoutes";
import { OpenTokens, WebSessions } from "../../../src/server/http/openTokens";
import { dataDirPaths, ensureDataDir } from "../../../src/server/dataDir";
import { insertAnalysisRun } from "../../../src/server/store/analysisStore";
import { migrate, openDatabase } from "../../../src/server/store/db";
import { saveVerifiedRun } from "../../../src/server/store/mapStore";
import { insertWorkspace } from "../../../src/server/store/workspaceStore";
import type { CodeState, SessionRead } from "../../../src/shared/api";
import { ScanTimeoutError, WorkspaceRegistry } from "../../../src/server/workspaces/registry";
import { sessionsLister } from "../../../src/server/sessions/listSessions";
import { SessionIndex } from "../../../src/server/sessions/sessionIndex";
import { SessionBuilder } from "../../helpers/sessionBuilder";
import { execFileSync } from "node:child_process";

const s = scratch();
const git = (cwd: string, ...a: string[]): string =>
  execFileSync("git", a, { cwd, env: { ...t.env, GIT_CONFIG_GLOBAL: "/dev/null" }, encoding: "utf8", stdio: "pipe" });
let t: TestHome;
const homes: TestHome[] = [];
afterEach(() => { for (const h of homes.splice(0)) h.cleanup(); s.cleanup(); });

const IDLE: WorkspaceRouteDeps["slot"] = { busyWith: () => false, activeRun: () => null };

async function setup(registryOverride?: (real: WorkspaceRegistry) => unknown, slot: typeof IDLE = IDLE) {
  t = makeTestHome();
  homes.push(t); // a test may call setup more than once
  const d = dataDirPaths(t.home);
  ensureDataDir(d);
  const db: DatabaseSync = s.db(openDatabase(d.db));
  migrate(db);
  const registry = new WorkspaceRegistry({ db, dataDir: d, env: t.env });
  const logs: string[] = [];
  const deps: AppDeps = {
    key: KEY, port: () => PORT, tokens: new OpenTokens(), sessions: new WebSessions(), stopping: () => false,
    health: () => ({ app: "code-flow-viewer", version: "v", instanceId: "i", pid: 1, port: PORT, startedAt: "s", busy: false }),
    status: () => ({ app: "code-flow-viewer", version: "v", instanceId: "i", startedAt: "s", dataDir: "/d", schemaVersion: 2, sessionStartEvents: 0, probeRunning: false, lastProbe: null, activeRun: null }),
    assets: new Map(), probe: { run: async () => { throw new Error("unused"); } }, onStopRequested: () => {}, log: (l) => logs.push(l),
    workspaces: {
      registry: (registryOverride ? registryOverride(registry) : registry) as WorkspaceRegistry,
      log: (l) => logs.push(l),
      slot,
      sessions: sessionsLister({ home: t.home, db, registry, index: new SessionIndex(db) }),
    },
  };
  const app = buildApp(deps);
  const { screen } = await login(app);
  const post = (url: string, payload?: unknown, headers: Record<string, string> = {}) =>
    app.inject({ method: "POST", url, payload: payload as object, headers: { ...HOST, ...screen, origin: ORIGIN, ...headers } });
  const get = (url: string) => app.inject({ url, headers: { ...HOST, ...screen } });
  const del = (url: string, payload?: unknown, headers: Record<string, string> = {}) =>
    app.inject({ method: "DELETE", url, payload: payload as object, headers: { ...HOST, ...screen, origin: ORIGIN, ...headers } });
  return { app, post, get, del, registry, db, logs, base: s.realDir("cfv-routes-") };
}

/** A completed run of a session with `flows` flows. */
function seedRun(db: DatabaseSync, workspaceId: number, id: string, flows: number): void {
  const sessionId = "11111111-1111-4111-8111-111111111111";
  insertAnalysisRun(db, { id, workspaceId, sessionId, sessionFile: "/f.jsonl", analyzerVersion: "1", model: null, batchSize: 20, concurrency: 2, startedAt: "2026-12-10T00:00:01Z" });
  const flow = (index: number) => ({ index, title: `흐름 ${index}`, sessionTaskIndex: null, steps: [], links: [], entries: [], debug: null });
  const sessionSnapshot = { summary: { id: sessionId }, instructions: [], activities: [], fileEdits: [], info: {} } as unknown as SessionRead;
  saveVerifiedRun(db, {
    runId: id, workspaceId, sessionId,
    verified: { nodes: [], links: [], flows: Array.from({ length: flows }, (_, i) => flow(i)), activities: [], fileStates: [], warnings: [] },
    complete: { sessionSnapshot, output: { flows: [] }, finishedAt: "2026-12-10T00:00:09Z", durationMs: 1 },
  });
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
    const { screen } = await login(app);
    const res = await app.inject({ method: "POST", url: "/api/workspaces", payload: { path: base }, headers: { ...HOST, ...screen } });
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

  async function withShop() {
    const x = await setup();
    const root = join(x.base, "ws");
    materializeShop(root, t.env);
    await x.post("/api/workspaces", { path: root });
    return x;
  }

  it("R210: F20 Fastify reads a JSON body on DELETE; an empty or broken one is 400 invalid_body", async () => {
    const x = await withShop();
    const json = { "content-type": "application/json" };
    for (const payload of ["", "{bad"]) {
      const r = await x.del("/api/workspaces/1", payload, json);
      expect([payload, r.statusCode, r.json()]).toEqual([payload, 400, { error: "invalid_body" }]);
    }
    const ok = await x.del("/api/workspaces/1", { expectedAnalyses: 0 });
    expect([ok.statusCode, ok.json()]).toEqual([200, { deleted: { analyses: 0, flows: 0 } }]);
  });

  it("R210: DELETE answers 400 invalid_id and invalid_body (no body, negative, unknown key, wrong type)", async () => {
    const x = await withShop();
    for (const id of ["0", "abc", "01"]) {
      const r = await x.del(`/api/workspaces/${id}`, { expectedAnalyses: 0 });
      expect([id, r.statusCode, r.json()]).toEqual([id, 400, { error: "invalid_id" }]);
    }
    for (const body of [undefined, {}, { expectedAnalyses: -1 }, { expectedAnalyses: 1.5 }, { expectedAnalyses: "0" }, { expectedAnalyses: 0, extra: 1 }]) {
      const r = await x.del("/api/workspaces/1", body);
      expect([JSON.stringify(body), r.statusCode, r.json()]).toEqual([JSON.stringify(body), 400, { error: "invalid_body" }]);
    }
    expect((await x.get("/api/workspaces")).json().workspaces).toHaveLength(1);
  });

  it("R210: DELETE of an unknown workspace is 404, a wrong Origin is 403 and deletes nothing", async () => {
    const x = await withShop();
    const r = await x.del("/api/workspaces/9", { expectedAnalyses: 0 });
    expect([r.statusCode, r.json()]).toEqual([404, { error: "workspace_not_found" }]);
    const bad = await x.del("/api/workspaces/1", { expectedAnalyses: 0 }, { origin: "http://evil.example" });
    expect([bad.statusCode, bad.json()]).toEqual([403, { error: "origin_not_allowed" }]);
    expect((await x.get("/api/workspaces")).json().workspaces).toHaveLength(1);
  });

  it("R210: DELETE is 409 analysis_running with the active run id from the runner, and deletes nothing", async () => {
    const x = await setup(undefined, { busyWith: (id) => id === 1, activeRun: () => ({ runId: "run-1", workspaceId: 1, sessionId: "s", kind: "explain" }) });
    const root = join(x.base, "ws");
    materializeShop(root, t.env);
    await x.post("/api/workspaces", { path: root });
    const r = await x.del("/api/workspaces/1", { expectedAnalyses: 0 });
    expect([r.statusCode, r.json()]).toEqual([409, { error: "analysis_running", activeRunId: "run-1", activeKind: "explain" }]);
    expect((await x.get("/api/workspaces")).json().workspaces).toHaveLength(1);
    // Starting (no active run yet): the id is null.
    const y = await setup(undefined, { busyWith: () => true, activeRun: () => null });
    await y.post("/api/workspaces", { path: root });
    const starting = await y.del("/api/workspaces/1", { expectedAnalyses: 0 });
    expect([starting.statusCode, starting.json()]).toEqual([409, { error: "analysis_running", activeRunId: null, activeKind: null }]);
  });

  it("R210: DELETE is 409 analyses_changed with the counts when the expected count differs", async () => {
    const x = await withShop();
    const r = await x.del("/api/workspaces/1", { expectedAnalyses: 3 });
    expect([r.statusCode, r.json()]).toEqual([409, { error: "analyses_changed", analyses: 0, flows: 0 }]);
  });

  it("R210: DELETE is 409 scan_running, 500 workspaces_file_write_failed and 500 internal_error as the registry reports", async () => {
    for (const [status, error] of [[409, "scan_running"], [500, "workspaces_file_write_failed"], [500, "internal_error"]] as const) {
      const x = await setup((real) => Object.assign(Object.create(real), { remove: () => ({ ok: false, status, error }) }));
      const r = await x.del("/api/workspaces/1", { expectedAnalyses: 0 });
      expect([r.statusCode, r.json()]).toEqual([status, { error }]);
    }
  });

  it("R210: DELETE removes the workspace and answers the deleted counts; the next list is empty", async () => {
    const x = await withShop();
    const r = await x.del("/api/workspaces/1", { expectedAnalyses: 0 });
    expect([r.statusCode, r.json()]).toEqual([200, { deleted: { analyses: 0, flows: 0 } }]);
    expect((await x.get("/api/workspaces")).json()).toEqual({ workspaces: [] });
  });

  it("R225: after shutdown every workspace route family answers 503 server_stopping", async () => {
    const x = await withShop();
    const repos = (await x.get("/api/workspaces/1/repos")).json().repos;
    await x.registry.shutdown();
    const calls: [string, Promise<{ statusCode: number; json(): unknown; headers: Record<string, unknown> }>][] = [
      ["register", x.post("/api/workspaces", { path: x.base })],
      ["rescan", x.post("/api/workspaces/1/scan")],
      ["sessions", x.get("/api/workspaces/1/sessions")],
      ["delete", x.del("/api/workspaces/1", { expectedAnalyses: 0 })],
      ["default-copy", x.post("/api/workspaces/1/default-copy", { repoKey: repos[0].key, path: null })],
    ];
    for (const [name, p] of calls) {
      const r = await p;
      expect([name, r.statusCode, r.json()]).toEqual([name, 503, { error: "server_stopping" }]);
      expect(r.headers["cache-control"]).toBe("no-store");
      expect(r.headers["x-content-type-options"]).toBe("nosniff");
    }
  });

  it("R226: a rescan that runs out of time is 503 scan_timeout", async () => {
    const x = await setup((real) => Object.assign(Object.create(real), { scan: async () => { throw new ScanTimeoutError(); } }));
    const r = await x.post("/api/workspaces/1/scan");
    expect([r.statusCode, r.json()]).toEqual([503, { error: "scan_timeout" }]);
  });

  it("R212: default-copy sets the owner's copy, null goes back to auto, and answers WorkspaceReposResponse", async () => {
    const x = await withShop();
    const repo = (await x.get("/api/workspaces/1/repos")).json().repos[0];
    const set = await x.post("/api/workspaces/1/default-copy", { repoKey: repo.key, path: repo.copies[0].path });
    expect(set.statusCode).toBe(200);
    expect(set.json().repos.find((r: { key: string }) => r.key === repo.key)).toMatchObject({ defaultCopyPath: repo.copies[0].path, defaultCopyBy: "owner" });
    expect(set.json()).toEqual((await x.get("/api/workspaces/1/repos")).json());
    const auto = await x.post("/api/workspaces/1/default-copy", { repoKey: repo.key, path: null });
    expect(auto.json().repos.find((r: { key: string }) => r.key === repo.key)).toMatchObject({ defaultCopyBy: "auto" });
  });

  it("R212: default-copy rejects bad bodies and ids with 400, a path that is no copy with copy_not_found", async () => {
    const x = await withShop();
    const repo = (await x.get("/api/workspaces/1/repos")).json().repos[0];
    const bad = [undefined, {}, { repoKey: "", path: null }, { repoKey: "x".repeat(513), path: null }, { repoKey: repo.key, path: "" },
      { repoKey: repo.key, path: "x".repeat(4097) }, { repoKey: repo.key, path: null, extra: 1 }, { repoKey: 1, path: null }, { repoKey: repo.key }];
    for (const body of bad) {
      const r = await x.post("/api/workspaces/1/default-copy", body);
      expect([r.statusCode, r.json()]).toEqual([400, { error: "invalid_body" }]);
    }
    const badId = await x.post("/api/workspaces/abc/default-copy", { repoKey: repo.key, path: null });
    expect([badId.statusCode, badId.json()]).toEqual([400, { error: "invalid_id" }]);
    const nc = await x.post("/api/workspaces/1/default-copy", { repoKey: repo.key, path: "/no/such/copy" });
    expect([nc.statusCode, nc.json()]).toEqual([400, { error: "copy_not_found" }]);
  });

  it("R212: default-copy answers 404 workspace_not_found and repo_not_found, 409 analysis_running and scan_running", async () => {
    const x = await withShop();
    const r1 = await x.post("/api/workspaces/9/default-copy", { repoKey: "k", path: null });
    expect([r1.statusCode, r1.json()]).toEqual([404, { error: "workspace_not_found" }]);
    const r2 = await x.post("/api/workspaces/1/default-copy", { repoKey: "nope", path: null });
    expect([r2.statusCode, r2.json()]).toEqual([404, { error: "repo_not_found" }]);
    const busy = await setup(undefined, { busyWith: () => true, activeRun: () => null });
    const root = join(busy.base, "ws");
    materializeShop(root, t.env);
    await busy.post("/api/workspaces", { path: root });
    const r3 = await busy.post("/api/workspaces/1/default-copy", { repoKey: "k", path: null });
    expect([r3.statusCode, r3.json()]).toEqual([409, { error: "analysis_running" }]);
    const scanning = await setup((real) => Object.assign(Object.create(real), { setDefaultCopy: () => ({ ok: false, status: 409, error: "scan_running" }) }));
    const r4 = await scanning.post("/api/workspaces/1/default-copy", { repoKey: "k", path: null });
    expect([r4.statusCode, r4.json()]).toEqual([409, { error: "scan_running" }]);
  });

  it("R227: the workspace list carries analysisCount and flowCount", async () => {
    const x = await withShop();
    expect((await x.get("/api/workspaces")).json().workspaces[0]).toMatchObject({ analysisCount: 0, flowCount: 0 });
  });

  it("R210, R227: with analyses and flows, the list, the refusal of a stale count and the deletion say how many there are", async () => {
    const x = await withShop();
    // Two runs: one with two flows, one that found none; and a run of another workspace, which is not counted.
    const other = insertWorkspace(x.db, { root: "/other", name: "other", registeredAt: "2026-12-10T00:00:00Z" });
    seedRun(x.db, 1, "run-1", 2);
    seedRun(x.db, 1, "run-2", 0);
    seedRun(x.db, other, "run-3", 1);
    const list = (await x.get("/api/workspaces")).json().workspaces;
    expect(list.map((w: { id: number; analysisCount: number; flowCount: number }) => [w.id, w.analysisCount, w.flowCount])).toEqual(expect.arrayContaining([[1, 2, 2], [other, 1, 1]]));

    const stale = await x.del("/api/workspaces/1", { expectedAnalyses: 0 });
    expect([stale.statusCode, stale.json()]).toEqual([409, { error: "analyses_changed", analyses: 2, flows: 2 }]);
    const done = await x.del("/api/workspaces/1", { expectedAnalyses: 2 });
    expect([done.statusCode, done.json()]).toEqual([200, { deleted: { analyses: 2, flows: 2 } }]);
    expect((await x.get("/api/workspaces")).json().workspaces).toMatchObject([{ id: other, analysisCount: 1, flowCount: 1 }]);
  });
});
