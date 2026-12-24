import { existsSync, realpathSync } from "node:fs";
import { rm } from "node:fs/promises";
import { dirname } from "node:path";
import { readGitStatus, runGit, runGitWrite } from "../git/git";

export interface RepoGitState {
  commit: string;
  branch: string | null;
  dirty: boolean;
}

/** R90: HEAD commit, current branch (null when detached) and dirtiness of a repo copy; null when git cannot read it. */
export async function readRepoGitState(copyPath: string, env: NodeJS.ProcessEnv, signal?: AbortSignal): Promise<RepoGitState | null> {
  const opts = { env, ...(signal ? { signal } : {}) };
  const head = await runGit(copyPath, ["rev-parse", "HEAD"], opts);
  if (!head.ok) return null;
  const commit = head.stdout.trim();
  if (!/^[0-9a-f]{40,64}$/.test(commit)) return null;
  const br = await runGit(copyPath, ["symbolic-ref", "--quiet", "--short", "HEAD"], opts);
  // exit 1 means detached HEAD; anything else is a read failure.
  if (!br.ok && !(br.reason === "exit" && br.code === 1)) return null;
  const branch = br.ok ? br.stdout.trim() || null : null;
  const st = await readGitStatus(copyPath, opts);
  // A listing too long to hold is certainly not empty. One that could not be read says nothing: not known to be clean.
  if (!st.ok) return { commit, branch, dirty: true };
  return { commit, branch, dirty: st.stdout.trim() !== "" };
}

const worktreePaths = (porcelain: string): string[] =>
  porcelain
    .split("\n")
    .filter((l) => l.startsWith("worktree "))
    .map((l) => l.slice("worktree ".length));

function realOf(p: string): string {
  try {
    return realpathSync.native(p);
  } catch {
    return p;
  }
}

/** R87: every worktree path git lists for a repo, prunable ones (folder gone) included; [] when git fails. */
export async function listWorktreePaths(repoPath: string, env: NodeJS.ProcessEnv): Promise<string[]> {
  const r = await runGit(repoPath, ["worktree", "list", "--porcelain"], { env });
  if (!r.ok) return [];
  return worktreePaths(r.stdout);
}

/** R89: whether refs/heads/<branch> exists. */
export async function hasLocalBranch(repoPath: string, branch: string, env: NodeJS.ProcessEnv): Promise<boolean> {
  const r = await runGit(repoPath, ["show-ref", "--verify", "--quiet", `refs/heads/${branch}`], { env });
  return r.ok;
}

/** R89/R90: detached worktree of a local branch. Returns false on any failure. */
export async function addDetachedWorktree(repoPath: string, wtDir: string, branch: string, env: NodeJS.ProcessEnv, signal?: AbortSignal): Promise<boolean> {
  const r = await runGitWrite(repoPath, ["worktree", "add", "--detach", "--", wtDir, `refs/heads/${branch}`], { env, elsewhere: true, ...(signal ? { signal } : {}) });
  return r.ok;
}

/** The worktree with its registration, locked or not, and whether its folder is there or not: --force twice also removes the "initializing" lock an interrupted `worktree add` leaves. */
const removeRegistered = (repoPath: string, wtDir: string, env: NodeJS.ProcessEnv, signal?: AbortSignal) =>
  runGitWrite(repoPath, ["worktree", "remove", "--force", "--force", "--", wtDir], { env, ...(signal ? { signal } : {}) });

/**
 * R91, R102, R349: drops the registrations under `dir`, our own folder, whose worktrees are gone. False when git fails.
 * Never `git worktree prune`: that also drops the user's own worktrees whose folder is away for now (moved, or on a disk
 * that is not mounted), with their HEAD and index.
 */
export async function dropGoneWorktrees(repoPath: string, dir: string, env: NodeJS.ProcessEnv, signal?: AbortSignal): Promise<boolean> {
  const r = await runGit(repoPath, ["worktree", "list", "--porcelain"], { env, signal });
  if (!r.ok) return false;
  const ours = realOf(dir);
  let ok = true;
  for (const p of worktreePaths(r.stdout)) {
    if (realOf(dirname(p)) !== ours || existsSync(p)) continue;
    ok = (await removeRegistered(repoPath, p, env, signal)).ok && ok;
  }
  return ok;
}

/** R91: removes the worktree and its registration (forced folder delete if git refuses). True when the folder is gone. An abort leaves what is not removed yet. */
export async function removeTempWorktree(repoPath: string, wtDir: string, env: NodeJS.ProcessEnv, signal?: AbortSignal): Promise<boolean> {
  const r = await removeRegistered(repoPath, wtDir, env, signal);
  if (signal?.aborted) return false;
  if (!r.ok || existsSync(wtDir)) {
    try {
      await rm(wtDir, { recursive: true, force: true });
    } catch {
      // reported through the return value
    }
    // With the folder gone, nothing is left that could make git refuse.
    if (!r.ok) await removeRegistered(repoPath, wtDir, env, signal);
  }
  return !existsSync(wtDir);
}
