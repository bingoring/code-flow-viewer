import { it, expect, afterEach } from "vitest";
import { spawn, execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { scratch } from "../helpers/scratch";
import { dataDirPaths, ensureDataDir } from "../../src/server/dataDir";
import { openDatabase, migrate } from "../../src/server/store/db";
import { makeTestHome } from "../helpers/testHome";
import { materializeShop } from "../helpers/exampleRepos";
import { insertWorkspace, replaceRepos } from "../../src/server/store/workspaceStore";
import { insertAnalysisRun, updateAnalysisPhase, setAnalysisPgids, failAnalysisRun, getAnalysisRun } from "../../src/server/store/analysisStore";
import { recoverOnStart } from "../../src/server/lifecycle/recovery";

const s = scratch();
afterEach(() => s.cleanup());

it("empties runs/ and ingests the inbox (R13)", async () => {
  const d = dataDirPaths(s.dir("cfv-rc-")); ensureDataDir(d);
  const db = s.db(openDatabase(d.db)); migrate(db);
  mkdirSync(join(d.runs, "old-run")); writeFileSync(join(d.runs, "old-run", "x"), "1"); writeFileSync(join(d.runs, "stray"), "1");
  const r = await recoverOnStart(d, db, () => {});
  expect(r.clearedRuns).toBe(2);
  expect(readdirSync(d.runs)).toEqual([]);
  expect(r.inbox).toEqual({ inserted: 0, duplicates: 0, rejected: 0 });
});

it("does not fail because of one inbox file, nor because the inbox cannot be read (R13, R35)", async () => {
  const d = dataDirPaths(s.dir("cfv-rc-")); ensureDataDir(d);
  const db = s.db(openDatabase(d.db)); migrate(db);
  const event = JSON.stringify({ v: 1, type: "session-start", at: "2026-12-10T00:00:00Z", workspace: "/w", cwd: "/w", hookInput: { session_id: "s1" }, repos: [] });
  writeFileSync(join(d.inbox, "session-start-1-1.json"), "{broken");
  writeFileSync(join(d.inbox, "session-start-2-1.json"), event);
  chmodSync(d.inboxRejected, 0o500);
  const lines: string[] = [];
  try {
    expect((await recoverOnStart(d, db, (l) => lines.push(l))).inbox).toEqual({ inserted: 1, duplicates: 0, rejected: 0 });
  } finally {
    chmodSync(d.inboxRejected, 0o700);
  }
  expect(lines).toEqual(["inbox could not process session-start-1-1.json: EACCES"]);

  rmSync(d.inbox, { recursive: true, force: true });
  lines.length = 0;
  expect((await recoverOnStart(d, db, (l) => lines.push(l))).inbox).toEqual({ inserted: 0, duplicates: 0, rejected: 0 });
  expect(lines).toEqual(["recovery could not read the inbox: ENOENT"]);
});

/** A detached stand-in for claude: a script named claude, so its command line contains "claude". */
function spawnFakeClaude(): ReturnType<typeof spawn> {
  const fake = join(s.realDir("cfv-rcf-"), "claude");
  writeFileSync(fake, "#!/bin/sh\nwhile :; do sleep 1; done\n");
  chmodSync(fake, 0o755);
  return spawn(fake, [], { detached: true, stdio: "ignore" });
}

it("R102: marks unfinished analysis_runs as failed(server_restart), kills recorded live pgids (ignoring pid<=1/self), removes leftover worktrees/ and runs git worktree prune", async () => {
  const t = makeTestHome();
  const child = spawnFakeClaude();
  try {
    const d = dataDirPaths(s.realDir("cfv-rc-")); ensureDataDir(d);
    const db = s.db(openDatabase(d.db)); migrate(db);
    const base = s.realDir("cfv-rcr-");
    const repo = materializeShop(base, t.env).api;
    const git = (...args: string[]): string => execFileSync("git", ["-C", repo, ...args], { env: { ...t.env, GIT_CONFIG_GLOBAL: "/dev/null" }, encoding: "utf8" });

    // A registered workspace whose default copy is the repo.
    const wsId = insertWorkspace(db, { root: base, name: "w", registeredAt: "2026-12-10T00:00:00Z" });
    replaceRepos(db, wsId, { repos: [{ key: "k", displayName: "api", defaultCopyPath: repo, defaultCopyBy: "auto", copies: [{ path: repo, kind: "checkout", branch: "main" }] }], skipped: [], truncated: false }, "2026-12-10T00:00:00Z");

    // A leftover worktree (folder present) and a stale registration (folder already gone).
    const leftover = join(d.worktrees, "run1-0");
    git("worktree", "add", "-q", "--detach", leftover, "main");
    const gone = join(d.worktrees, "run1-1");
    git("worktree", "add", "-q", "--detach", gone, "main");
    rmSync(gone, { recursive: true, force: true });
    writeFileSync(join(d.worktrees, "stray-file"), "1");
    mkdirSync(join(d.runs, "run1")); writeFileSync(join(d.runs, "run1", "x"), "1");

    const base0 = (id: string) => ({ id, workspaceId: wsId, sessionId: "11111111-1111-4111-8111-111111111111", sessionFile: "/s.jsonl", analyzerVersion: "1", model: null, batchSize: 20, concurrency: 2, startedAt: "2026-12-10T00:00:00Z" });
    insertAnalysisRun(db, base0("run1"));
    updateAnalysisPhase(db, "run1", "analyzing");
    setAnalysisPgids(db, "run1", [child.pid!, 1, 0, process.pid]);
    insertAnalysisRun(db, base0("run2"));
    updateAnalysisPhase(db, "run2", "analyzing");
    insertAnalysisRun(db, base0("run3"));
    failAnalysisRun(db, "run3", { failureCode: "schema_mismatch", failureDetail: "d", finishedAt: "2026-12-10T00:00:01Z", durationMs: 1 });

    const lines: string[] = [];
    const exited = new Promise<string | null>((res) => child.on("exit", (_c, sig) => res(sig)));
    const r = await recoverOnStart(d, db, (l) => lines.push(l), undefined, t.env);

    expect(r.restartedRuns).toBe(2);
    expect(getAnalysisRun(db, "run1")).toMatchObject({ status: "failed", failureCode: "server_restart", pgids: [], durationMs: null });
    expect(getAnalysisRun(db, "run2")?.failureCode).toBe("server_restart");
    expect(getAnalysisRun(db, "run3")?.failureCode).toBe("schema_mismatch");
    expect(await exited).toBe("SIGTERM"); // the recorded live group was killed; pid 1, 0 and self were ignored
    expect(readdirSync(d.worktrees)).toEqual([]);
    expect(readdirSync(d.runs)).toEqual([]);
    const listed = git("worktree", "list", "--porcelain");
    expect(listed).not.toContain("run1-0");
    expect(listed).not.toContain("run1-1");
    expect(existsSync(leftover)).toBe(false);
    expect(lines.join("\n")).not.toContain("could not");
  } finally {
    try { process.kill(-child.pid!, "SIGKILL"); } catch { /* already gone */ }
    t.cleanup();
  }
});

it("R124: a run left in verifying becomes failed(server_restart)", async () => {
  const d = dataDirPaths(s.realDir("cfv-rc-")); ensureDataDir(d);
  const db = s.db(openDatabase(d.db)); migrate(db);
  const wsId = insertWorkspace(db, { root: s.realDir("cfv-rcw-"), name: "w", registeredAt: "2026-12-10T00:00:00Z" });
  insertAnalysisRun(db, { id: "run1", workspaceId: wsId, sessionId: "11111111-1111-4111-8111-111111111111", sessionFile: "/s.jsonl", analyzerVersion: "1", model: null, batchSize: 20, concurrency: 2, startedAt: "2026-12-10T00:00:00Z" });
  updateAnalysisPhase(db, "run1", "verifying");
  const t = makeTestHome();
  try {
    const r = await recoverOnStart(d, db, () => {}, undefined, t.env);
    expect(r.restartedRuns).toBe(1);
    expect(getAnalysisRun(db, "run1")).toMatchObject({ status: "failed", failureCode: "server_restart", verified: false });
  } finally {
    t.cleanup();
  }
});

it("R102: does not kill a recorded pid whose live process is not claude (pid reuse) and logs one line without its command", async () => {
  const t = makeTestHome();
  const other = spawn("sleep", ["60"], { detached: true, stdio: "ignore" });
  try {
    const d = dataDirPaths(s.realDir("cfv-rc-")); ensureDataDir(d);
    const db = s.db(openDatabase(d.db)); migrate(db);
    const wsId = insertWorkspace(db, { root: s.realDir("cfv-rcw-"), name: "w", registeredAt: "2026-12-10T00:00:00Z" });
    insertAnalysisRun(db, { id: "run1", workspaceId: wsId, sessionId: "11111111-1111-4111-8111-111111111111", sessionFile: "/s.jsonl", analyzerVersion: "1", model: null, batchSize: 20, concurrency: 2, startedAt: "2026-12-10T00:00:00Z" });
    updateAnalysisPhase(db, "run1", "analyzing");
    setAnalysisPgids(db, "run1", [other.pid!]);
    const lines: string[] = [];
    await recoverOnStart(d, db, (l) => lines.push(l), undefined, t.env);
    expect(getAnalysisRun(db, "run1")).toMatchObject({ status: "failed", failureCode: "server_restart", pgids: [] });
    await new Promise((r) => setTimeout(r, 300));
    expect(() => process.kill(other.pid!, 0)).not.toThrow(); // still alive
    expect(lines).toEqual(["recovery skipped a recorded process that is not claude"]);
  } finally {
    try { process.kill(-other.pid!, "SIGKILL"); } catch { /* already gone */ }
    t.cleanup();
  }
});
