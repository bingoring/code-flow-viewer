import { describe, it, expect, afterEach } from "vitest";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { scratch } from "../../helpers/scratch";
import { ANALYZER_VERSION } from "../../../src/server/analysis/prompts";
import { migrate, openDatabase } from "../../../src/server/store/db";
import { MIGRATIONS } from "../../../src/server/store/migrations";
import {
  cancelAnalysisRun,
  failAnalysisRun,
  getAnalysisRun,
  insertAnalysisRun,
  listAnalysisRunSummaries,
  type NewAnalysisRun,
} from "../../../src/server/store/analysisStore";
import { estimateCallsMs, estimateExplainMs, insertCall, type CallRecord } from "../../../src/server/store/callStore";
import { saveVerifiedRun } from "../../../src/server/store/mapStore";
import {
  deletePartialsOfOtherVersions,
  inTransaction,
  loadPartialHead,
  loadPartialSession,
  movePartial,
  savePartialBatch,
  savePartialFlow,
  type PartialFlow,
  type StoredBatch,
} from "../../../src/server/store/partialStore";
import { deleteWorkspace, insertWorkspace } from "../../../src/server/store/workspaceStore";
import type { SessionRead } from "../../../src/shared/api";

const s = scratch();
afterEach(() => s.cleanup());

const S1 = "11111111-1111-4111-8111-111111111111";
const S2 = "22222222-2222-4222-8222-222222222222";
const END = { finishedAt: "2026-12-23T00:10:00Z", durationMs: 1000 };

function setup(): { db: DatabaseSync; ws: number } {
  const db = s.db(openDatabase(join(s.dir("cfv-partial-"), "cfv.db")));
  migrate(db);
  return { db, ws: insertWorkspace(db, { root: "/w", name: "w", registeredAt: "t" }) };
}

const addRun = (db: DatabaseSync, ws: number, id: string, more: Partial<NewAnalysisRun> = {}): void =>
  insertAnalysisRun(db, {
    id,
    workspaceId: ws,
    sessionId: S1,
    sessionFile: "/f",
    analyzerVersion: ANALYZER_VERSION,
    model: "opus",
    batchSize: 2,
    concurrency: 2,
    startedAt: "2026-12-23T00:00:00Z",
    ...more,
  });
const fail = (db: DatabaseSync, id: string): void => failAnalysisRun(db, id, { failureCode: "timeout", failureDetail: null, ...END });
const partial = (runId: string): PartialFlow => ({
  runId,
  flow: { flows: [], truncatedFields: [{ path: "flows[0].title", originalLength: 50 }], leftOut: 1 },
  files: [{ repoKey: "shop", path: "src/a.ts", sha1: null }],
  texts: [{ repoKey: "shop", path: "src/a.ts", sha1: "b".repeat(40) }],
  copies: [],
  activityCount: 5,
  sessionGz: new Uint8Array([1, 2, 3]),
  savedAt: "2026-12-23T00:05:00Z",
});
const batch = (seq: number): StoredBatch => ({ value: { activities: [{ seq, kind: "read", targets: [], summary: "a", mapping: [] }] }, truncated: [], seqOf: [seq] });
const count = (db: DatabaseSync, table: string): number => (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;

describe("the results kept for a resume", () => {
  it("R303, R304: the flow, the files, the session and each batch are read back as they were kept", () => {
    const { db, ws } = setup();
    addRun(db, ws, "a");
    const p = partial("a");
    savePartialFlow(db, { workspaceId: ws, sessionId: S1 }, p);
    savePartialBatch(db, "a", 2, batch(5));
    savePartialBatch(db, "a", 0, batch(1));
    expect(loadPartialHead(db, "a")).toEqual({
      flow: p.flow,
      files: p.files,
      texts: p.texts,
      copies: [],
      activityCount: 5,
      batches: new Map([
        [0, batch(1)],
        [2, batch(5)],
      ]),
    });
    expect([...loadPartialSession(db, "a")!]).toEqual([1, 2, 3]);
    expect(loadPartialHead(db, "zzz")).toBeNull();
    expect(loadPartialSession(db, "zzz")).toBeNull();
  });

  it("R303: a session keeps one; what another session or another workspace keeps stays", () => {
    const { db, ws } = setup();
    const other = insertWorkspace(db, { root: "/w2", name: "w2", registeredAt: "t" });
    addRun(db, ws, "a");
    addRun(db, ws, "other-session", { sessionId: S2 });
    addRun(db, other, "other-workspace");
    addRun(db, ws, "b");
    savePartialFlow(db, { workspaceId: ws, sessionId: S1 }, partial("a"));
    savePartialBatch(db, "a", 0, batch(1));
    savePartialFlow(db, { workspaceId: ws, sessionId: S2 }, partial("other-session"));
    savePartialFlow(db, { workspaceId: other, sessionId: S1 }, partial("other-workspace"));
    savePartialFlow(db, { workspaceId: ws, sessionId: S1 }, partial("b"));
    expect(db.prepare("SELECT run_id FROM analysis_partials ORDER BY run_id").all()).toEqual([{ run_id: "b" }, { run_id: "other-session" }, { run_id: "other-workspace" }]);
    expect(count(db, "analysis_partial_batches")).toBe(0);
  });

  it("R311: handing over moves the batches too, once", () => {
    const { db, ws } = setup();
    addRun(db, ws, "a");
    savePartialFlow(db, { workspaceId: ws, sessionId: S1 }, partial("a"));
    savePartialBatch(db, "a", 1, batch(3));
    fail(db, "a");
    inTransaction(db, () => {
      addRun(db, ws, "b", { resumed: { from: "a", calls: 2, totalCalls: 4 } });
      expect(movePartial(db, "a", "b")).toBe(true);
      expect(movePartial(db, "a", "b")).toBe(false);
    });
    expect(loadPartialHead(db, "a")).toBeNull();
    expect([...loadPartialHead(db, "b")!.batches.keys()]).toEqual([1]);
    expect(getAnalysisRun(db, "a")!.resume).toBeNull();
    expect(getAnalysisRun(db, "b")).toMatchObject({ resumedFrom: "a", resumedCalls: 2, totalCalls: 4, completedCalls: 2, resume: null });
    fail(db, "b");
    expect(getAnalysisRun(db, "b")!.resume).toEqual({ doneCalls: 2, remainingCalls: 2 });
  });

  it("R307: only a failed or cancelled run of this analyzer version that kept its flow result can be resumed; the list says the same", () => {
    const { db, ws } = setup();
    const resumeOf = (id: string) => {
      const inList = listAnalysisRunSummaries(db, ws).find((r) => r.id === id)!;
      const row = getAnalysisRun(db, id)!;
      expect(row.resume).toEqual(inList.resume);
      expect([row.resumedFrom, row.resumedCalls]).toEqual([inList.resumedFrom, inList.resumedCalls]);
      return row.resume;
    };
    addRun(db, ws, "a");
    savePartialFlow(db, { workspaceId: ws, sessionId: S1 }, partial("a"));
    expect(resumeOf("a")).toBeNull(); // it still runs
    fail(db, "a");
    // 5 activities, 2 a batch: 3 batches and the flow call.
    expect(resumeOf("a")).toEqual({ doneCalls: 1, remainingCalls: 3 });
    for (const k of [0, 1, 2]) savePartialBatch(db, "a", k, batch(k + 1));
    expect(resumeOf("a")).toEqual({ doneCalls: 4, remainingCalls: 0 });

    addRun(db, ws, "cancelled", { sessionId: S2 });
    savePartialFlow(db, { workspaceId: ws, sessionId: S2 }, { ...partial("cancelled"), activityCount: 0 });
    cancelAnalysisRun(db, "cancelled", END);
    expect(resumeOf("cancelled")).toEqual({ doneCalls: 1, remainingCalls: 0 });

    addRun(db, ws, "nothing-kept");
    fail(db, "nothing-kept");
    expect(resumeOf("nothing-kept")).toBeNull();

    const S3 = "33333333-3333-4333-8333-333333333333";
    addRun(db, ws, "old-version", { sessionId: S3, analyzerVersion: "older" });
    savePartialFlow(db, { workspaceId: ws, sessionId: S3 }, partial("old-version"));
    fail(db, "old-version");
    expect(resumeOf("old-version")).toBeNull();
    // R306: and what it kept goes when a server of this version starts.
    expect(deletePartialsOfOtherVersions(db, ANALYZER_VERSION)).toBe(1);
    expect(loadPartialHead(db, "old-version")).toBeNull();
    expect(resumeOf("a")).not.toBeNull();
  });

  it("R383: what a later analyzer version kept stays for that version", () => {
    const { db, ws } = setup();
    const kept = ["2.9.0-v4", "2.11.0-v1", "2.11.0-v2", "3.0.0-v1"];
    kept.forEach((analyzerVersion, i) => {
      addRun(db, ws, analyzerVersion, { sessionId: `s${i}`, analyzerVersion });
      savePartialFlow(db, { workspaceId: ws, sessionId: `s${i}` }, partial(analyzerVersion));
    });
    expect(deletePartialsOfOtherVersions(db, "2.11.0-v1")).toBe(1);
    expect(kept.filter((id) => loadPartialHead(db, id) !== null)).toEqual(kept.slice(1));
  });

  it("R305: a complete analysis of the session drops what is kept, in the same transaction; a failed save drops nothing", () => {
    const { db, ws } = setup();
    addRun(db, ws, "a");
    savePartialFlow(db, { workspaceId: ws, sessionId: S1 }, partial("a"));
    savePartialBatch(db, "a", 0, batch(1));
    fail(db, "a");
    addRun(db, ws, "b");
    const snapshot = { summary: {}, instructions: [], activities: [], fileEdits: [], info: {} } as unknown as SessionRead;
    const save = (runId: string): void =>
      saveVerifiedRun(db, {
        runId,
        workspaceId: ws,
        sessionId: S1,
        verified: { nodes: [], links: [], flows: [], activities: [], fileStates: [], warnings: [] },
        complete: { sessionSnapshot: snapshot, output: {}, ...END },
      });
    expect(() => save("zzz")).toThrow();
    expect(getAnalysisRun(db, "a")!.resume).toEqual({ doneCalls: 2, remainingCalls: 2 });
    save("b");
    expect(getAnalysisRun(db, "a")!.resume).toBeNull();
    expect(count(db, "analysis_partials") + count(db, "analysis_partial_batches")).toBe(0);
  });

  it("R305: deleting the workspace deletes what is kept and the call records", () => {
    const { db, ws } = setup();
    addRun(db, ws, "a");
    savePartialFlow(db, { workspaceId: ws, sessionId: S1 }, partial("a"));
    savePartialBatch(db, "a", 0, batch(1));
    insertCall(db, { runId: "a", kind: "flow", batchIndex: null, outcome: "ok", durationMs: 1, finishedAt: "t", model: null });
    deleteWorkspace(db, ws);
    for (const t of ["analysis_partials", "analysis_partial_batches", "analysis_calls"]) expect(count(db, t)).toBe(0);
  });

  it("migration 8: a run from before it reads as one that was not resumed and cannot be", () => {
    const db = s.db(openDatabase(join(s.dir("cfv-partial-"), "cfv.db")));
    migrate(db, MIGRATIONS.filter((m) => m.version <= 7));
    const ws = insertWorkspace(db, { root: "/w", name: "w", registeredAt: "t" });
    db.prepare(
      `INSERT INTO analysis_runs (id, workspace_id, session_id, session_file, status, failure_code, warnings_json, analyzer_version, batch_size, concurrency, total_calls, completed_calls, tool_calls, pgids_json, started_at)
VALUES ('old', ?, ?, '/f', 'failed', 'timeout', '["w"]', ?, 100, 2, 4, 2, 9, '[]', 't')`,
    ).run(ws, S1, ANALYZER_VERSION);
    migrate(db);
    expect(getAnalysisRun(db, "old")).toMatchObject({ status: "failed", totalCalls: 4, completedCalls: 2, warnings: ["w"], resume: null, resumedFrom: null, resumedCalls: 0 });
  });
});

describe("the times of the calls", () => {
  const call = (runId: string, kind: CallRecord["kind"], durationMs: number, outcome: CallRecord["outcome"] = "ok", model: string | null = "opus"): CallRecord => ({
    runId,
    kind,
    batchIndex: kind === "flow" ? null : 0,
    outcome,
    durationMs,
    finishedAt: "t",
    model,
  });

  it("R302: the flow mean plus a batch mean for each round of concurrent calls, over the same model and the calls that ended well", () => {
    const { db, ws } = setup();
    addRun(db, ws, "a");
    addRun(db, ws, "sonnet", { model: "sonnet" });
    const want = { model: "opus", flow: true, batches: 5, concurrency: 2 };
    expect(estimateCallsMs(db, want)).toBeNull();
    insertCall(db, call("a", "flow", 100_000));
    expect(estimateCallsMs(db, want)).toBeNull(); // no batch was timed yet
    expect(estimateCallsMs(db, { ...want, batches: 0 })).toBe(100_000);
    insertCall(db, call("a", "batch", 20_000));
    insertCall(db, call("a", "batch", 40_000));
    insertCall(db, call("a", "batch", 900_000, "timeout"));
    insertCall(db, call("a", "flow", 1, "schema_mismatch"));
    insertCall(db, call("sonnet", "flow", 1, "ok", "sonnet"));
    expect(estimateCallsMs(db, want)).toBe(100_000 + 3 * 30_000);
    expect(estimateCallsMs(db, { ...want, flow: false, batches: 2 })).toBe(30_000);
    expect(estimateCallsMs(db, { ...want, flow: false, batches: 0 })).toBe(0);
    // The account's default model is counted by itself.
    expect(estimateCallsMs(db, { ...want, model: null })).toBeNull();
    addRun(db, ws, "default", { model: null });
    insertCall(db, call("default", "flow", 7_000, "ok", null));
    expect(estimateCallsMs(db, { ...want, model: null, batches: 0 })).toBe(7_000);
  });

  it("R302: only the last 20 calls of a kind count", () => {
    const { db, ws } = setup();
    addRun(db, ws, "a");
    for (let i = 0; i < 5; i++) insertCall(db, call("a", "flow", 1_000_000));
    for (let i = 0; i < 20; i++) insertCall(db, call("a", "flow", 60_000));
    expect(estimateCallsMs(db, { model: "opus", flow: true, batches: 0, concurrency: 2 })).toBe(60_000);
  });

  it("2-14 R472: explaining calls are timed by themselves and by their own model, until then by the batches", () => {
    const { db, ws } = setup();
    addRun(db, ws, "a");
    const want = { model: "opus", calls: 5, concurrency: 2 };
    expect(estimateExplainMs(db, want)).toEqual({ ms: null, fromBatches: false });
    insertCall(db, call("a", "batch", 40_000));
    expect(estimateExplainMs(db, want)).toEqual({ ms: 120_000, fromBatches: true });
    insertCall(db, call("a", "explain", 10_000));
    insertCall(db, call("a", "explain", 1_000, "timeout"));
    insertCall(db, call("a", "explain", 90_000, "ok", "sonnet")); // the model of the call, not that of its run
    expect(estimateExplainMs(db, want)).toEqual({ ms: 30_000, fromBatches: false });
    expect(estimateExplainMs(db, { ...want, model: "sonnet", calls: 2 })).toEqual({ ms: 90_000, fromBatches: false });
    expect(estimateCallsMs(db, { model: "opus", flow: false, batches: 2, concurrency: 2 })).toBe(40_000);
  });
});
