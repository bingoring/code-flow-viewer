import { describe, it, expect, afterEach, vi } from "vitest";
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { API_FILE, makeBench, resetFake, settle, writeSession, type Bench } from "../../helpers/analysisBench";
import { scratch } from "../../helpers/scratch";
import type { TestHome } from "../../helpers/testHome";
import { installFakeClaude, readFakeAnalyzerCalls, readFakeClaudeLast, type FakeScenario } from "../../helpers/fakeClaude";
import { SessionBuilder } from "../../helpers/sessionBuilder";
import { waitFor } from "../../helpers/wait";
import { dataDirPaths, ensureDataDir, type DataDir } from "../../../src/server/dataDir";
import { migrate, openDatabase } from "../../../src/server/store/db";
import { listAnalysisRuns, listAnalysisRunSummaries } from "../../../src/server/store/analysisStore";
import { listFlowsByRun, saveVerifiedRun } from "../../../src/server/store/mapStore";
import type { ActiveJob } from "../../../src/server/analysis/jobSlot";
import { removeTempCopy } from "../../../src/server/analysis/worktree";
import { verifyRun } from "../../../src/server/verify/verifier";
import { SessionIndex } from "../../../src/server/sessions/sessionIndex";
import { WorkspaceRegistry } from "../../../src/server/workspaces/registry";
import { AnalysisRunner, type AnalysisRunnerDeps } from "../../../src/server/analysis/runner";
import { ANALYZER_VERSION } from "../../../src/server/analysis/prompts";
import { MergeError, mergeAnalysisResults } from "../../../src/server/analysis/merge";
import { scanSession } from "../../../src/server/sessions/readSession";
import { buildFileEdits } from "../../../src/server/sessions/fileEdits";
import { getModelSetting, setModelSetting } from "../../../src/server/store/settingsStore";
import { listOutsideCopies } from "../../../src/server/store/workspaceStore";
import { toDetail } from "../../../src/server/http/analysisRoutes";
import type { GitResult } from "../../../src/server/git/git";
import type { ServerEvent } from "../../../src/shared/api";
import type { DatabaseSync } from "node:sqlite";

// The real verifier, wrapped so a test can see what the runner passed it.
vi.mock("../../../src/server/verify/verifier", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../src/server/verify/verifier")>();
  return { ...actual, verifyRun: vi.fn(actual.verifyRun) };
});

vi.mock("../../../src/server/analysis/worktree", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../src/server/analysis/worktree")>();
  return { ...actual, removeTempCopy: vi.fn(actual.removeTempCopy) };
});

// Pausable session scan (R199, R201): the runner is its only caller outside readSession.ts.
vi.mock("../../../src/server/sessions/readSession", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../src/server/sessions/readSession")>();
  return { ...actual, scanSession: vi.fn(actual.scanSession) };
});

// R205: the reading_session stage can be held, and the merge made to fail.
vi.mock("../../../src/server/sessions/fileEdits", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../src/server/sessions/fileEdits")>();
  return { ...actual, buildFileEdits: vi.fn(actual.buildFileEdits) };
});
vi.mock("../../../src/server/analysis/merge", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../src/server/analysis/merge")>();
  return { ...actual, mergeAnalysisResults: vi.fn(actual.mergeAnalysisResults) };
});

// R181: the order of the runner's progress writes and its notifications, while `on`.
const storeTrace = vi.hoisted(() => ({ on: false, lines: [] as string[] }));
vi.mock("../../../src/server/store/analysisStore", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../src/server/store/analysisStore")>();
  const traced =
    <A extends unknown[]>(label: (args: NoInfer<A>) => string, fn: (...a: A) => void) =>
    (...a: A): void => {
      fn(...a);
      if (storeTrace.on) storeTrace.lines.push(label(a));
    };
  return {
    ...actual,
    insertAnalysisRun: traced(() => "write insert", actual.insertAnalysisRun),
    updateAnalysisPhase: traced((a) => `write phase ${a[2]}`, actual.updateAnalysisPhase),
    updateAnalysisProgress: traced(() => "write progress", actual.updateAnalysisProgress),
  };
});

const s = scratch();
let t: TestHome | null = null;
let runner: AnalysisRunner | null = null;
afterEach(async () => {
  await runner?.shutdown();
  runner = null;
  t?.cleanup();
  t = null;
  s.cleanup();
});

const git = (cwd: string, env: NodeJS.ProcessEnv, ...args: string[]): string =>
  execFileSync("git", ["-C", cwd, "-c", "core.hooksPath=/dev/null", "-c", "commit.gpgsign=false", ...args], {
    env: {
      ...env,
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_AUTHOR_NAME: "Example",
      GIT_AUTHOR_EMAIL: "example@example.com",
      GIT_COMMITTER_NAME: "Example",
      GIT_COMMITTER_EMAIL: "example@example.com",
    },
    encoding: "utf8",
    stdio: "pipe",
  });

async function setup(scenario: FakeScenario, opts: Partial<AnalysisRunnerDeps> = {}): Promise<Bench> {
  const x = await makeBench(s, scenario, opts);
  t = x.t;
  runner = x.runner;
  return x;
}

const pidAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** Most calls (by key) that were running at once, from the start/end log. */
function peakOverlap(events: { key: string; event: string }[], prefix: string): number {
  let cur = 0;
  let peak = 0;
  for (const e of events) {
    if (!e.key.startsWith(prefix)) continue;
    cur += e.event === "start" ? 1 : -1;
    peak = Math.max(peak, cur);
  }
  return peak;
}

describe("AnalysisRunner", () => {
  it("R97/R99: runs 1 flow call + N concurrent batch calls and stores completed snapshot + output", async () => {
    const flows = [
      {
        title: "주문 생성",
        sessionTaskIndex: 0,
        steps: [{ ref: "s1", node: { repo: "", kind: "function", locator: "app", name: "app", path: API_FILE, lineStart: 1, lineEnd: 2, inputs: [], outputs: [] } }],
        links: [],
        entries: [{ step: "s1", basis: "none" }],
      },
    ];
    const x = await setup({ name: "analyzer", batchDelayMs: 400 }, { batchSize: 2, concurrency: 2 });
    // The node names the api repo by its copy path; the runner must normalize it to the repoKey.
    flows[0]!.steps[0]!.node.repo = x.shop.api;
    resetFake(x, { name: "analyzer", batchDelayMs: 400, flows });
    const sessionId = writeSession(x, 5);

    const started = await x.runner.start({ workspaceId: x.workspaceId, sessionId });
    if (!started.ok) throw new Error(`start failed: ${started.error}`);
    expect(started.run).toMatchObject({ status: "queued", sessionId, batchSize: 2, concurrency: 2, analyzerVersion: ANALYZER_VERSION, model: null });
    expect(x.runner.slot.active?.runId).toBe(started.run.id);
    await settle(x.runner);

    const row = x.runner.get(started.run.id)!;
    expect(row).toMatchObject({ status: "completed", failureCode: null, failureDetail: null, totalCalls: 4, completedCalls: 4, toolCalls: 4, pgids: [] });
    expect(Number.isInteger(row.durationMs)).toBe(true);
    expect(row.codeState!.basis).toBe("session_copy");
    const apiKey = x.registry.repos(x.workspaceId)!.find((r) => r.defaultCopyPath === x.shop.api)!.key;
    const output = row.output as { flows: { steps: { node: { repo: string } }[] }[]; activities: { seq: number }[]; truncatedFields: unknown[] };
    expect(output.flows[0]!.steps[0]!.node.repo).toBe(apiKey);
    expect(output.activities.map((a) => a.seq)).toEqual([1, 2, 3, 4, 5]);
    expect(row.sessionSnapshot!.activities).toHaveLength(5);
    expect(row.sessionSnapshot!.summary.id).toBe(sessionId);
    expect(x.runner.listByWorkspace(x.workspaceId).map((r) => r.id)).toEqual([started.run.id]);

    // One flow call first, then three batch calls with at most two at a time.
    const calls = readFakeAnalyzerCalls(x.t);
    const starts = calls.filter((c) => c.event === "start");
    expect(starts.map((c) => c.key).sort()).toEqual(["batch-0", "batch-1", "batch-2", "flow"]);
    expect(starts[0]!.key).toBe("flow");
    expect(calls.findIndex((c) => c.key === "flow" && c.event === "end")).toBeLessThan(calls.findIndex((c) => c.key.startsWith("batch")));
    expect(peakOverlap(calls, "batch-")).toBe(2);

    // R92: cwd is the workspace root, the run folder is an --add-dir, the data folder root never is.
    const last = readFakeClaudeLast(x.t)!;
    const runDir = join(x.dataDir.runs, started.run.id);
    expect(last.cwd).toBe(x.base);
    expect(last.argv[last.argv.indexOf("--add-dir") + 1]).toBe(runDir);
    expect(last.argv).not.toContain(x.dataDir.root);
    expect(last.argv).not.toContain("--model");
    expect(last.maxOutputTokens).toBe("64000");
    expect(existsSync(runDir)).toBe(false);
  });

  it("R97, R299, R300: retries a mismatched batch once, and fails with incomplete_output on the second mismatch after the other batches are done", async () => {
    // (1) one mismatch, then a good answer: the run completes and only that batch was called twice.
    const x = await setup({ name: "analyzer", steps: { "batch-1": ["mismatch", "ok"] } }, { batchSize: 2, concurrency: 2 });
    const sessionId = writeSession(x, 4);
    const a = await x.runner.start({ workspaceId: x.workspaceId, sessionId });
    if (!a.ok) throw new Error(a.error);
    await settle(x.runner);
    expect(x.runner.get(a.run.id)).toMatchObject({ status: "completed", completedCalls: 3, totalCalls: 3 });
    const startsA = readFakeAnalyzerCalls(x.t).filter((c) => c.event === "start").map((c) => `${c.key}#${c.attempt}`).sort();
    expect(startsA).toEqual(["batch-0#0", "batch-1#0", "batch-1#1", "flow#0"]);

    // (2) batch 0 mismatches twice: batch 1, slower, is still taken to its end, and then the run fails.
    resetFake(x, { name: "analyzer", batchDelayMs: 300, steps: { "batch-0": ["mismatch", "mismatch"] } });
    const b = await x.runner.start({ workspaceId: x.workspaceId, sessionId });
    if (!b.ok) throw new Error(b.error);
    await settle(x.runner);
    const row = x.runner.get(b.run.id)!;
    expect(row).toMatchObject({ status: "failed", failureCode: "incomplete_output", completedCalls: 2, output: null, sessionSnapshot: null, pgids: [] });
    expect(row.failureDetail).toMatch(/^묶음 0/);
    const calls = readFakeAnalyzerCalls(x.t);
    expect(calls.filter((c) => c.event === "end").map((c) => `${c.key}#${c.attempt}`).sort()).toEqual(["batch-0#0", "batch-0#1", "batch-1#0", "flow#0"]);
    expect(existsSync(join(x.dataDir.runs, b.run.id))).toBe(false);
  });

  it("R328: an API error stops the batches: none is asked again and none that is left is asked", async () => {
    const x = await setup({ name: "analyzer", steps: { "batch-0": ["overloaded"] } }, { batchSize: 2, concurrency: 1 });
    const r = await x.runner.start({ workspaceId: x.workspaceId, sessionId: writeSession(x, 5) });
    if (!r.ok) throw new Error(r.error);
    await settle(x.runner);
    expect(x.runner.get(r.run.id)).toMatchObject({ status: "failed", failureCode: "process_exit", failureDetail: "묶음 0 호출: API 오류(529): API Error: 529 overloaded" });
    expect(readFakeAnalyzerCalls(x.t).filter((c) => c.event === "start").map((c) => c.key)).toEqual(["flow", "batch-0"]);
  });

  it("R300: a failure that stops the run ends the other batches at once, without marking the run cancelled", async () => {
    const x = await setup({ name: "analyzer", steps: { "batch-0": ["usage"], "batch-1": ["hang"] } }, { batchSize: 2, concurrency: 2 });
    const sessionId = writeSession(x, 6);
    const startedAt = Date.now();
    const b = await x.runner.start({ workspaceId: x.workspaceId, sessionId });
    if (!b.ok) throw new Error(b.error);
    await settle(x.runner);
    expect(Date.now() - startedAt).toBeLessThan(15_000);
    const row = x.runner.get(b.run.id)!;
    expect(row).toMatchObject({ status: "failed", failureCode: "usage_limit", output: null, sessionSnapshot: null, pgids: [] });
    const calls = readFakeAnalyzerCalls(x.t).filter((c) => c.event === "start");
    expect(calls.map((c) => c.key)).not.toContain("batch-2");
    const sibling = calls.find((c) => c.key === "batch-1");
    if (sibling) expect(await waitFor(() => !pidAlive(sibling.pid), 10_000, 50)).toBe(true);
    expect(existsSync(join(x.dataDir.runs, b.run.id))).toBe(false);
  });

  it("R97/R98: drops an edit target outside every repo copy (no retry, run completes) and keeps an in-copy target", async () => {
    const x = await setup({ name: "analyzer" });
    const outside = join(s.realDir("cfv-outside-"), "notes.txt");
    resetFake(x, {
      name: "analyzer",
      batchActivities: {
        1: { kind: "edit", targets: [{ repo: x.shop.api, path: outside }] },
        2: { kind: "edit", targets: [{ repo: x.shop.api, path: "src/added.ts" }] },
      },
    });
    const sessionId = writeSession(x, 2);
    const r = await x.runner.start({ workspaceId: x.workspaceId, sessionId });
    if (!r.ok) throw new Error(r.error);
    await settle(x.runner);
    const row = x.runner.get(r.run.id)!;
    expect(row).toMatchObject({ status: "completed", failureCode: null });
    const apiKey = x.registry.repos(x.workspaceId)!.find((rp) => rp.defaultCopyPath === x.shop.api)!.key;
    const output = row.output as { activities: { seq: number; targets: { repo: string; path: string }[] }[] };
    expect(output.activities.map((a) => a.targets)).toEqual([[], [{ repo: apiKey, path: "src/added.ts" }]]);
    expect(row.sessionSnapshot!.fileEdits.map((e) => e.path)).toEqual([join(x.shop.api, "src/added.ts")]);
    expect(readFakeAnalyzerCalls(x.t).filter((c) => c.key === "batch-0" && c.event === "start")).toHaveLength(1);
  });

  it("R97: skips batch calls for 0-activity session", async () => {
    const x = await setup({ name: "analyzer" });
    const sessionId = writeSession(x, 0);
    const r = await x.runner.start({ workspaceId: x.workspaceId, sessionId });
    if (!r.ok) throw new Error(r.error);
    await settle(x.runner);
    const row = x.runner.get(r.run.id)!;
    expect(row).toMatchObject({ status: "completed", totalCalls: 1, completedCalls: 1 });
    expect(row.output).toEqual({ flows: [], activities: [], truncatedFields: [] });
    expect(readFakeAnalyzerCalls(x.t).filter((c) => c.event === "start").map((c) => c.key)).toEqual(["flow"]);
  });

  it("R99: prevents concurrent start even during async pre-check (starting lock) and requires confirmation above threshold", async () => {
    const x = await setup({ name: "analyzer", steps: { flow: ["hang"] } }, { batchSize: 1, confirmThreshold: 3 });
    const small = writeSession(x, 2); // 1 + 2 calls: no confirmation
    const large = writeSession(x, 3); // 1 + 3 calls > 3: confirmation

    // Both calls in one tick: the second is refused before the first finishes its pre-check.
    const p1 = x.runner.start({ workspaceId: x.workspaceId, sessionId: small });
    const p2 = x.runner.start({ workspaceId: x.workspaceId, sessionId: small });
    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r2).toEqual({ ok: false, error: "analysis_running", activeRunId: null, activeKind: null });
    if (!r1.ok) throw new Error(r1.error);
    expect(x.runner.running).toBe(true);
    expect(await x.runner.start({ workspaceId: x.workspaceId, sessionId: small })).toEqual({ ok: false, error: "analysis_running", activeRunId: r1.run.id, activeKind: "analysis" });
    await x.runner.cancel(r1.run.id);
    expect(x.runner.running).toBe(false);
    expect(x.runner.slot.active).toBeNull();

    // Unknown workspace / session.
    expect(await x.runner.start({ workspaceId: 999, sessionId: small })).toEqual({ ok: false, error: "workspace_not_found" });
    expect(await x.runner.start({ workspaceId: x.workspaceId, sessionId: "00000000-0000-4000-8000-000000000000" })).toEqual({ ok: false, error: "session_not_found" });

    // Above the threshold: no run is made without confirm.
    const before = listAnalysisRuns(x.db, x.workspaceId).length;
    const c = await x.runner.start({ workspaceId: x.workspaceId, sessionId: large });
    expect(c).toEqual({
      ok: false,
      error: "confirmation_required",
      estimate: { sessionId: large, activityCount: 3, batchSize: 1, estimatedBatches: 3, estimatedCalls: 4, confirmThreshold: 3, requiresConfirmation: true, estimatedMs: null },
    });
    expect(listAnalysisRuns(x.db, x.workspaceId)).toHaveLength(before);
    expect(x.runner.running).toBe(false);
    const ok = await x.runner.start({ workspaceId: x.workspaceId, sessionId: large, confirm: true, model: "sonnet" });
    if (!ok.ok) throw new Error(ok.error);
    expect(ok.run).toMatchObject({ model: "sonnet", status: "queued" });
    // The call log line is written after the fake records its argv; wait for this run's flow call by its pid.
    expect(await waitFor(() => x.runner.get(ok.run.id)!.pgids.length > 0, 15_000, 20)).toBe(true);
    const flowPid = x.runner.get(ok.run.id)!.pgids[0]?.pid;
    expect(await waitFor(() => readFakeAnalyzerCalls(x.t).some((e) => e.pid === flowPid && e.event === "start"), 15_000, 20)).toBe(true);
    const argv = readFakeClaudeLast(x.t)!.argv;
    expect(argv[argv.indexOf("--model") + 1]).toBe("sonnet");
    await x.runner.cancel(ok.run.id);
  });

  it("R83/R100: records auth_failed / usage_limit cleanly without saving output_json", async () => {
    const x = await setup({ name: "analyzer", steps: { flow: ["auth"] } });
    const sessionId = writeSession(x, 1);
    const a = await x.runner.start({ workspaceId: x.workspaceId, sessionId });
    if (!a.ok) throw new Error(a.error);
    await settle(x.runner);
    expect(x.runner.get(a.run.id)).toMatchObject({ status: "failed", failureCode: "auth_failed", output: null, sessionSnapshot: null, pgids: [] });
    expect(existsSync(join(x.dataDir.runs, a.run.id))).toBe(false);

    // A batch call that hits the usage limit fails the run with usage_limit; it is not retried.
    resetFake(x, { name: "analyzer", steps: { "batch-0": ["usage"] } });
    const u = await x.runner.start({ workspaceId: x.workspaceId, sessionId });
    if (!u.ok) throw new Error(u.error);
    await settle(x.runner);
    const row = x.runner.get(u.run.id)!;
    expect(row).toMatchObject({ status: "failed", failureCode: "usage_limit", output: null, sessionSnapshot: null, completedCalls: 1 });
    expect(row.failureDetail).not.toBeNull();
    expect(readFakeAnalyzerCalls(x.t).filter((c) => c.key === "batch-0" && c.event === "start")).toHaveLength(1);
  });

  it("R97: a flow call with a wrong-shaped answer fails schema_mismatch at once, without a retry", async () => {
    const x = await setup({ name: "analyzer", steps: { flow: ["bad"] } });
    const sessionId = writeSession(x, 1);
    const r = await x.runner.start({ workspaceId: x.workspaceId, sessionId });
    if (!r.ok) throw new Error(r.error);
    await settle(x.runner);
    expect(x.runner.get(r.run.id)).toMatchObject({ status: "failed", failureCode: "schema_mismatch", output: null, pgids: [] });
    expect(readFakeAnalyzerCalls(x.t).filter((c) => c.event === "start").map((c) => c.key)).toEqual(["flow"]);
  });

  it("R299: a batch call that runs out of time is called once more; one that exits is not", async () => {
    const x = await setup({ name: "analyzer", steps: { "batch-0": ["hang", "hang"] } }, { timeouts: { batchMs: 1500 } });
    const sessionId = writeSession(x, 1);
    const a = await x.runner.start({ workspaceId: x.workspaceId, sessionId });
    if (!a.ok) throw new Error(a.error);
    await settle(x.runner);
    expect(x.runner.get(a.run.id)).toMatchObject({ status: "failed", failureCode: "timeout", output: null, pgids: [] });
    expect(readFakeAnalyzerCalls(x.t).filter((c) => c.key === "batch-0" && c.event === "start")).toHaveLength(2);

    resetFake(x, { name: "analyzer", steps: { "batch-0": ["hang", "ok"] } });
    const c = await x.runner.start({ workspaceId: x.workspaceId, sessionId });
    if (!c.ok) throw new Error(c.error);
    await settle(x.runner);
    expect(x.runner.get(c.run.id)).toMatchObject({ status: "completed", completedCalls: 2, totalCalls: 2 });

    resetFake(x, { name: "analyzer", steps: { "batch-0": ["exit"] } });
    const b = await x.runner.start({ workspaceId: x.workspaceId, sessionId });
    if (!b.ok) throw new Error(b.error);
    await settle(x.runner);
    expect(x.runner.get(b.run.id)).toMatchObject({ status: "failed", failureCode: "process_exit", output: null, pgids: [] });
    expect(readFakeAnalyzerCalls(x.t).filter((c) => c.key === "batch-0" && c.event === "start")).toHaveLength(1);
  });

  it("R100/R101: when the completing write fails, the run is still failed with process_exit and the log has only the error code", async () => {
    const x = await setup({ name: "analyzer" });
    await x.runner.shutdown();
    // The same database, except that the first completing UPDATE throws.
    let thrown = false;
    const db = new Proxy(x.db, {
      get(target, prop) {
        if (prop === "prepare") {
          return (sql: string) => {
            if (!thrown && sql.includes("status = 'completed'")) {
              thrown = true;
              throw Object.assign(new Error("disk is full /secret/path"), { code: "ERR_SQLITE_ERROR" });
            }
            return target.prepare(sql);
          };
        }
        const v = Reflect.get(target, prop, target) as unknown;
        return typeof v === "function" ? (v as (...a: unknown[]) => unknown).bind(target) : v;
      },
    });
    const logs: string[] = [];
    runner = new AnalysisRunner({ home: x.t.home, sessionIndex: new SessionIndex(x.db), db, dataDir: x.dataDir, registry: x.registry, env: x.t.env, claudeFallbacks: [], settings: { model: () => null }, log: (l) => logs.push(l) });
    const sessionId = writeSession(x, 1);
    const r = await runner.start({ workspaceId: x.workspaceId, sessionId });
    if (!r.ok) throw new Error(r.error);
    await settle(runner);
    expect(thrown).toBe(true);
    expect(runner.get(r.run.id)).toMatchObject({ status: "failed", failureCode: "process_exit", output: null, sessionSnapshot: null, pgids: [] });
    expect(logs).toEqual(["analysis run final write failed ERR_SQLITE_ERROR"]);
  });

  it("R100: a run whose end could not be written at all can be cancelled once the database takes writes again", async () => {
    const x = await setup({ name: "analyzer" });
    const sessionId = writeSession(x, 1);
    x.db.exec("CREATE TRIGGER full BEFORE UPDATE OF status ON analysis_runs WHEN NEW.status IN ('completed', 'failed', 'cancelled') BEGIN SELECT RAISE(FAIL, 'disk is full'); END");
    const r = await x.runner.start({ workspaceId: x.workspaceId, sessionId });
    if (!r.ok) throw new Error(r.error);
    await settle(x.runner);
    expect(x.runner.get(r.run.id)).toMatchObject({ status: "verifying", finishedAt: null });
    x.db.exec("DROP TRIGGER full");
    expect(await x.runner.cancel(r.run.id)).toMatchObject({ ok: true, run: { status: "cancelled", stoppedPhase: "verifying" } });
    expect(await x.runner.cancel(r.run.id)).toEqual({ ok: false, error: "analysis_not_running" });
  });

  it("R384: is busy from the first moment of a start until the end of its run", async () => {
    const x = await setup({ name: "analyzer" });
    const starting = x.runner.start({ workspaceId: x.workspaceId, sessionId: writeSession(x, 1) });
    expect([x.runner.slot.busy, x.runner.running]).toEqual([true, false]);
    const r = await starting;
    if (!r.ok) throw new Error(r.error);
    expect([x.runner.slot.busy, x.runner.running]).toEqual([true, true]);
    expect(await waitFor(() => !x.runner.running, 20_000, 20)).toBe(true);
    expect(x.runner.slot.busy).toBe(false);
  });

  it("R353: a cancel that cannot be written is no success, and one that is written at the second try is no failed run", async () => {
    const x = await setup({ name: "analyzer", steps: { flow: ["hang", "hang"] } });
    const sessionId = writeSession(x, 1);
    const start = async (): Promise<string> => {
      const r = await x.runner.start({ workspaceId: x.workspaceId, sessionId });
      if (!r.ok) throw new Error(r.error);
      expect(await waitFor(() => x.runner.get(r.run.id)!.pgids.length > 0, 15_000, 20)).toBe(true);
      return r.run.id;
    };
    const first = await start();
    x.db.exec("CREATE TRIGGER full BEFORE UPDATE OF status ON analysis_runs WHEN NEW.status IN ('completed', 'failed', 'cancelled') BEGIN SELECT RAISE(FAIL, 'disk is full'); END");
    await expect(x.runner.cancel(first)).rejects.toThrow("disk is full");
    expect(x.runner.get(first)).toMatchObject({ status: "analyzing", finishedAt: null });
    x.db.exec("DROP TRIGGER full");
    expect(await x.runner.cancel(first)).toMatchObject({ ok: true, run: { status: "cancelled" } });

    // The first of the two writes fails, whatever it is.
    const second = await start();
    let left = 1;
    x.db.function("full_once", () => (left-- > 0 ? 1 : 0));
    x.db.exec("CREATE TEMP TRIGGER once BEFORE UPDATE OF status ON analysis_runs WHEN NEW.status IN ('failed', 'cancelled') AND full_once() BEGIN SELECT RAISE(FAIL, 'disk is full'); END");
    expect(await x.runner.cancel(second)).toMatchObject({ ok: true, run: { status: "cancelled" } });
  });

  it("R82: a workspace folder that is gone is named as the reason, not a missing program", async () => {
    const x = await setup({ name: "analyzer" });
    const sessionId = writeSession(x, 1);
    // The repos of the workspace are elsewhere by now; only the root is gone.
    x.db.prepare("UPDATE workspaces SET root = ? WHERE id = ?").run(join(x.base, "gone"), x.workspaceId);
    const r = await x.runner.start({ workspaceId: x.workspaceId, sessionId });
    if (!r.ok) throw new Error(r.error);
    await settle(x.runner);
    expect(x.runner.get(r.run.id)).toMatchObject({ status: "failed", failureCode: "start_check_failed", failureDetail: "작업 폴더가 없습니다. 지웠거나 옮겼는지 확인하세요." });
  });

  it("R387: a run prepares its code only after the leftovers of earlier runs are cleared, and a cancel does not wait for that", async () => {
    let done!: () => void;
    const x = await setup({ name: "analyzer" }, { cleared: new Promise<void>((r) => (done = r)) });
    const sessionId = writeSession(x, 1);
    const start = async (): Promise<string> => {
      const r = await x.runner.start({ workspaceId: x.workspaceId, sessionId });
      if (!r.ok) throw new Error(r.error);
      expect(await waitFor(() => x.runner.get(r.run.id)!.status === "preparing_code", 15_000, 20)).toBe(true);
      return r.run.id;
    };
    const first = await start();
    expect(await waitFor(() => x.runner.get(first)!.status !== "preparing_code", 2000, 20)).toBe(false);
    expect(await x.runner.cancel(first)).toMatchObject({ ok: true, run: { status: "cancelled" } });
    const second = await start();
    done();
    await settle(x.runner);
    expect(x.runner.get(second)!.status).toBe("completed");
  });

  it("R91/R92/R103: cleans up runs/ and temp worktrees, and cancel()/shutdown() await full cleanup and cancelled DB state", async () => {
    const x = await setup({ name: "analyzer" });
    // The session wrote src/app.ts on branch "feature"; the main checkout lacks it, so a temp worktree is made.
    const text = "export const onFeature = true;\n";
    git(x.shop.api, x.t.env, "checkout", "-q", "-b", "feature");
    writeFileSync(join(x.shop.api, API_FILE), text);
    git(x.shop.api, x.t.env, "commit", "-q", "-am", "feature work");
    git(x.shop.api, x.t.env, "checkout", "-q", "main");
    const sessionId = writeSession(x, 1, { branch: "feature", write: text });
    const worktreeCount = (): number => git(x.shop.api, x.t.env, "worktree", "list", "--porcelain").split("\n").filter((l) => l.startsWith("worktree ")).length;

    // (1) A completed run removes its temp worktree and run folder.
    const done = await x.runner.start({ workspaceId: x.workspaceId, sessionId });
    if (!done.ok) throw new Error(done.error);
    await settle(x.runner);
    const doneRow = x.runner.get(done.run.id)!;
    expect(doneRow.status).toBe("completed");
    expect(doneRow.codeState!.basis).toBe("temp_worktree");
    expect(readdirSync(x.dataDir.worktrees)).toEqual([]);
    expect(readdirSync(x.dataDir.runs)).toEqual([]);
    expect(worktreeCount()).toBe(1);
    // R92: the temp worktree outside the workspace root was readable through --add-dir.
    expect(readFakeClaudeLast(x.t)!.argv).toContain(join(x.dataDir.worktrees, `${done.run.id}-0`));

    // (2) cancel() during the flow call returns only after cleanup and the cancelled row are in place.
    resetFake(x, { name: "analyzer", steps: { flow: ["hang"] } });
    const c = await x.runner.start({ workspaceId: x.workspaceId, sessionId });
    if (!c.ok) throw new Error(c.error);
    expect(await waitFor(() => x.runner.get(c.run.id)!.pgids.length > 0, 15_000, 20)).toBe(true);
    const flowPid = x.runner.get(c.run.id)!.pgids[0]!.pid;
    expect(readdirSync(x.dataDir.worktrees)).toHaveLength(1);
    expect(x.runner.get(c.run.id)!.status).toBe("analyzing");
    // The session's edit path sits under the base copy, not the temp worktree: file-edits.json still names the repo.
    const apiKey = x.registry.repos(x.workspaceId)!.find((r) => r.defaultCopyPath === x.shop.api)!.key;
    const fileEdits = JSON.parse(readFileSync(join(x.dataDir.runs, c.run.id, "file-edits.json"), "utf8")) as { path: string; repoKey: string | null; repoPath: string | null }[];
    expect(fileEdits.find((e) => e.path === join(x.shop.api, API_FILE))).toMatchObject({ repoKey: apiKey, repoPath: API_FILE });
    const cancelled = await x.runner.cancel(c.run.id);
    expect(cancelled.ok).toBe(true);
    expect(readdirSync(x.dataDir.worktrees)).toEqual([]);
    expect(readdirSync(x.dataDir.runs)).toEqual([]);
    expect(worktreeCount()).toBe(1);
    expect(x.runner.running).toBe(false);
    expect(x.runner.get(c.run.id)).toMatchObject({ status: "cancelled", failureCode: "cancelled", output: null, sessionSnapshot: null, pgids: [] });
    expect(await waitFor(() => !pidAlive(flowPid), 10_000, 50)).toBe(true);
    expect(await x.runner.cancel(c.run.id)).toEqual({ ok: false, error: "analysis_not_running" });
    expect(await x.runner.cancel("00000000-0000-4000-8000-000000000000")).toEqual({ ok: false, error: "analysis_not_found" });

    // (2b) cancel() while the files of the temp copy are being written.
    const realGit = execFileSync("/bin/sh", ["-c", "command -v git"], { env: x.t.env, encoding: "utf8" }).trim();
    writeFileSync(join(x.t.fakeBin, "git"), `#!/bin/sh\ncase "$*" in *" checkout "*) sleep 20;; esac\nexec "${realGit}" "$@"\n`, { mode: 0o755 });
    const w = await x.runner.start({ workspaceId: x.workspaceId, sessionId });
    if (!w.ok) throw new Error(w.error);
    expect(await waitFor(() => existsSync(join(x.dataDir.worktrees, `${w.run.id}-0`, ".git", "objects", "info", "alternates")), 15_000, 10)).toBe(true);
    expect(await x.runner.cancel(w.run.id)).toMatchObject({ ok: true, run: { status: "cancelled" } });
    expect(readdirSync(x.dataDir.worktrees)).toEqual([]);
    expect(worktreeCount()).toBe(1);
    rmSync(join(x.t.fakeBin, "git"));

    // (3) shutdown() during a batch call does the same (the stop reaches the batch calls) and refuses later starts.
    resetFake(x, { name: "analyzer", steps: { "batch-0": ["hang"] } });
    const d = await x.runner.start({ workspaceId: x.workspaceId, sessionId });
    if (!d.ok) throw new Error(d.error);
    const batchStart = () => readFakeAnalyzerCalls(x.t).find((e) => e.key === "batch-0" && e.event === "start");
    expect(await waitFor(() => batchStart() !== undefined, 15_000, 20)).toBe(true);
    const stoppedAt = Date.now();
    await x.runner.shutdown();
    expect(Date.now() - stoppedAt).toBeLessThan(10_000);
    expect(await waitFor(() => !pidAlive(batchStart()!.pid), 10_000, 50)).toBe(true);
    expect(readdirSync(x.dataDir.worktrees)).toEqual([]);
    expect(readdirSync(x.dataDir.runs)).toEqual([]);
    expect(worktreeCount()).toBe(1);
    expect(x.runner.get(d.run.id)).toMatchObject({ status: "cancelled", output: null, pgids: [] });
    expect(await x.runner.start({ workspaceId: x.workspaceId, sessionId })).toEqual({ ok: false, error: "server_stopping" });
  });
});

describe("AnalysisRunner verifying stage", () => {
  const MAP_TABLES = ["map_nodes", "node_observations", "map_links", "link_observations", "flows", "flow_steps", "flow_links", "flow_entries", "run_activities", "activity_mappings", "file_states"];
  const mapRows = (db: DatabaseSync): Record<string, number> =>
    Object.fromEntries(MAP_TABLES.map((tb) => [tb, (db.prepare(`SELECT COUNT(*) AS n FROM ${tb}`).get() as { n: number }).n]));
  const EMPTY = Object.fromEntries(MAP_TABLES.map((tb) => [tb, 0]));

  const node = (repo: string, name: string) => ({ repo, kind: "function", locator: `${API_FILE}#${name}`, name, path: API_FILE, lineStart: 1, lineEnd: 1, inputs: [], outputs: [] });

  /** A session that wrote src/app.ts on branch "feature": the code to judge lives only in the temp worktree. */
  function featureSetup(x: Bench, text: string): string {
    git(x.shop.api, x.t.env, "checkout", "-q", "-b", "feature");
    writeFileSync(join(x.shop.api, API_FILE), text);
    git(x.shop.api, x.t.env, "commit", "-q", "-am", "feature work");
    git(x.shop.api, x.t.env, "checkout", "-q", "main");
    return writeSession(x, 2, { branch: "feature", write: text });
  }

  it("2-9 R267: texts of the analyzer with a wrong shape do not fail the run; a warning counts them", async () => {
    const x = await setup({ name: "analyzer" });
    const sessionId = writeSession(x, 1);
    const step = { ref: "s1", node: { ...node(x.shop.api, "onFeature"), role: 3, notes: null } };
    resetFake(x, { name: "analyzer", flows: [{ title: "기능", sessionTaskIndex: 1, steps: [step], links: [], entries: [{ step: "s1", basis: "none", trigger: { kind: "cron" } }] }] });
    const r = await x.runner.start({ workspaceId: x.workspaceId, sessionId });
    if (!r.ok) throw new Error(r.error);
    await settle(x.runner);
    const row = x.runner.get(r.run.id)!;
    expect([row.status, row.warnings.filter((w) => w.includes("분석기의 글"))]).toEqual(["completed", ["모양이 맞지 않는 분석기의 글 2개를 뺐습니다."]]);
  });

  it("R124: goes analyzing -> verifying -> completed, judges the temp worktree code before it is removed, fills the map and sets verified", async () => {
    const seen: { status: string; worktrees: string[] }[] = [];
    const saveSpy = vi.fn(saveVerifiedRun);
    const x = await setup(
      { name: "analyzer" },
      {
        saveVerifiedRun: saveSpy,
        beforeVerify: async () => {
          const id = runner!.slot.active?.runId!;
          seen.push({ status: runner!.get(id)!.status, worktrees: readdirSync(x.dataDir.worktrees) });
        },
      },
    );
    const text = "export const onFeature = true;\n";
    const sessionId = featureSetup(x, text);
    // Activity 1 is an edit of a file the session never wrote: the merge appends a shell edit to the snapshot.
    resetFake(x, {
      name: "analyzer",
      flows: [{ title: "기능", sessionTaskIndex: 1, steps: [{ ref: "s1", node: node(x.shop.api, "onFeature") }], links: [], entries: [{ step: "s1", basis: "none" }] }],
      batchActivities: { 1: { kind: "edit", targets: [{ repo: x.shop.api, path: "src/added.ts" }] } },
    });
    vi.mocked(verifyRun).mockClear();

    const started = await x.runner.start({ workspaceId: x.workspaceId, sessionId });
    if (!started.ok) throw new Error(started.error);
    await settle(x.runner);

    const row = x.runner.get(started.run.id)!;
    expect(row).toMatchObject({ status: "completed", verified: true, failureCode: null });
    // The status was verifying while the hook ran, and the temp worktree was still there.
    expect(seen).toEqual([{ status: "verifying", worktrees: [`${started.run.id}-0`] }]);
    expect(readdirSync(x.dataDir.worktrees)).toEqual([]);
    // The node exists only in the worktree's copy; a confirmed verdict means that copy was read.
    const flows = listFlowsByRun(x.db, started.run.id);
    expect(flows).toHaveLength(1);
    expect(flows[0]).toMatchObject({ stepCount: 1, confirmedSteps: 1 });
    expect(mapRows(x.db)).toMatchObject({ map_nodes: 1, node_observations: 1, flows: 1, flow_steps: 1, run_activities: 3 });
    expect(mapRows(x.db).file_states).toBeGreaterThan(0);
    expect(listAnalysisRunSummaries(x.db, x.workspaceId)[0]).toMatchObject({ id: started.run.id, status: "completed", verified: true });

    // What verifyRun got: the stored snapshot (with the appended shell edit), the code state's repos, and a live signal.
    expect(saveSpy).toHaveBeenCalledTimes(1);
    expect(saveSpy.mock.calls[0]![1]).toMatchObject({ runId: started.run.id, workspaceId: x.workspaceId, sessionId });
    expect(verifyRun).toHaveBeenCalledTimes(1);
    const arg = vi.mocked(verifyRun).mock.calls[0]![0];
    expect(arg.session).toEqual(row.sessionSnapshot);
    expect(arg.session.fileEdits.map((e) => e.path)).toEqual([join(x.shop.api, API_FILE), join(x.shop.api, "src/added.ts")]);
    expect(arg.repos).toEqual(row.codeState!.repos);
    expect(arg.repos[0]!.copyPath).toBe(join(x.dataDir.worktrees, `${started.run.id}-0`));
  });

  it("R124: a cancel during the verifying stage ends as cancelled with empty map tables", async () => {
    const x = await setup(
      { name: "analyzer" },
      {
        beforeVerify: async () => {
          void runner!.cancel(runner!.slot.active?.runId!); // aborts at once; awaiting it here would wait for this very hook
        },
      },
    );
    const text = "export const onFeature = true;\n";
    const sessionId = featureSetup(x, text);
    resetFake(x, {
      name: "analyzer",
      flows: [{ title: "기능", sessionTaskIndex: 1, steps: [{ ref: "s1", node: node(x.shop.api, "onFeature") }], links: [], entries: [{ step: "s1", basis: "none" }] }],
    });
    vi.mocked(verifyRun).mockClear();
    const started = await x.runner.start({ workspaceId: x.workspaceId, sessionId });
    if (!started.ok) throw new Error(started.error);
    await settle(x.runner);
    expect(x.runner.get(started.run.id)).toMatchObject({ status: "cancelled", failureCode: "cancelled", verified: false, output: null, sessionSnapshot: null });
    expect(mapRows(x.db)).toEqual(EMPTY);
    expect(readdirSync(x.dataDir.worktrees)).toEqual([]);
    expect(verifyRun).not.toHaveBeenCalled();
  });

  it("R103/R124: a cancel that arrives during cleanup still ends as cancelled with empty map tables", async () => {
    const x = await setup({ name: "analyzer" });
    const text = "export const onFeature = true;\n";
    const sessionId = featureSetup(x, text);
    resetFake(x, {
      name: "analyzer",
      flows: [{ title: "기능", sessionTaskIndex: 1, steps: [{ ref: "s1", node: node(x.shop.api, "onFeature") }], links: [], entries: [{ step: "s1", basis: "none" }] }],
    });
    const real = await vi.importActual<typeof import("../../../src/server/analysis/worktree")>("../../../src/server/analysis/worktree");
    vi.mocked(removeTempCopy).mockImplementationOnce(async (...a) => {
      void runner!.cancel(runner!.slot.active?.runId!); // verification is done; the cancel comes while the worktree is removed
      return real.removeTempCopy(...a);
    });
    const started = await x.runner.start({ workspaceId: x.workspaceId, sessionId });
    if (!started.ok) throw new Error(started.error);
    await settle(x.runner);
    expect(vi.mocked(verifyRun)).toHaveBeenCalled();
    expect(x.runner.get(started.run.id)).toMatchObject({ status: "cancelled", failureCode: "cancelled", verified: false, output: null, sessionSnapshot: null });
    expect(mapRows(x.db)).toEqual(EMPTY);
  });

  it("R122: a failing verified save fails the run with process_exit and leaves the map tables empty", async () => {
    const logs: string[] = [];
    const x = await setup(
      { name: "analyzer" },
      {
        log: (l) => logs.push(l),
        // Fails after the nodes were written: the transaction has to roll them back.
        saveVerifiedRun: (db, args) => saveVerifiedRun(db, { ...args, verified: { ...args.verified, links: args.verified.links.map((l) => ({ ...l, fromKey: "no such node" })) } }),
      },
    );
    resetFake(x, {
      name: "analyzer",
      flows: [
        {
          title: "기능",
          sessionTaskIndex: 1,
          steps: [
            { ref: "s1", node: node(x.shop.api, "app") },
            { ref: "s2", node: { ...node(x.shop.api, "express"), lineStart: 2, lineEnd: 2 } },
          ],
          links: [{ from: "s1", to: "s2", kind: "call", evidence: [] }],
          entries: [{ step: "s1", basis: "none" }],
        },
      ],
    });
    const sessionId = writeSession(x, 1);
    const started = await x.runner.start({ workspaceId: x.workspaceId, sessionId });
    if (!started.ok) throw new Error(started.error);
    await settle(x.runner);
    const row = x.runner.get(started.run.id)!;
    expect(row).toMatchObject({ status: "failed", failureCode: "process_exit", verified: false, output: null, sessionSnapshot: null });
    expect(row.failureDetail).toContain("분석 결과를 저장하지 못했습니다");
    expect(mapRows(x.db)).toEqual(EMPTY);
    expect(logs).toEqual(["analysis run final write failed Error"]);
  });

  it("R124: verified is false until the verified save and true after it", async () => {
    const x = await setup({ name: "analyzer" });
    const sessionId = writeSession(x, 1);
    const r = await x.runner.start({ workspaceId: x.workspaceId, sessionId });
    if (!r.ok) throw new Error(r.error);
    expect(listAnalysisRunSummaries(x.db, x.workspaceId)[0]).toMatchObject({ verified: false });
    await settle(x.runner);
    expect(listAnalysisRunSummaries(x.db, x.workspaceId)[0]).toMatchObject({ status: "completed", verified: true });
  });
});

describe("AnalysisRunner busy, estimate, settings and notifications", () => {
  const NO_SUCH = "00000000-0000-4000-8000-000000000000";
  const actualScan = async () =>
    (await vi.importActual<typeof import("../../../src/server/sessions/readSession")>("../../../src/server/sessions/readSession")).scanSession;

  /** `held` waits until the test calls release(); `reached` resolves once the held code called reach(). */
  function hold() {
    let release!: () => void;
    let reach!: () => void;
    const held = new Promise<void>((r) => (release = r));
    const reached = new Promise<void>((r) => (reach = r));
    return { held, release, reached, reach };
  }

  /** A session that wrote src/app.ts on branch "feature": the run makes a temp worktree for it. */
  function featureSession(x: Bench): string {
    const text = "export const onFeature = true;\n";
    git(x.shop.api, x.t.env, "checkout", "-q", "-b", "feature");
    writeFileSync(join(x.shop.api, API_FILE), text);
    git(x.shop.api, x.t.env, "commit", "-q", "-am", "feature work");
    git(x.shop.api, x.t.env, "checkout", "-q", "main");
    return writeSession(x, 2, { branch: "feature", write: text });
  }

  it("R201: busyWith is true for the workspace while start holds the lock and while its run goes, false for others and after the end", async () => {
    const x = await setup({ name: "analyzer" });
    const other = await x.registry.register(s.realDir("cfv-run-other-"));
    if (!other.ok) throw new Error(other.error);
    const sessionId = writeSession(x, 1);
    const scan = await actualScan();
    const h = hold();
    vi.mocked(scanSession).mockImplementationOnce(async (...a) => {
      h.reach();
      await h.held;
      return scan(...a);
    });
    try {
      expect(x.runner.slot.busyWith(x.workspaceId)).toBe(false);
      const p = x.runner.start({ workspaceId: x.workspaceId, sessionId });
      expect(x.runner.slot.busyWith(x.workspaceId)).toBe(true); // taken before the first await
      await h.reached;
      expect(x.runner.slot.busyWith(x.workspaceId)).toBe(true);
      expect(x.runner.slot.busyWith(other.workspace.id)).toBe(false);
      expect(x.runner.slot.activeRun()).toBeNull();
      // A refused start for another workspace does not mark it.
      expect(await x.runner.start({ workspaceId: other.workspace.id, sessionId })).toEqual({ ok: false, error: "analysis_running", activeRunId: null, activeKind: null });
      expect(x.runner.slot.busyWith(other.workspace.id)).toBe(false);
      h.release();
      const r = await p;
      if (!r.ok) throw new Error(r.error);
      expect(x.runner.slot.busyWith(x.workspaceId)).toBe(true);
      expect(x.runner.slot.busyWith(other.workspace.id)).toBe(false);
      expect(x.runner.slot.activeRun()).toEqual({ runId: r.run.id, workspaceId: x.workspaceId, sessionId, kind: "analysis" });
      await settle(x.runner);
      expect(x.runner.get(r.run.id)!.status).toBe("completed");
      expect(x.runner.slot.busyWith(x.workspaceId)).toBe(false);
      expect(x.runner.slot.activeRun()).toBeNull();
    } finally {
      h.release();
    }
    // A start that ends without a run leaves nothing busy.
    expect(await x.runner.start({ workspaceId: x.workspaceId, sessionId: NO_SUCH })).toEqual({ ok: false, error: "session_not_found" });
    expect(x.runner.slot.busyWith(x.workspaceId)).toBe(false);
  });

  it("R199: estimate gives the start's estimate with no run row, no notification and no lock, also while a run goes; unknown ids", async () => {
    const events: ServerEvent[] = [];
    const x = await setup({ name: "analyzer", steps: { flow: ["hang"] } }, { batchSize: 1, confirmThreshold: 3, notify: (e) => events.push(e) });
    const large = writeSession(x, 3);
    const small = writeSession(x, 1);

    const e = await x.runner.estimate(x.workspaceId, large);
    expect(e).toEqual({
      ok: true,
      estimate: { sessionId: large, activityCount: 3, batchSize: 1, estimatedBatches: 3, estimatedCalls: 4, confirmThreshold: 3, requiresConfirmation: true, estimatedMs: null },
    });
    if (!e.ok) throw new Error(e.error);
    expect(x.runner.slot.busyWith(x.workspaceId)).toBe(false);
    expect(await x.runner.start({ workspaceId: x.workspaceId, sessionId: large })).toEqual({ ok: false, error: "confirmation_required", estimate: e.estimate });
    expect(await x.runner.estimate(x.workspaceId, small)).toEqual({
      ok: true,
      estimate: { sessionId: small, activityCount: 1, batchSize: 1, estimatedBatches: 1, estimatedCalls: 2, confirmThreshold: 3, requiresConfirmation: false, estimatedMs: null },
    });
    expect(await x.runner.estimate(x.workspaceId, NO_SUCH)).toEqual({ ok: false, error: "session_not_found" });
    expect(await x.runner.estimate(999, small)).toEqual({ ok: false, error: "workspace_not_found" });
    expect(listAnalysisRuns(x.db, x.workspaceId)).toEqual([]);
    expect(events).toEqual([]);

    // While a run goes: the start lock is not the estimate's.
    const run = await x.runner.start({ workspaceId: x.workspaceId, sessionId: small });
    if (!run.ok) throw new Error(run.error);
    expect(await x.runner.estimate(x.workspaceId, large)).toEqual(e);
    expect(x.runner.slot.activeRun()?.runId).toBe(run.run.id);
    await x.runner.cancel(run.run.id);
    expect(listAnalysisRuns(x.db, x.workspaceId).map((r) => r.id)).toEqual([run.run.id]);
  });

  it("R103, R199: shutdown waits for the estimates in progress, so none reaches the database after db.close()", async () => {
    const x = await setup({ name: "analyzer" });
    const a = writeSession(x, 2);
    const b = writeSession(x, 1);
    const scan = await actualScan();
    const h = hold();
    vi.mocked(scanSession).mockImplementationOnce(async (...args) => {
      h.reach();
      await h.held;
      return scan(...args);
    });
    const order: string[] = [];
    try {
      const first = x.runner.estimate(x.workspaceId, a).then((r) => (order.push("estimate 1"), r));
      const queued = x.runner.estimate(x.workspaceId, b).then((r) => (order.push("estimate 2"), r));
      await h.reached;
      const stopping = x.runner.shutdown().then(() => order.push("shutdown"));
      await new Promise((r) => setTimeout(r, 200));
      expect(order).toEqual([]); // no run is active: only the held estimate keeps shutdown open
      h.release();
      await stopping;
      expect(order).toEqual(["estimate 1", "estimate 2", "shutdown"]);
      expect(await first).toMatchObject({ ok: true, estimate: { sessionId: a } }); // already past its stop check
      expect(await queued).toEqual({ ok: false, error: "server_stopping" }); // started after the stop
    } finally {
      h.release();
    }
  });

  it("R199: overlapping estimates scan one at a time, and a failed one does not stop the next", async () => {
    const x = await setup({ name: "analyzer" }, { batchSize: 1 });
    const a = writeSession(x, 2);
    const b = writeSession(x, 1);
    const scan = await actualScan();
    const order: string[] = [];
    const h = hold();
    vi.mocked(scanSession)
      .mockImplementationOnce(async (...args) => {
        order.push("start 1");
        h.reach();
        try {
          await h.held;
          return await scan(...args);
        } finally {
          order.push("end 1");
        }
      })
      .mockImplementationOnce(async (...args) => {
        order.push("start 2");
        try {
          return await scan(...args);
        } finally {
          order.push("end 2");
        }
      });
    try {
      const p1 = x.runner.estimate(x.workspaceId, a);
      const p2 = x.runner.estimate(x.workspaceId, b);
      await h.reached;
      // Time enough for a second estimate that did not wait to reach its scan.
      await new Promise((r) => setTimeout(r, 300));
      expect(order).toEqual(["start 1"]);
      h.release();
      const [r1, r2] = await Promise.all([p1, p2]);
      expect(order).toEqual(["start 1", "end 1", "start 2", "end 2"]);
      expect(r1).toMatchObject({ ok: true, estimate: { sessionId: a, estimatedCalls: 3 } });
      expect(r2).toMatchObject({ ok: true, estimate: { sessionId: b, estimatedCalls: 2 } });
    } finally {
      h.release();
    }

    // A scan that throws (the session file vanished) rejects that estimate only.
    vi.mocked(scanSession).mockRejectedValueOnce(Object.assign(new Error("gone"), { code: "ENOENT" }));
    const failed = x.runner.estimate(x.workspaceId, a);
    const next = x.runner.estimate(x.workspaceId, b);
    await expect(failed).rejects.toMatchObject({ code: "ENOENT" });
    expect(await next).toMatchObject({ ok: true, estimate: { sessionId: b } });
  });

  it("R225: start and estimate answer server_stopping, with no run row, when the outside-copy refresh is cut by the registry's stop or aborted", async () => {
    const x = await setup({ name: "analyzer" });
    const sessionId = writeSession(x, 1);
    const abortError = () => Object.assign(new Error("The operation was aborted"), { name: "AbortError" });

    // An AbortError from the refresh.
    const spy = vi.spyOn(x.registry, "refreshOutsideCopies").mockRejectedValueOnce(abortError()).mockRejectedValueOnce(abortError());
    expect(await x.runner.start({ workspaceId: x.workspaceId, sessionId })).toEqual({ ok: false, error: "server_stopping" });
    expect(await x.runner.estimate(x.workspaceId, sessionId)).toEqual({ ok: false, error: "server_stopping" });
    expect(spy).toHaveBeenCalledTimes(2);
    spy.mockRestore();
    expect(x.runner.slot.busyWith(x.workspaceId)).toBe(false);
    await x.runner.shutdown();
    // A stopped runner refuses estimates too.
    expect(await x.runner.estimate(x.workspaceId, sessionId)).toEqual({ ok: false, error: "server_stopping" });

    // The registry stops while the refresh waits on git (the stop order of R182): its git call is aborted.
    const stopMidRefresh = async (act: (r: AnalysisRunner) => Promise<unknown>): Promise<unknown> => {
      const h = hold();
      const hangingGit = (_cwd: string, _args: string[], opts: { signal?: AbortSignal }): Promise<GitResult> =>
        new Promise((resolve) => {
          h.reach();
          opts.signal?.addEventListener("abort", () => resolve({ ok: false, reason: "aborted", code: null }), { once: true });
        });
      const registry = new WorkspaceRegistry({ db: x.db, dataDir: x.dataDir, env: x.t.env, git: hangingGit });
      const events: ServerEvent[] = [];
      runner = new AnalysisRunner({
        home: x.t.home,
        sessionIndex: new SessionIndex(x.db),
        db: x.db,
        dataDir: x.dataDir,
        registry,
        env: x.t.env,
        claudeFallbacks: [],
        settings: { model: () => null },
        notify: (e) => events.push(e),
      });
      const r = runner;
      const p = act(r);
      await h.reached;
      const stopping = registry.shutdown();
      const out = await p;
      await stopping;
      expect(events).toEqual([]);
      expect(r.slot.busyWith(x.workspaceId)).toBe(false);
      await r.shutdown();
      return out;
    };
    expect(await stopMidRefresh((r) => r.start({ workspaceId: x.workspaceId, sessionId }))).toEqual({ ok: false, error: "server_stopping" });
    expect(await stopMidRefresh((r) => r.estimate(x.workspaceId, sessionId))).toEqual({ ok: false, error: "server_stopping" });
    expect(listAnalysisRuns(x.db, x.workspaceId)).toEqual([]);
  });

  it("R200: without a request model the stored setting is used; the request model wins; with neither there is no --model", async () => {
    const x: Bench = await setup({ name: "analyzer" }, { settings: { model: () => getModelSetting(x.db) } });
    const sessionId = writeSession(x, 1);
    const run = async (model?: string): Promise<{ row: string | null; argv: string[] }> => {
      const r = await x.runner.start({ workspaceId: x.workspaceId, sessionId, ...(model !== undefined ? { model } : {}) });
      if (!r.ok) throw new Error(r.error);
      await settle(x.runner);
      expect(x.runner.get(r.run.id)!.status).toBe("completed");
      return { row: r.run.model, argv: readFakeClaudeLast(x.t)!.argv };
    };
    const modelArg = (argv: string[]): string | null => (argv.includes("--model") ? argv[argv.indexOf("--model") + 1]! : null);

    setModelSetting(x.db, "sonnet");
    const stored = await run();
    expect([stored.row, modelArg(stored.argv)]).toEqual(["sonnet", "sonnet"]);
    const asked = await run("opus");
    expect([asked.row, modelArg(asked.argv)]).toEqual(["opus", "opus"]);
    setModelSetting(x.db, null);
    const none = await run();
    expect([none.row, modelArg(none.argv)]).toEqual([null, null]);
  });

  it("R181: notifies at the start, after every phase and progress write, and last with terminal: true once the terminal row and cleanup are done (completed, cancelled, failed)", async () => {
    interface Seen {
      e: ServerEvent;
      terminal: boolean;
      activeRun: unknown;
      status?: string;
      worktrees?: string[];
      runDirGone?: boolean;
    }
    const seen: Seen[] = [];
    const x: Bench = await setup(
      { name: "analyzer", batchDelayMs: 200 },
      {
        batchSize: 1,
        notify: (e, opts) => {
          const terminal = opts?.terminal === true;
          storeTrace.lines.push(`event ${e.kind}${terminal ? " terminal" : ""}`);
          const entry: Seen = { e, terminal, activeRun: runner!.slot.activeRun() };
          if (e.kind === "analysis") {
            entry.status = runner!.get(e.data.runId)!.status;
            if (terminal) {
              entry.worktrees = readdirSync(x.dataDir.worktrees);
              entry.runDirGone = !existsSync(join(x.dataDir.runs, e.data.runId));
            }
          }
          seen.push(entry);
        },
      },
    );
    const sessionId = featureSession(x);

    const begin = (): void => {
      seen.length = 0;
      storeTrace.lines.length = 0;
      storeTrace.on = true;
    };
    const check = (runId: string, final: string, phases: string[]): void => {
      const lines = [...storeTrace.lines];
      // Start: the row, then its notification and the status change.
      expect(lines.slice(0, 3)).toEqual(["write insert", "event analysis", "event status"]);
      // Every phase or progress write is followed at once by its notification.
      const middle = lines.slice(3, -2);
      const writes = middle.filter((l) => l.startsWith("write "));
      expect(middle).toEqual(writes.flatMap((w) => [w, "event analysis"]));
      expect(writes.filter((w) => w.startsWith("write phase"))).toEqual(phases.map((p) => `write phase ${p}`));
      // Last: the terminal notification, then the status change.
      expect(lines.slice(-2)).toEqual(["event analysis terminal", "event status"]);

      // R178: ids only.
      for (const ev of seen) {
        if (ev.e.kind === "analysis") expect(ev.e.data).toEqual({ runId, workspaceId: x.workspaceId, sessionId });
        else expect(ev.e).toEqual({ kind: "status", data: {} });
      }
      expect(seen.filter((ev) => ev.terminal)).toHaveLength(1);
      const startStatus = seen[1]!;
      expect(startStatus.activeRun).toEqual({ runId, workspaceId: x.workspaceId, sessionId, kind: "analysis" });
      const last = seen.at(-2)!;
      // The row is terminal, the temp worktree and the run folder are gone, and no run is active.
      expect(last).toMatchObject({ terminal: true, status: final, worktrees: [], runDirGone: true, activeRun: null });
      expect(seen.at(-1)).toMatchObject({ e: { kind: "status" }, activeRun: null });
      expect(seen.slice(0, -2).every((ev) => ev.status !== final)).toBe(true);
    };

    try {
      // (1) completed, with a temp worktree and three batch calls.
      begin();
      const done = await x.runner.start({ workspaceId: x.workspaceId, sessionId });
      if (!done.ok) throw new Error(done.error);
      await settle(x.runner);
      storeTrace.on = false;
      const doneRow = x.runner.get(done.run.id)!;
      expect(doneRow).toMatchObject({ status: "completed", totalCalls: 4, completedCalls: 4 });
      expect(doneRow.codeState!.basis).toBe("temp_worktree");
      check(done.run.id, "completed", ["reading_session", "preparing_code", "analyzing", "verifying"]);
      expect(storeTrace.lines.filter((l) => l === "write progress").length).toBeGreaterThanOrEqual(4);

      // (2) cancelled during the flow call, while the temp worktree exists.
      resetFake(x, { name: "analyzer", steps: { flow: ["hang"] } });
      begin();
      const c = await x.runner.start({ workspaceId: x.workspaceId, sessionId });
      if (!c.ok) throw new Error(c.error);
      expect(await waitFor(() => x.runner.get(c.run.id)!.pgids.length > 0, 15_000, 20)).toBe(true);
      expect(readdirSync(x.dataDir.worktrees)).toHaveLength(1);
      await x.runner.cancel(c.run.id);
      storeTrace.on = false;
      check(c.run.id, "cancelled", ["reading_session", "preparing_code", "analyzing"]);

      // (3) failed in the flow call.
      resetFake(x, { name: "analyzer", steps: { flow: ["auth"] } });
      begin();
      const f = await x.runner.start({ workspaceId: x.workspaceId, sessionId });
      if (!f.ok) throw new Error(f.error);
      await settle(x.runner);
      storeTrace.on = false;
      expect(x.runner.get(f.run.id)!.failureCode).toBe("auth_failed");
      check(f.run.id, "failed", ["reading_session", "preparing_code", "analyzing"]);
    } finally {
      storeTrace.on = false;
    }
  });

  it("R181: with calls that end at the same time, every progress write is still told at once, counts only grow, and the terminal one is last and alone", async () => {
    const seen: { terminal: boolean; status: string; completed: number }[] = [];
    const x: Bench = await setup(
      { name: "analyzer", batchDelayMs: 50 },
      {
        batchSize: 1,
        concurrency: 3,
        notify: (e, opts) => {
          storeTrace.lines.push(`event ${e.kind}${opts?.terminal === true ? " terminal" : ""}`);
          if (e.kind !== "analysis") return;
          const row = runner!.get(e.data.runId)!;
          seen.push({ terminal: opts?.terminal === true, status: row.status, completed: row.completedCalls });
        },
      },
    );
    const sessionId = writeSession(x, 6);
    storeTrace.lines.length = 0;
    storeTrace.on = true;
    try {
      const started = await x.runner.start({ workspaceId: x.workspaceId, sessionId, confirm: true });
      if (!started.ok) throw new Error(started.error);
      await settle(x.runner);
    } finally {
      storeTrace.on = false;
    }
    expect(peakOverlap(readFakeAnalyzerCalls(x.t), "batch-")).toBeGreaterThanOrEqual(2);
    const middle = storeTrace.lines.slice(3, -2);
    expect(middle).toEqual(middle.filter((l) => l.startsWith("write ")).flatMap((w) => [w, "event analysis"]));
    expect(storeTrace.lines.slice(-2)).toEqual(["event analysis terminal", "event status"]);
    const counts = seen.map((e) => e.completed);
    expect(counts).toEqual([...counts].sort((p, q) => p - q));
    expect(new Set(counts)).toEqual(new Set([0, 1, 2, 3, 4, 5, 6, 7])); // the flow call and six batches, none skipped
    expect(seen.map((e) => e.terminal)).toEqual(seen.map((_, i) => i === seen.length - 1));
    expect(seen.at(-1)).toEqual({ terminal: true, status: "completed", completed: 7 });
  });

  it("R465: a completed run hands the free slot over before it is told of, a stopped or failed one does not, and a handover that throws costs nothing", async () => {
    const order: string[] = [];
    const lines: string[] = [];
    let throws = false;
    const x = await setup({ name: "analyzer" }, {
      log: (l) => lines.push(l),
      notify: (_e, opts) => void (opts?.terminal && order.push("told")),
      explainAfter: (runId) => {
        order.push(`${x.runner.slot.busy ? "busy" : "free"} ${x.runner.get(runId)!.status}`);
        if (throws) throw Object.assign(new Error("private text"), { code: "ERR_X" });
      },
    });
    const sessionId = writeSession(x, 1);
    const run = async (scenario: FakeScenario, stop = false): Promise<string> => {
      resetFake(x, scenario);
      order.length = 0;
      const r = await x.runner.start({ workspaceId: x.workspaceId, sessionId });
      if (!r.ok) throw new Error(r.error);
      if (stop) await x.runner.cancel(r.run.id);
      await settle(x.runner);
      return x.runner.get(r.run.id)!.status;
    };
    expect([await run({ name: "analyzer" }), order]).toEqual(["completed", ["free completed", "told"]]);
    expect([await run({ name: "analyzer", steps: { flow: ["auth"] } }), order]).toEqual(["failed", ["told"]]);
    expect([await run({ name: "hang" }, true), order]).toEqual(["cancelled", ["told"]]);
    throws = true;
    expect([await run({ name: "analyzer" }), order]).toEqual(["completed", ["free completed", "told"]]);
    expect(lines.filter((l) => l.startsWith("explaining"))).toEqual(["explaining was not started ERR_X"]);
  });

  it("R465: nothing can take the slot between the end of a run and its explaining", async () => {
    const x = await setup({ name: "analyzer" }, {
      explainAfter: (runId) => {
        const { slot } = x.runner;
        const promise = new Promise<void>((done) => void setImmediate(() => (release(job), done())));
        const job: ActiveJob = { kind: "explain", runId, workspaceId: 1, sessionId: "s", controller: new AbortController(), promise };
        slot.take(job);
      },
    });
    const { slot } = x.runner;
    const release = slot.release.bind(slot);
    const seen: (string | undefined)[] = [];
    slot.release = (job) => {
      release(job);
      // Runs before anything that waits after the release: the slot has to be taken by then.
      queueMicrotask(() => seen.push(slot.active?.kind));
    };
    const r = await x.runner.start({ workspaceId: x.workspaceId, sessionId: writeSession(x, 1) });
    expect(r.ok).toBe(true);
    await settle(x.runner);
    expect(seen).toEqual(["explain"]);
  });

  it("R181: a notify that throws does not break the run; each failure is logged with its code only", async () => {
    const logs: string[] = [];
    const x = await setup(
      { name: "analyzer" },
      {
        log: (l) => logs.push(l),
        notify: () => {
          throw Object.assign(new Error("hub broke /secret/path"), { code: "EHUB" });
        },
      },
    );
    const sessionId = writeSession(x, 1);
    const r = await x.runner.start({ workspaceId: x.workspaceId, sessionId });
    if (!r.ok) throw new Error(r.error);
    await settle(x.runner);
    expect(x.runner.get(r.run.id)).toMatchObject({ status: "completed", failureCode: null });
    expect(logs.length).toBeGreaterThan(0);
    expect([...new Set(logs)]).toEqual(["analysis notify failed EHUB"]);
  });

  it("R205: the detail's stoppedPhase is the status the run stopped in (start check, reading the session, preparing code, a failed call, a failed merge, verifying)", async () => {
    let cancelInVerify = false;
    const x = await setup(
      { name: "analyzer", version: "0.0.1" },
      {
        beforeVerify: async () => {
          if (cancelInVerify) void runner!.cancel(runner!.slot.active?.runId!);
        },
      },
    );
    const sessionId = writeSession(x, 1);
    const run = async (): Promise<ReturnType<typeof toDetail>> => {
      const r = await x.runner.start({ workspaceId: x.workspaceId, sessionId });
      if (!r.ok) throw new Error(r.error);
      await settle(x.runner);
      return toDetail(x.runner.get(r.run.id)!, { explain: null, dropped: 0 });
    };

    // queued: the claude version is too old.
    expect(await run()).toMatchObject({ status: "failed", failureCode: "start_check_failed", stoppedPhase: "queued" });

    // reading_session: cancelled while the session's file edits are built.
    resetFake(x, { name: "analyzer" });
    const edits = (await vi.importActual<typeof import("../../../src/server/sessions/fileEdits")>("../../../src/server/sessions/fileEdits")).buildFileEdits;
    vi.mocked(buildFileEdits).mockImplementationOnce(async (...a) => {
      void runner!.cancel(runner!.slot.active?.runId!);
      return edits(...a);
    });
    expect(await run()).toMatchObject({ status: "cancelled", stoppedPhase: "reading_session" });

    // preparing_code: no repos to prepare.
    const repos = vi.spyOn(x.registry, "repos").mockReturnValue([]);
    try {
      expect(await run()).toMatchObject({ status: "failed", failureCode: "start_check_failed", stoppedPhase: "preparing_code" });
    } finally {
      repos.mockRestore();
    }

    // analyzing: a failed call, and a failed merge.
    resetFake(x, { name: "analyzer", steps: { flow: ["auth"] } });
    expect(await run()).toMatchObject({ status: "failed", failureCode: "auth_failed", stoppedPhase: "analyzing" });
    resetFake(x, { name: "analyzer" });
    vi.mocked(mergeAnalysisResults).mockRejectedValueOnce(new MergeError("edit target escapes the repo copy"));
    expect(await run()).toMatchObject({ status: "failed", failureCode: "schema_mismatch", stoppedPhase: "analyzing" });

    // verifying: cancelled before verification.
    cancelInVerify = true;
    expect(await run()).toMatchObject({ status: "cancelled", stoppedPhase: "verifying" });
    cancelInVerify = false;

    // A completed run has none.
    expect(await run()).toMatchObject({ status: "completed", stoppedPhase: null });
  });

  it("R223: a deleted and pruned outside copy whose row has its repo key is analyzed on that repo (temp_worktree), not current_fallback", async () => {
    const x = await setup({ name: "analyzer" });
    const copy2 = join(s.realDir("cfv-run-out-"), "api2");
    const text = "export const inCopyTwo = true;\n";
    git(x.shop.api, x.t.env, "worktree", "add", "-q", "-b", "feature2", copy2);
    writeFileSync(join(copy2, API_FILE), text);
    git(copy2, x.t.env, "commit", "-q", "-am", "copy two work");
    // The refresh stores the copy with its repo's key while the folder exists.
    await x.registry.refreshOutsideCopies(x.workspaceId);
    const apiKey = x.registry.repos(x.workspaceId)!.find((r) => r.defaultCopyPath === x.shop.api)!.key;
    expect(listOutsideCopies(x.db)).toEqual([{ workspaceId: x.workspaceId, path: copy2, repoKey: apiKey }]);
    const b = new SessionBuilder({ home: x.t.home, cwd: copy2, branch: "feature2" });
    b.user("주문 생성 흐름을 고쳐 줘");
    b.toolUse("Write", { file_path: join(copy2, API_FILE), content: text });
    b.assistant("done");
    const sessionId = b.write().sessionId;
    // The copy is deleted and git forgets it: only the stored key ties it to the repo now.
    rmSync(copy2, { recursive: true, force: true });
    git(x.shop.api, x.t.env, "worktree", "prune");

    const r = await x.runner.start({ workspaceId: x.workspaceId, sessionId });
    if (!r.ok) throw new Error(r.error);
    await settle(x.runner);
    const row = x.runner.get(r.run.id)!;
    expect(row.status).toBe("completed");
    expect(row.codeState!.basis).toBe("temp_worktree");
    expect(row.codeState!.missingEditFiles).toEqual([]);
    expect(row.codeState!.repos.find((p) => p.repoKey === apiKey)).toMatchObject({ baseCopyPath: x.shop.api, usedTempWorktree: true, targetBranch: "feature2" });
  });
});
