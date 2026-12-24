import { execFile } from "node:child_process";
import { existsSync, readdirSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { lstat, readdir, rmdir, unlink } from "node:fs/promises";
import { uptime } from "node:os";
import { dirname, join, resolve } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { DataDir } from "../dataDir";
import { allowlistedEnv } from "../env";
import { runGit } from "../git/git";
import { isInsideOrEqual, realPathOrSelf } from "../paths";
import { errorCodeOf, ingestInbox, type IngestResult } from "../inbox";
import { killProcessGroup } from "../processGroup";
import { chooseDefaultCopy } from "../repos/scan";
import { dropGoneWorktrees, removeTempWorktree } from "../analysis/worktree";
import { markUnfinishedRunsRestarted, type RecordedGroup } from "../store/analysisStore";
import { deleteOutsideCopies, dropRepoCopies, listRepos, listWorkspaces } from "../store/workspaceStore";

/** The common git dir a leftover worktree names in its `.git` file ("gitdir: <common git dir>/worktrees/<name>"); null when it names none. */
function commonGitDirOf(wtDir: string): string | null {
  try {
    const m = /^gitdir:\s*(.+)$/m.exec(readFileSync(join(wtDir, ".git"), "utf8"));
    return m && dirname(dirname(resolve(wtDir, m[1]!.trim()))); // git can write it relative to the worktree
  } catch {
    return null;
  }
}

function realOrNull(p: string): string | null {
  try {
    return realpathSync.native(p);
  } catch {
    return null;
  }
}

/** R224, R326: the registered copy whose common git dir is this one; the `.git` file's path is only compared, never handed to git. */
async function registeredCopyOf(commonGitDir: string, copies: string[], env: NodeJS.ProcessEnv, signal?: AbortSignal): Promise<string | null> {
  const want = realOrNull(commonGitDir);
  if (!want) return null;
  for (const copy of copies) {
    if (!existsSync(copy)) continue;
    const r = await runGit(copy, ["rev-parse", "--path-format=absolute", "--git-common-dir"], { env, signal });
    if (r.ok && realOrNull(r.stdout.trim()) === want) return copy;
  }
  return null;
}

const START_TOLERANCE_MS = 5000; // ps tells whole seconds, and the record is written just after the start

/** "[[days-]hours:]minutes:seconds" as ps prints an elapsed time; NaN for anything else. */
export const elapsedMs = (text: string): number => {
  const m = /^(?:(?:(\d+)-)?(\d+):)?(\d+):(\d+)$/.exec(text);
  return m ? (((Number(m[1] ?? 0) * 24 + Number(m[2] ?? 0)) * 60 + Number(m[3])) * 60 + Number(m[4])) * 1000 : NaN;
};

/**
 * R102: what a recorded pid runs now. A pid reused by another program, or a failed ps, is "other": never ours to kill.
 * R388: so is a claude that was not started when ours was: the user's own, under a pid that was given out again.
 */
function processKind({ pid, at }: RecordedGroup, env: NodeJS.ProcessEnv): Promise<"claude" | "other" | "gone"> {
  return new Promise((resolve) => {
    execFile("ps", ["-ww", "-o", "etime=,command=", "-p", String(pid)], { env: allowlistedEnv(env), timeout: 5000 }, (err, stdout) => {
      const out = String(stdout).trim();
      if (err) return resolve(out === "" && (err as { code?: unknown }).code === 1 ? "gone" : "other");
      if (out === "") return resolve("gone");
      const [elapsed = "", ...command] = out.split(/\s+/);
      const sameStart = at === null || Math.abs(Date.now() - elapsedMs(elapsed) - at) <= START_TOLERANCE_MS;
      resolve(sameStart && command.join(" ").includes("claude") ? "claude" : "other");
    });
  });
}

/** What the runs of earlier servers left behind, as it was before this server could start one. */
export interface Leftovers {
  /** Names in worktrees/. */
  worktrees: string[];
  /** R326: every copy of every registered repo, the only ones a leftover worktree may lead git to. */
  copies: string[];
  defaultCopies: string[];
}

function takeLeftovers(d: DataDir, db: DatabaseSync, log: (line: string) => void): Leftovers {
  const out: Leftovers = { worktrees: [], copies: [], defaultCopies: [] };
  try {
    for (const ws of listWorkspaces(db))
      for (const r of listRepos(db, ws.id)) {
        out.defaultCopies.push(r.defaultCopyPath);
        for (const c of r.copies) out.copies.push(c.path);
      }
  } catch (err) {
    log(`recovery could not list repos: ${errorCodeOf(err)}`);
  }
  try {
    out.worktrees = readdirSync(d.worktrees);
  } catch (err) {
    log(`recovery could not read worktrees/: ${errorCodeOf(err)}`);
  }
  return out;
}

/** Like rm -rf, but an abort ends it between two files (R387): a worktree can have hundreds of thousands. */
async function removeTree(path: string, signal?: AbortSignal): Promise<void> {
  const st = await lstat(path).catch((err: unknown) => {
    if (errorCodeOf(err) === "ENOENT") return null;
    throw err;
  });
  if (st === null) return;
  if (!st.isDirectory()) return unlink(path);
  for (const e of await readdir(path, { withFileTypes: true })) {
    if (signal?.aborted) return;
    const child = join(path, e.name);
    await (e.isDirectory() ? removeTree(child, signal) : unlink(child));
  }
  if (!signal?.aborted) await rmdir(path);
}

/**
 * R102 ③: removes the leftover temporary worktrees, then the registrations of ours whose folders are gone, in every
 * registered copy. R387: it calls git once or more per repo, so the server listens before it ends; an abort
 * leaves the rest to the next start. Never rejects.
 */
export async function clearLeftovers(left: Leftovers, d: DataDir, log: (line: string) => void, env: NodeJS.ProcessEnv = {}, signal?: AbortSignal): Promise<void> {
  const repos = new Set<string>();
  for (const name of left.worktrees) {
    if (signal?.aborted) return;
    const wt = join(d.worktrees, name);
    try {
      const commonGitDir = commonGitDirOf(wt);
      const owner = commonGitDir === null ? null : await registeredCopyOf(commonGitDir, left.copies, env, signal);
      if (signal?.aborted) return;
      if (commonGitDir !== null && !owner) log("recovery left the worktree registration of an unregistered repo");
      if (owner) {
        repos.add(owner);
        await removeTempWorktree(owner, wt, env, signal);
        if (signal?.aborted) return;
      }
      await removeTree(wt, signal);
    } catch (err) {
      log(`recovery could not remove worktrees/${name}: ${errorCodeOf(err)}`);
    }
  }
  for (const copy of [...left.defaultCopies, ...left.copies]) repos.add(copy);
  for (const repo of repos) {
    if (signal?.aborted) return;
    if (!existsSync(repo)) continue;
    const cleaned = await dropGoneWorktrees(repo, d.worktrees, env, signal);
    if (!cleaned && !signal?.aborted) log("recovery could not clean worktree registrations of a repo");
  }
}

/** Start-time recovery (R13, R102): fail unfinished analyses, kill their groups, clean runs/, then ingest the inbox. What `leftovers` lists is for clearLeftovers. */
export async function recoverOnStart(
  d: DataDir,
  db: DatabaseSync,
  log: (line: string) => void,
  reported?: Set<string>,
  env: NodeJS.ProcessEnv = {},
  bootedAt: number = Date.now() - uptime() * 1000,
): Promise<{ clearedRuns: number; restartedRuns: number; inbox: IngestResult; leftovers: Leftovers }> {
  // R102 ①②: one transaction marks the runs; then every recorded live group is killed.
  let restartedRuns = 0;
  try {
    const restarted = markUnfinishedRunsRestarted(db, new Date().toISOString());
    restartedRuns = restarted.length;
    for (const run of restarted) {
      // R371: no process outlives a restart of the computer, so a recorded pid now names another program, maybe the user's own claude.
      if (Date.parse(run.startedAt) < bootedAt) continue;
      for (const group of run.pgids) {
        const { pid } = group;
        if (!Number.isInteger(pid) || pid <= 1 || pid === process.pid) continue;
        const kind = await processKind(group, env);
        // The command line itself is never logged.
        if (kind === "other") log("recovery skipped a recorded process that is not claude");
        // R388: nothing tells whose a group is once its first process is gone.
        if (kind === "claude") killProcessGroup(pid);
      }
    }
  } catch (err) {
    log(`recovery could not mark unfinished analyses: ${errorCodeOf(err)}`);
  }

  try {
    // R377: versions before 0R-review stored temporary worktrees as copies, those a scan found among the copies of the repo.
    const own = await realPathOrSelf(d.worktrees);
    const isOwn = (path: string): boolean => isInsideOrEqual(path, own);
    deleteOutsideCopies(db, isOwn);
    for (const w of listWorkspaces(db)) dropRepoCopies(db, w.id, isOwn, (key, copies) => chooseDefaultCopy(key, copies, { root: w.root }).path);
  } catch (err) {
    log(`recovery could not clean the stored copies: ${errorCodeOf(err)}`);
  }
  const leftovers = takeLeftovers(d, db, log);

  // R13, R102 ④
  let clearedRuns = 0;
  for (const name of readdirSync(d.runs)) {
    try {
      rmSync(join(d.runs, name), { recursive: true, force: true });
      clearedRuns++;
    } catch (err) {
      log(`recovery could not remove runs/${name}: ${(err as Error).message}`);
    }
  }
  // R13: a failure is logged and start-up goes on; ingestInbox already isolates each file (R35).
  let inbox: IngestResult = { inserted: 0, duplicates: 0, rejected: 0 };
  try {
    inbox = ingestInbox(d, db, { log, reported });
  } catch (err) {
    log(`recovery could not read the inbox: ${errorCodeOf(err)}`);
  }
  return { clearedRuns, restartedRuns, inbox, leftovers };
}
