import { describe, it, expect, afterAll, beforeAll } from "vitest";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { sessionsReadyLines, startSessionsDemo, type SessionsDemo } from "../../scripts/demo/sessions";
import type { FakeAnalyzerCall } from "../helpers/fakeClaude";
import { scratch } from "../helpers/scratch";
import { screenHeadersOf } from "../helpers/appSession";
import type {
  AnalysisEstimateResponse,
  AnalysisListResponse,
  AnalysisRunSummary,
  FlowListResponse,
  ResumePreviewResponse,
  SessionListResponse,
  StatusResponse,
  WorkspaceListResponse,
} from "../../src/shared/api";

// `pnpm demo sessions` (2-6): every state the session list, the progress screen and the settings can show, for the
// browser checks. A scene that loses one would let such a check pass on a screen that never drew it.

describe("demo sessions", () => {
  let scene: SessionsDemo | null = null;
  let stopped = false;
  // Long enough to stay running through these tests; the demo itself uses a few minutes.
  beforeAll(async () => void (scene = await startSessionsDemo({ runningMs: 120_000 })));
  afterAll(async () => {
    if (!stopped) await scene?.stop();
  });
  const demo = (): SessionsDemo => scene!;

  const workspaceOf = async (sessionId: string) => {
    for (const w of (await demo().get<WorkspaceListResponse>("/api/workspaces")).workspaces) {
      const { sessions } = await demo().get<SessionListResponse>(`/api/workspaces/${w.id}/sessions`);
      const session = sessions.find((s) => s.id === sessionId);
      if (session) return { workspace: w, session };
    }
    throw new Error(`no workspace lists session ${sessionId}`);
  };
  /** The session's runs, newest first. */
  const runsOf = async (sessionId: string): Promise<AnalysisRunSummary[]> => {
    const { workspace } = await workspaceOf(sessionId);
    const { analyses } = await demo().get<AnalysisListResponse>(`/api/workspaces/${workspace.id}/analyses`);
    return analyses.filter((a) => a.sessionId === sessionId).sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt));
  };
  const stateOf = (r: AnalysisRunSummary) => ({ status: r.status, failureCode: r.failureCode, verified: r.verified, flowCount: r.flowCount });

  it("R186, R190: two workspaces with roots of their own, and sessions of several days in both, one of them taken up again days after its start", async () => {
    const { workspaces } = await demo().get<WorkspaceListResponse>("/api/workspaces");
    expect(workspaces.map((w) => w.name).sort()).toEqual(["notes-app", "shop"]);
    const [a, b] = workspaces.map((w) => w.root);
    expect(a!.startsWith(`${b}/`) || b!.startsWith(`${a}/`) || a === b).toBe(false);
    const days = new Set<string>();
    let later = 0;
    for (const w of workspaces) {
      const { sessions } = await demo().get<SessionListResponse>(`/api/workspaces/${w.id}/sessions`);
      expect(sessions.length).toBeGreaterThanOrEqual(3);
      for (const s of sessions) {
        days.add(s.endedAt!.slice(0, 10));
        if (s.startedAt!.slice(0, 10) !== s.endedAt!.slice(0, 10)) later++;
      }
    }
    expect(days.size).toBeGreaterThanOrEqual(3);
    expect(later).toBe(1);
  });

  it("R192, R204, R205: a run in every state, each on a session of its own", async () => {
    const { sessions } = demo();
    expect(new Set(Object.values(sessions)).size).toBe(Object.keys(sessions).length);
    const latest = async (id: string) => stateOf((await runsOf(id))[0]!);
    expect(await latest(sessions.failed)).toEqual({ status: "failed", failureCode: "auth_failed", verified: false, flowCount: 0 });
    expect(await latest(sessions.stopped)).toEqual({ status: "failed", failureCode: "usage_limit", verified: false, flowCount: 0 });
    expect(await latest(sessions.cancelled)).toEqual({ status: "cancelled", failureCode: "cancelled", verified: false, flowCount: 0 });
    expect(await latest(sessions.unverified)).toEqual({ status: "completed", failureCode: null, verified: false, flowCount: 0 });
    expect(await latest(sessions.noFlows)).toEqual({ status: "completed", failureCode: null, verified: true, flowCount: 0 });
    expect(await latest(sessions.flows)).toMatchObject({ status: "completed", verified: true });
    expect((await latest(sessions.flows)).flowCount).toBeGreaterThan(0);
    expect(await runsOf(sessions.notAnalyzed)).toEqual([]);
    expect(await runsOf(sessions.readProblem)).toEqual([]);
  });

  it("2-10 R307, R308: the stopped run can be resumed: one call left, and a file of its flow changed since", async () => {
    const [run] = await runsOf(demo().sessions.stopped);
    expect(run!.resume).toEqual({ doneCalls: 3, remainingCalls: 1 });
    const { resume, login } = await demo().get<ResumePreviewResponse>(`/api/analyses/${run!.id}/resume`);
    expect(resume).toMatchObject({ doneCalls: 3, remainingCalls: 1, newActivities: 0, changedFiles: [{ path: "src/orders/service.ts", state: "changed" }] });
    expect(login).toEqual({ state: "signed_in", subscription: true, plan: "max" });
    for (const other of ["failed", "cancelled", "flows", "running"] as const) expect((await runsOf(demo().sessions[other])).map((r) => r.resume)).not.toContainEqual(expect.anything());
  });

  it("R192, R194, R227: the running run is the server's active run, slowed in its batch call, and its session keeps the flows of the run before", async () => {
    const [running, before] = await runsOf(demo().sessions.running);
    expect(running).toMatchObject({ status: "analyzing", completedCalls: 1, totalCalls: 2 });
    expect(stateOf(before!)).toEqual({ status: "completed", failureCode: null, verified: true, flowCount: 1 });
    const { activeRun } = await demo().get<StatusResponse>("/api/status");
    expect(activeRun).toEqual({ runId: running!.id, workspaceId: running!.workspaceId, sessionId: demo().sessions.running, kind: "analysis" });
  });

  it("R192, R197: the session with flows was analyzed twice, so the flow of the first run is superseded", async () => {
    const { workspace } = await workspaceOf(demo().sessions.flows);
    const { flows } = await demo().get<FlowListResponse>(`/api/workspaces/${workspace.id}/sessions/${demo().sessions.flows}/flows`);
    expect(flows.map((f) => f.status).sort()).toEqual(["latest", "superseded"]);
    expect((await runsOf(demo().sessions.flows)).map(stateOf)).toEqual([
      { status: "completed", failureCode: null, verified: true, flowCount: 1 },
      { status: "completed", failureCode: null, verified: true, flowCount: 1 },
    ]);
  });

  it("R188, R191: one session has records the reader could not read, and one session file cannot be read at all", async () => {
    const { workspace, session } = await workspaceOf(demo().sessions.readProblem);
    expect(session.unknownRecords).toBeGreaterThan(0);
    expect(session.badLines).toBeGreaterThan(0);
    expect(session.cliVersions).toContain("2.4.0");
    const { skippedFiles } = await demo().get<SessionListResponse>(`/api/workspaces/${workspace.id}/sessions`);
    expect(skippedFiles).toBe(1);
  });

  it("R197: the session not analyzed yet calls the model more often than the confirm threshold", async () => {
    const { workspace } = await workspaceOf(demo().sessions.notAnalyzed);
    const { estimate } = await demo().get<AnalysisEstimateResponse>(`/api/workspaces/${workspace.id}/sessions/${demo().sessions.notAnalyzed}/estimate`);
    expect(estimate.requiresConfirmation).toBe(true);
  });

  it("R171, R174: the open address signs a browser in and leads to the session list", async () => {
    const url = new URL(await demo().openUrl());
    expect(url.hash).toBe("#/");
    const opened = await fetch(url, { redirect: "manual" });
    expect(await screenHeadersOf(opened)).toEqual({ cookie: expect.stringMatching(/^cfv_session=/), "x-cfv-page": expect.stringMatching(/^[A-Za-z0-9_-]{43}$/) });
  });

  it("R171: stop ends the running analysis's model call and leaves no server and no folder", async () => {
    const { home } = demo();
    expect(existsSync(home)).toBe(true);
    // The call the running run waits in: the last batch call to start, which has not ended.
    const calls = readFileSync(join(home, ".fake-claude-calls.jsonl"), "utf8").split("\n").filter((l) => l !== "").map((l) => JSON.parse(l) as FakeAnalyzerCall);
    const batch = calls.filter((c) => c.event === "start" && c.key.startsWith("batch-")).at(-1)!;
    expect(calls.some((c) => c.event === "end" && c.pid === batch.pid)).toBe(false);
    expect(alive(batch.pid)).toBe(true);
    stopped = true;
    await demo().stop();
    await expect.poll(() => alive(batch.pid)).toBe(false);
    await expect.poll(() => process.getActiveResourcesInfo().filter((r) => r === "TCPServerWrap")).toEqual([]);
    expect(existsSync(home)).toBe(false);
  });
});

/** Whether a process of this id is there (signal 0 only checks). */
function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ESRCH") return false;
    throw err;
  }
}

describe("demo sessions: the start and the terminal", () => {
  it("R171: a start aborted before it is ready fails and leaves no folder", async () => {
    // Temporary homes are made in the temp folder; here in one of this test's own, so that no other test's counts.
    const s = scratch();
    const before = process.env.TMPDIR;
    try {
      const parent = s.realDir("cfv-demo-abort-");
      process.env.TMPDIR = parent;
      await expect(startSessionsDemo({ signal: AbortSignal.abort() })).rejects.toThrow();
      expect(readdirSync(parent)).toEqual([]);
    } finally {
      if (before === undefined) delete process.env.TMPDIR;
      else process.env.TMPDIR = before;
      s.cleanup();
    }
  });

  it("R99, R171: the ready text says what the scene holds and that a start waits for the running analysis", () => {
    expect(sessionsReadyLines({ workspaceCount: 2, sessionCount: 8, runningMs: 240_000 })).toEqual([
      "작업 폴더 2개, 세션 8개와 읽지 못하는 세션 파일 1개. 진행 중인 분석은 약 4분 뒤에 끝납니다.",
      "분석은 한 번에 하나만 합니다. 시작 확인을 보려면 먼저 진행 중인 분석을 진행 화면에서 취소하세요.",
    ]);
  });
});
