import { it, expect, afterEach } from "vitest";
import { spawn, execFileSync } from "node:child_process";
import { appendFileSync, chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { DataDir } from "../../src/server/dataDir";
import { scratch } from "../helpers/scratch";
import { dataDirPaths, ensureDataDir } from "../../src/server/dataDir";
import { openDatabase, migrate } from "../../src/server/store/db";
import { makeTestHome } from "../helpers/testHome";
import { materializeShop, makeGitRepo, exampleGit } from "../helpers/exampleRepos";
import { insertWorkspace, listOutsideCopies, listRepos, replaceRepos, upsertOutsideCopies } from "../../src/server/store/workspaceStore";
import { insertAnalysisRun, updateAnalysisPhase, setAnalysisPgids, failAnalysisRun, getAnalysisRun, type RecordedGroup } from "../../src/server/store/analysisStore";
import { getExplainJob, setExplainPgids, startExplainJob } from "../../src/server/store/explainStore";
import { clearLeftovers, elapsedMs, recoverOnStart } from "../../src/server/lifecycle/recovery";

const s = scratch();
afterEach(() => s.cleanup());

it("empties runs/ and ingests the inbox (R13)", async () => {
  const d = dataDirPaths(s.dir("cfv-rc-")); ensureDataDir(d);
  const db = s.db(openDatabase(d.db)); migrate(db);
  mkdirSync(join(d.runs, "old-run")); writeFileSync(join(d.runs, "old-run", "x"), "1"); writeFileSync(join(d.runs, "stray"), "1");
  const r = await recover(d, db, () => {});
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
    expect((await recover(d, db, (l) => lines.push(l))).inbox).toEqual({ inserted: 1, duplicates: 0, rejected: 0 });
  } finally {
    chmodSync(d.inboxRejected, 0o700);
  }
  expect(lines).toEqual(["inbox could not process session-start-1-1.json: EACCES"]);

  rmSync(d.inbox, { recursive: true, force: true });
  lines.length = 0;
  expect((await recover(d, db, (l) => lines.push(l))).inbox).toEqual({ inserted: 0, duplicates: 0, rejected: 0 });
  expect(lines).toEqual(["recovery could not read the inbox: ENOENT"]);
});

/** The whole of it, as serve.ts runs it: the git part goes on beside the rest of the start (R387). */
async function recover(...args: Parameters<typeof recoverOnStart>): ReturnType<typeof recoverOnStart> {
  const r = await recoverOnStart(...args);
  await clearLeftovers(r.leftovers, args[0], args[2], args[4]);
  return r;
}

const startedNow = (pid: number): RecordedGroup => ({ pid, at: Date.now() });

/** A detached stand-in for claude: a script named claude, so its command line contains "claude". */
function spawnFakeClaude(): ReturnType<typeof spawn> {
  const fake = join(s.realDir("cfv-rcf-"), "claude");
  writeFileSync(fake, "#!/bin/sh\nwhile :; do sleep 1; done\n");
  chmodSync(fake, 0o755);
  return spawn(fake, [], { detached: true, stdio: "ignore" });
}

it("R102: marks unfinished analysis_runs as failed(server_restart), kills recorded live pgids (ignoring pid<=1/self), removes leftover worktrees/ with their registrations, and no other", async () => {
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
    // R349: a worktree of the user whose folder is away while the server starts.
    const users = join(base, "hotfix");
    git("worktree", "add", "-q", "--detach", users, "main");
    renameSync(users, `${users}-moved`);
    mkdirSync(join(d.runs, "run1")); writeFileSync(join(d.runs, "run1", "x"), "1");

    const base0 = (id: string) => ({ id, workspaceId: wsId, sessionId: "11111111-1111-4111-8111-111111111111", sessionFile: "/s.jsonl", analyzerVersion: "1", model: null, batchSize: 20, concurrency: 2, startedAt: new Date().toISOString() });
    insertAnalysisRun(db, base0("run1"));
    updateAnalysisPhase(db, "run1", "analyzing");
    setAnalysisPgids(db, "run1", [child.pid!, 1, 0, process.pid].map(startedNow));
    insertAnalysisRun(db, base0("run2"));
    updateAnalysisPhase(db, "run2", "analyzing");
    insertAnalysisRun(db, base0("run3"));
    failAnalysisRun(db, "run3", { failureCode: "schema_mismatch", failureDetail: "d", finishedAt: "2026-12-10T00:00:01Z", durationMs: 1 });

    const lines: string[] = [];
    const exited = new Promise<string | null>((res) => child.on("exit", (_c, sig) => res(sig)));
    const r = await recover(d, db, (l) => lines.push(l), undefined, t.env);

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
    renameSync(`${users}-moved`, users);
    expect(execFileSync("git", ["-C", users, "status", "--porcelain"], { env: { ...t.env, GIT_CONFIG_GLOBAL: "/dev/null" }, encoding: "utf8" })).toBe("");
    expect(lines.join("\n")).not.toContain("could not");
  } finally {
    try { process.kill(-child.pid!, "SIGKILL"); } catch { /* already gone */ }
    t.cleanup();
  }
});

it("R471: an explaining job left running is stopped, its own groups are ended and its folder is gone, and the analysis stays completed", async () => {
  const t = makeTestHome();
  const mine = spawnFakeClaude();
  const other = spawn("sleep", ["60"], { detached: true, stdio: "ignore" });
  try {
    const d = dataDirPaths(s.realDir("cfv-rc-")); ensureDataDir(d);
    const db = s.db(openDatabase(d.db)); migrate(db);
    const workspaceId = insertWorkspace(db, { root: s.realDir("cfv-rcw-"), name: "w", registeredAt: "2026-12-10T00:00:00Z" });
    const startedAt = new Date().toISOString();
    insertAnalysisRun(db, { id: "run1", workspaceId, sessionId: "s", sessionFile: "/s.jsonl", analyzerVersion: "1", model: null, batchSize: 20, concurrency: 2, startedAt });
    db.exec("UPDATE analysis_runs SET status = 'completed', verified = 1");
    startExplainJob(db, { runId: "run1", flowId: null, model: null, totalCalls: 2, startedAt });
    setExplainPgids(db, "run1", [mine.pid!, other.pid!].map(startedNow));
    mkdirSync(join(d.runs, "explain-run1"));

    const lines: string[] = [];
    const exited = new Promise<string | null>((res) => mine.on("exit", (_c, sig) => res(sig)));
    const r = await recover(d, db, (l) => lines.push(l), undefined, t.env);
    expect(r.restartedRuns).toBe(0);
    expect(getExplainJob(db, "run1")).toMatchObject({ status: "stopped", failureCode: "server_restart", totalCalls: 2 });
    expect(getAnalysisRun(db, "run1")).toMatchObject({ status: "completed", failureCode: null });
    expect(await exited).toBe("SIGTERM");
    expect([other.exitCode, other.signalCode]).toEqual([null, null]);
    expect(lines).toEqual(["recovery skipped a recorded process that is not claude"]);
    expect(readdirSync(d.runs)).toEqual([]);
    expect((await recover(d, db, () => {}, undefined, t.env)).clearedRuns).toBe(0);
  } finally {
    for (const p of [mine, other]) try { process.kill(-p.pid!, "SIGKILL"); } catch { /* already gone */ }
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
    const r = await recover(d, db, () => {}, undefined, t.env);
    expect(r.restartedRuns).toBe(1);
    expect(getAnalysisRun(db, "run1")).toMatchObject({ status: "failed", failureCode: "server_restart", verified: false });
  } finally {
    t.cleanup();
  }
});

it("R371: kills nothing that a run from before the last restart of the computer recorded: its pid belongs to another program by now", async () => {
  const t = makeTestHome();
  const child = spawnFakeClaude();
  const alive = async (): Promise<boolean> => {
    await new Promise((r) => setTimeout(r, 300));
    return child.exitCode === null && child.signalCode === null;
  };
  try {
    const d = dataDirPaths(s.realDir("cfv-rc-")); ensureDataDir(d);
    const db = s.db(openDatabase(d.db)); migrate(db);
    const wsId = insertWorkspace(db, { root: s.realDir("cfv-rcw-"), name: "w", registeredAt: "2026-12-10T00:00:00Z" });
    const restartAfter = async (id: string, bootedAt: string): Promise<void> => {
      insertAnalysisRun(db, { id, workspaceId: wsId, sessionId: "11111111-1111-4111-8111-111111111111", sessionFile: "/s.jsonl", analyzerVersion: "1", model: null, batchSize: 20, concurrency: 2, startedAt: "2026-12-10T00:00:00Z" });
      updateAnalysisPhase(db, id, "analyzing");
      setAnalysisPgids(db, id, [startedNow(child.pid!)]);
      await recover(d, db, () => {}, undefined, t.env, Date.parse(bootedAt));
      expect(getAnalysisRun(db, id)).toMatchObject({ status: "failed", failureCode: "server_restart", pgids: [] });
    };
    await restartAfter("before", "2026-12-10T00:00:01Z");
    expect(await alive()).toBe(true);
    // The time of the last restart is the computer's own when none is given.
    insertAnalysisRun(db, { id: "long ago", workspaceId: wsId, sessionId: "11111111-1111-4111-8111-111111111111", sessionFile: "/s.jsonl", analyzerVersion: "1", model: null, batchSize: 20, concurrency: 2, startedAt: "2001-01-01T00:00:00Z" });
    updateAnalysisPhase(db, "long ago", "analyzing");
    setAnalysisPgids(db, "long ago", [startedNow(child.pid!)]);
    await recover(d, db, () => {}, undefined, t.env);
    expect(await alive()).toBe(true);
    await restartAfter("since", "2026-12-09T00:00:00Z");
    expect(await alive()).toBe(false);
  } finally {
    try { process.kill(-child.pid!, "SIGKILL"); } catch { /* already gone */ }
    t.cleanup();
  }
});

it("R388: a claude that did not start when the recorded one did is another one, under a pid that was given out again", async () => {
  const t = makeTestHome();
  const child = spawnFakeClaude();
  try {
    const d = dataDirPaths(s.realDir("cfv-rc-")); ensureDataDir(d);
    const db = s.db(openDatabase(d.db)); migrate(db);
    const wsId = insertWorkspace(db, { root: s.realDir("cfv-rcw-"), name: "w", registeredAt: "2026-12-10T00:00:00Z" });
    const restartWith = async (id: string, group: RecordedGroup): Promise<string[]> => {
      insertAnalysisRun(db, { id, workspaceId: wsId, sessionId: "11111111-1111-4111-8111-111111111111", sessionFile: "/s.jsonl", analyzerVersion: "1", model: null, batchSize: 20, concurrency: 2, startedAt: new Date().toISOString() });
      updateAnalysisPhase(db, id, "analyzing");
      setAnalysisPgids(db, id, [group]);
      const lines: string[] = [];
      await recover(d, db, (l) => lines.push(l), undefined, t.env, 0);
      await new Promise((r) => setTimeout(r, 300));
      return lines;
    };
    const now = Date.now();
    expect(await restartWith("earlier", { pid: child.pid!, at: now - 9000 })).toEqual(["recovery skipped a recorded process that is not claude"]);
    expect(await restartWith("later", { pid: child.pid!, at: now + 60_000 })).toEqual(["recovery skipped a recorded process that is not claude"]);
    expect([child.exitCode, child.signalCode]).toEqual([null, null]);
    expect(await restartWith("ours", { pid: child.pid!, at: now })).toEqual([]);
    expect(child.signalCode).toBe("SIGTERM");
  } finally {
    try { process.kill(-child.pid!, "SIGKILL"); } catch { /* already gone */ }
    t.cleanup();
  }
});

it("R388: reads the elapsed time of ps with hours and days", () => {
  const s = 1000, m = 60 * s, h = 60 * m;
  expect(["00:07", "12:34", "03:00:01", "2-03:04:05"].map(elapsedMs)).toEqual([7 * s, 12 * m + 34 * s, 3 * h + s, 51 * h + 4 * m + 5 * s]);
  expect(elapsedMs("ELAPSED")).toBeNaN();
});

it("R388: leaves a group whose first process is gone: nothing tells whose it is", async () => {
  const t = makeTestHome();
  const leader = spawn("/bin/sh", ["-c", "sleep 60 & echo $!"], { detached: true, stdio: ["ignore", "pipe", "ignore"] });
  const member = Number(await new Promise<string>((r) => leader.stdout.once("data", (b) => r(String(b)))));
  if (leader.exitCode === null) await new Promise((r) => leader.once("exit", r));
  try {
    const d = dataDirPaths(s.realDir("cfv-rc-")); ensureDataDir(d);
    const db = s.db(openDatabase(d.db)); migrate(db);
    const wsId = insertWorkspace(db, { root: s.realDir("cfv-rcw-"), name: "w", registeredAt: "2026-12-10T00:00:00Z" });
    insertAnalysisRun(db, { id: "run1", workspaceId: wsId, sessionId: "11111111-1111-4111-8111-111111111111", sessionFile: "/s.jsonl", analyzerVersion: "1", model: null, batchSize: 20, concurrency: 2, startedAt: new Date().toISOString() });
    updateAnalysisPhase(db, "run1", "analyzing");
    setAnalysisPgids(db, "run1", [startedNow(leader.pid!)]);
    await recover(d, db, () => {}, undefined, t.env, 0);
    await new Promise((r) => setTimeout(r, 300));
    expect(() => process.kill(member, 0)).not.toThrow();
  } finally {
    try { process.kill(member, "SIGKILL"); } catch { /* already gone */ }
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
    insertAnalysisRun(db, { id: "run1", workspaceId: wsId, sessionId: "11111111-1111-4111-8111-111111111111", sessionFile: "/s.jsonl", analyzerVersion: "1", model: null, batchSize: 20, concurrency: 2, startedAt: new Date().toISOString() });
    updateAnalysisPhase(db, "run1", "analyzing");
    setAnalysisPgids(db, "run1", [startedNow(other.pid!)]);
    const lines: string[] = [];
    await recover(d, db, (l) => lines.push(l), undefined, t.env);
    expect(getAnalysisRun(db, "run1")).toMatchObject({ status: "failed", failureCode: "server_restart", pgids: [] });
    await new Promise((r) => setTimeout(r, 300));
    expect(() => process.kill(other.pid!, 0)).not.toThrow(); // still alive
    expect(lines).toEqual(["recovery skipped a recorded process that is not claude"]);
  } finally {
    try { process.kill(-other.pid!, "SIGKILL"); } catch { /* already gone */ }
    t.cleanup();
  }
});

/** R224: an outer repo with one submodule checkout; returns the submodule checkout path. */
function makeSubmoduleCheckout(base: string, name: string, env: NodeJS.ProcessEnv): string {
  const inner = join(base, `${name}-inner`);
  makeGitRepo(inner, { "a.txt": "a" }, { env });
  const outer = join(base, `${name}-outer`);
  makeGitRepo(outer, { "b.txt": "b" }, { env });
  exampleGit(outer, ["-c", "protocol.file.allow=always", "submodule", "add", "-q", inner, "sub"], env);
  exampleGit(outer, ["commit", "-q", "-m", "add sub"], env);
  return join(outer, "sub");
}

function gitOut(repo: string, env: NodeJS.ProcessEnv, ...args: string[]): string {
  return execFileSync("git", ["-C", repo, ...args], { env: { ...env, GIT_CONFIG_GLOBAL: "/dev/null" }, encoding: "utf8" });
}

/** A locked temp worktree under d.worktrees made from `repo`. */
function lockedWorktree(d: DataDir, repo: string, id: string, env: NodeJS.ProcessEnv): string {
  const wt = join(d.worktrees, id);
  gitOut(repo, env, "worktree", "add", "-q", "--detach", wt, "HEAD");
  gitOut(repo, env, "worktree", "lock", wt);
  return wt;
}

function registerCopies(db: ReturnType<typeof openDatabase>, root: string, copies: string[]): void {
  const wsId = insertWorkspace(db, { root, name: "w", registeredAt: "2026-12-10T00:00:00Z" });
  replaceRepos(db, wsId, { repos: [{ key: "k", displayName: "sub", defaultCopyPath: copies[0]!, defaultCopyBy: "auto", copies: copies.map((path, i) => ({ path, kind: i === 0 ? "checkout" as const : "worktree" as const, branch: null })) }], skipped: [], truncated: false }, "2026-12-10T00:00:00Z");
}

it("R377: forgets the temporary worktrees that older versions stored as copies outside a workspace, and only those", async () => {
  const d = dataDirPaths(s.realDir("cfv-rc-")); ensureDataDir(d);
  const db = s.db(openDatabase(d.db)); migrate(db);
  const base = s.realDir("cfv-rcs-");
  registerCopies(db, base, [join(base, "sub")]);
  const at = "2026-12-10T00:00:00Z";
  upsertOutsideCopies(db, 1, ["/elsewhere/wt", join(d.worktrees, "run1-0"), `${d.worktrees}-mine`].map((path) => ({ path, repoKey: "k" })), at);
  await recover(d, db, () => {});
  expect(listOutsideCopies(db).map((c) => c.path).sort()).toEqual(["/elsewhere/wt", `${d.worktrees}-mine`].sort());
});

it("R377: takes the temporary worktrees that a scan of an older version stored among the copies of a repo from it", async () => {
  const d = dataDirPaths(s.realDir("cfv-rc-")); ensureDataDir(d);
  const db = s.db(openDatabase(d.db)); migrate(db);
  const base = s.realDir("cfv-rcs-");
  const temp = join(d.worktrees, "run1-0");
  const at = "2026-12-10T00:00:00Z";
  const id = insertWorkspace(db, { root: base, name: "w", registeredAt: at });
  const repo = (key: string, defaultCopyPath: string, paths: string[], by: "auto" | "owner" = "owner") => ({ key, displayName: key, defaultCopyPath, defaultCopyBy: by, copies: paths.map((path) => ({ path, kind: "checkout" as const, branch: null })) });
  const repos = [
    repo("chosen", `${temp}-a`, [`${temp}-a`, join(base, "a-long-name"), join(base, "a")]),
    repo("kept", join(base, "b2"), [`${temp}-b`, join(base, "b"), join(base, "b2")]),
    repo("only", `${temp}-c`, [`${temp}-c`]),
    repo("other", join(base, "d"), [join(base, "d")], "auto"),
  ];
  replaceRepos(db, id, { repos, skipped: [], truncated: false }, at);
  await recover(d, db, () => {});
  expect(listRepos(db, id).map((r) => [r.key, r.defaultCopyPath, r.defaultCopyBy, r.copies.map((c) => c.path)])).toEqual([
    ["chosen", join(base, "a"), "auto", [join(base, "a"), join(base, "a-long-name")]],
    ["kept", join(base, "b2"), "owner", [join(base, "b"), join(base, "b2")]],
    ["other", join(base, "d"), "auto", [join(base, "d")]],
  ]);
});

it("R224: removes a locked temp worktree made from a registered submodule checkout and unregisters it", async () => {
  const t = makeTestHome();
  try {
    const d = dataDirPaths(s.realDir("cfv-rc-")); ensureDataDir(d);
    const db = s.db(openDatabase(d.db)); migrate(db);
    const base = s.realDir("cfv-rcs-");
    const sub = makeSubmoduleCheckout(base, "a", t.env);
    registerCopies(db, base, [sub]);
    const wt = lockedWorktree(d, sub, "run1-0", t.env);
    expect(gitOut(sub, t.env, "worktree", "list", "--porcelain")).toContain("run1-0");

    const lines: string[] = [];
    await recover(d, db, (l) => lines.push(l), undefined, t.env);
    expect(existsSync(wt)).toBe(false);
    expect(gitOut(sub, t.env, "worktree", "list", "--porcelain")).not.toContain("run1-0");
    expect(lines).toEqual([]);
  } finally {
    t.cleanup();
  }
});

it("R224: a worktree made from a registered non-default copy of the repo is cleaned too", async () => {
  const t = makeTestHome();
  try {
    const d = dataDirPaths(s.realDir("cfv-rc-")); ensureDataDir(d);
    const db = s.db(openDatabase(d.db)); migrate(db);
    const base = s.realDir("cfv-rcs-");
    const other = join(base, "plain"); makeGitRepo(other, { "p.txt": "p" }, { env: t.env });
    const sub = makeSubmoduleCheckout(base, "a", t.env);
    // The default copy is another repo; the submodule is only a later copy.
    registerCopies(db, base, [other, sub]);
    const wt = lockedWorktree(d, sub, "run1-0", t.env);

    await recover(d, db, () => {}, undefined, t.env);
    expect(existsSync(wt)).toBe(false);
    expect(gitOut(sub, t.env, "worktree", "list", "--porcelain")).not.toContain("run1-0");
  } finally {
    t.cleanup();
  }
});

it("R224: a submodule worktree of an unregistered repo loses its folder only; the repo is not touched and one line is logged", async () => {
  const t = makeTestHome();
  try {
    const d = dataDirPaths(s.realDir("cfv-rc-")); ensureDataDir(d);
    const db = s.db(openDatabase(d.db)); migrate(db);
    const base = s.realDir("cfv-rcs-");
    const registered = makeSubmoduleCheckout(base, "a", t.env);
    const stranger = makeSubmoduleCheckout(base, "b", t.env);
    registerCopies(db, base, [registered]);
    const wt = lockedWorktree(d, stranger, "run1-0", t.env);
    const before = gitOut(stranger, t.env, "worktree", "list", "--porcelain");
    const beforeRegistered = gitOut(registered, t.env, "worktree", "list", "--porcelain");

    const lines: string[] = [];
    await recover(d, db, (l) => lines.push(l), undefined, t.env);
    expect(existsSync(wt)).toBe(false);
    // No git write ran against either repo: the stranger still lists its (now stale, locked) worktree.
    expect(gitOut(stranger, t.env, "worktree", "list", "--porcelain")).toBe(before);
    expect(gitOut(registered, t.env, "worktree", "list", "--porcelain")).toBe(beforeRegistered);
    expect(lines).toEqual(["recovery left the worktree registration of an unregistered repo"]);
  } finally {
    t.cleanup();
  }
});

it("R224: a .git file pointing at an unregistered submodule-shaped path does not make recovery touch that repo", async () => {
  const t = makeTestHome();
  try {
    const d = dataDirPaths(s.realDir("cfv-rc-")); ensureDataDir(d);
    const db = s.db(openDatabase(d.db)); migrate(db);
    const base = s.realDir("cfv-rcs-");
    const registered = makeSubmoduleCheckout(base, "a", t.env);
    const stranger = makeSubmoduleCheckout(base, "b", t.env);
    registerCopies(db, base, [registered]);
    const strangerGitDir = gitOut(stranger, t.env, "rev-parse", "--path-format=absolute", "--git-common-dir").trim();
    const kept = lockedWorktree(d, stranger, "keep-0", t.env);
    const before = gitOut(stranger, t.env, "worktree", "list", "--porcelain");
    const forged = join(d.worktrees, "forged-0");
    mkdirSync(forged);
    writeFileSync(join(forged, ".git"), `gitdir: ${join(strangerGitDir, "worktrees", "keep-0")}\n`);

    const lines: string[] = [];
    await recover(d, db, (l) => lines.push(l), undefined, t.env);
    expect(existsSync(forged)).toBe(false);
    expect(existsSync(kept)).toBe(false); // folders under worktrees/ are always removed
    expect(gitOut(stranger, t.env, "worktree", "list", "--porcelain")).toBe(before);
    expect(lines).toEqual(["recovery left the worktree registration of an unregistered repo"]);
  } finally {
    t.cleanup();
  }
});

it("R326: a .git file that names the .git folder of an unregistered repo does not make recovery run git there", async () => {
  const t = makeTestHome();
  try {
    const d = dataDirPaths(s.realDir("cfv-rc-")); ensureDataDir(d);
    const db = s.db(openDatabase(d.db)); migrate(db);
    const base = s.realDir("cfv-rcs-");
    const registered = join(base, "own"); makeGitRepo(registered, { "a.txt": "a" }, { env: t.env });
    const stranger = join(base, "stranger"); makeGitRepo(stranger, { "b.txt": "b" }, { env: t.env });
    registerCopies(db, base, [registered]);
    // A worktree of each: only the registered one is unregistered from its repo.
    const mine = lockedWorktree(d, registered, "run1-0", t.env);
    const theirs = lockedWorktree(d, stranger, "run2-0", t.env);
    const before = gitOut(stranger, t.env, "worktree", "list", "--porcelain");

    const lines: string[] = [];
    await recover(d, db, (l) => lines.push(l), undefined, t.env);
    expect([existsSync(mine), existsSync(theirs)]).toEqual([false, false]); // folders under worktrees/ are always removed
    expect(gitOut(registered, t.env, "worktree", "list", "--porcelain")).not.toContain("run1-0");
    expect(gitOut(stranger, t.env, "worktree", "list", "--porcelain")).toBe(before);
    expect(lines).toEqual(["recovery left the worktree registration of an unregistered repo"]);
  } finally {
    t.cleanup();
  }
});

it("R326: a worktree is cleaned through a registered copy that is itself a worktree of the repo", async () => {
  const t = makeTestHome();
  try {
    const d = dataDirPaths(s.realDir("cfv-rc-")); ensureDataDir(d);
    const db = s.db(openDatabase(d.db)); migrate(db);
    const base = s.realDir("cfv-rcs-");
    const main = join(base, "main"); makeGitRepo(main, { "a.txt": "a" }, { env: t.env });
    const copy = join(base, "copy");
    gitOut(main, t.env, "worktree", "add", "-q", "--detach", copy, "HEAD");
    registerCopies(db, base, [copy]);
    const wt = lockedWorktree(d, main, "run1-0", t.env);

    const lines: string[] = [];
    await recover(d, db, (l) => lines.push(l), undefined, t.env);
    expect(existsSync(wt)).toBe(false);
    const listed = gitOut(main, t.env, "worktree", "list", "--porcelain");
    expect([listed.includes("run1-0"), listed.includes(copy), lines]).toEqual([false, true, []]);
  } finally {
    t.cleanup();
  }
});

it("R349: a registration of ours whose folder is gone goes from every copy, and so does a worktree that names its repo by a relative path", async () => {
  const t = makeTestHome();
  try {
    const d = dataDirPaths(s.realDir("cfv-rc-")); ensureDataDir(d);
    const db = s.db(openDatabase(d.db)); migrate(db);
    const base = s.realDir("cfv-rcs-");
    const [first, second] = ["first", "second"].map((n) => join(base, n)) as [string, string];
    makeGitRepo(first, { "p.txt": "p" }, { env: t.env });
    gitOut(base, t.env, "clone", "-q", first, second);
    registerCopies(db, base, [first, second]);
    rmSync(lockedWorktree(d, second, "run1-0", t.env), { recursive: true });
    gitOut(second, t.env, "-c", "worktree.useRelativePaths=true", "worktree", "add", "-q", "--detach", join(d.worktrees, "run1-1"), "HEAD");
    expect(readFileSync(join(d.worktrees, "run1-1", ".git"), "utf8")).toContain("gitdir: ..");
    const lines: string[] = [];
    await recover(d, db, (l) => lines.push(l), undefined, t.env);
    expect(gitOut(second, t.env, "worktree", "list", "--porcelain")).not.toContain("run1-");
    expect([readdirSync(d.worktrees), lines]).toEqual([[], []]);
  } finally {
    t.cleanup();
  }
});

it("R410: a registration that cannot be removed is told, and goes at the next start", async () => {
  const t = makeTestHome();
  try {
    const d = dataDirPaths(s.realDir("cfv-rc-")); ensureDataDir(d);
    const db = s.db(openDatabase(d.db)); migrate(db);
    const base = s.realDir("cfv-rcs-");
    const repo = join(base, "plain"); makeGitRepo(repo, { "p.txt": "p" }, { env: t.env });
    registerCopies(db, base, [repo]);
    rmSync(lockedWorktree(d, repo, "run1-0", t.env), { recursive: true });
    const lines: string[] = [];
    const kept = join(repo, ".git", "worktrees");
    chmodSync(kept, 0o500);
    await recover(d, db, (l) => lines.push(l), undefined, t.env);
    chmodSync(kept, 0o700);
    expect([readdirSync(kept), lines]).toEqual([["run1-0"], ["recovery could not clean worktree registrations of a repo"]]);
    await recover(d, db, (l) => lines.push(l), undefined, t.env);
    expect([existsSync(kept), lines.length]).toEqual([false, 1]);
  } finally {
    t.cleanup();
  }
});

it("R387: an abort ends the removal of a folder between two files, also of one whose registration is broken", async () => {
  const t = makeTestHome();
  try {
    const d = dataDirPaths(s.realDir("cfv-rc-")); ensureDataDir(d);
    const base = s.realDir("cfv-rcs-");
    const repo = join(base, "plain"); makeGitRepo(repo, { "p.txt": "p" }, { env: t.env });
    const wt = lockedWorktree(d, repo, "run1-0", t.env);
    writeFileSync(join(repo, ".git", "worktrees", "run1-0", "commondir"), "");
    for (let i = 0; i < 100; i++) writeFileSync(join(wt, `f${i}`), "");
    let asked = 0;
    const later = { get aborted() { return ++asked > 40; } } as AbortSignal; // no wait depends on how fast the disk is
    const lines: string[] = [];
    const left = { worktrees: ["run1-0"], copies: [repo], defaultCopies: [repo] };
    await clearLeftovers(left, d, (l) => lines.push(l), t.env, later);
    expect(readdirSync(wt).length).toBeGreaterThan(50);
    expect(readdirSync(wt).length).toBeLessThan(100);
    await clearLeftovers(left, d, (l) => lines.push(l), t.env);
    expect([existsSync(wt), existsSync(join(repo, ".git", "worktrees")), lines]).toEqual([false, false, []]);
  } finally {
    t.cleanup();
  }
});

it("R410: a registration that an older version had only begun goes with the folder of its name", async () => {
  const t = makeTestHome();
  try {
    const d = dataDirPaths(s.realDir("cfv-rc-")); ensureDataDir(d);
    const repo = join(s.realDir("cfv-rcs-"), "plain"); makeGitRepo(repo, { "p.txt": "p" }, { env: t.env });
    lockedWorktree(d, repo, "run1-0", t.env);
    const kept = join(repo, ".git", "worktrees");
    for (const file of ["gitdir", "commondir"]) writeFileSync(join(kept, "run1-0", file), "");
    const lines: string[] = [];
    await clearLeftovers({ worktrees: ["run1-0"], copies: [repo], defaultCopies: [repo] }, d, (l) => lines.push(l), t.env);
    expect([readdirSync(d.worktrees), existsSync(kept), lines]).toEqual([[], false, []]);
  } finally {
    t.cleanup();
  }
});

it.each<[string, (x: { t: ReturnType<typeof makeTestHome>; repo: string }) => (() => void) | null]>([
  ["the folder of the repo was away", ({ repo }) => (renameSync(repo, `${repo}-away`), () => renameSync(`${repo}-away`, repo))],
  ["git failed", ({ t }) => (writeFileSync(join(t.fakeBin, "git"), "#!/bin/sh\nexit 1\n", { mode: 0o755 }), () => rmSync(join(t.fakeBin, "git")))],
  ["the server ended after it had removed the folder", () => null],
])("R410: a registration that an older version had only begun goes at a later start when %s at the first", async (_, spoil) => {
  const t = makeTestHome();
  try {
    const d = dataDirPaths(s.realDir("cfv-rc-")); ensureDataDir(d);
    const db = s.db(openDatabase(d.db)); migrate(db);
    const base = s.realDir("cfv-rcs-");
    const repo = join(base, "plain"); makeGitRepo(repo, { "p.txt": "p" }, { env: t.env });
    registerCopies(db, base, [repo]);
    const id = "0b7e4c1a-93d2-4f6e-8a55-1c2d3e4f5a6b-0";
    const wt = lockedWorktree(d, repo, id, t.env);
    for (const file of ["gitdir", "commondir"]) writeFileSync(join(repo, ".git", "worktrees", id, file), "");
    rmSync(join(repo, ".git", "worktrees", id, "index")); // R514: git writes it last
    const mend = spoil({ t, repo });
    const lines: string[] = [];
    if (mend) await recover(d, db, (l) => lines.push(l), undefined, t.env);
    else rmSync(wt, { recursive: true });
    mend?.();
    expect([existsSync(wt), readdirSync(join(repo, ".git", "worktrees"))]).toEqual([false, [id]]);
    // Not known to be a repo nobody registered when git did not tell whose the registered copy is.
    expect(lines.filter((l) => l.includes("unregistered"))).toEqual([]);
    await recover(d, db, (l) => lines.push(l), undefined, t.env);
    expect([existsSync(join(repo, ".git", "worktrees")), lines.length <= 1]).toEqual([false, true]);
  } finally {
    t.cleanup();
  }
});

it("R387: an abort ends the git part and leaves the rest of it to the next start", async () => {
  const t = makeTestHome();
  try {
    const d = dataDirPaths(s.realDir("cfv-rc-")); ensureDataDir(d);
    const db = s.db(openDatabase(d.db)); migrate(db);
    const base = s.realDir("cfv-rcs-");
    const repo = join(base, "plain"); makeGitRepo(repo, { "p.txt": "p" }, { env: t.env });
    registerCopies(db, base, [repo]);
    const wt = lockedWorktree(d, repo, "run1-0", t.env);
    const { leftovers } = await recoverOnStart(d, db, () => {}, undefined, t.env);
    expect(leftovers.worktrees).toEqual(["run1-0"]);
    const lines: string[] = [];
    await clearLeftovers(leftovers, d, (l) => lines.push(l), t.env, AbortSignal.abort());
    expect([existsSync(wt), lines]).toEqual([true, []]);
    await clearLeftovers(leftovers, d, (l) => lines.push(l), t.env);
    expect([existsSync(wt), lines]).toEqual([false, []]);
  } finally {
    t.cleanup();
  }
});
