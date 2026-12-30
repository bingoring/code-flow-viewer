import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { JobSlot } from "../../../src/server/analysis/jobSlot";
import { AnalysisRunner } from "../../../src/server/analysis/runner";
import { LoginReader } from "../../../src/server/analyzer/authStatus";
import { Explainer, type ExplainerDeps } from "../../../src/server/explain/explainer";
import { buildApp } from "../../../src/server/http/app";
import { OpenTokens, WebSessions } from "../../../src/server/http/openTokens";
import { SessionIndex } from "../../../src/server/sessions/sessionIndex";
import { WorkspaceRegistry } from "../../../src/server/workspaces/registry";
import type { AnalysisDetailResponse, FlowExplanationsResponse } from "../../../src/shared/api";
import { HOST, KEY, login, ORIGIN, PORT } from "../../helpers/appSession";
import { edit, makeLibrary, RUN_ID } from "../../helpers/explainBench";
import { installFakeClaude, readFakeAnalyzerCalls, type FakeScenario } from "../../helpers/fakeClaude";
import { scratch } from "../../helpers/scratch";
import { makeTestHome, type TestHome } from "../../helpers/testHome";
import { waitFor } from "../../helpers/wait";

const s = scratch();
let t: TestHome;
let slot: JobSlot;
beforeEach(() => {
  t = makeTestHome();
  slot = new JobSlot();
});
afterEach(async () => {
  await slot.shutdown();
  s.cleanup();
  t.cleanup();
});

const NO_SUCH = "00000000-0000-4000-8000-000000000000";
const SKIP = "export function skip(day: Date): Date {\n  return day;\n}\n";
/** What the analyzer says of `openDays.next`: one source in a file that no step is in, and one text too much. */
const NEXT = { how: "쉬는 날이면 건너뛴다.", sources: [{ name: "skip", repo: "library", path: "src/skip.ts", line: 1, text: "다음 여는 날을 찾는다." }], notes: [{ line: 3, text: "`nowhere`는 없다." }] };

async function setup(scenario: Partial<FakeScenario> = {}, opts: Partial<ExplainerDeps> = {}) {
  installFakeClaude(t, { name: "analyzer", ...scenario });
  const x = makeLibrary(s, t);
  writeFileSync(join(x.repo.library!, "src/skip.ts"), SKIP);
  const { db, dataDir } = x;
  const logs: string[] = [];
  const log = (l: string): void => void logs.push(l);
  const settings = { model: () => "sonnet" };
  const explainer = new Explainer({ db, dataDir, env: t.env, slot, claudeFallbacks: [], concurrency: 1, settings, log, ...opts });
  const registry = new WorkspaceRegistry({ db, dataDir, env: t.env });
  const runner = new AnalysisRunner({ home: t.home, sessionIndex: new SessionIndex(db), db, dataDir, registry, env: t.env, claudeFallbacks: [], settings, slot });
  const loginReader = new LoginReader({ env: t.env, claudeFallbacks: [] });
  const app = buildApp({
    key: KEY, port: () => PORT, tokens: new OpenTokens(), sessions: new WebSessions(), stopping: () => false,
    health: () => ({ app: "code-flow-viewer", version: "v", instanceId: "i", pid: 1, port: PORT, startedAt: "s", busy: false }),
    status: () => ({ app: "code-flow-viewer", version: "v", instanceId: "i", startedAt: "s", dataDir: "/d", schemaVersion: 9, sessionStartEvents: 0, probeRunning: false, lastProbe: null, activeRun: null }),
    assets: new Map(), probe: { run: async () => { throw new Error("unused"); } }, onStopRequested: () => {}, log,
    analyses: { db, runner, registry, log, settings, login: () => loginReader.read() },
    flows: { db, log, env: t.env },
    explanations: { db, explainer, log, login: () => loginReader.read() },
  });
  const { screen } = await login(app);
  const get = async (url: string) => {
    const r = await app.inject({ url, headers: { ...HOST, ...screen } });
    return [r.statusCode, r.json()] as const;
  };
  const post = async (url: string, payload?: object, headers: Record<string, string> = { origin: ORIGIN }) => {
    const r = await app.inject({ method: "POST", url, payload, headers: { ...HOST, ...screen, ...headers } });
    return [r.statusCode, r.json()] as const;
  };
  const explanations = async (flowId: number) => (await get(`/api/flows/${flowId}/explanations`))[1] as FlowExplanationsResponse;
  const done = async (): Promise<void> => void (await slot.active?.promise);
  return { x, app, explainer, get, post, explanations, done, logs, url: `/api/flows/${x.flowIds[0]}/explanations`, cancelUrl: `/api/analyses/${RUN_ID}/explanations/cancel` };
}

describe("explanation routes", () => {
  it("R474~R477: need the cookie, and to write also the origin of the screen", async () => {
    const b = await setup();
    for (const url of [b.url, `${b.url}/estimate`]) expect((await b.app.inject({ url, headers: HOST })).statusCode).toBe(401);
    for (const url of [b.url, b.cancelUrl]) {
      expect((await b.app.inject({ method: "POST", url, payload: { expectedCalls: 9 }, headers: { ...HOST, origin: ORIGIN } })).statusCode).toBe(401);
      expect((await b.post(url, { expectedCalls: 9 }, { origin: "http://evil.example" }))[0]).toBe(403);
    }
    expect(slot.busy).toBe(false);
  });

  it("R474: gives what is written on the steps of the flow, how many are left, and the last job", async () => {
    const b = await setup({ explanations: { "openDays.next": NEXT }, steps: { "explain-1": ["usage"] } });
    const [first, second] = b.x.flowIds as [number, number];
    expect(await b.get(b.url)).toEqual([200, { explanations: [], steps: { total: 3, done: 0, skipped: 0 }, job: null }]);
    edit(b.x.repo.desk!, "src/calendar.ts");
    b.explainer.startAfter(RUN_ID);
    expect((await b.explanations(first)).job).toEqual({ status: "running", covers: true, failureCode: null });
    await b.done();
    const got = await b.explanations(first);
    expect([got.steps, got.job]).toEqual([{ total: 3, done: 2, skipped: 1 }, { status: "failed", covers: true, failureCode: "usage_limit" }]);
    expect(got.explanations.find((e) => e.nodeKey === b.x.keyOf("openDays.next"))).toEqual({
      nodeKey: b.x.keyOf("openDays.next"), how: NEXT.how, notes: [], missing: [],
      sources: [{ name: "skip", repoKey: "library", path: "src/skip.ts", line: 1, lineEnd: 3, text: "다음 여는 날을 찾는다." }],
    });
    expect((await b.explanations(second)).steps).toEqual({ total: 6, done: 5, skipped: 0 });
    expect(await b.get("/api/flows/999/explanations")).toEqual([404, { error: "flow_not_found" }]);
    expect(await b.get("/api/flows/x/explanations")).toEqual([404, { error: "flow_not_found" }]);
  });

  it("R474: a job on another flow does not cover this one", async () => {
    const b = await setup();
    const [first, second] = b.x.flowIds as [number, number];
    expect(await b.post(`/api/flows/${second}/explanations`, { expectedCalls: 1 })).toEqual([202, { runId: RUN_ID }]);
    expect([(await b.explanations(first)).job!.covers, (await b.explanations(second)).job!.covers]).toEqual([false, true]);
    await b.done();
    expect((await b.explanations(first)).steps).toEqual({ total: 3, done: 1, skipped: 0 }); // the step both have
  });

  it("R475, R476: the estimate says what a start would take, and a start that takes more is asked again", async () => {
    const b = await setup();
    const estimate = { steps: 3, calls: 1, durationMs: null, fromBatches: false, skipped: { file_changed: 0, commit_gone: 0, repo_missing: 0 }, model: "sonnet" };
    const [status, body] = await b.get(`${b.url}/estimate`);
    expect([status, body]).toEqual([200, { estimate, login: await new LoginReader({ env: t.env, claudeFallbacks: [] }).read() }]);
    expect(await b.get("/api/flows/999/explanations/estimate")).toEqual([404, { error: "flow_not_found" }]);

    for (const wrong of [undefined, {}, { expectedCalls: 0 }, { expectedCalls: 1.5 }, { expectedCalls: 1, model: "opus" }]) expect(await b.post(b.url, wrong)).toEqual([400, { error: "invalid_body" }]);
    expect(await b.post("/api/flows/999/explanations", { expectedCalls: 1 })).toEqual([404, { error: "flow_not_found" }]);
    expect(await b.post(b.url, { expectedCalls: 1 })).toEqual([202, { runId: RUN_ID }]);
    expect(await b.post(b.url, { expectedCalls: 1 })).toEqual([409, { error: "analysis_running", activeRunId: RUN_ID, activeKind: "explain" }]);
    await b.done();
    expect(await b.post(b.url, { expectedCalls: 1 })).toEqual([409, { error: "nothing_to_explain" }]);
    await slot.shutdown();
    expect(await b.post(b.url, { expectedCalls: 1 })).toEqual([503, { error: "server_stopping" }]);
    expect(await b.get(`${b.url}/estimate`)).toEqual([503, { error: "server_stopping" }]);
  });

  it("R476: more calls than the user was told of are not made", async () => {
    const b = await setup();
    b.x.db.exec(`UPDATE node_observations SET line_end = line_start + 400`); // each step is a call of its own
    expect(await b.post(b.url, { expectedCalls: 2 })).toMatchObject([409, { error: "confirmation_required", estimate: { steps: 3, calls: 3 } }]);
    expect([slot.busy, readFakeAnalyzerCalls(t)]).toEqual([false, []]);
  });

  it("R477: its own stop ends it, and the cancel of the analysis does not", async () => {
    const b = await setup({ steps: { "explain-0": ["hang"] } });
    expect(await b.post(b.cancelUrl)).toEqual([409, { error: "explain_not_running" }]);
    expect(await b.post(`/api/analyses/${NO_SUCH}/explanations/cancel`)).toEqual([404, { error: "analysis_not_found" }]);
    expect(await b.post("/api/analyses/x/explanations/cancel")).toEqual([400, { error: "invalid_id" }]);
    b.explainer.startAfter(RUN_ID);
    expect(await waitFor(() => readFakeAnalyzerCalls(t).length === 1, 15_000, 20)).toBe(true);
    expect(await b.post(`/api/analyses/${RUN_ID}/cancel`)).toEqual([409, { error: "analysis_not_running" }]);
    expect(slot.activeRun()?.kind).toBe("explain");
    expect(await b.post(b.cancelUrl)).toEqual([200, {}]);
    expect(slot.busy).toBe(false);
    expect((await b.explanations(b.x.flowIds[0]!)).job).toEqual({ status: "stopped", covers: true, failureCode: null });
  });

  it("R478: the code of a source can be read in the flows of its step, as the run read it, and in no other", async () => {
    const b = await setup({ explanations: { "openDays.next": NEXT } });
    const [first, second] = b.x.flowIds as [number, number];
    const code = (flowId: number, path = "src/skip.ts") => b.get(`/api/flows/${flowId}/code?repo=library&path=${path}&from=1&to=3`);
    expect(await code(first)).toEqual([404, { error: "file_not_in_flow" }]);
    b.explainer.startAfter(RUN_ID);
    await b.done();
    expect(await code(first)).toMatchObject([200, { path: "src/skip.ts", content: "analyzed" }]);
    expect(await code(second)).toEqual([404, { error: "file_not_in_flow" }]);
    expect(await code(first, "package.json")).toEqual([404, { error: "file_not_in_flow" }]);
    edit(b.x.repo.library!, "src/skip.ts");
    const files = (await b.get(`/api/flows/${first}/code-status`))[1].files as { path: string; state: string }[];
    expect(files.find((f) => f.path === "src/skip.ts")).toMatchObject({ state: "changed" });
  });

  it("R463, R486: the analysis tells how far its explanations are and how many texts were left out", async () => {
    const b = await setup({ explanations: { "openDays.next": NEXT }, explainDelayMs: 200 });
    const detail = async () => ((await b.get(`/api/analyses/${RUN_ID}`))[1] as AnalysisDetailResponse).analysis;
    expect([(await detail()).explain, (await detail()).warnings]).toEqual([null, []]);
    edit(b.x.repo.desk!, "src/calendar.ts");
    b.explainer.startAfter(RUN_ID);
    expect((await detail()).explain).toEqual({ status: "running", done: 0, total: 8, failureCode: null, failureDetail: null });
    await b.done();
    expect([(await detail()).explain, (await detail()).warnings]).toEqual([{ status: "done", done: 7, total: 7, failureCode: null, failureDetail: null }, ["코드와 맞지 않거나 너무 긴 설명 1개를 뺐습니다."]]);
    expect(b.x.db.prepare("SELECT warnings_json FROM analysis_runs").get()).toEqual({ warnings_json: "[]" });
    expect(b.logs.filter((l) => l.startsWith("api error"))).toEqual([]);
  });
});
