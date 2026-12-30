import { describe, it, expect, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { makeTestHome, type TestHome } from "../../helpers/testHome";
import { scratch } from "../../helpers/scratch";
import { materializeShop } from "../../helpers/exampleRepos";
import { installFakeClaude, PRIVATE_MARKER, readFakeClaudeAuthRuns, setFakeScenario, type FakeScenario } from "../../helpers/fakeClaude";
import { SessionBuilder } from "../../helpers/sessionBuilder";
import { waitFor } from "../../helpers/wait";
import { HOST, KEY, login, ORIGIN, PORT } from "../../helpers/appSession";
import { buildApp, type AppDeps } from "../../../src/server/http/app";
import { OpenTokens, WebSessions } from "../../../src/server/http/openTokens";
import { dataDirPaths, ensureDataDir } from "../../../src/server/dataDir";
import { migrate, openDatabase } from "../../../src/server/store/db";
import { WorkspaceRegistry } from "../../../src/server/workspaces/registry";
import { sessionsLister } from "../../../src/server/sessions/listSessions";
import { SessionIndex } from "../../../src/server/sessions/sessionIndex";
import { LoginReader } from "../../../src/server/analyzer/authStatus";
import { AnalysisRunner, type AnalysisRunnerDeps } from "../../../src/server/analysis/runner";

const s = scratch();
let t: TestHome;
let runner: AnalysisRunner | null = null;
afterEach(async () => {
  await runner?.shutdown();
  runner = null;
  t?.cleanup();
  s.cleanup();
});

const NO_SUCH = "00000000-0000-4000-8000-000000000000";

async function setup(scenario: FakeScenario, opts: Partial<AnalysisRunnerDeps> = {}, wrap?: (r: AnalysisRunner) => unknown) {
  t = makeTestHome();
  installFakeClaude(t, scenario);
  const d = dataDirPaths(t.home);
  ensureDataDir(d);
  const db: DatabaseSync = s.db(openDatabase(d.db));
  migrate(db);
  const base = s.realDir("cfv-aroutes-");
  const shop = materializeShop(base, t.env);
  const registry = new WorkspaceRegistry({ db, dataDir: d, env: t.env });
  const reg = await registry.register(base);
  if (!reg.ok) throw new Error(reg.error);
  const index = new SessionIndex(db);
  runner = new AnalysisRunner({ home: t.home, sessionIndex: index, db, dataDir: d, registry, env: t.env, claudeFallbacks: [], settings: { model: () => null }, ...opts });
  const logs: string[] = [];
  const loginReader = new LoginReader({ env: t.env, claudeFallbacks: [] });
  const deps: AppDeps = {
    key: KEY, port: () => PORT, tokens: new OpenTokens(), sessions: new WebSessions(), stopping: () => false,
    health: () => ({ app: "code-flow-viewer", version: "v", instanceId: "i", pid: 1, port: PORT, startedAt: "s", busy: false }),
    status: () => ({ app: "code-flow-viewer", version: "v", instanceId: "i", startedAt: "s", dataDir: "/d", schemaVersion: 2, sessionStartEvents: 0, probeRunning: false, lastProbe: null, activeRun: null }),
    assets: new Map(), probe: { run: async () => { throw new Error("unused"); } }, onStopRequested: () => {}, log: (l) => logs.push(l),
    workspaces: { registry, log: (l) => logs.push(l), slot: runner.slot, sessions: sessionsLister({ home: t.home, db, registry, index }) },
    analyses: { db, runner: (wrap ? wrap(runner) : runner) as AnalysisRunner, registry, log: (l) => logs.push(l), settings: opts.settings ?? { model: () => null }, login: () => loginReader.read() },
  };
  const app = buildApp(deps);
  const { screen } = await login(app);
  const post = (url: string, payload?: unknown, headers: Record<string, string> = {}) =>
    app.inject({ method: "POST", url, payload: payload as object, headers: { ...HOST, ...screen, origin: ORIGIN, ...headers } });
  const get = (url: string) => app.inject({ url, headers: { ...HOST, ...screen } });
  const writeSession = (reads: number): string => {
    const b = new SessionBuilder({ home: t.home, cwd: shop.api, branch: "main" });
    b.user("주문 생성 흐름을 고쳐 줘");
    for (let i = 0; i < reads; i++) b.toolUse("Read", { file_path: join(shop.api, "src/app.ts") });
    b.assistant("done");
    return b.write().sessionId;
  };
  return { app, post, get, logs, workspaceId: reg.workspace.id, writeSession, runner, shop };
}

describe("analysis routes", () => {
  it("R104: enforces cookie/Origin/security headers, 400 invalid_id/invalid_body (bad sessionId or invalid model flag), 404 workspace/session/analysis not found, hides sessionFile", async () => {
    const x = await setup({ name: "analyzer", steps: { flow: ["hang"] } });
    const sessionId = x.writeSession(2);

    // 2-1 R19, R20: no cookie is 401, no Origin on POST is 403; R21 headers are on every answer.
    const anon = await x.app.inject({ url: `/api/workspaces/${x.workspaceId}/analyses`, headers: HOST });
    expect([anon.statusCode, anon.json()]).toEqual([401, { error: "no_session" }]);
    const noOrigin = await x.app.inject({ method: "POST", url: `/api/analyses/${NO_SUCH}/cancel`, headers: { ...HOST, ...(await login(x.app)).screen } });
    expect([noOrigin.statusCode, noOrigin.json()]).toEqual([403, { error: "origin_not_allowed" }]);
    const listed = await x.get(`/api/workspaces/${x.workspaceId}/analyses`);
    expect([listed.statusCode, listed.json()]).toEqual([200, { analyses: [] }]);
    expect(listed.headers["x-content-type-options"]).toBe("nosniff");
    expect(listed.headers["cache-control"]).toBe("no-store");

    // invalid_id: workspace ids and analysis ids.
    for (const id of ["0", "abc", "01", "12345678901234567"]) {
      for (const r of [await x.get(`/api/workspaces/${id}/analyses`), await x.post(`/api/workspaces/${id}/analyses`, { sessionId })]) expect([id, r.statusCode, r.json()]).toEqual([id, 400, { error: "invalid_id" }]);
    }
    for (const id of ["1", "not-a-uuid", `${NO_SUCH}0`]) {
      for (const r of [await x.get(`/api/analyses/${id}`), await x.post(`/api/analyses/${id}/cancel`)]) expect([id, r.statusCode, r.json()]).toEqual([id, 400, { error: "invalid_id" }]);
    }

    // invalid_body: bad sessionId, bad model flag, extra key, wrong types, unparsable JSON.
    const url = `/api/workspaces/${x.workspaceId}/analyses`;
    for (const body of [{}, { sessionId: "nope" }, { sessionId, model: "--dangerous" }, { sessionId, model: "" }, { sessionId, confirm: "yes" }, { sessionId, extra: 1 }, []]) {
      const r = await x.post(url, body);
      expect([JSON.stringify(body), r.statusCode, r.json()]).toEqual([JSON.stringify(body), 400, { error: "invalid_body" }]);
    }
    const bad = await x.post(url, "{bad", { "content-type": "application/json" });
    expect([bad.statusCode, bad.json()]).toEqual([400, { error: "invalid_body" }]);

    // 404s.
    const noList = await x.get("/api/workspaces/99/analyses");
    expect([noList.statusCode, noList.json()]).toEqual([404, { error: "workspace_not_found" }]);
    const noWs = await x.post("/api/workspaces/99/analyses", { sessionId });
    expect([noWs.statusCode, noWs.json()]).toEqual([404, { error: "workspace_not_found" }]);
    const noSession = await x.post(url, { sessionId: NO_SUCH });
    expect([noSession.statusCode, noSession.json()]).toEqual([404, { error: "session_not_found" }]);
    const noRun = await x.get(`/api/analyses/${NO_SUCH}`);
    expect([noRun.statusCode, noRun.json()]).toEqual([404, { error: "analysis_not_found" }]);
    const noCancel = await x.post(`/api/analyses/${NO_SUCH}/cancel`);
    expect([noCancel.statusCode, noCancel.json()]).toEqual([404, { error: "analysis_not_found" }]);

    // A started run: the list, the detail and the start answer never carry sessionFile (or other internals).
    const started = await x.post(url, { sessionId, model: "claude-sonnet-4-5" });
    expect(started.statusCode).toBe(202);
    const id = started.json().analysis.id as string;
    expect(started.json().analysis).toMatchObject({ id, workspaceId: x.workspaceId, sessionId, status: "queued", model: "claude-sonnet-4-5", verified: false });
    const list = await x.get(url);
    const detail = await x.get(`/api/analyses/${id}`);
    expect(list.json().analyses.map((a: { id: string }) => a.id)).toEqual([id]);
    expect(list.json().analyses[0]).toMatchObject({ verified: false });
    expect(detail.statusCode).toBe(200);
    expect(detail.json().analysis).toMatchObject({ id, summary: null, codeState: null, verified: false });
    for (const body of [started.body, list.body, detail.body]) {
      expect(body).not.toContain("sessionFile");
      expect(body).not.toContain(".jsonl");
      expect(body).not.toContain("pgids");
      expect(body).not.toContain("sessionSnapshot");
    }
  });

  it("R104: start errors map to 404 for a vanished session file, 503 when stopping, and a fixed 500 that logs only the code", async () => {
    const enoent = Object.assign(new Error("secret path /x"), { code: "ENOENT" });
    const boom = Object.assign(new Error("secret detail"), { code: "EBOOM" });
    let next: unknown = enoent;
    const x = await setup({ name: "analyzer" }, {}, (r) => Object.assign(Object.create(r), { start: () => (next === "stop" ? Promise.resolve({ ok: false, error: "server_stopping" }) : Promise.reject(next)) }));
    const url = `/api/workspaces/${x.workspaceId}/analyses`;
    const body = { sessionId: NO_SUCH };
    const a = await x.post(url, body);
    expect([a.statusCode, a.json()]).toEqual([404, { error: "session_not_found" }]);
    next = "stop";
    const b = await x.post(url, body);
    expect([b.statusCode, b.json()]).toEqual([503, { error: "server_stopping" }]);
    next = boom;
    const c = await x.post(url, body);
    expect([c.statusCode, c.json()]).toEqual([500, { error: "internal_error" }]);
    const all = x.logs.join("\n");
    expect(all).toContain("EBOOM");
    expect(all).not.toContain("secret detail");
    expect(all).not.toContain("secret path");
  });

  it("R99: returns 409 confirmation_required with estimate and starts on confirm=true", async () => {
    const x = await setup({ name: "analyzer", steps: { flow: ["hang"] } }, { batchSize: 1, confirmThreshold: 3 });
    const sessionId = x.writeSession(3);
    const url = `/api/workspaces/${x.workspaceId}/analyses`;
    const first = await x.post(url, { sessionId });
    expect(first.statusCode).toBe(409);
    expect(first.json()).toEqual({
      error: "confirmation_required",
      estimate: { sessionId, activityCount: 3, batchSize: 1, estimatedBatches: 3, estimatedCalls: 4, confirmThreshold: 3, requiresConfirmation: true, estimatedMs: null },
    });
    expect((await x.get(url)).json()).toEqual({ analyses: [] });
    expect(x.runner.running).toBe(false);
    const second = await x.post(url, { sessionId, confirm: true });
    expect(second.statusCode).toBe(202);
    expect(second.json().analysis).toMatchObject({ sessionId, batchSize: 1, status: "queued" });
  });

  it("R198: refuses with 409 confirmation_required and the new estimate when the session grew past expectedCalls (also with confirm), starts when equal or more, 400 for a bad value", async () => {
    const x = await setup({ name: "analyzer", steps: { flow: ["hang"] } }, { batchSize: 1 });
    const url = `/api/workspaces/${x.workspaceId}/analyses`;
    const b = new SessionBuilder({ home: t.home, cwd: x.shop.api, branch: "main" });
    b.user("주문 생성 흐름을 고쳐 줘");
    const read = (): void => void b.toolUse("Read", { file_path: join(x.shop.api, "src/app.ts") });
    read();
    read();
    const sessionId = b.write().sessionId;
    const shown = await x.runner.estimate(x.workspaceId, sessionId);
    expect(shown).toMatchObject({ ok: true, estimate: { estimatedCalls: 3, requiresConfirmation: false } });

    // The session grows after the confirm showed 3 calls.
    read();
    read();
    b.write();
    const grown = { sessionId, activityCount: 4, batchSize: 1, estimatedBatches: 4, estimatedCalls: 5, confirmThreshold: 6, requiresConfirmation: false, estimatedMs: null };
    for (const body of [{ sessionId, confirm: false, expectedCalls: 3 }, { sessionId, confirm: true, expectedCalls: 4 }]) {
      const r = await x.post(url, body);
      expect([r.statusCode, r.json()]).toEqual([409, { error: "confirmation_required", estimate: grown }]);
    }
    expect((await x.get(url)).json()).toEqual({ analyses: [] });
    expect(x.runner.running).toBe(false);

    // Equal or more: it starts.
    for (const expectedCalls of [5, 9]) {
      const r = await x.post(url, { sessionId, confirm: false, expectedCalls });
      expect(r.statusCode).toBe(202);
      const id = r.json().analysis.id as string;
      expect((await x.post(`/api/analyses/${id}/cancel`)).statusCode).toBe(200);
    }
    // Without it, 2-3 as before.
    const plain = await x.post(url, { sessionId });
    expect(plain.statusCode).toBe(202);
    expect((await x.post(`/api/analyses/${plain.json().analysis.id}/cancel`)).statusCode).toBe(200);
    expect((await x.get(url)).json().analyses).toHaveLength(3);

    for (const expectedCalls of [0, -1, 1.5, "5", null, true]) {
      const r = await x.post(url, { sessionId, expectedCalls });
      expect([expectedCalls, r.statusCode, r.json()]).toEqual([expectedCalls, 400, { error: "invalid_body" }]);
    }
  });

  it("R99/R103: returns 409 analysis_running on concurrent start and cancels via POST /api/analyses/:id/cancel", async () => {
    const x = await setup({ name: "analyzer", steps: { flow: ["hang"] } });
    const sessionId = x.writeSession(2);
    const url = `/api/workspaces/${x.workspaceId}/analyses`;
    const first = await x.post(url, { sessionId });
    expect(first.statusCode).toBe(202);
    const id = first.json().analysis.id as string;
    const again = await x.post(url, { sessionId });
    expect([again.statusCode, again.json()]).toEqual([409, { error: "analysis_running", activeRunId: id, activeKind: "analysis" }]);

    const cancelled = await x.post(`/api/analyses/${id}/cancel`);
    expect(cancelled.statusCode).toBe(200);
    expect(cancelled.json().analysis).toMatchObject({ id, status: "cancelled", failureCode: "cancelled" });
    expect(x.runner.running).toBe(false);
    expect((await x.get(`/api/analyses/${id}`)).json().analysis.status).toBe("cancelled");
    const twice = await x.post(`/api/analyses/${id}/cancel`);
    expect([twice.statusCode, twice.json()]).toEqual([409, { error: "analysis_not_running" }]);
  });

  it("R104: a completed run's detail carries counts in summary; upper-case ids are found", async () => {
    const x = await setup({ name: "analyzer" });
    const sessionId = x.writeSession(2);
    const started = await x.post(`/api/workspaces/${x.workspaceId}/analyses`, { sessionId: sessionId.toUpperCase() });
    expect(started.statusCode).toBe(202);
    const id = started.json().analysis.id as string;
    expect(await waitFor(() => !x.runner.running, 20_000, 20)).toBe(true);
    const d = (await x.get(`/api/analyses/${id}`)).json().analysis;
    expect(d).toMatchObject({ status: "completed", summary: { flowCount: 0, activityCount: 2, fileEditCount: 0, truncatedFieldCount: 0 } });
    expect(d.codeState.basis).toBe("session_copy");
    // R104: ids are matched case-insensitively (stored lowercase).
    const upper = await x.get(`/api/analyses/${id.toUpperCase()}`);
    expect([upper.statusCode, upper.json().analysis.id]).toEqual([200, id]);
    // The list carries the same summary fields as the detail, and nothing more.
    const { claudePath: _p, claudeVersion: _v, codeState: _c, summary: _s, stoppedPhase: _sp, explain: _e, ...summaryFields } = d;
    expect((await x.get(`/api/workspaces/${x.workspaceId}/analyses`)).json()).toEqual({ analyses: [summaryFields] });
  });

  it("R199: GET estimate answers 200 {estimate, model} and writes no run row", async () => {
    const x = await setup({ name: "analyzer", steps: { flow: ["hang"] } }, { settings: { model: () => "claude-sonnet-4-5" } });
    const sessionId = x.writeSession(2);
    const r = await x.get(`/api/workspaces/${x.workspaceId}/sessions/${sessionId.toUpperCase()}/estimate`);
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual({
      estimate: { sessionId, activityCount: 2, batchSize: expect.any(Number), estimatedBatches: expect.any(Number), estimatedCalls: expect.any(Number), confirmThreshold: expect.any(Number), requiresConfirmation: expect.any(Boolean), estimatedMs: null },
      model: "claude-sonnet-4-5",
      login: { state: "signed_in", subscription: true, plan: "max" },
    });
    expect((await x.get(`/api/workspaces/${x.workspaceId}/analyses`)).json()).toEqual({ analyses: [] });
  });

  it("R199: GET estimate is 404 workspace_not_found and session_not_found, 400 invalid_id, 503 server_stopping", async () => {
    const x = await setup({ name: "analyzer", steps: { flow: ["hang"] } });
    const sessionId = x.writeSession(1);
    const w = await x.get(`/api/workspaces/99/sessions/${sessionId}/estimate`);
    expect([w.statusCode, w.json()]).toEqual([404, { error: "workspace_not_found" }]);
    const n = await x.get(`/api/workspaces/${x.workspaceId}/sessions/${NO_SUCH}/estimate`);
    expect([n.statusCode, n.json()]).toEqual([404, { error: "session_not_found" }]);
    for (const url of [`/api/workspaces/0/sessions/${sessionId}/estimate`, `/api/workspaces/${x.workspaceId}/sessions/not-a-uuid/estimate`]) {
      const r = await x.get(url);
      expect([r.statusCode, r.json()]).toEqual([400, { error: "invalid_id" }]);
    }
    await x.runner.shutdown();
    const stopped = await x.get(`/api/workspaces/${x.workspaceId}/sessions/${sessionId}/estimate`);
    expect([stopped.statusCode, stopped.json()]).toEqual([503, { error: "server_stopping" }]);
  });
  it("R308, R310: GET and POST /api/analyses/:id/resume preview and start a resume, with every refusal", async () => {
    const x = await setup({ name: "analyzer", steps: { "batch-1": ["exit"] } }, { batchSize: 1, concurrency: 1 });
    const sessionId = x.writeSession(2);
    const started = await x.post(`/api/workspaces/${x.workspaceId}/analyses`, { sessionId });
    const id = started.json().analysis.id as string;
    expect(await waitFor(() => !x.runner.running, 15_000, 20)).toBe(true);
    expect((await x.get(`/api/workspaces/${x.workspaceId}/analyses`)).json().analyses[0]).toMatchObject({ resume: { doneCalls: 2, remainingCalls: 1 }, resumedFrom: null, resumedCalls: 0 });

    const url = `/api/analyses/${id}/resume`;
    const p = await x.get(url);
    expect(p.statusCode).toBe(200);
    expect(p.json()).toEqual({
      resume: { runId: id, doneCalls: 2, remainingCalls: 1, model: null, estimatedMs: expect.any(Number), newActivities: 0, changedFiles: [], codeVersion: expect.stringMatching(/^[0-9a-f]{64}$/) },
      login: { state: "signed_in", subscription: true, plan: "max" },
    });
    const { codeVersion } = p.json().resume;

    const answer = async (r: ReturnType<typeof x.get>): Promise<unknown[]> => [(await r).statusCode, (await r).json()];
    for (const body of [undefined, {}, { codeVersion: "x" }, { codeVersion, extra: 1 }, { codeVersion: 1 }]) {
      expect(await answer(x.post(url, body))).toEqual([400, { error: "invalid_body" }]);
    }
    for (const bad of ["1", "not-a-uuid"]) {
      expect(await answer(x.get(`/api/analyses/${bad}/resume`))).toEqual([400, { error: "invalid_id" }]);
      expect(await answer(x.post(`/api/analyses/${bad}/resume`, { codeVersion }))).toEqual([400, { error: "invalid_id" }]);
    }
    expect(await answer(x.get(`/api/analyses/${NO_SUCH}/resume`))).toEqual([404, { error: "analysis_not_found" }]);
    expect(await answer(x.post(`/api/analyses/${NO_SUCH}/resume`, { codeVersion }))).toEqual([404, { error: "analysis_not_found" }]);
    expect(await answer(x.post(url, { codeVersion: "0".repeat(64) }))).toEqual([409, { error: "resume_changed", resume: p.json().resume }]);

    setFakeScenario(t, { name: "analyzer", steps: { "batch-1": ["exit", "hang"] } });
    const ok = await x.post(url, { codeVersion });
    expect(ok.statusCode).toBe(202);
    const next = ok.json().analysis;
    expect(next).toMatchObject({ status: "queued", sessionId, resumedFrom: id, resumedCalls: 2, completedCalls: 2, totalCalls: 3 });
    expect(ok.body).not.toContain("sessionFile");
    expect(await answer(x.post(url, { codeVersion }))).toEqual([409, { error: "analysis_running", activeRunId: next.id, activeKind: "analysis" }]);
    expect(await answer(x.get(url))).toEqual([409, { error: "resume_unavailable" }]);
    await x.runner.cancel(next.id);
    expect(await answer(x.post(url, { codeVersion }))).toEqual([409, { error: "resume_unavailable" }]);
    await x.runner.shutdown();
    expect(await answer(x.get(url))).toEqual([503, { error: "server_stopping" }]);
    expect(await answer(x.post(`/api/analyses/${next.id}/resume`, { codeVersion }))).toEqual([503, { error: "server_stopping" }]);
  });

  it("R314, R316: the account behind the login is in no answer, no log and nowhere in the database", async () => {
    const x = await setup({ name: "analyzer" }, { batchSize: 1 });
    const sessionId = x.writeSession(1);
    const estimate = await x.get(`/api/workspaces/${x.workspaceId}/sessions/${sessionId}/estimate`);
    await x.post(`/api/workspaces/${x.workspaceId}/analyses`, { sessionId });
    expect(await waitFor(() => !x.runner.running, 15_000, 20)).toBe(true);
    expect(readFakeClaudeAuthRuns(t)).toHaveLength(1); // the fake did print the marker
    for (const text of [estimate.body, x.logs.join("\n"), readFileSync(dataDirPaths(t.home).db, "latin1")]) expect(text).not.toContain(PRIVATE_MARKER);

    setFakeScenario(t, { name: "analyzer", auth: { stdout: `{"error": "${PRIVATE_MARKER}`, exitCode: 1 } });
    const unknown = await x.get(`/api/workspaces/${x.workspaceId}/sessions/${sessionId}/estimate`);
    expect([unknown.statusCode, unknown.json().login]).toEqual([200, { state: "unknown" }]);
    expect(unknown.body + x.logs.join("\n")).not.toContain(PRIVATE_MARKER);
  });

  it("R227: the analysis list carries flowCount, and the detail carries stoppedPhase", async () => {
    const x = await setup({ name: "analyzer", steps: { flow: ["hang"] } });
    const sessionId = x.writeSession(1);
    const started = await x.post(`/api/workspaces/${x.workspaceId}/analyses`, { sessionId });
    const id = started.json().analysis.id;
    expect((await x.get(`/api/workspaces/${x.workspaceId}/analyses`)).json().analyses[0]).toMatchObject({ id, flowCount: 0 });
    expect((await x.get(`/api/analyses/${id}`)).json().analysis).toHaveProperty("stoppedPhase");
  });
});
