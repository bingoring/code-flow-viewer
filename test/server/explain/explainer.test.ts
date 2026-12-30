import { existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { JobSlot, type ActiveJob } from "../../../src/server/analysis/jobSlot";
import { Explainer, type ExplainerDeps } from "../../../src/server/explain/explainer";
import { EXPLAINER_VERSION } from "../../../src/server/explain/prompt";
import { getAnalysisRun } from "../../../src/server/store/analysisStore";
import { insertCall } from "../../../src/server/store/callStore";
import { countExplained, getExplainJob, listExplanations, stopUnfinishedExplainJobs } from "../../../src/server/store/explainStore";
import { listFlowsByRun, listFlowsBySession, loadFlowGraph } from "../../../src/server/store/mapStore";
import { computeStepVerdicts } from "../../../src/shared/flowVerdicts";
import type { ServerEvent } from "../../../src/shared/api";
import { edit, LIBRARY_STEPS, makeLibrary, RUN_ID } from "../../helpers/explainBench";
import { exampleGit } from "../../helpers/exampleRepos";
import { installFakeClaude, readFakeAnalyzerCalls, readFakeClaudeLast, setFakeScenario, type FakeScenario } from "../../helpers/fakeClaude";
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

const DUE = { how: "빌린 날에 대출 기간을 더하고, 쉬는 날이면 다음 여는 날로 미룬다.", notes: [{ line: 4, text: "`last`는 미루기 전의 반납일이다." }] };

function setup(scenario: Partial<FakeScenario> = {}, deps: Partial<ExplainerDeps> = {}, library: Parameters<typeof makeLibrary>[2] = {}) {
  installFakeClaude(t, { name: "analyzer", ...scenario });
  const x = makeLibrary(s, t, library);
  const events: { e: ServerEvent; terminal: boolean; busy: boolean; status: string | undefined }[] = [];
  const lines: string[] = [];
  const explainer = new Explainer({
    db: x.db,
    dataDir: x.dataDir,
    env: t.env,
    slot,
    claudeFallbacks: [],
    concurrency: 1,
    settings: { model: () => null },
    notify: (e, opts) => void events.push({ e, terminal: opts?.terminal === true, busy: slot.busy, status: getExplainJob(x.db, RUN_ID)?.status }),
    log: (l) => void lines.push(l),
    ...deps,
  });
  const job = () => getExplainJob(x.db, RUN_ID);
  const done = async (): Promise<void> => void (await slot.active?.promise);
  /** The names of the steps that have an explanation, in the order they are asked. */
  const explained = (): string[] => {
    const keys = new Set(x.flowIds.flatMap((id) => listExplanations(x.db, id)).map((e) => e.nodeKey));
    return LIBRARY_STEPS.map((n) => n.name).filter((name) => keys.has(x.keyOf(name)));
  };
  const calls = (): string[] => readFakeAnalyzerCalls(t).filter((c) => c.event === "start").map((c) => `${c.key}#${c.attempt}`);
  const recorded = () => (x.db.prepare("SELECT kind, batch_index, outcome, model FROM analysis_calls ORDER BY id").all() as { kind: string; batch_index: number; outcome: string; model: string | null }[]).map((r) => ({ ...r }));
  /** Nothing of the job is left on the disk. */
  const isClean = (): boolean => readdirSync(x.dataDir.runs).length === 0 && readdirSync(x.dataDir.worktrees).length === 0;
  return { x, explainer, events, lines, job, done, explained, calls, recorded, isClean };
}
const ALL = LIBRARY_STEPS.map((n) => n.name);

describe("explaining after an analysis (R465)", () => {
  it("explains every step of the run, six in the first call and two in the second, and then has left nothing behind", async () => {
    const b = setup({ explanations: { dueDate: DUE } }, {}, { model: "opus" });
    b.explainer.startAfter(RUN_ID);
    expect(slot.activeRun()).toEqual({ runId: RUN_ID, workspaceId: b.x.workspaceId, sessionId: "s", kind: "explain" });
    expect(b.job()).toMatchObject({ status: "running", flowId: null, model: "opus", totalCalls: 2, completedCalls: 0 });
    await b.done();
    expect(b.job()).toEqual({ runId: RUN_ID, flowId: null, status: "done", model: "opus", totalCalls: 2, completedCalls: 2, skipped: [], failureCode: null, failureDetail: null });
    expect(b.explained()).toEqual(ALL);
    expect(listExplanations(b.x.db, b.x.flowIds[0]!).find((e) => e.nodeKey === b.x.keyOf("dueDate"))).toEqual({ nodeKey: b.x.keyOf("dueDate"), ...DUE, sources: [], missing: [] });
    expect(b.x.db.prepare("SELECT DISTINCT explainer_version FROM node_explanations").all()).toEqual([{ explainer_version: EXPLAINER_VERSION }]);
    expect(b.recorded()).toEqual([0, 1].map((batch_index) => ({ kind: "explain", batch_index, outcome: "ok", model: "opus" })));
    expect([slot.busy, b.isClean(), b.lines]).toEqual([false, true, []]);
    // The run itself is as it was (R468).
    expect(getAnalysisRun(b.x.db, RUN_ID)).toMatchObject({ status: "completed", failureCode: null });
  });

  it("tells the screens after each call, and of the end once the slot is free and the row is written (R473)", async () => {
    const b = setup();
    b.explainer.startAfter(RUN_ID);
    await b.done();
    const ids = { runId: RUN_ID, workspaceId: b.x.workspaceId, sessionId: "s" };
    expect(b.events.filter((n) => n.e.kind === "analysis").map(({ e, terminal, busy, status }) => [e.data, terminal, busy, status])).toEqual([
      ...Array.from({ length: 3 }, () => [ids, false, true, "running"]), // planned, and two calls
      [ids, true, false, "done"],
    ]);
    expect(b.events.at(-1)).toMatchObject({ e: { kind: "status" }, busy: false });
  });

  it("calls claude in the workspace folder with the reading tools only, the model of the analysis and nothing of the session", async () => {
    let inputs: Record<string, unknown> = {};
    const b = setup({ explainDelayMs: 300 }, {}, { model: "opus" });
    b.explainer.startAfter(RUN_ID);
    const dir = join(b.x.dataDir.runs, `explain-${RUN_ID}`);
    expect(await waitFor(() => existsSync(join(dir, "steps-1.json")) && readFakeClaudeLast(t)?.stdin.includes("steps-1") === true, 10_000, 10)).toBe(true);
    inputs = Object.fromEntries(readdirSync(dir).map((f) => [f, JSON.parse(readFileSync(join(dir, f), "utf8"))]));
    await b.done();
    const last = readFakeClaudeLast(t)!;
    expect(last.cwd).toBe(b.x.root);
    expect(last.maxOutputTokens).toBe("64000");
    expect(last.argv[last.argv.indexOf("--model") + 1]).toBe("opus");
    expect(last.argv[last.argv.indexOf("--add-dir") + 1]).toBe(dir);
    expect(last.stdin).toContain(`${dir}/steps-1.json`);
    expect(Object.keys(inputs).sort()).toEqual(["flows.json", "repos.json", "steps-0.json", "steps-1.json"]);
    expect(inputs["steps-0.json"]).toEqual(
      LIBRARY_STEPS.slice(0, 6).map((n, i) => ({ id: i + 1, kind: n.kind, name: n.name, repo: n.repoKey, path: n.path, lineStart: n.lineStart, lineEnd: n.lineEnd, ...(n.role === null ? {} : { role: n.role }) })),
    );
    expect(inputs["repos.json"]).toEqual(["desk", "library"].map((repoKey) => ({ repoKey, displayName: repoKey, copyPath: b.x.repo[repoKey] })));
    expect(inputs["flows.json"]).toMatchObject([{ title: "반납일 정하기", steps: [{ name: "dueDate", role: "반납일을 정한다" }, {}, {}] }, { title: "연장 규칙" }]);
  });

  it("does nothing for a run without a step to explain, for one that is unknown, and when the server stops or a job is in progress", async () => {
    const b = setup();
    b.explainer.startAfter("unknown");
    expect(b.job()).toBeNull();
    const other: ActiveJob = { kind: "analysis", runId: "other", workspaceId: 1, sessionId: "s", controller: new AbortController(), promise: Promise.resolve() };
    slot.take(other);
    b.explainer.startAfter(RUN_ID);
    expect([b.job(), slot.active]).toEqual([null, other]);
    slot.release(other);
    b.explainer.startAfter(RUN_ID);
    await b.done();
    const before = b.calls();
    b.explainer.startAfter(RUN_ID); // everything is explained
    expect(slot.busy).toBe(false);
    b.x.db.exec("DELETE FROM node_explanations");
    await slot.shutdown();
    b.explainer.startAfter(RUN_ID);
    expect([slot.busy, b.calls(), b.job()!.status]).toEqual([false, before, "done"]);
  });

  it("explains on the commit that the run read when that was a temporary copy, and removes the copy it makes", async () => {
    const b = setup({}, {}, { state: { library: { usedTempWorktree: true, copyPath: "/gone/r-0" } } });
    edit(b.x.repo.library!, "src/due.ts");
    exampleGit(b.x.repo.library!, ["commit", "-qam", "later"], t.env);
    b.explainer.startAfter(RUN_ID);
    await b.done();
    expect([b.job()!.status, b.explained(), b.isClean()]).toEqual(["done", ALL, true]);
  });
});

describe("what a call answers (R467)", () => {
  const answer = (steps: unknown[]) => ({ "explain-0": { steps } });

  it("leaves a step without an answer for later, and takes no answer on a step that was not asked or that has two", async () => {
    const b = setup({ explainRaw: answer([{ id: 1 }, { id: 2, how: "하나" }, { id: 2, how: "둘" }, { id: 9 }, { id: 3, how: DUE.how }]) });
    b.explainer.startAfter(RUN_ID);
    await b.done();
    expect(b.explained()).toEqual(["saveClosedDays", "dueDate", "rule4", "rule5"]);
    expect(b.job()).toMatchObject({ status: "done", completedCalls: 2 });
    expect(countExplained(b.x.db, RUN_ID, null)).toEqual({ total: 8, done: 4, skipped: 0 });
  });

  it("stores no one-word answer, and leaves the step for later", async () => {
    const b = setup({ explainRaw: answer([{ id: 1, how: "x" }, { id: 3, how: DUE.how }]) });
    b.explainer.startAfter(RUN_ID);
    await b.done();
    expect(b.explained()).toEqual(["dueDate", "rule4", "rule5"]);
  });

  it("calls once more after an answer on none of its steps, and fails when the second is no better, though the other calls go on", async () => {
    const b = setup({ steps: { "explain-0": ["mismatch", "bad"] } });
    b.explainer.startAfter(RUN_ID);
    await b.done();
    expect(b.calls()).toEqual(["explain-0#0", "explain-0#1", "explain-1#0"]);
    expect(b.recorded().map((r) => r.outcome)).toEqual(["schema_mismatch", "schema_mismatch", "ok"]);
    expect(b.job()).toMatchObject({ status: "failed", failureCode: "incomplete_output", completedCalls: 1 });
    expect(b.explained()).toEqual(["rule4", "rule5"]);
    expect(getAnalysisRun(b.x.db, RUN_ID)!.status).toBe("completed");
  });

  it("calls once more after the time limit", async () => {
    const b = setup({ steps: { "explain-0": ["hang"] } }, { callMs: 1500 });
    b.explainer.startAfter(RUN_ID);
    await b.done();
    expect(b.calls()).toEqual(["explain-0#0", "explain-0#1", "explain-1#0"]);
    expect([b.job()!.status, b.explained()]).toEqual(["done", ALL]);
  });

  it("stops at a failure that the other calls would have as well, keeps what is written and says why", async () => {
    const b = setup({ steps: { "explain-1": ["usage"] } });
    b.explainer.startAfter(RUN_ID);
    await b.done();
    expect(b.job()).toMatchObject({ status: "failed", failureCode: "usage_limit", completedCalls: 1, totalCalls: 2 });
    expect(b.explained()).toEqual(ALL.slice(0, 6));
    expect([slot.busy, b.isClean()]).toEqual([false, true]);
  });

  it("fails when an answer cannot be saved, and names no text of the answer", async () => {
    const b = setup({ explanations: { dueDate: DUE } });
    b.x.db.exec("CREATE TRIGGER no BEFORE INSERT ON node_explanations BEGIN SELECT RAISE(ABORT, 'full'); END");
    b.explainer.startAfter(RUN_ID);
    await b.done();
    expect(b.job()).toMatchObject({ status: "failed", failureCode: "process_exit", completedCalls: 0 });
    expect(b.lines.join("\n")).toContain("explaining call failed unexpectedly");
    expect(b.lines.join("\n") + b.job()!.failureDetail).not.toContain("빌린");
    expect([slot.busy, b.isClean()]).toEqual([false, true]);
  });
});

describe("a call that is counted (R491)", () => {
  it("is not made when it cannot be written down", async () => {
    const record = (): never => {
      throw Object.assign(new Error("private text"), { code: "ENOSPC" });
    };
    const b = setup({}, { attempts: 1, record });
    b.explainer.startAfter(RUN_ID);
    await b.done();
    expect([b.calls(), b.job()!.status, b.job()!.completedCalls]).toEqual([[], "failed", 0]);
    expect(b.lines.join("\n") + b.job()!.failureDetail).not.toContain("private");
  });
});

describe("the end of a job", () => {
  it("is written once more when it could not be, so that the screens do not wait for a job that is over", async () => {
    const b = setup();
    b.x.db.exec("CREATE TRIGGER no BEFORE UPDATE OF status ON explain_jobs BEGIN SELECT RAISE(ABORT, 'full'); END");
    b.explainer.startAfter(RUN_ID);
    const ended = b.done();
    expect(await waitFor(() => b.lines.length > 0, 10_000, 10)).toBe(true);
    expect([b.job()!.status, slot.busy]).toEqual(["running", true]);
    b.x.db.exec("DROP TRIGGER no");
    await ended;
    expect([b.job()!.status, slot.busy, b.lines.length]).toEqual(["done", false, 1]);
    expect(b.lines[0]).toMatch(/^explaining end not saved /);
  });

  it("R464: the run, its flows and the verdicts are the same before it and after it, whether it fails, is stopped or is cut off", async () => {
    const b = setup({ explanations: { dueDate: DUE }, steps: { "explain-1": ["auth", "hang"] } });
    const shown = () => {
      const { db, flowIds, workspaceId } = b.x;
      const flows = flowIds.map((id) => loadFlowGraph(db, id)!);
      return JSON.stringify([flows, flows.map((f) => computeStepVerdicts(f)), listFlowsByRun(db, RUN_ID), listFlowsBySession(db, workspaceId, "s"), getAnalysisRun(db, RUN_ID)]);
    };
    const before = shown();
    b.explainer.startAfter(RUN_ID);
    await b.done();
    expect([b.job()!.status, b.explained().includes("dueDate")]).toEqual(["failed", true]);
    expect(shown()).toBe(before);

    b.x.db.exec("DELETE FROM node_explanations");
    b.explainer.startAfter(RUN_ID);
    expect(await waitFor(() => b.calls().includes("explain-1#1"), 10_000, 10)).toBe(true);
    expect(await b.explainer.stop(RUN_ID)).toBe(true);
    expect([b.job()!.status, b.explained().includes("dueDate")]).toEqual(["stopped", true]);
    expect(shown()).toBe(before);

    b.x.db.exec("UPDATE explain_jobs SET status = 'running', finished_at = NULL");
    expect(stopUnfinishedExplainJobs(b.x.db, "t")).toHaveLength(1);
    expect([b.job()!.failureCode, shown()]).toEqual(["server_restart", before]);
  });
});

describe("a file that is not as the run read it (R452, R459)", () => {
  it("leaves its steps out before the calls, and calls nobody when there is no other", async () => {
    const b = setup();
    edit(b.x.repo.library!, "src/due.ts");
    rmSync(join(b.x.repo.library!, "src/rule5.ts"));
    b.explainer.startAfter(RUN_ID);
    await b.done();
    expect(b.job()).toMatchObject({ status: "done", totalCalls: 1, completedCalls: 1 });
    expect(b.job()!.skipped).toEqual(["dueDate", "rule5"].map((n) => ({ nodeId: b.x.idOf(n), reason: "file_changed" })));
    expect(b.explained()).toEqual(ALL.filter((n) => n !== "dueDate" && n !== "rule5"));

    b.explainer.startAfter(RUN_ID);
    expect(slot.busy).toBe(true);
    await b.done();
    expect([b.calls(), b.job()!.status, b.job()!.totalCalls]).toEqual([["explain-0#0"], "done", 0]);
  });

  it("throws the answer away when the file changes during the call", async () => {
    const b = setup({ explanations: { dueDate: DUE } });
    const file = join(b.x.repo.library!, "src/due.ts");
    setFakeScenario(t, { name: "analyzer", explanations: { dueDate: DUE }, editsDuringExplain: { [file]: `// changed\n${readFileSync(file, "utf8")}` } });
    b.explainer.startAfter(RUN_ID);
    await b.done();
    expect(b.explained()).toEqual(ALL.filter((n) => n !== "dueDate"));
    expect(b.job()).toMatchObject({ status: "done", skipped: [{ nodeId: b.x.idOf("dueDate"), reason: "file_changed" }] });
  });
});

describe("before the first call", () => {
  const failsWith = async (b: ReturnType<typeof setup>, detail: RegExp): Promise<void> => {
    b.explainer.startAfter(RUN_ID);
    await b.done();
    expect(b.job()).toMatchObject({ status: "failed", failureCode: "start_check_failed" });
    expect(b.job()!.failureDetail).toMatch(detail);
    expect([b.calls(), slot.busy, b.isClean()]).toEqual([[], false, true]);
  };

  it("fails without a claude, with one that is too old, and without the workspace folder", async () => {
    const b = setup();
    setFakeScenario(t, { name: "analyzer", version: "2.0.0" });
    await failsWith(b, /이상이 필요합니다/);
    rmSync(join(t.fakeBin, "claude"));
    await failsWith(b, /찾지 못했습니다/);
    rmSync(b.x.root, { recursive: true });
    await failsWith(b, /작업 폴더가 없습니다/);
  });

  it("fails when a registered repo holds the data folder", async () => {
    const b = setup();
    b.x.register({ ...b.x.repo, home: t.home });
    await failsWith(b, /데이터 폴더/);
  });

  it("makes no copy before what an earlier server left is gone, and a stop does not wait for that (R387)", async () => {
    const b = setup({}, { cleared: new Promise(() => {}) });
    b.explainer.startAfter(RUN_ID);
    await new Promise((r) => setTimeout(r, 400));
    expect([slot.busy, b.job()!.status, b.calls()]).toEqual([true, "running", []]);
    expect(await b.explainer.stop(RUN_ID)).toBe(true);
    expect([slot.busy, b.job()!.status]).toEqual([false, "stopped"]);
  });
});

describe("the stop and the button", () => {
  it("R469: a stop ends the call in progress, keeps what is written, and the button goes on with the rest", async () => {
    const b = setup({ steps: { "explain-1": ["hang"] } });
    b.explainer.startAfter(RUN_ID);
    expect(await waitFor(() => b.calls().length === 2, 15_000, 20)).toBe(true);
    const pid = readFakeAnalyzerCalls(t).at(-1)!.pid;
    expect(await b.explainer.stop("another run")).toBe(false);
    expect(await b.explainer.stop(RUN_ID)).toBe(true);
    expect(b.job()).toMatchObject({ status: "stopped", failureCode: null, failureDetail: null, completedCalls: 1 });
    expect(await waitFor(() => !alive(pid), 5000, 20)).toBe(true);
    expect([b.explained(), slot.busy, b.isClean()]).toEqual([ALL.slice(0, 6), false, true]);
    expect(await b.explainer.stop(RUN_ID)).toBe(false);

    const second = b.x.flowIds[1]!;
    const { estimate } = okOf(await b.explainer.estimate(second));
    expect(estimate).toMatchObject({ steps: 2, calls: 1 });
    expect(await b.explainer.start(second, 1)).toEqual({ ok: true, runId: RUN_ID });
    expect(b.job()).toMatchObject({ status: "running", flowId: second, totalCalls: 1, completedCalls: 0 });
    await b.done();
    expect([b.job()!.status, b.explained()]).toEqual(["done", ALL]);
    expect(await b.explainer.start(second, 1)).toEqual({ ok: false, error: "nothing_to_explain" });
  });

  it("R475: the estimate counts the steps of the flow, tells why others are left out, and writes nothing", async () => {
    const b = setup({}, { settings: { model: () => "sonnet" } });
    edit(b.x.repo.library!, "src/due.ts");
    b.x.register({ library: b.x.repo.library! });
    const { estimate } = okOf(await b.explainer.estimate(b.x.flowIds[0]!));
    expect(estimate).toEqual({ steps: 1, calls: 1, durationMs: null, fromBatches: false, skipped: { file_changed: 1, commit_gone: 0, repo_missing: 1 }, model: "sonnet" });
    expect(await b.explainer.estimate(999)).toEqual({ ok: false, error: "flow_not_found" });
    expect([b.job(), b.calls(), b.isClean()]).toEqual([null, [], true]);
  });

  it("R472: the time comes from the calls of the model that the button uses", async () => {
    const b = setup({}, { settings: { model: () => "sonnet" } });
    const call = (kind: "batch" | "explain", model: string, durationMs: number): void =>
      insertCall(b.x.db, { runId: RUN_ID, kind, batchIndex: 0, outcome: "ok", durationMs, finishedAt: "t", model });
    call("batch", "sonnet", 40_000);
    call("explain", "opus", 90_000);
    expect(okOf(await b.explainer.estimate(b.x.flowIds[1]!)).estimate).toMatchObject({ calls: 1, durationMs: 40_000, fromBatches: true });
    call("explain", "sonnet", 60_000);
    expect(okOf(await b.explainer.estimate(b.x.flowIds[1]!)).estimate).toMatchObject({ durationMs: 60_000, fromBatches: false });
  });

  it("R476: starts nothing when it takes more calls than was said, for an unknown flow, or while a job is in progress", async () => {
    const b = setup({ explainDelayMs: 500 }, { settings: { model: () => "sonnet" } });
    const flow = b.x.flowIds[0]!;
    const refused = await b.explainer.start(flow, 0);
    expect(refused).toMatchObject({ ok: false, error: "confirmation_required", estimate: { steps: 3, calls: 1 } });
    expect(await b.explainer.start(999, 1)).toEqual({ ok: false, error: "flow_not_found" });
    expect([b.job(), slot.busy]).toEqual([null, false]);

    const [first, second] = await Promise.all([b.explainer.start(flow, 1), b.explainer.start(b.x.flowIds[1]!, 9)]);
    expect(first).toEqual({ ok: true, runId: RUN_ID });
    expect(second).toEqual({ ok: false, error: "analysis_running", activeRunId: null, activeKind: null });
    expect(await b.explainer.start(flow, 1)).toEqual({ ok: false, error: "analysis_running", activeRunId: RUN_ID, activeKind: "explain" });
    await b.done();
    expect([b.explained(), b.recorded()[0]!.model]).toEqual([["saveClosedDays", "openDays.next", "dueDate"], "sonnet"]);
    await slot.shutdown();
    expect(await b.explainer.start(b.x.flowIds[1]!, 9)).toEqual({ ok: false, error: "server_stopping" });
  });

  it("R475, R453: a commit that is there is enough for the estimate, and no copy is made for it", async () => {
    const b = setup({}, {}, { state: { library: { usedTempWorktree: true, copyPath: "/gone/r-0" } } });
    edit(b.x.repo.library!, "src/due.ts");
    expect(okOf(await b.explainer.estimate(b.x.flowIds[0]!)).estimate).toMatchObject({ steps: 3, skipped: { file_changed: 0 } });
    expect(b.isClean()).toBe(true);
  });
});

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
function okOf<T extends { ok: boolean }>(r: T): Extract<T, { ok: true }> {
  if (!r.ok) throw new Error(JSON.stringify(r));
  return r as Extract<T, { ok: true }>;
}
