import { execFile } from "node:child_process";
import { existsSync, readdirSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { uptime } from "node:os";
import { dirname, join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { DataDir } from "../dataDir";
import { allowlistedEnv } from "../env";
import { runGit } from "../git/git";
import { isInsideOrEqual, realPathOrSelf } from "../paths";
import { errorCodeOf, ingestInbox, type IngestResult } from "../inbox";
import { killProcessGroup } from "../analyzer/runClaude";
import { dropGoneWorktrees, removeTempWorktree } from "../analysis/worktree";
import { markUnfinishedRunsRestarted } from "../store/analysisStore";
import { deleteOutsideCopies, listRepos, listWorkspaces } from "../store/workspaceStore";

/** The common git dir a leftover worktree names in its `.git` file ("gitdir: <common git dir>/worktrees/<name>"); null when it names none. */
function commonGitDirOf(wtDir: string): string | null {
  try {
    const m = /^gitdir:\s*(.+)$/m.exec(readFileSync(join(wtDir, ".git"), "utf8"));
    return m && dirname(dirname(m[1]!.trim()));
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
async function registeredCopyOf(commonGitDir: string, copies: string[], env: NodeJS.ProcessEnv): Promise<string | null> {
  const want = realOrNull(commonGitDir);
  if (!want) return null;
  for (const copy of copies) {
    if (!existsSync(copy)) continue;
    const r = await runGit(copy, ["rev-parse", "--path-format=absolute", "--git-common-dir"], { env });
    if (r.ok && realOrNull(r.stdout.trim()) === want) return copy;
  }
  return null;
}

/** R102: what a recorded pid runs now. A pid reused by another program, or a failed ps, is "other": never ours to kill. */
function processKind(pid: number, env: NodeJS.ProcessEnv): Promise<"claude" | "other" | "gone"> {
  return new Promise((resolve) => {
    execFile("ps", ["-ww", "-o", "command=", "-p", String(pid)], { env: allowlistedEnv(env), timeout: 5000 }, (err, stdout) => {
      const out = String(stdout).trim();
      if (err) return resolve(out === "" && (err as { code?: unknown }).code === 1 ? "gone" : "other");
      resolve(out.includes("claude") ? "claude" : out === "" ? "gone" : "other");
    });
  });
}

/** Start-time recovery (R13, R102): fail unfinished analyses, kill their groups, clean worktrees/ and runs/, then ingest the inbox. */
export async function recoverOnStart(
  d: DataDir,
  db: DatabaseSync,
  log: (line: string) => void,
  reported?: Set<string>,
  env: NodeJS.ProcessEnv = {},
  bootedAt: number = Date.now() - uptime() * 1000,
): Promise<{ clearedRuns: number; restartedRuns: number; inbox: IngestResult }> {
  // R102 ①②: one transaction marks the runs; then every recorded live group is killed.
  let restartedRuns = 0;
  try {
    const restarted = markUnfinishedRunsRestarted(db, new Date().toISOString());
    restartedRuns = restarted.length;
    for (const run of restarted) {
      // R371: no process outlives a restart of the computer, so a recorded pid now names another program, maybe the user's own claude.
      if (Date.parse(run.startedAt) < bootedAt) continue;
      for (const pid of run.pgids) {
        if (!Number.isInteger(pid) || pid <= 1 || pid === process.pid) continue;
        const kind = await processKind(pid, env);
        // The command line itself is never logged.
        if (kind === "other") log("recovery skipped a recorded process that is not claude");
        // With the leader gone, its pid cannot be reused while group members live, so the group is still ours.
        if (kind !== "other") killProcessGroup(pid);
      }
    }
  } catch (err) {
    log(`recovery could not mark unfinished analyses: ${errorCodeOf(err)}`);
  }

  // R102 ③: leftover temporary worktrees, then the registrations of ours whose folders are gone, in every registered default copy.
  const repos = new Set<string>();
  // R326: every copy of every registered repo (default and other copies), the only ones a leftover worktree may lead git to.
  const registeredCopies: string[] = [];
  try {
    for (const ws of listWorkspaces(db)) for (const r of listRepos(db, ws.id)) for (const c of r.copies) registeredCopies.push(c.path);
  } catch (err) {
    log(`recovery could not list repos: ${errorCodeOf(err)}`);
  }
  try {
    // R377: versions before 0R-review stored temporary worktrees as copies outside the workspace.
    const own = await realPathOrSelf(d.worktrees);
    deleteOutsideCopies(db, (path) => isInsideOrEqual(path, own));
  } catch (err) {
    log(`recovery could not clean the outside copies: ${errorCodeOf(err)}`);
  }
  try {
    for (const name of readdirSync(d.worktrees)) {
      const wt = join(d.worktrees, name);
      try {
        const commonGitDir = commonGitDirOf(wt);
        const owner = commonGitDir === null ? null : await registeredCopyOf(commonGitDir, registeredCopies, env);
        if (commonGitDir !== null && !owner) log("recovery left the worktree registration of an unregistered repo");
        if (owner) {
          repos.add(owner);
          await removeTempWorktree(owner, wt, env);
        }
        rmSync(wt, { recursive: true, force: true });
      } catch (err) {
        log(`recovery could not remove worktrees/${name}: ${errorCodeOf(err)}`);
      }
    }
  } catch (err) {
    log(`recovery could not read worktrees/: ${errorCodeOf(err)}`);
  }
  try {
    for (const ws of listWorkspaces(db)) for (const r of listRepos(db, ws.id)) repos.add(r.defaultCopyPath);
  } catch {
    // already logged above
  }
  for (const repo of repos) {
    if (!existsSync(repo)) continue;
    if (!(await dropGoneWorktrees(repo, d.worktrees, env))) log("recovery could not clean worktree registrations of a repo");
  }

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
  return { clearedRuns, restartedRuns, inbox };
}
