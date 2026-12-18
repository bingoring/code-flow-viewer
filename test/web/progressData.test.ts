// R185, R202: what the progress screen reads, with a fake reader (no network).
import { describe, it, expect } from "vitest";
import type { AnalysisRunDetail, FlowListItem } from "../../src/shared/api";
import type { JsonOutcome } from "../../src/web/api";
import { applyProgressRead, INITIAL_PROGRESS, readProgress, sessionOf, type FlowsLoad, type ProgressState } from "../../src/web/progress/data";
import { item, runDetail, session, SHOP, uuid } from "./sessionFixtures";

const RUN = uuid(7, "a0a0");
const TITLE = "주문 API에 쿠폰 할인 추가";

/** The screen once its run, its session and the status are read. */
function shown(r: AnalysisRunDetail, flows: FlowsLoad = { kind: "none" }): ProgressState {
  return { load: { kind: "ok", run: r, flows }, context: { workspace: SHOP, items: [item(1, [r], { title: TITLE })] }, status: { activeRun: null, judgeKey: 1 } };
}

const flow = (id: number, title: string, counted: number, confirmed: number): FlowListItem => ({
  id,
  runId: RUN,
  sessionId: uuid(1),
  title,
  sessionTaskIndex: null,
  status: "latest",
  stepCount: counted,
  confirmedSteps: confirmed,
  countedSteps: counted,
});

describe("R185, R202: reading the run", () => {
  type Answers = Record<string, JsonOutcome<unknown>>;
  const fake = (answers: Answers) => {
    const asked: string[] = [];
    const get = async <T,>(path: string): Promise<JsonOutcome<T>> => {
      asked.push(path);
      return (answers[path] ?? { kind: "error" }) as JsonOutcome<T>;
    };
    return { get, asked };
  };
  const ok = (value: unknown): JsonOutcome<unknown> => ({ kind: "ok", value });
  const failedRun = runDetail("failed", { failureCode: "usage_limit", stoppedPhase: "analyzing" });
  const context = (r: AnalysisRunDetail): Answers => ({
    "/api/workspaces": ok({ workspaces: [SHOP] }),
    "/api/workspaces/1/sessions": ok({ sessions: [session(1, { title: TITLE })], skippedFiles: 0 }),
    "/api/workspaces/1/analyses": ok({ analyses: [r] }),
    "/api/status": ok({ activeRun: null }),
  });

  it("R202: the run, then its workspace (name, sessions, analyses) and the status; the session is found by the run", async () => {
    const { get, asked } = fake({ [`/api/analyses/${RUN}`]: ok({ analysis: failedRun }), ...context(failedRun) });
    const read = await readProgress(get, RUN, { context: true });
    expect(asked[0]).toBe(`/api/analyses/${RUN}`);
    expect(asked.slice(1).sort()).toEqual(["/api/status", "/api/workspaces", "/api/workspaces/1/analyses", "/api/workspaces/1/sessions"]);
    expect(read.load).toEqual({ kind: "ok", run: failedRun, flows: { kind: "none" } });
    const state = applyProgressRead(INITIAL_PROGRESS, read);
    expect(sessionOf(state)?.title).toBe(TITLE);
    expect(state.context?.workspace.name).toBe("shop");
    expect(state.status).toEqual({ activeRun: null, judgeKey: 1 });
  });

  it("R202, R209: a completed run reads its flows too; an event reads the run alone", async () => {
    const done = runDetail("completed", { verified: true, flowCount: 1 });
    const flows = [flow(21, "흐름", 7, 6)];
    const { get, asked } = fake({ [`/api/analyses/${RUN}`]: ok({ analysis: done }), [`/api/analyses/${RUN}/flows`]: ok({ flows }) });
    const read = await readProgress(get, RUN, { context: false });
    expect(asked).toEqual([`/api/analyses/${RUN}`, `/api/analyses/${RUN}/flows`]);
    expect(read.load).toEqual({ kind: "ok", run: done, flows: { kind: "ok", flows } });
    expect(read.context).toBeUndefined();
    expect(read.activeRun).toBeUndefined();
  });

  it("R202, R176: 404 is a run not found, 401 a lost session, anything else a failure; nothing else is read then", async () => {
    for (const [answer, kind] of [[{ kind: "not_found" }, "not_found"], [{ kind: "no_session" }, "no_session"], [{ kind: "error" }, "failed"]] as const) {
      const { get, asked } = fake({ [`/api/analyses/${RUN}`]: answer, ...context(failedRun) });
      expect((await readProgress(get, RUN, { context: true })).load).toEqual({ kind });
      expect(asked).toEqual([`/api/analyses/${RUN}`]);
    }
  });

  it("R202: the workspace failing leaves the run without its session; the flows failing leave the run with that said", async () => {
    const { get } = fake({ [`/api/analyses/${RUN}`]: ok({ analysis: failedRun }), ...context(failedRun), "/api/workspaces/1/sessions": { kind: "error" } });
    const read = await readProgress(get, RUN, { context: true });
    expect(read.context).toBeUndefined();
    expect(sessionOf(applyProgressRead(INITIAL_PROGRESS, read))).toBeNull();
    const done = runDetail("completed", { verified: true, flowCount: 1 });
    const noFlows = fake({ [`/api/analyses/${RUN}`]: ok({ analysis: done }) });
    expect((await readProgress(noFlows.get, RUN, { context: false })).load).toEqual({ kind: "ok", run: done, flows: { kind: "failed" } });
  });

  it("R185: a read that fails keeps what is shown; flows that fail keep those shown; a run gone or a lost session replaces it", () => {
    const done = runDetail("completed", { verified: true, flowCount: 1 });
    const before = shown(done, { kind: "ok", flows: [flow(21, "흐름", 7, 6)] });
    expect(applyProgressRead(before, { load: { kind: "failed" }, context: undefined, activeRun: undefined })).toEqual(before);
    expect(applyProgressRead(before, { load: { kind: "ok", run: done, flows: { kind: "failed" } }, context: undefined, activeRun: undefined }).load).toEqual(before.load);
    expect(applyProgressRead(before, { load: { kind: "not_found" }, context: undefined, activeRun: undefined }).load).toEqual({ kind: "not_found" });
    expect(applyProgressRead(before, { load: { kind: "no_session" }, context: undefined, activeRun: undefined }).load).toEqual({ kind: "no_session" });
    // A first read that fails is the failure.
    expect(applyProgressRead(INITIAL_PROGRESS, { load: { kind: "failed" }, context: undefined, activeRun: undefined }).load).toEqual({ kind: "failed" });
  });

  it("R196: every status read judges an open start confirm again; one that failed changes nothing", () => {
    const before = shown(failedRun);
    const activeRun = { runId: uuid(8, "a0a0"), workspaceId: 1, sessionId: uuid(2) };
    expect(applyProgressRead(before, { load: before.load as never, context: undefined, activeRun }).status).toEqual({ activeRun, judgeKey: 2 });
    expect(applyProgressRead(before, { load: before.load as never, context: undefined, activeRun: undefined }).status).toEqual(before.status);
  });
});
