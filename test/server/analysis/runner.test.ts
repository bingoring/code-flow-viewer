import { describe, it, expect, afterEach, vi } from "vitest";
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { scratch } from "../../helpers/scratch";
import { makeTestHome, type TestHome } from "../../helpers/testHome";
import { materializeShop } from "../../helpers/exampleRepos";
import { installFakeClaude, readFakeAnalyzerCalls, readFakeClaudeLast, type FakeScenario } from "../../helpers/fakeClaude";
import { SessionBuilder } from "../../helpers/sessionBuilder";
import { waitFor } from "../../helpers/wait";
import { dataDirPaths, ensureDataDir, type DataDir } from "../../../src/server/dataDir";
import { migrate, openDatabase } from "../../../src/server/store/db";
import { listAnalysisRuns, listAnalysisRunSummaries } from "../../../src/server/store/analysisStore";
import { listFlowsByRun, saveVerifiedRun } from "../../../src/server/store/mapStore";
import { removeTempWorktree } from "../../../src/server/analysis/worktree";
import { verifyRun } from "../../../src/server/verify/verifier";
import { SessionIndex } from "../../../src/server/sessions/sessionIndex";
import { WorkspaceRegistry } from "../../../src/server/workspaces/registry";
import { AnalysisRunner, type AnalysisRunnerDeps } from "../../../src/server/analysis/runner";
import { ANALYZER_VERSION } from "../../../src/server/analysis/prompts";
import type { DatabaseSync } from "node:sqlite";

// The real verifier, wrapped so a test can see what the runner passed it.
vi.mock("../../../src/server/verify/verifier", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../src/server/verify/verifier")>();
  return { ...actual, verifyRun: vi.fn(actual.verifyRun) };
});

vi.mock("../../../src/server/analysis/worktree", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../src/server/analysis/worktree")>();
  return { ...actual, removeTempWorktree: vi.fn(actual.removeTempWorktree) };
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

const API_FILE = "src/app.ts";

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

interface Setup {
  t: TestHome;
  base: string;
  shop: { web: string; api: string; worker: string };
  dataDir: DataDir;
  db: DatabaseSync;
  registry: WorkspaceRegistry;
  workspaceId: number;
  runner: AnalysisRunner;
}

async function setup(scenario: FakeScenario, opts: Partial<AnalysisRunnerDeps> = {}): Promise<Setup> {
  const home = makeTestHome();
  t = home;
  installFakeClaude(home, scenario);
  const base = s.realDir("cfv-run-");
  const shop = materializeShop(base, home.env);
  const dataDir = dataDirPaths(home.home);
  ensureDataDir(dataDir);
  const db = s.db(openDatabase(dataDir.db));
  migrate(db);
  const registry = new WorkspaceRegistry({ db, dataDir, env: home.env });
  const reg = await registry.register(base);
  if (!reg.ok) throw new Error(`register failed: ${reg.error}`);
  runner = new AnalysisRunner({
    home: home.home,
    sessionIndex: new SessionIndex(db),
    db,
    dataDir,
    registry,
    env: home.env,
    claudeFallbacks: [],
    ...opts,
  });
  return { t: home, base, shop, dataDir, db, registry, workspaceId: reg.workspace.id, runner };
}

/** A session in the api copy with `reads` Read calls (one activity each). */
function writeSession(x: Setup, reads: number, opts: { branch?: string; write?: string } = {}): string {
  const b = new SessionBuilder({ home: x.t.home, cwd: x.shop.api, branch: opts.branch ?? "main" });
  b.user("주문 생성 흐름을 고쳐 줘");
  for (let i = 0; i < reads; i++) b.toolUse("Read", { file_path: join(x.shop.api, API_FILE) });
  if (opts.write !== undefined) b.toolUse("Write", { file_path: join(x.shop.api, API_FILE), content: opts.write });
  b.assistant("done");
  return b.write().sessionId;
}

/** A new scenario with fresh attempt counters and call log. */
function resetFake(x: Setup, scenario: FakeScenario): void {
  for (const f of readdirSync(x.t.home)) {
    if (f.startsWith(".fake-claude-attempt-") || f === ".fake-claude-calls.jsonl") rmSync(join(x.t.home, f));
  }
  installFakeClaude(x.t, scenario);
}

const settle = async (r: AnalysisRunner): Promise<void> => {
  expect(await waitFor(() => !r.running, 20_000, 20)).toBe(true);
};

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
    expect(x.runner.activeRunId).toBe(started.run.id);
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

  it("R97: retries a mismatched batch once, and fails with incomplete_output on second mismatch (aborting sibling batches without marking cancelled)", async () => {
    // (1) one mismatch, then a good answer: the run completes and only that batch was called twice.
    const x = await setup({ name: "analyzer", steps: { "batch-1": ["mismatch", "ok"] } }, { batchSize: 2, concurrency: 2 });
    const sessionId = writeSession(x, 4);
    const a = await x.runner.start({ workspaceId: x.workspaceId, sessionId });
    if (!a.ok) throw new Error(a.error);
    await settle(x.runner);
    expect(x.runner.get(a.run.id)).toMatchObject({ status: "completed", completedCalls: 3, totalCalls: 3 });
    const startsA = readFakeAnalyzerCalls(x.t).filter((c) => c.event === "start").map((c) => `${c.key}#${c.attempt}`).sort();
    expect(startsA).toEqual(["batch-0#0", "batch-1#0", "batch-1#1", "flow#0"]);

    // (2) batch 0 mismatches twice while batch 1 hangs: the run fails fast and the sibling is stopped.
    resetFake(x, { name: "analyzer", steps: { "batch-0": ["mismatch", "mismatch"], "batch-1": ["hang"] } });
    const startedAt = Date.now();
    const b = await x.runner.start({ workspaceId: x.workspaceId, sessionId });
    if (!b.ok) throw new Error(b.error);
    await settle(x.runner);
    expect(Date.now() - startedAt).toBeLessThan(15_000);
    const row = x.runner.get(b.run.id)!;
    expect(row).toMatchObject({ status: "failed", failureCode: "incomplete_output", output: null, sessionSnapshot: null, pgids: [] });
    expect(row.failureDetail).toMatch(/묶음 0/);
    const calls = readFakeAnalyzerCalls(x.t);
    expect(calls.filter((c) => c.key === "batch-0" && c.event === "start")).toHaveLength(2);
    const sibling = calls.find((c) => c.key === "batch-1" && c.event === "start")!;
    expect(await waitFor(() => !pidAlive(sibling.pid), 10_000, 50)).toBe(true);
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
    expect(r2).toEqual({ ok: false, error: "analysis_running", activeRunId: null });
    if (!r1.ok) throw new Error(r1.error);
    expect(x.runner.running).toBe(true);
    expect(await x.runner.start({ workspaceId: x.workspaceId, sessionId: small })).toEqual({ ok: false, error: "analysis_running", activeRunId: r1.run.id });
    await x.runner.cancel(r1.run.id);
    expect(x.runner.running).toBe(false);
    expect(x.runner.activeRunId).toBeNull();

    // Unknown workspace / session.
    expect(await x.runner.start({ workspaceId: 999, sessionId: small })).toEqual({ ok: false, error: "workspace_not_found" });
    expect(await x.runner.start({ workspaceId: x.workspaceId, sessionId: "00000000-0000-4000-8000-000000000000" })).toEqual({ ok: false, error: "session_not_found" });

    // Above the threshold: no run is made without confirm.
    const before = listAnalysisRuns(x.db, x.workspaceId).length;
    const c = await x.runner.start({ workspaceId: x.workspaceId, sessionId: large });
    expect(c).toEqual({
      ok: false,
      error: "confirmation_required",
      estimate: { sessionId: large, activityCount: 3, batchSize: 1, estimatedBatches: 3, estimatedCalls: 4, confirmThreshold: 3, requiresConfirmation: true },
    });
    expect(listAnalysisRuns(x.db, x.workspaceId)).toHaveLength(before);
    expect(x.runner.running).toBe(false);
    const ok = await x.runner.start({ workspaceId: x.workspaceId, sessionId: large, confirm: true, model: "sonnet" });
    if (!ok.ok) throw new Error(ok.error);
    expect(ok.run).toMatchObject({ model: "sonnet", status: "queued" });
    // The call log line is written after the fake records its argv; wait for this run's flow call by its pid.
    expect(await waitFor(() => x.runner.get(ok.run.id)!.pgids.length > 0, 15_000, 20)).toBe(true);
    const flowPid = x.runner.get(ok.run.id)!.pgids[0];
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

  it("R97: a batch call that times out or exits is not retried (timeout / process_exit)", async () => {
    const x = await setup({ name: "analyzer", steps: { "batch-0": ["hang"] } }, { timeouts: { batchMs: 1500 } });
    const sessionId = writeSession(x, 1);
    const a = await x.runner.start({ workspaceId: x.workspaceId, sessionId });
    if (!a.ok) throw new Error(a.error);
    await settle(x.runner);
    expect(x.runner.get(a.run.id)).toMatchObject({ status: "failed", failureCode: "timeout", output: null, pgids: [] });
    expect(readFakeAnalyzerCalls(x.t).filter((c) => c.key === "batch-0" && c.event === "start")).toHaveLength(1);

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
    runner = new AnalysisRunner({ home: x.t.home, sessionIndex: new SessionIndex(x.db), db, dataDir: x.dataDir, registry: x.registry, env: x.t.env, claudeFallbacks: [], log: (l) => logs.push(l) });
    const sessionId = writeSession(x, 1);
    const r = await runner.start({ workspaceId: x.workspaceId, sessionId });
    if (!r.ok) throw new Error(r.error);
    await settle(runner);
    expect(thrown).toBe(true);
    expect(runner.get(r.run.id)).toMatchObject({ status: "failed", failureCode: "process_exit", output: null, sessionSnapshot: null, pgids: [] });
    expect(logs).toEqual(["analysis run final write failed ERR_SQLITE_ERROR"]);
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
    const flowPid = x.runner.get(c.run.id)!.pgids[0]!;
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
  function featureSetup(x: Setup, text: string): string {
    git(x.shop.api, x.t.env, "checkout", "-q", "-b", "feature");
    writeFileSync(join(x.shop.api, API_FILE), text);
    git(x.shop.api, x.t.env, "commit", "-q", "-am", "feature work");
    git(x.shop.api, x.t.env, "checkout", "-q", "main");
    return writeSession(x, 2, { branch: "feature", write: text });
  }

  it("R124: goes analyzing -> verifying -> completed, judges the temp worktree code before it is removed, fills the map and sets verified", async () => {
    const seen: { status: string; worktrees: string[] }[] = [];
    const saveSpy = vi.fn(saveVerifiedRun);
    const x = await setup(
      { name: "analyzer" },
      {
        saveVerifiedRun: saveSpy,
        beforeVerify: async () => {
          const id = runner!.activeRunId!;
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
          void runner!.cancel(runner!.activeRunId!); // aborts at once; awaiting it here would wait for this very hook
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
    vi.mocked(removeTempWorktree).mockImplementationOnce(async (...a) => {
      void runner!.cancel(runner!.activeRunId!); // verification is done; the cancel comes while the worktree is removed
      return real.removeTempWorktree(...a);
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
