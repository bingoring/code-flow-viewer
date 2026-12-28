import { describe, it, expect, afterEach, vi } from "vitest";
import { appendFileSync, existsSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { API_FILE, makeBench, resetFake, settle, writeSession, type Bench } from "../../helpers/analysisBench";
import { readFakeAnalyzerCalls, readFakeClaudeLast, setFakeScenario, type FakeScenario } from "../../helpers/fakeClaude";
import { scratch } from "../../helpers/scratch";
import { waitFor } from "../../helpers/wait";
import { MergeError, mergeAnalysisResults } from "../../../src/server/analysis/merge";
import type { AnalysisRunner, AnalysisRunnerDeps } from "../../../src/server/analysis/runner";
import { hashFiles } from "../../../src/server/analysis/resumeFiles";
import type { AnalysisRunRow } from "../../../src/server/store/analysisStore";
import { listFlowsByRun } from "../../../src/server/store/mapStore";
import type { ResumePreview } from "../../../src/shared/api";

// Going on from an analysis that stopped (2-10 R303~R313), with the fake claude.

vi.mock("../../../src/server/analysis/merge", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../src/server/analysis/merge")>();
  return { ...actual, mergeAnalysisResults: vi.fn(actual.mergeAnalysisResults) };
});

const s = scratch();
let bench: Bench | null = null;
afterEach(async () => {
  await bench?.runner.shutdown();
  bench?.t.cleanup();
  bench = null;
  s.cleanup();
});

async function setup(scenario: FakeScenario, opts: Partial<AnalysisRunnerDeps> = {}): Promise<Bench> {
  bench = await makeBench(s, scenario, { batchSize: 2, concurrency: 1, ...opts });
  return bench;
}

const OTHER_FILE = "src/routes/orders.ts";
const apiKey = (x: Bench): string => x.registry.repos(x.workspaceId)!.find((r) => r.defaultCopyPath === x.shop.api)!.key;

/** One flow over two files of the api repo; the trigger names a repo nobody has, which is no reason to stop (R274). */
const flowsOf = (x: Bench): unknown[] => [
  {
    title: "주문 생성",
    sessionTaskIndex: 1,
    steps: [{ ref: "s1", node: { repo: x.shop.api, kind: "function", locator: "app", name: "app", path: `./${API_FILE}`, lineStart: 1, lineEnd: 2, inputs: [], outputs: [] } }],
    links: [],
    entries: [{ step: "s1", basis: "none", trigger: { kind: "schedule", name: "매일 새벽", line: { repo: "nowhere", path: "crontab", line: 1 } } }],
    debug: {
      errorStep: "s1",
      symptom: { source: "테스트", errorType: "Error", message: "주문이 두 번 생긴다" },
      causes: [{ step: "s1", line: { repo: x.shop.api, path: OTHER_FILE, line: 1 }, name: "확인하지 않는다", activitySeqs: [1] }],
    },
  },
];

async function run(x: Bench, sessionId: string): Promise<AnalysisRunRow> {
  const r = await x.runner.start({ workspaceId: x.workspaceId, sessionId });
  if (!r.ok) throw new Error(`start failed: ${r.error}`);
  await settle(x.runner);
  return x.runner.get(r.run.id)!;
}
async function preview(runner: AnalysisRunner, id: string): Promise<ResumePreview> {
  const r = await runner.previewResume(id);
  if (!r.ok) throw new Error(`preview failed: ${r.error}`);
  return r.preview;
}
async function resume(x: Bench, id: string): Promise<AnalysisRunRow> {
  const r = await x.runner.resume(id, (await preview(x.runner, id)).codeVersion);
  if (!r.ok) throw new Error(`resume failed: ${r.error}`);
  await settle(x.runner);
  return x.runner.get(r.run.id)!;
}
const startedCalls = (x: Bench): string[] => readFakeAnalyzerCalls(x.t).filter((c) => c.event === "start").map((c) => c.key);
const partialRuns = (x: Bench): string[] => (x.db.prepare("SELECT run_id FROM analysis_partials").all() as { run_id: string }[]).map((r) => r.run_id);
const callRows = (x: Bench, id: string): unknown[] => x.db.prepare("SELECT kind, batch_index, outcome FROM analysis_calls WHERE run_id = ? ORDER BY id").all(id);

/** A session of 5 activities (3 batches) whose analysis stopped after batch 0. */
async function stopped(opts: Partial<AnalysisRunnerDeps> = {}): Promise<{ x: Bench; sessionId: string; first: AnalysisRunRow }> {
  const x = await setup({ name: "analyzer" }, opts);
  resetFake(x, { name: "analyzer", flows: flowsOf(x), steps: { "batch-1": ["exit"] } });
  const sessionId = writeSession(x, 5);
  const first = await run(x, sessionId);
  expect(first).toMatchObject({ status: "failed", failureCode: "process_exit", completedCalls: 2, totalCalls: 4, resume: { doneCalls: 2, remainingCalls: 2 } });
  resetFake(x, { name: "analyzer", flows: flowsOf(x) });
  return { x, sessionId, first };
}

/** API_FILE as the session wrote it, committed on the branch `feature` only, so that a run needs a temporary worktree. */
function onFeature(x: Bench): { text: string; git: (...args: string[]) => void } {
  const git = (...args: string[]): void => {
    const config = ["core.hooksPath=/dev/null", "commit.gpgsign=false", "user.name=Example", "user.email=example@example.com"].flatMap((c) => ["-c", c]);
    execFileSync("git", ["-C", x.shop.api, ...config, ...args], { env: { ...x.t.env, GIT_CONFIG_GLOBAL: "/dev/null" }, stdio: "pipe" });
  };
  const text = "export const onFeature = true;\n";
  git("checkout", "-q", "-b", "feature");
  writeFileSync(join(x.shop.api, API_FILE), text);
  git("commit", "-q", "-am", "feature work");
  git("checkout", "-q", "main");
  return { text, git };
}

describe("resuming an analysis", () => {
  it("R303~R305, R311: calls only the batches that are left, and ends as an analysis in one go does", async () => {
    const { x, sessionId, first } = await stopped();
    expect(callRows(x, first.id)).toEqual([
      { kind: "flow", batch_index: null, outcome: "ok" },
      { kind: "batch", batch_index: 0, outcome: "ok" },
      { kind: "batch", batch_index: 1, outcome: "process_exit" },
    ]);
    const p = await preview(x.runner, first.id);
    expect(p).toMatchObject({ runId: first.id, doneCalls: 2, remainingCalls: 2, model: null, newActivities: 0, changedFiles: [] });
    expect(p.estimatedMs).toBeGreaterThan(0); // two rounds of the batch that was timed
    expect(startedCalls(x)).toEqual([]);

    const second = await resume(x, first.id);
    expect(startedCalls(x)).toEqual(["batch-1", "batch-2"]);
    expect(second).toMatchObject({ status: "completed", resumedFrom: first.id, resumedCalls: 2, totalCalls: 4, completedCalls: 4, batchSize: 2, resume: null });
    expect(x.runner.get(first.id)).toMatchObject({ status: "failed", resume: null });
    expect(partialRuns(x)).toEqual([]);
    expect(await x.runner.previewResume(first.id)).toEqual({ ok: false, error: "resume_unavailable" });

    const whole = await run(x, sessionId);
    expect(whole.output).toEqual(second.output);
    expect(whole.warnings).toEqual(second.warnings);
    expect(whole.sessionSnapshot).toEqual(second.sessionSnapshot);
    const flowOf = (id: string) => listFlowsByRun(x.db, id).map((f) => f.title);
    expect(flowOf(second.id)).toEqual(["주문 생성"]);
  });

  it("R304, R311: a cancelled run keeps what was done, and a resume that stops can be resumed again", async () => {
    const x = await setup({ name: "analyzer" });
    resetFake(x, { name: "analyzer", flows: flowsOf(x), steps: { "batch-1": ["hang"] } });
    const sessionId = writeSession(x, 5);
    const r = await x.runner.start({ workspaceId: x.workspaceId, sessionId });
    if (!r.ok) throw new Error(r.error);
    expect(await waitFor(() => startedCalls(x).includes("batch-1"), 15_000, 20)).toBe(true);
    // Kept while it still runs: a server that dies now loses only batch 1.
    expect(partialRuns(x)).toEqual([r.run.id]);
    expect(x.db.prepare("SELECT batch_index FROM analysis_partial_batches").all()).toEqual([{ batch_index: 0 }]);
    expect(x.runner.get(r.run.id)!.resume).toBeNull();
    await x.runner.cancel(r.run.id);
    expect(x.runner.get(r.run.id)).toMatchObject({ status: "cancelled", resume: { doneCalls: 2, remainingCalls: 2 } });

    resetFake(x, { name: "analyzer", steps: { "batch-1": ["ok"], "batch-2": ["usage"] } });
    const second = await resume(x, r.run.id);
    expect(second).toMatchObject({ status: "failed", failureCode: "usage_limit", completedCalls: 3, totalCalls: 4, resume: { doneCalls: 3, remainingCalls: 1 } });
    resetFake(x, { name: "analyzer" });
    const third = await resume(x, second.id);
    expect(startedCalls(x)).toEqual(["batch-2"]);
    expect(third).toMatchObject({ status: "completed", resumedFrom: second.id, resumedCalls: 3, completedCalls: 4 });
  });

  it("R307: with every batch done, the resume calls no analyzer", async () => {
    let fail = true;
    const x = await setup({ name: "analyzer" }, {
      beforeVerify: async () => {
        if (fail) throw new Error("stop here");
      },
    });
    const first = await run(x, writeSession(x, 3));
    expect(first).toMatchObject({ status: "failed", resume: { doneCalls: 3, remainingCalls: 0 } });
    expect(await preview(x.runner, first.id)).toMatchObject({ remainingCalls: 0, estimatedMs: 0 });
    fail = false;
    resetFake(x, { name: "analyzer" });
    expect(await resume(x, first.id)).toMatchObject({ status: "completed", completedCalls: 3, totalCalls: 3 });
    expect(startedCalls(x)).toEqual([]);
  });

  it("R309, R310, R313: files of the flows that changed are shown, and the resume starts only from what was shown", async () => {
    const { x, first } = await stopped();
    const same = await preview(x.runner, first.id);
    const file = join(x.shop.api, API_FILE);
    const text = readFileSync(file, "utf8");
    writeFileSync(file, `${text}\n// more\n`);
    writeFileSync(join(x.shop.api, "README.md"), "not in the flow\n");

    const stale = await x.runner.resume(first.id, same.codeVersion);
    expect(stale).toMatchObject({ ok: false, error: "resume_changed", preview: { changedFiles: [{ repoKey: apiKey(x), path: API_FILE, state: "changed" }] } });
    expect(x.runner.listByWorkspace(x.workspaceId)).toHaveLength(1);

    rmSync(join(x.shop.api, OTHER_FILE));
    const p = await preview(x.runner, first.id);
    expect(p.changedFiles.map((f) => [f.path, f.state])).toEqual([
      [API_FILE, "changed"],
      [OTHER_FILE, "missing"],
    ]);
    // Another content of the same files is another version.
    writeFileSync(file, `${text}\n// even more\n`);
    expect((await preview(x.runner, first.id)).codeVersion).not.toBe(p.codeVersion);

    const second = await resume(x, first.id);
    expect(second.status).toBe("completed");
    expect(second.warnings).toContain(`흐름을 찾은 뒤 바뀐 파일 2개: ${API_FILE}, ${OTHER_FILE}`);
  });

  it("R327: lines that moved after the flows were found are not confirmed, whether the run was resumed or the file changed during its batches", async () => {
    const at = (line: number) => ({ repo: "", path: OTHER_FILE, line });
    const told = (x: Bench): unknown[] =>
      (flowsOf(x) as Record<string, any>[]).map((f) => ({
        ...f,
        steps: [...f.steps, { ref: "s2", node: { repo: x.shop.api, kind: "function", locator: `${OTHER_FILE}#ordersRouter`, name: "ordersRouter", path: OTHER_FILE, lineStart: line, lineEnd: line, inputs: [], outputs: [], notes: [{ line, text: "여기서 등록한다" }] } }],
        links: [{ from: "s1", to: "s2", kind: "call", evidence: [] }],
        entries: [{ step: "s1", basis: "none", trigger: { kind: "schedule", name: "매일 새벽", line: { ...at(line), repo: x.shop.api } } }],
        debug: { ...f.debug, causes: [{ ...f.debug.causes[0], line: { ...at(line), repo: x.shop.api } }] },
      }));
    let line = 0;
    let duringRun: (() => void) | null = null;
    const x = await setup({ name: "analyzer" }, { beforeVerify: async () => duringRun?.() });
    const file = join(x.shop.api, OTHER_FILE);
    const text = readFileSync(file, "utf8");
    line = text.split("\n").findIndex((l) => l.includes("ordersRouter")) + 1;
    expect(line).toBeGreaterThan(0);
    const read = (id: string) => ({
      cause: x.db.prepare("SELECT c.verdict, c.reason FROM debug_causes c JOIN flows f ON f.id = c.flow_id WHERE f.run_id = ?").all(id),
      trigger: (x.db.prepare("SELECT e.trigger_json AS t FROM flow_entries e JOIN flows f ON f.id = e.flow_id WHERE f.run_id = ?").all(id) as { t: string }[]).map((r) => JSON.parse(r.t).line?.line ?? null),
      warned: x.runner.get(id)!.warnings.filter((w) => /^(흐름을 찾은|분석을 시작한) 뒤/.test(w)),
    });
    const sure = { cause: [{ verdict: "confirmed", reason: null }], trigger: [line], warned: [] };
    const moved = {
      cause: [{ verdict: "unconfirmed", reason: "file_changed" }],
      trigger: [null],
      warned: ["분석을 시작한 뒤 바뀐 파일의 줄 설명 1개를 뺐습니다."],
    };
    const sessionId = writeSession(x, 3);

    resetFake(x, { name: "analyzer", flows: told(x), steps: { "batch-1": ["exit"] } });
    const first = await run(x, sessionId);
    writeFileSync(file, `// a\n// b\n// c\n// d\n${text}`);
    resetFake(x, { name: "analyzer" });
    const second = await resume(x, first.id);
    expect(second.status).toBe("completed");
    expect(read(second.id)).toEqual({ ...moved, warned: [`흐름을 찾은 뒤 바뀐 파일 1개: ${OTHER_FILE}`, ...moved.warned] });

    // Code that did not change is judged after a resume as it is without one.
    writeFileSync(file, text);
    resetFake(x, { name: "analyzer", flows: told(x), steps: { "batch-1": ["exit"] } });
    const again = await run(x, sessionId);
    resetFake(x, { name: "analyzer" });
    expect(read((await resume(x, again.id)).id)).toEqual(sure);

    resetFake(x, { name: "analyzer", flows: told(x) });
    expect(read((await run(x, sessionId)).id)).toEqual(sure);
    duringRun = () => writeFileSync(file, `// a\n${text}`);
    resetFake(x, { name: "analyzer", flows: told(x) });
    expect(read((await run(x, sessionId)).id)).toEqual(moved);
  });

  it("R327: a file that is written while the flow call runs is not confirmed: nobody knows which text the analyzer read", async () => {
    const x = await setup({ name: "analyzer" });
    const file = join(x.shop.api, OTHER_FILE);
    const text = readFileSync(file, "utf8");
    const causes = (id: string): unknown[] => x.db.prepare("SELECT c.verdict, c.reason FROM debug_causes c JOIN flows f ON f.id = c.flow_id WHERE f.run_id = ?").all(id);
    const step = (id: string): unknown[] => x.db.prepare("SELECT verdict, reason FROM node_observations WHERE run_id = ?").all(id);
    const sessionId = writeSession(x, 3);

    resetFake(x, { name: "analyzer", flows: flowsOf(x) });
    const sure = await run(x, sessionId);
    expect(causes(sure.id)).toEqual([{ verdict: "confirmed", reason: null }]);

    resetFake(x, { name: "analyzer", flows: flowsOf(x), editsDuringFlow: { [file]: `// a\n${text}` } });
    const during = await run(x, sessionId);
    expect(during.status).toBe("completed");
    expect(causes(during.id)).toEqual([{ verdict: "unconfirmed", reason: "file_changed" }]);
    expect(step(during.id)).toEqual(step(sure.id)); // the other file is as it was

    // The same after a resume: what the stopped run knew is kept with its flows.
    resetFake(x, { name: "analyzer", flows: flowsOf(x), editsDuringFlow: { [file]: text }, steps: { "batch-1": ["exit"] } });
    const first = await run(x, sessionId);
    resetFake(x, { name: "analyzer" });
    expect(causes((await resume(x, first.id)).id)).toEqual([{ verdict: "unconfirmed", reason: "file_changed" }]);
  });

  it("R327: so it is between two temporary worktrees, however the path is written", async () => {
    const x = await setup({ name: "analyzer" });
    const { text, git } = onFeature(x);
    git("checkout", "-q", "feature");
    symlinkSync("src/routes", join(x.shop.api, "linked"));
    git("add", "linked");
    git("commit", "-q", "-m", "a link");
    git("checkout", "-q", "main");
    const paths = [OTHER_FILE, "src/routes//orders.ts", "linked/orders.ts"];
    const flows = (flowsOf(x) as Record<string, any>[]).map((f) => ({
      ...f,
      debug: { ...f.debug, causes: paths.map((path) => ({ ...f.debug.causes[0], line: { repo: x.shop.api, path, line: 1 } })) },
    }));
    resetFake(x, { name: "analyzer", flows, steps: { "batch-0": ["exit", "ok"] } });
    const sessionId = writeSession(x, 1, { branch: "feature", write: text });
    const causes = (id: string) => (x.db.prepare("SELECT c.verdict, c.reason FROM debug_causes c JOIN flows f ON f.id = c.flow_id WHERE f.run_id = ? ORDER BY c.rowid").all(id) as { verdict: string; reason: string | null }[]).map((c) => c.reason ?? c.verdict);
    const first = await run(x, sessionId);
    expect(first.codeState!.basis).toBe("temp_worktree");
    expect((await preview(x.runner, first.id)).changedFiles).toEqual([]);
    git("checkout", "-q", "feature");
    writeFileSync(join(x.shop.api, OTHER_FILE), `// a\n// b\n${readFileSync(join(x.shop.api, OTHER_FILE), "utf8")}`);
    git("commit", "-q", "-am", "two lines more");
    git("checkout", "-q", "main");
    // Two spellings of one path are one file (R363). git knows the file by that path only, so the way through the link does not show here; no verdict leans on that.
    expect((await preview(x.runner, first.id)).changedFiles.map((f) => f.path).sort()).toEqual([OTHER_FILE]);
    const second = await resume(x, first.id);
    expect(second).toMatchObject({ status: "completed", codeState: { basis: "temp_worktree" } });
    expect(causes(second.id)).toEqual(["file_changed", "file_changed", "file_changed"]);
    // The same flows found in the code as it is now.
    resetFake(x, { name: "analyzer", flows });
    expect(causes((await run(x, sessionId)).id)).toEqual(["confirmed", "confirmed", "confirmed"]);
  });

  it("R303, R304: a call counts as done only once its result is kept", async () => {
    const x = await setup({ name: "analyzer" });
    x.db.exec(`CREATE TABLE early (n INTEGER);
      CREATE TRIGGER count_early AFTER UPDATE OF completed_calls ON analysis_runs
      WHEN NEW.completed_calls > (SELECT COUNT(*) FROM analysis_partials) + (SELECT COUNT(*) FROM analysis_partial_batches)
      BEGIN INSERT INTO early VALUES (NEW.completed_calls); END`);
    resetFake(x, { name: "analyzer", flows: flowsOf(x), steps: { "batch-1": ["exit"] } });
    const first = await run(x, writeSession(x, 5));
    expect(first).toMatchObject({ status: "failed", completedCalls: 2 });
    expect(x.db.prepare("SELECT n FROM early").all()).toEqual([]);
  });

  it("R312: a stop because of the code leaves the next resume to look at the copy that was read, not at the one before", async () => {
    const x = await setup({ name: "analyzer" });
    const { text, git } = onFeature(x);
    resetFake(x, { name: "analyzer", flows: flowsOf(x), steps: { "batch-0": ["exit"] } });
    const first = await run(x, writeSession(x, 1, { branch: "feature", write: text }));
    expect(first.codeState!.basis).toBe("temp_worktree");
    // The branch is now checked out, with a change that is not committed in a file the session did not write: the next
    // run reads the copy itself.
    git("checkout", "-q", "feature");
    appendFileSync(join(x.shop.api, OTHER_FILE), "// not committed\n");
    expect((await preview(x.runner, first.id)).changedFiles).toEqual([]);
    resetFake(x, { name: "analyzer" });
    const second = await resume(x, first.id);
    expect(second).toMatchObject({ failureCode: "code_changed" });
    expect((await preview(x.runner, second.id)).changedFiles.map((f) => f.path)).toEqual([OTHER_FILE]);
    expect((await resume(x, second.id)).status).toBe("completed");
  });

  it("R309: a git that fails is an error, not a file that is gone", async () => {
    const files = [{ repoKey: "a", path: "x.ts" }];
    const x = await setup({ name: "analyzer" });
    const commit = (rev: string) => hashFiles(files, new Map([["a", { kind: "commit" as const, repoPath: x.shop.api, rev }]]), x.t.env);
    expect(await commit("HEAD")).toEqual([{ ...files[0], sha1: null }]);
    await expect(commit("refs/heads/nowhere")).rejects.toMatchObject({ code: "GIT_LS_TREE" });
  });

  it("R312: a change after the start stops the run before any call, and the next resume shows it", async () => {
    const { x, first } = await stopped();
    resetFake(x, { name: "analyzer", versionDelayMs: 1200 });
    const p = await preview(x.runner, first.id);
    const r = await x.runner.resume(first.id, p.codeVersion);
    if (!r.ok) throw new Error(r.error);
    appendFileSync(join(x.shop.api, API_FILE), "// changed while it started\n");
    await settle(x.runner);
    const second = x.runner.get(r.run.id)!;
    expect(second).toMatchObject({ status: "failed", failureCode: "code_changed", failureDetail: `바뀐 파일: ${API_FILE}`, stoppedPhase: "preparing_code", resume: { doneCalls: 2, remainingCalls: 2 } });
    expect(startedCalls(x)).toEqual([]);
    expect((await preview(x.runner, second.id)).changedFiles.map((f) => f.path)).toEqual([API_FILE]);
    resetFake(x, { name: "analyzer" });
    expect((await resume(x, second.id)).status).toBe("completed");
  });

  it("R309, R312: files read in a temporary worktree are compared on the session's branch, and no path of that worktree is kept", async () => {
    const x = await setup({ name: "analyzer" });
    const { text } = onFeature(x);
    const sessionId = writeSession(x, 3, { branch: "feature", write: text }); // 4 activities, 2 batches

    resetFake(x, { name: "analyzer", flows: flowsOf(x), steps: { "batch-0": ["hang"] } });
    const r = await x.runner.start({ workspaceId: x.workspaceId, sessionId });
    if (!r.ok) throw new Error(r.error);
    expect(await waitFor(() => startedCalls(x).includes("batch-0"), 15_000, 20)).toBe(true);
    await x.runner.cancel(r.run.id);
    const worktree = join(x.dataDir.worktrees, `${r.run.id}-0`);
    expect(readFakeClaudeLast(x.t)!.argv).toContain(worktree);
    expect((await preview(x.runner, r.run.id)).changedFiles).toEqual([]);

    // The next run gets another worktree, named here by the answer of its batch 0; then the run stops in batch 1.
    resetFake(x, { name: "analyzer" });
    const next = await x.runner.resume(r.run.id, (await preview(x.runner, r.run.id)).codeVersion);
    if (!next.ok) throw new Error(next.error);
    const edit = { kind: "edit", targets: [{ repo: x.shop.api, path: join(x.dataDir.worktrees, `${next.run.id}-0`, API_FILE) }] };
    setFakeScenario(x.t, { name: "analyzer", batchActivities: { 2: edit }, steps: { "batch-1": ["exit"] } });
    await settle(x.runner);
    const second = x.runner.get(next.run.id)!;
    expect(second).toMatchObject({ status: "failed", resume: { doneCalls: 2, remainingCalls: 1 } });
    expect(JSON.stringify(x.db.prepare("SELECT result_json FROM analysis_partial_batches").all())).not.toContain(x.dataDir.worktrees);

    resetFake(x, { name: "analyzer" });
    const third = await resume(x, second.id);
    expect(third).toMatchObject({ status: "completed", codeState: { basis: "temp_worktree" } });
    const output = third.output as { activities: { seq: number; targets: { path: string }[] }[] };
    expect(output.activities.find((a) => a.seq === 2)!.targets).toEqual([{ repo: apiKey(x), path: join(x.shop.api, API_FILE) }]);
    expect(third.sessionSnapshot!.fileEdits.map((e) => e.path)).toEqual([join(x.shop.api, API_FILE)]);
  });

  it("R355: a cancel does not wait for the git that lists the files of a branch, and says nothing of it", async () => {
    const lines: string[] = [];
    const x = await setup({ name: "analyzer" }, { log: (l) => lines.push(l) });
    const { text } = onFeature(x);
    resetFake(x, { name: "analyzer", flows: flowsOf(x), steps: { "batch-0": ["exit"] } });
    const first = await run(x, writeSession(x, 1, { branch: "feature", write: text }));
    expect(first.codeState!.basis).toBe("temp_worktree");
    const { codeVersion } = await preview(x.runner, first.id);
    const asked = join(x.t.home, "asked");
    const git = execFileSync("/bin/sh", ["-c", "command -v git"], { env: x.t.env, encoding: "utf8" }).trim();
    // The start asks the same of the branch; the run asks it of the commit it prepared.
    writeFileSync(join(x.t.fakeBin, "git"), `#!/bin/sh\ncase "$*" in *ls-tree*refs/heads/*) ;; *ls-tree*) echo x > '${asked}'; exec sleep 20;; esac\nexec '${git}' "$@"\n`, { mode: 0o755 });
    lines.length = 0;
    const r = await x.runner.resume(first.id, codeVersion);
    if (!r.ok) throw new Error(r.error);
    expect(await waitFor(() => existsSync(asked), 15_000, 20)).toBe(true);
    const at = Date.now();
    await x.runner.cancel(r.run.id);
    expect(Date.now() - at).toBeLessThan(5000);
    expect([x.runner.get(r.run.id)!.status, lines]).toEqual(["cancelled", []]);
  });

  it("R309: a new commit on the session's branch shows as a changed file", async () => {
    const x = await setup({ name: "analyzer" });
    const { text, git } = onFeature(x);
    resetFake(x, { name: "analyzer", flows: flowsOf(x), steps: { "batch-0": ["exit"] } });
    const first = await run(x, writeSession(x, 1, { branch: "feature", write: text }));
    expect(first.codeState!.basis).toBe("temp_worktree");
    git("checkout", "-q", "feature");
    git("rm", "-q", OTHER_FILE);
    git("commit", "-q", "-m", "drop the router");
    git("checkout", "-q", "main");
    expect((await preview(x.runner, first.id)).changedFiles).toMatchObject([{ path: OTHER_FILE, state: "missing" }]);
    // Without the branch the copy it was made from is read.
    git("branch", "-q", "-D", "feature");
    expect((await preview(x.runner, first.id)).changedFiles).toMatchObject([{ path: API_FILE, state: "changed" }]);
  });

  it("R308, R312, R313: the session is taken as it was read, whether it grew or its file is gone", async () => {
    const { x, sessionId, first } = await stopped();
    const file = first.sessionFile;
    const grown = readFileSync(file, "utf8").split("\n").filter((l) => l !== "");
    // Two more tool calls, as copies of the last pair of lines with their own ids.
    const uses = grown.filter((l) => l.includes('"tool_use"') || l.includes('"tool_result"')).slice(-2);
    for (const n of [1, 2]) for (const l of uses) appendFileSync(file, `${l.replace(/toolu_[A-Za-z0-9_-]+/g, `toolu_more_${n}`).replace(/"uuid":"[^"]+"/, `"uuid":"00000000-0000-4000-8000-00000000000${n}"`)}\n`);
    const p = await preview(x.runner, first.id);
    expect(p.newActivities).toBe(2);
    resetFake(x, { name: "analyzer", steps: { "batch-1": ["ok"], "batch-2": ["exit"] } });
    const second = await resume(x, first.id);
    expect(second.warnings).toContain("앞 분석 뒤에 이어진 작업 2개는 이 분석에 없습니다.");

    renameSync(file, `${file}.gone`);
    resetFake(x, { name: "analyzer" });
    expect((await preview(x.runner, second.id)).newActivities).toBe(0);
    const third = await resume(x, second.id);
    expect(third).toMatchObject({ status: "completed", sessionId });
    expect(third.warnings.filter((w) => w.startsWith("앞 분석 뒤에"))).toEqual([]);
    expect(third.sessionSnapshot!.activities).toHaveLength(5);
  });

  it("R303: a new analysis takes the place of what was kept once it has its own flow, not before", async () => {
    const { x, sessionId, first } = await stopped();
    resetFake(x, { name: "analyzer", steps: { flow: ["auth"] } });
    const early = await run(x, sessionId);
    expect(early).toMatchObject({ failureCode: "auth_failed", resume: null });
    expect(x.runner.get(first.id)!.resume).toEqual({ doneCalls: 2, remainingCalls: 2 });
    resetFake(x, { name: "analyzer", steps: { "batch-0": ["exit"] } });
    const later = await run(x, sessionId);
    expect(later.resume).toEqual({ doneCalls: 1, remainingCalls: 3 });
    expect(x.runner.get(first.id)!.resume).toBeNull();
    expect(partialRuns(x)).toEqual([later.id]);
  });

  it("R305: answers that cannot be merged are not kept", async () => {
    const { x, first } = await stopped();
    vi.mocked(mergeAnalysisResults).mockRejectedValueOnce(new MergeError("x"));
    const second = await resume(x, first.id);
    expect(second).toMatchObject({ status: "failed", failureCode: "schema_mismatch", resume: null });
    expect(partialRuns(x)).toEqual([]);
  });

  it("R301, R303, R304: a database that takes no records and keeps no results does not stop the analysis", async () => {
    const logs: string[] = [];
    const x = await setup({ name: "analyzer", steps: { "batch-1": ["exit"] } }, { log: (l) => logs.push(l) });
    for (const t of ["analysis_calls", "analysis_partials"]) {
      x.db.exec(`CREATE TRIGGER refuse_${t} BEFORE INSERT ON ${t} BEGIN SELECT RAISE(ABORT, 'refused /secret'); END`);
    }
    const sessionId = writeSession(x, 3);
    expect(await run(x, sessionId)).toMatchObject({ status: "failed", failureCode: "process_exit", completedCalls: 2, resume: null });
    resetFake(x, { name: "analyzer" });
    expect((await run(x, sessionId)).status).toBe("completed");
    expect(new Set(logs)).toEqual(new Set(["analysis call record not saved ERR_SQLITE_ERROR", "analysis flow result not saved ERR_SQLITE_ERROR"]));
  });

  it("R307, R309, R310: what cannot be resumed", async () => {
    const { x, first } = await stopped();
    const version = "0".repeat(64);
    const missing = "00000000-0000-4000-8000-000000000000";
    expect(await x.runner.previewResume(missing)).toEqual({ ok: false, error: "analysis_not_found" });
    expect(await x.runner.resume(missing, version)).toEqual({ ok: false, error: "analysis_not_found" });

    // The repo of the flow is no longer registered.
    const { codeVersion } = await preview(x.runner, first.id);
    vi.spyOn(x.registry, "repos").mockReturnValue(x.registry.repos(x.workspaceId)!.filter((r) => r.key !== apiKey(x)));
    const without = { ok: false, error: "resume_unavailable" };
    expect(await x.runner.previewResume(first.id)).toEqual(without);
    expect(await x.runner.resume(first.id, codeVersion)).toEqual(without);
    vi.mocked(x.registry.repos).mockRestore();

    // Nor when only a batch names it.
    resetFake(x, { name: "analyzer", flows: flowsOf(x), steps: { "batch-1": ["exit"] }, batchActivities: { 1: { targets: [{ repo: x.shop.web, path: "src/x.ts" }] } } });
    const named = await run(x, first.sessionId);
    const webKey = x.registry.repos(x.workspaceId)!.find((r) => r.defaultCopyPath === x.shop.web)!.key;
    expect((await preview(x.runner, named.id)).doneCalls).toBe(2);
    vi.spyOn(x.registry, "repos").mockReturnValue(x.registry.repos(x.workspaceId)!.filter((r) => r.key !== webKey));
    expect(await x.runner.previewResume(named.id)).toEqual(without);
    vi.mocked(x.registry.repos).mockRestore();

    // The stored session cannot be read: nothing is kept that can never be used.
    x.db.prepare("UPDATE analysis_partials SET session_gz = ?").run(new Uint8Array([1, 2, 3]));
    expect(await x.runner.resume(named.id, codeVersion)).toEqual(without);
    expect(partialRuns(x)).toEqual([]);
    expect(x.runner.listByWorkspace(x.workspaceId)).toHaveLength(2);
    expect(x.runner.running).toBe(false);
  });

  it("R310: one start at a time, for its workspace; none once the server stops", async () => {
    const { x, sessionId, first } = await stopped();
    const { codeVersion } = await preview(x.runner, first.id);
    resetFake(x, { name: "analyzer", steps: { "batch-1": ["hang"] } });
    const [a, b, c] = await Promise.all([
      x.runner.resume(first.id, codeVersion),
      x.runner.resume(first.id, codeVersion),
      x.runner.start({ workspaceId: x.workspaceId, sessionId }),
    ]);
    if (!a.ok) throw new Error(a.error);
    expect(b).toEqual({ ok: false, error: "analysis_running", activeRunId: null, activeKind: null });
    expect(c).toEqual({ ok: false, error: "analysis_running", activeRunId: null, activeKind: null });
    expect(x.runner.slot.busyWith(x.workspaceId)).toBe(true);
    expect(await x.runner.resume(first.id, codeVersion)).toEqual({ ok: false, error: "analysis_running", activeRunId: a.run.id, activeKind: "analysis" });
    await x.runner.shutdown();
    expect(x.runner.get(a.run.id)).toMatchObject({ status: "cancelled", resume: { doneCalls: 2, remainingCalls: 2 } });
    expect(await x.runner.previewResume(a.run.id)).toEqual({ ok: false, error: "server_stopping" });
    expect(await x.runner.resume(a.run.id, codeVersion)).toEqual({ ok: false, error: "server_stopping" });
  });

  it("R310: a server that stops while a resume reads what was kept starts no run", async () => {
    const { x, first } = await stopped();
    const { codeVersion } = await preview(x.runner, first.id);
    const pending = x.runner.resume(first.id, codeVersion);
    await x.runner.shutdown();
    expect(await pending).toEqual({ ok: false, error: "server_stopping" });
    expect(x.runner.listByWorkspace(x.workspaceId)).toHaveLength(1);
    expect(partialRuns(x)).toEqual([first.id]);
  });

  it("R302: an estimate knows the time once a flow call and a batch call were timed", async () => {
    const x = await setup({ name: "analyzer" });
    const sessionId = writeSession(x, 3);
    const before = await x.runner.estimate(x.workspaceId, sessionId);
    expect(before).toMatchObject({ ok: true, estimate: { estimatedMs: null } });
    await run(x, sessionId);
    const after = await x.runner.estimate(x.workspaceId, sessionId);
    if (!after.ok) throw new Error(after.error);
    const ms = (kind: string): number => (x.db.prepare("SELECT AVG(duration_ms) AS ms FROM analysis_calls WHERE kind = ?").get(kind) as { ms: number }).ms;
    expect(after.estimate.estimatedMs).toBe(Math.round(ms("flow") + 2 * ms("batch")));
  });
});
