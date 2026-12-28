import { describe, it, expect, afterEach } from "vitest";
import { join } from "node:path";
import { scratch } from "../../helpers/scratch";
import { openDatabase, migrate } from "../../../src/server/store/db";
import { insertWorkspace } from "../../../src/server/store/workspaceStore";
import {
  insertAnalysisRun,
  updateAnalysisPhase,
  updateAnalysisProgress,
  setAnalysisPgids,
  completeAnalysisRun,
  failAnalysisRun,
  cancelAnalysisRun,
  getAnalysisRun,
  loadRunCopies,
  listAnalysisRuns,
  listAnalysisRunSummaries,
  listUnfinishedRuns,
  markUnfinishedRunsRestarted,
} from "../../../src/server/store/analysisStore";
import { workspaceCounts } from "../../../src/server/store/workspaceStore";
import { toSummary } from "../../../src/server/http/analysisRoutes";
import type { CodeState, SessionRead } from "../../../src/shared/api";

const s = scratch();
afterEach(() => s.cleanup());

function setup() {
  const db = s.db(openDatabase(join(s.dir("cfv-an-"), "cfv.db")));
  migrate(db);
  const workspaceId = insertWorkspace(db, { root: "/w", name: "w", registeredAt: "2026-12-10T00:00:00Z" });
  return { db, workspaceId };
}
const base = (workspaceId: number, id: string, startedAt: string) => ({
  id,
  workspaceId,
  sessionId: "11111111-1111-4111-8111-111111111111",
  sessionFile: "/h/.claude/projects/p/s.jsonl",
  analyzerVersion: "1",
  model: null,
  batchSize: 20,
  concurrency: 2,
  startedAt,
});
const codeState: CodeState = { basis: "session_copy", repos: [], missingEditFiles: [], skippedEditFiles: [] };

describe("analysisStore", () => {
  it("R136: loadRunCopies gives the workspace and the repos of the code state without parsing the session snapshot", () => {
    const { db, workspaceId } = setup();
    insertAnalysisRun(db, base(workspaceId, "a", "2026-12-10T00:00:01Z"));
    expect(loadRunCopies(db, "a")).toEqual({ workspaceId, repos: [] });
    const repo = { repoKey: "shop", displayName: "shop", copyPath: "/w/shop", baseCopyPath: "/w/shop", usedTempWorktree: false, commit: "c", branch: "main", targetBranch: null, dirty: false };
    updateAnalysisPhase(db, "a", "verifying", { codeState: { ...codeState, repos: [repo] } });
    db.exec("UPDATE analysis_runs SET session_snapshot_json = 'not json'");
    expect(loadRunCopies(db, "a")).toEqual({ workspaceId, repos: [repo] });
    expect(loadRunCopies(db, "zzz")).toBeNull();
  });

  it("R101: creates, updates progress/pgids, completes with snapshot, integer durationMs, and output, lists in descending started_at order", () => {
    const { db, workspaceId } = setup();
    insertAnalysisRun(db, base(workspaceId, "a", "2026-12-10T00:00:01Z"));
    insertAnalysisRun(db, base(workspaceId, "b", "2026-12-10T00:00:05Z"));
    expect(getAnalysisRun(db, "a")).toMatchObject({ status: "queued", warnings: [], totalCalls: 0, completedCalls: 0, toolCalls: 0, pgids: [], output: null, sessionSnapshot: null, codeState: null, finishedAt: null, durationMs: null });
    expect(getAnalysisRun(db, "zzz")).toBeNull();

    updateAnalysisPhase(db, "a", "preparing_code");
    updateAnalysisPhase(db, "a", "analyzing", { codeState, warnings: ["w1"], totalCalls: 3, claudePath: "/bin/claude", claudeVersion: "2.0.0" });
    updateAnalysisProgress(db, "a", { completedCalls: 2, toolCalls: 7 });
    setAnalysisPgids(db, "a", [{ pid: 101, at: 1 }, { pid: 102, at: 2 }]);
    expect(getAnalysisRun(db, "a")).toMatchObject({ status: "analyzing", codeBasis: "session_copy", codeState, warnings: ["w1"], totalCalls: 3, completedCalls: 2, toolCalls: 7, pgids: [{ pid: 101, at: 1 }, { pid: 102, at: 2 }], claudePath: "/bin/claude", claudeVersion: "2.0.0" });

    const snapshot = { summary: { sessionId: "x" }, instructions: [], activities: [], fileEdits: [], info: {} } as unknown as SessionRead;
    const output = { flows: [], activities: [], truncatedFields: [] };
    completeAnalysisRun(db, "a", { sessionSnapshot: snapshot, output, finishedAt: "2026-12-10T00:00:09Z", durationMs: 8123.9 });
    const done = getAnalysisRun(db, "a")!;
    expect(done).toMatchObject({ status: "completed", sessionSnapshot: snapshot, output, finishedAt: "2026-12-10T00:00:09Z", durationMs: 8123, pgids: [], failureCode: null });
    expect(db.prepare("SELECT typeof(duration_ms) AS t FROM analysis_runs WHERE id = 'a'").get()).toEqual({ t: "integer" });

    expect(listAnalysisRuns(db, workspaceId).map((r) => r.id)).toEqual(["b", "a"]);
    expect(listAnalysisRuns(db, workspaceId + 1)).toEqual([]);
  });

  it("R104: the list summaries equal the full rows' summaries without reading the snapshot or output columns", () => {
    const { db, workspaceId } = setup();
    insertAnalysisRun(db, base(workspaceId, "a", "2026-12-10T00:00:01Z"));
    insertAnalysisRun(db, base(workspaceId, "b", "2026-12-10T00:00:05Z"));
    insertAnalysisRun(db, { ...base(workspaceId, "c", "2026-12-10T00:00:03Z"), model: "sonnet" });
    updateAnalysisPhase(db, "a", "analyzing", { codeState, warnings: ["w1"], totalCalls: 3 });
    updateAnalysisProgress(db, "a", { completedCalls: 2, toolCalls: 7 });
    const snapshot = { summary: {}, instructions: [], activities: [], fileEdits: [], info: {} } as unknown as SessionRead;
    completeAnalysisRun(db, "a", { sessionSnapshot: snapshot, output: { flows: [] }, finishedAt: "2026-12-10T00:00:09Z", durationMs: 8000 });
    failAnalysisRun(db, "b", { failureCode: "timeout", failureDetail: "d", finishedAt: "2026-12-10T00:00:06Z", durationMs: 1000 });
    expect(listAnalysisRunSummaries(db, workspaceId)).toEqual(listAnalysisRuns(db, workspaceId).map(toSummary));
    expect(listAnalysisRunSummaries(db, workspaceId).map((r) => r.id)).toEqual(["b", "c", "a"]);
    expect(listAnalysisRunSummaries(db, workspaceId + 1)).toEqual([]);
    // Unreadable large columns do not matter to the list.
    db.prepare("UPDATE analysis_runs SET session_snapshot_json = 'x', output_json = 'x' WHERE id = 'a'").run();
    expect(listAnalysisRunSummaries(db, workspaceId).find((r) => r.id === "a")).toMatchObject({ status: "completed", warnings: ["w1"], completedCalls: 2 });
  });

  it("R100: failAnalysisRun keeps output_json null", () => {
    const { db, workspaceId } = setup();
    insertAnalysisRun(db, base(workspaceId, "f", "2026-12-10T00:00:01Z"));
    insertAnalysisRun(db, base(workspaceId, "c", "2026-12-10T00:00:02Z"));
    setAnalysisPgids(db, "f", [{ pid: 5, at: 1 }]);
    failAnalysisRun(db, "f", { failureCode: "timeout", failureDetail: "too slow", finishedAt: "2026-12-10T00:01:00Z", durationMs: 59000.5 });
    cancelAnalysisRun(db, "c", { finishedAt: "2026-12-10T00:01:00Z", durationMs: 10 });
    expect(getAnalysisRun(db, "f")).toMatchObject({ status: "failed", failureCode: "timeout", failureDetail: "too slow", output: null, pgids: [], durationMs: 59000 });
    expect(getAnalysisRun(db, "c")).toMatchObject({ status: "cancelled", failureCode: "cancelled", output: null });
    expect(db.prepare("SELECT output_json FROM analysis_runs WHERE id IN ('f','c')").all()).toEqual([{ output_json: null }, { output_json: null }]);
  });

  it("R102: markUnfinishedRunsRestarted marks queued/reading_session/preparing_code/analyzing rows as server_restart with pgids_json='[]' and returns their old pgids", () => {
    const { db, workspaceId } = setup();
    const statuses = ["queued", "reading_session", "preparing_code", "analyzing"] as const;
    statuses.forEach((st, i) => {
      insertAnalysisRun(db, base(workspaceId, st, `2026-12-10T00:00:0${i}Z`));
      if (st !== "queued") updateAnalysisPhase(db, st, st);
      setAnalysisPgids(db, st, [{ pid: 100 + i, at: i }]);
    });
    insertAnalysisRun(db, base(workspaceId, "done", "2026-12-10T00:00:09Z"));
    completeAnalysisRun(db, "done", { sessionSnapshot: {} as SessionRead, output: {}, finishedAt: "2026-12-10T00:00:10Z", durationMs: 1 });

    expect(listUnfinishedRuns(db).map((r) => r.id).sort()).toEqual([...statuses].sort());
    const old = markUnfinishedRunsRestarted(db, "2026-12-11T00:00:00Z");
    expect(old.flatMap((r) => r.pgids.map((g) => g.pid)).sort()).toEqual([100, 101, 102, 103]);
    expect(old.map((r) => r.id).sort()).toEqual([...statuses].sort());
    for (const st of statuses) {
      expect(getAnalysisRun(db, st)).toMatchObject({ status: "failed", failureCode: "server_restart", failureDetail: "서버가 다시 시작되어 분석이 중단되었습니다.", pgids: [], finishedAt: "2026-12-11T00:00:00Z", durationMs: null });
    }
    expect(db.prepare("SELECT pgids_json FROM analysis_runs WHERE id = 'queued'").get()).toEqual({ pgids_json: "[]" });
    expect(getAnalysisRun(db, "done")!.status).toBe("completed");
    expect(listUnfinishedRuns(db)).toEqual([]);
    expect(markUnfinishedRunsRestarted(db, "2026-12-11T00:00:01Z")).toEqual([]);
  });
  it("R222: a failed, cancelled or restarted run keeps the status it had before in stoppedPhase", () => {
    const { db, workspaceId } = setup();
    for (const id of ["f", "c", "r", "ok"]) insertAnalysisRun(db, base(workspaceId, id, "2026-12-10T00:00:01Z"));
    updateAnalysisPhase(db, "f", "analyzing");
    updateAnalysisPhase(db, "c", "preparing_code");
    updateAnalysisPhase(db, "r", "reading_session");
    failAnalysisRun(db, "f", { failureCode: "timeout", failureDetail: null, finishedAt: "t", durationMs: 1 });
    cancelAnalysisRun(db, "c", { finishedAt: "t", durationMs: 1 });
    completeAnalysisRun(db, "ok", { sessionSnapshot: {} as SessionRead, output: {}, finishedAt: "t", durationMs: 1 });
    expect(markUnfinishedRunsRestarted(db, "t").map((r) => r.id)).toEqual(["r"]);
    expect(getAnalysisRun(db, "f")).toMatchObject({ status: "failed", stoppedPhase: "analyzing" });
    expect(getAnalysisRun(db, "c")).toMatchObject({ status: "cancelled", stoppedPhase: "preparing_code" });
    expect(getAnalysisRun(db, "r")).toMatchObject({ status: "failed", stoppedPhase: "reading_session" });
    expect(getAnalysisRun(db, "ok")!.stoppedPhase).toBeNull();
    expect(listAnalysisRuns(db, workspaceId).find((r) => r.id === "f")!.stoppedPhase).toBe("analyzing");
  });

  it("R227: flowCount counts the flows of a run (0 while running) and workspaceCounts counts per workspace", () => {
    const { db, workspaceId } = setup();
    const other = insertWorkspace(db, { root: "/w2", name: "w2", registeredAt: "2026-12-10T00:00:00Z" });
    insertAnalysisRun(db, base(workspaceId, "done", "2026-12-10T00:00:01Z"));
    insertAnalysisRun(db, base(workspaceId, "live", "2026-12-10T00:00:02Z"));
    insertAnalysisRun(db, base(other, "o1", "2026-12-10T00:00:03Z"));
    const ins = db.prepare("INSERT INTO flows (workspace_id, run_id, session_id, flow_index, title, status) VALUES (?, ?, 's', ?, 't', 'latest')");
    for (const i of [0, 1, 2]) ins.run(workspaceId, "done", i);
    ins.run(other, "o1", 0);
    expect(getAnalysisRun(db, "done")!.flowCount).toBe(3);
    expect(getAnalysisRun(db, "live")!.flowCount).toBe(0);
    expect(listAnalysisRunSummaries(db, workspaceId).map((r) => [r.id, r.flowCount])).toEqual([["live", 0], ["done", 3]]);
    expect(listAnalysisRuns(db, workspaceId).map((r) => [r.id, r.flowCount])).toEqual([["live", 0], ["done", 3]]);
    expect(toSummary(getAnalysisRun(db, "done")!).flowCount).toBe(3);
    expect(workspaceCounts(db)).toEqual(new Map([[workspaceId, { analyses: 2, flows: 3 }], [other, { analyses: 1, flows: 1 }]]));
  });
});
