import { existsSync, realpathSync } from "node:fs";
import { lstat, mkdir, readdir, rm, rmdir, unlink, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { readGitStatus, runGit, runGitInOwnRepo } from "../git/git";
import { errorCodeOf } from "../inbox";
import { readRegularFile } from "../sessions/regularFile";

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
export async function listWorktreePaths(repoPath: string, env: NodeJS.ProcessEnv, signal?: AbortSignal): Promise<string[]> {
  const r = await runGit(repoPath, ["worktree", "list", "--porcelain"], { env, signal });
  if (!r.ok) return [];
  return worktreePaths(r.stdout);
}

/** R89: whether refs/heads/<branch> exists. */
export async function hasLocalBranch(repoPath: string, branch: string, env: NodeJS.ProcessEnv, signal?: AbortSignal): Promise<boolean> {
  const r = await runGit(repoPath, ["show-ref", "--verify", "--quiet", `refs/heads/${branch}`], { env, signal });
  return r.ok;
}

const HASH = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

/** R475: whether the repo has the commit. */
export async function hasCommit(repoPath: string, commit: string, env: NodeJS.ProcessEnv, signal?: AbortSignal): Promise<boolean> {
  return HASH.test(commit) && (await runGit(repoPath, ["cat-file", "-e", `${commit}^{commit}`], { env, signal })).ok;
}

/**
 * R89, R411: the files of a commit in `dir`, a new folder of ours. `rev` is its hash or a local branch (`refs/heads/<name>`);
 * anything else never gets to git (R453). It is a repo of its own that reads the objects of
 * the other: `git worktree add` writes into the repo of the user, and its files go through whatever the settings of that
 * repo name. Answers the commit; null on any failure or abort, and then the folder may be there in part.
 */
export async function makeTempCopy(repoPath: string, dir: string, rev: string, env: NodeJS.ProcessEnv, signal?: AbortSignal): Promise<string | null> {
  if (!HASH.test(rev) && !rev.startsWith("refs/heads/")) return null;
  const opts = { env, ...(signal ? { signal } : {}) };
  const head = await runGit(repoPath, ["rev-parse", "--verify", "--quiet", `${rev}^{commit}`], opts);
  const kept = await runGit(repoPath, ["rev-parse", "--git-path", "objects"], opts);
  if (!head.ok || !kept.ok) return null;
  const commit = head.stdout.trim();
  if (!HASH.test(commit)) return null;
  const objects = resolve(repoPath, kept.stdout.replace(/\n$/, ""));
  if (objects.includes("\n")) return null; // the file that names it has one folder per line
  try {
    await mkdir(dir);
    // A git that knows no other kind of hash does not know the option either.
    const made = await runGitInOwnRepo(dir, ["init", "--quiet", "--template=", ...(commit.length === 64 ? ["--object-format=sha256"] : [])], opts);
    if (!made.ok) return null;
    const info = join(dir, ".git", "objects", "info");
    await mkdir(info, { recursive: true });
    await writeFile(join(info, "alternates"), `${objects}\n`);
  } catch {
    return null;
  }
  // Without --force it answers 0 also when files could not be written, as in a clone that has not got all of them.
  const written = await runGitInOwnRepo(dir, ["checkout", "--quiet", "--force", "--detach", commit, "--"], opts);
  return written.ok && (await hasEveryFile(dir, opts)) ? commit : null;
}

/** The most bytes of the list of all files of a commit. */
const MAX_LIST_BYTES = 256 * 1024 * 1024;

/**
 * Whether the copy has as many files as its commit. A disk that takes `A.ts` and `a.ts` for one name keeps only the one that
 * was written last, and git answers 0. `git status` does not tell it apart from a file whose line ends are not as
 * `.gitattributes` wants them.
 */
async function hasEveryFile(dir: string, opts: { env: NodeJS.ProcessEnv; signal?: AbortSignal }): Promise<boolean> {
  const listed = await runGitInOwnRepo(dir, ["ls-files", "--stage", "-z"], { ...opts, maxBuffer: MAX_LIST_BYTES });
  if (!listed.ok) return false;
  const files = listed.stdout.split("\0").filter((l) => l !== "" && !l.startsWith("160000 ")).length; // a submodule is an empty folder
  const count = async (at: string): Promise<number> => {
    let n = 0;
    if (opts.signal?.aborted) return NaN;
    for (const e of await readdir(at, { withFileTypes: true })) if (at !== dir || e.name !== ".git") n += e.isDirectory() ? await count(join(at, e.name)) : 1;
    return n;
  };
  return (await count(dir).catch(() => NaN)) === files;
}

/** Like rm -rf, but an abort ends it between two files (R387): a copy can have hundreds of thousands. Rejects when something cannot be removed, after the rest is gone. */
export async function removeTree(path: string, signal?: AbortSignal): Promise<void> {
  const st = await lstat(path).catch((err: unknown) => {
    if (errorCodeOf(err) === "ENOENT") return null;
    throw err;
  });
  if (st === null) return;
  if (!st.isDirectory()) return unlink(path);
  const failures: unknown[] = [];
  for (const e of await readdir(path, { withFileTypes: true })) {
    if (signal?.aborted) return;
    const child = join(path, e.name);
    await (e.isDirectory() ? removeTree(child, signal) : unlink(child)).catch((err: unknown) => void failures.push(err));
  }
  if (signal?.aborted) return;
  if (failures.length > 0) throw failures[0];
  await rmdir(path);
}

/** R91: removes a temporary copy. False when some of it is still there. */
export async function removeTempCopy(dir: string): Promise<boolean> {
  await rm(dir, { recursive: true, force: true }).catch(() => undefined); // a failure is reported through the return value
  return !existsSync(dir);
}

/**
 * R410: the git folder that all worktrees of a repo share, as a real path; null when git fails. Without `--path-format`: a git
 * before 2.31 prints that back as if it were an answer.
 */
export async function commonGitDirAt(copyPath: string, env: NodeJS.ProcessEnv, signal?: AbortSignal): Promise<string | null> {
  const r = await runGit(copyPath, ["rev-parse", "--git-common-dir"], { env, signal });
  return r.ok ? realOf(resolve(copyPath, r.stdout.replace(/\n$/, ""))) : null;
}

/** The folder of a temporary worktree is named by the id of its run and a number, and git gives a registration that name. Other tools may do so, too. */
const NAME_OF_OURS = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}-\d+$/;

/** The most bytes of the file that names the worktree of a registration. */
const MAX_NAMED_BYTES = 64 * 1024;

/**
 * R102, R349, R410: drops what versions before R411 registered in the repo of the user: the worktrees in `dir`, our own
 * folder, that are gone. One that names no worktree yet is known by its own name: one of `names`, those that were in `dir`,
 * or one that looks like ours and has no index: git had only begun that one (R514). At a later start the folder is gone and
 * tells no name. False when one of them stays.
 *
 * The files are read and removed without git. `git worktree prune` also drops the user's own worktrees whose folder is away
 * for now (moved, or on a disk that is not mounted), with their HEAD and index. `git worktree list` and `remove` fail for all
 * of them, and so does `git branch`, with one that `git worktree add` had only begun when it was ended.
 */
export async function dropGoneWorktrees(commonGitDir: string, dir: string, names: string[] = []): Promise<boolean> {
  const all = join(commonGitDir, "worktrees");
  const ours = realOf(dir);
  let ids: string[];
  try {
    ids = await readdir(all);
  } catch (err) {
    return errorCodeOf(err) === "ENOENT";
  }
  const gone: string[] = [];
  for (const id of ids) {
    const kept = join(all, id);
    const named = (await readRegularFile(join(kept, "gitdir"), MAX_NAMED_BYTES))?.toString("utf8").replace(/\n$/, "") ?? "";
    const isOurs = names.includes(id) || (NAME_OF_OURS.test(id) && !existsSync(join(kept, "index")));
    const worktree = named === "" ? (isOurs ? join(ours, id) : null) : dirname(resolve(kept, named));
    if (worktree !== null && realOf(dirname(worktree)) === ours && !existsSync(worktree)) gone.push(kept);
  }
  let ok = true;
  for (const kept of gone) await rm(kept, { recursive: true, force: true }).catch(() => (ok = false));
  if (ok && gone.length > 0 && gone.length === ids.length) await rmdir(all).catch(() => undefined); // as git does
  return ok;
}
