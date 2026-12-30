import { afterEach, describe, expect, it } from "vitest";
import { join } from "node:path";
import { scratch } from "../../helpers/scratch";
import { completeAnalysisRun, insertAnalysisRun } from "../../../src/server/store/analysisStore";
import { migrate, openDatabase } from "../../../src/server/store/db";
import {
  codeSteps,
  countDropped,
  countExplained,
  finishExplainJob,
  getExplainJob,
  knownHashes,
  listExplanations,
  planExplainJob,
  saveExplained,
  setExplainPgids,
  startExplainJob,
  stopUnfinishedExplainJobs,
  type ExplainedStep,
} from "../../../src/server/store/explainStore";
import { saveVerifiedRun } from "../../../src/server/store/mapStore";
import { deleteWorkspace, insertWorkspace } from "../../../src/server/store/workspaceStore";
import type { VerifiedNode, VerifiedRun } from "../../../src/server/verify/types";
import type { SessionRead } from "../../../src/shared/api";

const s = scratch();
afterEach(() => s.cleanup());

const node = (key: string, more: Partial<VerifiedNode> = {}): VerifiedNode => ({
  key, repoKey: "library", kind: "function", locator: `src/${key}.ts#${key}`, name: key, path: `src/${key}.ts`, lineStart: 1, lineEnd: 9,
  inputs: [], outputs: [], role: null, notes: [], verdict: { confirmed: true }, registrationEnd: null, ...more,
});
const hash = (c: string): string => c.repeat(40);

/** Two flows that share `due`; `gone` has no file, `far` no place in a repo, `big` a file that was hashed but is no text. */
const RUN: VerifiedRun = {
  nodes: [
    node("late", { path: "src/due.ts", lineStart: 20, lineEnd: 30, verdict: { confirmed: false, reason: "symbol_missing" } }),
    node("due", { role: "반납일을 정한다" }),
    node("days"),
    node("gone"),
    node("far", { path: "src/due.ts", verdict: { confirmed: false, reason: "path_outside_copy" } }),
    node("big"),
  ],
  links: [],
  flows: [["due", "late", null, "gone", "far", "due"], ["due", "days", "big"]].map((keys, index) => ({
    index, title: `흐름 ${index}`, sessionTaskIndex: null, links: [], entries: [], debug: null,
    steps: keys.map((nodeKey, i) => ({ ref: `f${index}s${i}`, nodeKey, group: nodeKey === null ? { name: "묶음", ownerRef: "f0s0" } : null, child: null, isError: false })),
  })),
  activities: [],
  fileStates: [
    { repoKey: "library", path: "src/due.ts", state: "ok", blobSha1: hash("a") },
    { repoKey: "library", path: "src/days.ts", state: "ok", blobSha1: hash("b") },
    { repoKey: "library", path: "src/gone.ts", state: "missing", blobSha1: null },
    { repoKey: "library", path: "src/big.ts", state: "ok", blobSha1: hash("c") },
  ],
  warnings: [],
};

function setup() {
  const db = s.db(openDatabase(join(s.dir("cfv-explain-"), "cfv.db")));
  migrate(db);
  const ws = insertWorkspace(db, { root: "/w", name: "w", registeredAt: "t" });
  const addRun = (id: string): void => {
    insertAnalysisRun(db, { id, workspaceId: ws, sessionId: "s", sessionFile: "/f", analyzerVersion: "1", model: null, batchSize: 1, concurrency: 1, startedAt: "t" });
    saveVerifiedRun(db, { runId: id, workspaceId: ws, sessionId: "s", verified: RUN, complete: { sessionSnapshot: {} as SessionRead, output: {}, finishedAt: "t", durationMs: 1 } });
  };
  addRun("r");
  const idOf = (name: string): number => (db.prepare("SELECT id FROM map_nodes WHERE name = ?").get(name) as { id: number }).id;
  const keyOf = (name: string): string => (db.prepare("SELECT node_key FROM map_nodes WHERE name = ?").get(name) as { node_key: string }).node_key;
  const flows = (db.prepare("SELECT id FROM flows WHERE run_id = 'r' ORDER BY flow_index").all() as { id: number }[]).map((f) => f.id);
  const start = (flowId: number | null = null): void => startExplainJob(db, { runId: "r", flowId, model: "opus", totalCalls: 3, startedAt: "t1" });
  const explained = (name: string, more: Partial<ExplainedStep["explanation"]> = {}, rest: Partial<ExplainedStep> = {}): ExplainedStep => ({
    nodeId: idOf(name), explanation: { how: null, notes: [], sources: [], missing: [], ...more }, dropped: 0, sourceFiles: [], ...rest,
  });
  const save = (steps: ExplainedStep[], skipped: { nodeId: number; reason: "file_changed" }[] = [], runId = "r"): void => saveExplained(db, runId, { steps, skipped, version: "v1", at: "t2" });
  return { db, ws, addRun, idOf, keyOf, flows, start, explained, save };
}

describe("the steps to explain", () => {
  it("R451: every step with code once, in the order of the code, confirmed or not", () => {
    const { db, flows, idOf } = setup();
    expect(codeSteps(db, "r", null).map((x) => x.name)).toEqual(["big", "days", "due", "late"]);
    expect(codeSteps(db, "r", flows[0]!)).toEqual([
      { nodeId: idOf("due"), kind: "function", name: "due", role: "반납일을 정한다", repoKey: "library", path: "src/due.ts", lineStart: 1, lineEnd: 9, blobSha1: hash("a"), isDone: false },
      { nodeId: idOf("late"), kind: "function", name: "late", role: null, repoKey: "library", path: "src/due.ts", lineStart: 20, lineEnd: 30, blobSha1: hash("a"), isDone: false },
    ]);
    expect(codeSteps(db, "none", null)).toEqual([]);
  });

  it("an explanation is of one run: another run of the same steps has none", () => {
    const { db, addRun, start, explained, save } = setup();
    addRun("r2");
    start();
    save([explained("due")]);
    expect(codeSteps(db, "r", null).filter((x) => x.isDone).map((x) => x.name)).toEqual(["due"]);
    expect(codeSteps(db, "r2", null).filter((x) => x.isDone)).toEqual([]);
  });
});

describe("saving a call", () => {
  it("R467: stores the explanations, the new files and the progress together", () => {
    const { db, flows, keyOf, start, explained, save } = setup();
    start();
    const source = { name: "skip", text: "미룬다", repoKey: "library", path: "src/skip.ts", line: 3, lineEnd: null };
    const full = { how: "더한다", notes: [{ line: 4, text: "기간" }], sources: [source], missing: ["휴일 표"] };
    save([
      explained("due", full, { dropped: 2, sourceFiles: [{ repoKey: "library", path: "src/skip.ts", state: "ok", blobSha1: hash("d") }] }),
      explained("days"),
    ]);
    expect(listExplanations(db, flows[0]!)).toEqual([{ nodeKey: keyOf("due"), ...full }]);
    expect(listExplanations(db, flows[1]!).map((e) => e.nodeKey).sort()).toEqual([keyOf("due"), keyOf("days")].sort());
    expect(getExplainJob(db, "r")).toMatchObject({ completedCalls: 1, totalCalls: 3 });
    expect(knownHashes(db, "r")("library", "src/skip.ts")).toBe(hash("d"));
    expect(countDropped(db, "r")).toBe(2);
  });

  it("a step that has a row keeps it", () => {
    const { db, flows, start, explained, save } = setup();
    start();
    save([explained("due", { how: "처음" }, { dropped: 1 })]);
    save([explained("due", { how: "나중" }, { dropped: 5 })]);
    expect(listExplanations(db, flows[0]!)).toMatchObject([{ how: "처음" }]);
    expect(countDropped(db, "r")).toBe(1);
  });

  it("R460: other code in a file that is stored with another content goes when it is saved", () => {
    const { db, flows, start, explained, save } = setup();
    start();
    const at = (path: string) => ({ name: "x", text: "글", repoKey: "library", path, line: 1, lineEnd: null });
    const file = (path: string, c: string) => ({ repoKey: "library", path, state: "ok" as const, blobSha1: hash(c) });
    save([explained("days", { sources: [at("src/new.ts")] }, { sourceFiles: [file("src/new.ts", "e")] })]);
    save([explained("due", { sources: [at("src/new.ts"), at("src/days.ts")] }, { sourceFiles: [file("src/new.ts", "f"), file("src/days.ts", "b")] })]);
    expect(listExplanations(db, flows[0]!)[0]!.sources).toEqual([at("src/days.ts")]);
    expect(countDropped(db, "r")).toBe(1);
    expect(knownHashes(db, "r")("library", "src/new.ts")).toBe(hash("e"));
  });

  it("a call that cannot be stored leaves nothing", () => {
    const { db, start, explained, save } = setup();
    start();
    const lost = explained("days");
    lost.nodeId = 999;
    expect(() => save([explained("due"), lost])).toThrow();
    expect(countExplained(db, "r", null)).toEqual({ total: 4, done: 0, skipped: 0 });
    expect(getExplainJob(db, "r")!.completedCalls).toBe(0);
  });
});

describe("the job", () => {
  it("R452: counts what is done and what was left out, and a later job changes only what it has looked at", () => {
    const { db, flows, idOf, start, explained, save } = setup();
    expect(getExplainJob(db, "r")).toBeNull();
    start();
    const skip = (name: string) => ({ nodeId: idOf(name), reason: "file_changed" as const });
    planExplainJob(db, "r", { totalCalls: 1, seen: ["big", "days", "due", "late"].map(idOf), skipped: [skip("days"), skip("late")] });
    save([explained("due")], [skip("big")]);
    expect(countExplained(db, "r", null)).toEqual({ total: 4, done: 1, skipped: 3 });
    expect(countExplained(db, "r", flows[0]!)).toEqual({ total: 2, done: 1, skipped: 1 });

    start(flows[0]!);
    expect(getExplainJob(db, "r")).toMatchObject({ flowId: flows[0], completedCalls: 0, skipped: [skip("days"), skip("late"), skip("big")] });
    planExplainJob(db, "r", { totalCalls: 1, seen: [idOf("late")], skipped: [] });
    save([explained("late")]);
    expect(countExplained(db, "r", null)).toEqual({ total: 4, done: 2, skipped: 2 });
  });

  it("ends with its reason, and the next one begins without it", () => {
    const { db, start } = setup();
    start();
    setExplainPgids(db, "r", [{ pid: 41, at: 5 }]);
    finishExplainJob(db, "r", { status: "failed", failureCode: "usage_limit", failureDetail: "limit", finishedAt: "t3" });
    expect(getExplainJob(db, "r")).toMatchObject({ status: "failed", failureCode: "usage_limit", failureDetail: "limit" });
    expect(db.prepare("SELECT pgids_json, finished_at FROM explain_jobs").get()).toEqual({ pgids_json: "[]", finished_at: "t3" });
    start();
    expect(getExplainJob(db, "r")).toMatchObject({ status: "running", failureCode: null, failureDetail: null });
    expect(db.prepare("SELECT finished_at FROM explain_jobs").get()).toEqual({ finished_at: null });
  });

  it("R471: a job that a server left running is stopped, and tells the groups it held", () => {
    const { db, addRun, start } = setup();
    addRun("r2");
    start();
    setExplainPgids(db, "r", [{ pid: 41, at: 5 }]);
    startExplainJob(db, { runId: "r2", flowId: null, model: null, totalCalls: 1, startedAt: "t" });
    finishExplainJob(db, "r2", { status: "done", failureCode: null, failureDetail: null, finishedAt: "t" });
    expect(stopUnfinishedExplainJobs(db, "t9")).toEqual([{ startedAt: "t1", pgids: [{ pid: 41, at: 5 }] }]);
    expect(getExplainJob(db, "r")).toMatchObject({ status: "stopped", failureCode: "server_restart" });
    expect(getExplainJob(db, "r2")).toMatchObject({ status: "done", failureCode: null });
    expect(stopUnfinishedExplainJobs(db, "t9")).toEqual([]);
  });

  it("goes with its workspace", () => {
    const { db, ws, start, explained, save } = setup();
    start();
    save([explained("due")]);
    deleteWorkspace(db, ws);
    for (const t of ["explain_jobs", "node_explanations"]) expect(db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get()).toEqual({ n: 0 });
  });

  it("a run without flows has nothing to explain", () => {
    const { db, ws } = setup();
    insertAnalysisRun(db, { id: "old", workspaceId: ws, sessionId: "s", sessionFile: "/f", analyzerVersion: "1", model: null, batchSize: 1, concurrency: 1, startedAt: "t" });
    completeAnalysisRun(db, "old", { sessionSnapshot: {} as SessionRead, output: {}, finishedAt: "t", durationMs: 1 });
    expect(countExplained(db, "old", null)).toEqual({ total: 0, done: 0, skipped: 0 });
  });
});
