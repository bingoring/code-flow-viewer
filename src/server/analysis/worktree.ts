import { existsSync, rmSync } from "node:fs";
import { runGit, runGitWrite } from "../git/git";

export interface RepoGitState {
  commit: string;
  branch: string | null;
  dirty: boolean;
}

/** R90: HEAD commit, current branch (null when detached) and dirtiness of a repo copy; null when git cannot read it. */
export async function readRepoGitState(copyPath: string, env: NodeJS.ProcessEnv): Promise<RepoGitState | null> {
  const head = await runGit(copyPath, ["rev-parse", "HEAD"], { env });
  if (!head.ok) return null;
  const commit = head.stdout.trim();
  if (!/^[0-9a-f]{40,64}$/.test(commit)) return null;
  const br = await runGit(copyPath, ["symbolic-ref", "--quiet", "--short", "HEAD"], { env });
  // exit 1 means detached HEAD; anything else is a read failure.
  if (!br.ok && !(br.reason === "exit" && br.code === 1)) return null;
  const branch = br.ok ? br.stdout.trim() || null : null;
  const st = await runGit(copyPath, ["status", "--porcelain"], { env });
  // A listing too long to hold is certainly not empty.
  if (!st.ok) return st.reason === "output_limit" ? { commit, branch, dirty: true } : null;
  return { commit, branch, dirty: st.stdout.trim() !== "" };
}

/** R87: every worktree path git lists for a repo, prunable ones (folder gone) included; [] when git fails. */
export async function listWorktreePaths(repoPath: string, env: NodeJS.ProcessEnv): Promise<string[]> {
  const r = await runGit(repoPath, ["worktree", "list", "--porcelain"], { env });
  if (!r.ok) return [];
  return r.stdout
    .split("\n")
    .filter((l) => l.startsWith("worktree "))
    .map((l) => l.slice("worktree ".length));
}

/** R89: whether refs/heads/<branch> exists. */
export async function hasLocalBranch(repoPath: string, branch: string, env: NodeJS.ProcessEnv): Promise<boolean> {
  const r = await runGit(repoPath, ["show-ref", "--verify", "--quiet", `refs/heads/${branch}`], { env });
  return r.ok;
}

/** R89/R90: detached worktree of a local branch; hooks are disabled before the subcommand. Returns false on any failure. */
export async function addDetachedWorktree(repoPath: string, wtDir: string, branch: string, env: NodeJS.ProcessEnv): Promise<boolean> {
  const r = await runGitWrite(
    repoPath,
    ["-c", "core.hooksPath=/dev/null", "worktree", "add", "--detach", "--", wtDir, `refs/heads/${branch}`],
    { env },
  );
  return r.ok;
}

/** R89/R102: drops registrations whose folders are gone. */
export async function pruneWorktrees(repoPath: string, env: NodeJS.ProcessEnv): Promise<boolean> {
  const r = await runGitWrite(repoPath, ["worktree", "prune"], { env });
  return r.ok;
}

/**
 * R91: removes the worktree (forced folder delete if git refuses), then prunes. True when the folder is gone.
 * --force twice also removes a locked registration, such as the "initializing" lock an interrupted `worktree add` leaves.
 */
export async function removeTempWorktree(repoPath: string, wtDir: string, env: NodeJS.ProcessEnv): Promise<boolean> {
  const r = await runGitWrite(repoPath, ["worktree", "remove", "--force", "--force", "--", wtDir], { env });
  if (!r.ok || existsSync(wtDir)) {
    try {
      rmSync(wtDir, { recursive: true, force: true });
    } catch {
      // reported through the return value
    }
  }
  await pruneWorktrees(repoPath, env);
  return !existsSync(wtDir);
}
