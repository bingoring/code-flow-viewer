// R185, R202: what the progress screen reads, with a fake reader (no network).
import { describe, it, expect } from "vitest";
import type { AnalysisRunDetail, FlowListItem } from "../../src/shared/api";
import type { JsonOutcome } from "../../src/web/api";
import { applyProgressRead, INITIAL_PROGRESS, readProgress, runsOf, sessionOf, type ProgressRead, type ProgressState } from "../../src/web/progress/data";
import { item, runDetail, session, SHOP, uuid } from "./sessionFixtures";
import { FAILED_AT } from "./readFailure";

const RUN = uuid(7, "a0a0");
const TITLE = "주문 API에 쿠폰 할인 추가";

type Answers = Record<string, JsonOutcome<unknown>>;
const fake = (answers: Answers) => {
  const asked: string[] = [];
  const get = async <T>(path: string): Promise<JsonOutcome<T>> => {
    asked.push(path);
    return (answers[path] ?? { kind: "error", at: FAILED_AT }) as JsonOutcome<T>;
  };
  return { get, asked };
};
const ok = (value: unknown): JsonOutcome<unknown> => ({ kind: "ok", value });
const failedRun = runDetail("failed", { failureCode: "usage_limit", stoppedPhase: "analyzing" });
const theSession = session(1, { title: TITLE });
const context = (r: AnalysisRunDetail): Answers => ({
  "/api/workspaces": ok({ workspaces: [SHOP] }),
  "/api/workspaces/1/sessions": ok({ sessions: [theSession, session(2)], skippedFiles: 0 }),
  "/api/workspaces/1/analyses": ok({ analyses: [r] }),
  "/api/status": ok({ activeRun: null }),
});
const flow = (id: number): FlowListItem => ({
  id,
  runId: RUN,
  sessionId: uuid(1),
  title: "흐름",
  sessionTaskIndex: null,
  status: "latest",
  stepCount: 7,
  confirmedSteps: 6,
  countedSteps: 7,
});
/** A read that brought the run alone (its own event). */
const runOnly = (load: ProgressRead["load"]): ProgressRead => ({ load, head: undefined, items: undefined, contextFailedAt: undefined, activeRun: undefined });
/** The screen once its run, its session and the status are read. */
const known = (r: AnalysisRunDetail): ProgressState => ({
  load: { kind: "ok", run: r, flows: { kind: "none" } },
  head: { workspace: SHOP, session: theSession },
  items: [item(1, [r], { title: TITLE })],
  contextFailedAt: null,
  status: { activeRun: null, judgeKey: 1 },
});

describe("R185, R202: reading the run", () => {
  it("R202: the run, then its workspace (name, sessions, analyses) and the status; the session is found by the run", async () => {
    const { get, asked } = fake({ [`/api/analyses/${RUN}`]: ok({ analysis: failedRun }), ...context(failedRun) });
    const read = await readProgress(get, RUN, { context: true });
    expect(asked[0]).toBe(`/api/analyses/${RUN}`);
    expect(asked.slice(1).sort()).toEqual(["/api/status", "/api/workspaces", "/api/workspaces/1/analyses", "/api/workspaces/1/sessions"]);
    expect(read.load).toEqual({ kind: "ok", run: failedRun, flows: { kind: "none" } });
    expect(read.contextFailedAt).toBeNull();
    const state = applyProgressRead(INITIAL_PROGRESS, read);
    expect(sessionOf(state)?.title).toBe(TITLE);
    expect(state.head?.workspace.name).toBe("shop");
    expect(runsOf(state)?.runs).toEqual([failedRun]);
    expect(state.status).toEqual({ activeRun: null, judgeKey: 1 });
  });

  it("R202, R209: a completed run reads its flows too; an event reads the run alone", async () => {
    const done = runDetail("completed", { verified: true, flowCount: 1 });
    const flows = [flow(21)];
    const { get, asked } = fake({ [`/api/analyses/${RUN}`]: ok({ analysis: done }), [`/api/analyses/${RUN}/flows`]: ok({ flows }) });
    const read = await readProgress(get, RUN, { context: false });
    expect(asked).toEqual([`/api/analyses/${RUN}`, `/api/analyses/${RUN}/flows`]);
    expect(read).toEqual(runOnly({ kind: "ok", run: done, flows: { kind: "ok", flows } }));
  });

  it("R202, R176: 404 is a run not found, 401 a lost session, anything else a failure; nothing else is read then", async () => {
    for (const [answer, load] of [[{ kind: "not_found" }, { kind: "not_found" }], [{ kind: "no_session" }, { kind: "no_session" }], [{ kind: "error", at: FAILED_AT }, { kind: "failed", at: FAILED_AT }]] as const) {
      const { get, asked } = fake({ [`/api/analyses/${RUN}`]: answer, ...context(failedRun) });
      expect((await readProgress(get, RUN, { context: true })).load).toEqual(load);
      expect(asked).toEqual([`/api/analyses/${RUN}`]);
    }
  });

  it("R202: the analyses failing leave the title and the lead (they come from the list and the sessions), the runs unknown and the failure said", async () => {
    const { get } = fake({ [`/api/analyses/${RUN}`]: ok({ analysis: failedRun }), ...context(failedRun), "/api/workspaces/1/analyses": { kind: "error", at: FAILED_AT } });
    const read = await readProgress(get, RUN, { context: true });
    expect(read.head).toEqual({ workspace: SHOP, session: theSession });
    expect(read.items).toBeUndefined();
    expect(read.contextFailedAt).toBe(FAILED_AT);
    const state = applyProgressRead(INITIAL_PROGRESS, read);
    expect(sessionOf(state)?.title).toBe(TITLE);
    expect(runsOf(state)).toBeNull();
    expect(state.contextFailedAt).toBe(FAILED_AT);
  });

  it("R202: the list or the sessions failing leave the session unknown, and the failure said", async () => {
    for (const broken of ["/api/workspaces", "/api/workspaces/1/sessions"]) {
      const { get } = fake({ [`/api/analyses/${RUN}`]: ok({ analysis: failedRun }), ...context(failedRun), [broken]: { kind: "error", at: FAILED_AT } });
      const read = await readProgress(get, RUN, { context: true });
      expect([broken, read.head, read.items, read.contextFailedAt]).toEqual([broken, undefined, undefined, FAILED_AT]);
      expect(sessionOf(applyProgressRead(INITIAL_PROGRESS, read))).toBeNull();
    }
  });

  it("R202: a workspace no longer registered, or a session gone from it, is known to be gone, not a failure", async () => {
    const noWs = fake({ [`/api/analyses/${RUN}`]: ok({ analysis: failedRun }), ...context(failedRun), "/api/workspaces": ok({ workspaces: [] }) });
    const read = await readProgress(noWs.get, RUN, { context: true });
    expect([read.head, read.contextFailedAt]).toEqual([null, null]);
    const noSession = fake({ [`/api/analyses/${RUN}`]: ok({ analysis: failedRun }), ...context(failedRun), "/api/workspaces/1/sessions": ok({ sessions: [session(2)], skippedFiles: 0 }) });
    const gone = await readProgress(noSession.get, RUN, { context: true });
    expect([gone.head, gone.contextFailedAt]).toEqual([{ workspace: SHOP, session: null }, null]);
  });

  it("R202: a session without a start time still names the run (the list leaves it out, the head does not)", async () => {
    const untimed = session(1, { title: TITLE, startedAt: null });
    const { get } = fake({ [`/api/analyses/${RUN}`]: ok({ analysis: failedRun }), ...context(failedRun), "/api/workspaces/1/sessions": ok({ sessions: [untimed], skippedFiles: 0 }) });
    expect(sessionOf(applyProgressRead(INITIAL_PROGRESS, await readProgress(get, RUN, { context: true })))?.title).toBe(TITLE);
  });

  it("R202: the flows failing leave the run with that said", async () => {
    const done = runDetail("completed", { verified: true, flowCount: 1 });
    const noFlows = fake({ [`/api/analyses/${RUN}`]: ok({ analysis: done }) });
    expect((await readProgress(noFlows.get, RUN, { context: false })).load).toEqual({ kind: "ok", run: done, flows: { kind: "failed", at: FAILED_AT } });
  });
});

describe("R185: the screen after a read", () => {
  it("R185: a read that fails keeps what is shown; flows that fail keep those shown; a run gone or a lost session replaces it", () => {
    const done = runDetail("completed", { verified: true, flowCount: 1 });
    const before: ProgressState = { ...known(done), load: { kind: "ok", run: done, flows: { kind: "ok", flows: [flow(21)] } } };
    expect(applyProgressRead(before, runOnly({ kind: "failed", at: FAILED_AT }))).toEqual(before);
    expect(applyProgressRead(before, runOnly({ kind: "ok", run: done, flows: { kind: "failed", at: FAILED_AT } })).load).toEqual(before.load);
    expect(applyProgressRead(before, runOnly({ kind: "not_found" })).load).toEqual({ kind: "not_found" });
    expect(applyProgressRead(before, runOnly({ kind: "no_session" })).load).toEqual({ kind: "no_session" });
    // A first read that fails is the failure.
    expect(applyProgressRead(INITIAL_PROGRESS, runOnly({ kind: "failed", at: FAILED_AT })).load).toEqual({ kind: "failed", at: FAILED_AT });
  });

  it("R202: a workspace read that fails keeps the session and the runs known, and says it failed; the next one that works clears it", () => {
    const before = known(failedRun);
    const failed = applyProgressRead(before, { ...runOnly(before.load as ProgressRead["load"]), contextFailedAt: FAILED_AT });
    expect([failed.head, failed.items, failed.contextFailedAt]).toEqual([before.head, before.items, FAILED_AT]);
    const again = applyProgressRead(failed, { ...runOnly(before.load as ProgressRead["load"]), head: before.head, items: before.items!, contextFailedAt: null });
    expect(again.contextFailedAt).toBeNull();
    // A read of the run alone (its own event) leaves the failure said.
    expect(applyProgressRead(failed, runOnly(before.load as ProgressRead["load"])).contextFailedAt).toBe(FAILED_AT);
  });

  it("R196: every status read judges an open start confirm again; one that failed changes nothing", () => {
    const before = known(failedRun);
    const activeRun = { runId: uuid(8, "a0a0"), workspaceId: 1, sessionId: uuid(2), kind: "analysis" as const };
    expect(applyProgressRead(before, { ...runOnly(before.load as ProgressRead["load"]), activeRun }).status).toEqual({ activeRun, judgeKey: 2 });
    expect(applyProgressRead(before, runOnly(before.load as ProgressRead["load"])).status).toEqual(before.status);
  });
});
