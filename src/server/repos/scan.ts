import { promises as fs } from "node:fs";
import { basename, join, resolve } from "node:path";
import type { ScanResult } from "../../shared/api";
import { GIT_TIMEOUT_MS, runGit } from "../git/git";
import { isInsideOrEqual, realPathOrSelf, saysGone } from "../paths";
import { readRegularFile } from "../sessions/regularFile";
import { identifyRepoAt, repoKeyAt } from "./repoKey";

export type RepoCopyInfo = { path: string; kind: "checkout" | "worktree"; branch: string | null };
export type { ScanResult };

export type ScanOptions = {
  maxDepth?: number;
  maxDirs?: number;
  ownerDefaults?: Map<string, string>;
  /** R377: the real path of the folder that holds the app's own temporary worktrees; what lies in it is no copy. */
  appWorktrees?: string;
};
export interface ScanOutcome {
  result: ScanResult;
  /** R378: the folders of which this scan could not say what is in them, or git what they are. */
  failed?: string[];
  timedOut: boolean; // R226: the time budget ran out; result.truncated is then true
}

/** R226: the time one scan may take. */
export const SCAN_BUDGET_MS = 60_000;

function abortError(): Error {
  const e = new Error("The scan was aborted");
  e.name = "AbortError";
  return e;
}

const DEFAULT_MAX_DEPTH = 4;
const DEFAULT_MAX_DIRS = 20000;
const NAME_LIMIT = 40;

function repoNameOf(key: string): string | null {
  return key.startsWith("root:") ? null : (key.split("/").pop() ?? null);
}

/** R55: the owner's choice if it is still a copy; else, among copies inside the root (all copies when none is inside), a copy folder named like the repo, else the shortest path, then lexicographic order. */
export function chooseDefaultCopy(
  key: string,
  copies: { path: string }[],
  opts: { root: string; ownerPath?: string },
): { path: string; by: "auto" | "owner" } {
  const { ownerPath } = opts;
  if (ownerPath !== undefined && copies.some((c) => c.path === ownerPath)) return { path: ownerPath, by: "owner" };
  const inside = copies.filter((c) => isInsideOrEqual(c.path, opts.root));
  const candidates = inside.length > 0 ? inside : copies;
  const order = (a: { path: string }, b: { path: string }): number =>
    a.path.length - b.path.length || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  const name = repoNameOf(key);
  const named = name === null ? [] : candidates.filter((c) => basename(c.path) === name);
  const pool = named.length > 0 ? named : candidates;
  return { path: [...pool].sort(order)[0]!.path, by: "auto" };
}

const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** R54, R55: one repo of a scan result, its copies in order and its default copy chosen. */
function repoOf(key: string, found: Iterable<RepoCopyInfo>, opts: { root: string; ownerPath?: string }): ScanResult["repos"][number] {
  const copies = [...found].sort((a, b) => (a.kind === b.kind ? 0 : a.kind === "checkout" ? -1 : 1) || byText(a.path, b.path));
  const def = chooseDefaultCopy(key, copies, opts);
  const name = repoNameOf(key) ?? basename(def.path);
  return { key, displayName: [...name].slice(0, NAME_LIMIT).join(""), defaultCopyPath: def.path, defaultCopyBy: def.by, copies };
}

const inOrder = (repos: ScanResult["repos"]): ScanResult["repos"] => [...repos].sort((a, b) => byText(a.displayName, b.displayName) || byText(a.key, b.key));

/**
 * R420: each folder that was not read as a repo is told once, and those whose copies are in the repos all the same apart
 * from those that were left out. The walk and the worktree list of a repo can both come to a folder.
 */
function toldApart(notRead: ScanResult["skipped"], repos: ScanResult["repos"]): Pick<ScanResult, "skipped" | "kept"> {
  const copies = repos.flatMap((r) => r.copies.map((c) => c.path));
  const skipped = new Map<string, ScanResult["skipped"][number]>();
  const kept = new Map<string, NonNullable<ScanResult["kept"]>[number]>();
  for (const { path, reason } of notRead) {
    const isThere = copies.some((c) => (reason === "unreadable" ? isInsideOrEqual(c, path) : c === path));
    if (!isThere) skipped.set(path, skipped.get(path) ?? { path, reason });
    // The other reasons are no failure: the folder is a copy because its repo lists it.
    else if (reason === "git_failed" || reason === "unreadable") kept.set(path, kept.get(path) ?? { path, reason });
  }
  return { skipped: [...skipped.values()], ...(kept.size > 0 ? { kept: [...kept.values()] } : {}) };
}

/** The time keepUnread may take to ask git about the copies it keeps; what is not asked by then is kept. */
const KEEP_BUDGET_MS = 20_000;

/** The git folder that the worktrees of a repo share, from the files that git finds it by: also when git fails there. */
async function sharedGitDir(copyPath: string): Promise<string> {
  const lineOf = async (file: string): Promise<string> => (await readRegularFile(file, 64 * 1024))?.toString("utf8").replace(/\n$/, "") ?? "";
  const dotGit = join(copyPath, ".git");
  const own = resolve(copyPath, /^gitdir: (.+)$/.exec(await lineOf(dotGit))?.[1] ?? dotGit);
  return realPathOrSelf(resolve(own, await lineOf(join(own, "commondir"))));
}

/** R51: the key of a repo without a remote is the first commit below HEAD, which is not the same in all its worktrees. */
const isByHistory = (key: string): boolean => key.startsWith("root:");

/**
 * R378: a stored repo with a copy that could not be read this time (git failed on it, the scan did not come to it, or a
 * folder above it is closed) keeps the copies the scan did not find, and with them the owner's choice, as long as they may
 * still be copies: one failed call does not tell that a copy is gone. One that git calls another repo is none, unless only
 * its history tells so and it is a worktree of this one. The scan may have taken such a one for a repo of its own when it
 * could not list the worktrees of this one.
 */
export async function keepUnread(
  { result, failed = [] }: ScanOutcome,
  stored: ScanResult["repos"],
  root: string,
  git: { env: NodeJS.ProcessEnv; signal?: AbortSignal },
): Promise<ScanResult> {
  const until = Date.now() + KEEP_BUDGET_MS;
  /** Whether the folder is a copy of the repo with `key`: "unknown" when git cannot tell, and "by history" when only that says it is not. */
  const isCopy = async (path: string, key: string): Promise<boolean | "unknown" | "by history"> => {
    const id = await identifyRepoAt(path, git.env, { signal: git.signal, remainingMs: () => until - Date.now() });
    if (!id.ok) return id.reason !== "no_commits" ? "unknown" : isByHistory(key) && "by history";
    if (id.topLevel !== path) return false;
    return id.key === key || (isByHistory(key) && isByHistory(id.key) && "by history");
  };
  const isWorktreeOf = async (path: string, copies: RepoCopyInfo[]): Promise<boolean> => {
    const shared = await sharedGitDir(path);
    for (const c of copies) if ((await sharedGitDir(c.path)) === shared) return true;
    return false;
  };
  const notRead = [...result.skipped, ...(result.kept ?? [])];
  const isUnread = (path: string): boolean => failed.some((f) => isInsideOrEqual(path, f));
  const found = new Set(result.repos.flatMap((r) => r.copies.map((c) => c.path)));
  const repos = new Map(result.repos.map((r) => [r.key, r] as const));
  for (const old of stored) {
    const kept: RepoCopyInfo[] = [];
    let unread = old.copies.some((c) => isUnread(c.path));
    for (const c of old.copies) {
      const there = found.has(c.path) ? false : await hasGit(c.path);
      if (there !== false) kept.push(c);
      // git calls a worktree in a folder it may not look into prunable, as it does one that is gone.
      if (there !== null) continue;
      unread = true;
      if (!isUnread(c.path)) notRead.push({ path: c.path, reason: "unreadable" });
    }
    if (!unread) continue;
    const copies = [...(repos.get(old.key)?.copies ?? [])];
    const others: RepoCopyInfo[] = [];
    for (const c of kept) {
      const is = await isCopy(c.path, old.key);
      if (is !== false) (is === "by history" ? others : copies).push(c);
    }
    // One that git failed on can be found all the same, in the list of another: nothing says then that it has another key.
    // R513: unless git does. While git cannot tell, it has to be found with another copy of this repo: a folder that is another
    // repo now, or a worktree of one, is a worktree of itself and would lead itself back here.
    const isFoundWithAnother = (path: string): boolean =>
      [...repos.values()].some((r) => r.copies.some((c) => c.path === path) && r.copies.some((c) => c.path !== path && old.copies.some((o) => o.path === c.path)));
    const sure = [...copies];
    for (const c of old.copies) {
      if (!failed.includes(c.path) || kept.includes(c)) continue;
      const is = await isCopy(c.path, old.key);
      if (is === true || (is === "unknown" && isFoundWithAnother(c.path))) sure.push(c);
    }
    for (const c of others) if (await isWorktreeOf(c.path, sure)) copies.push(c);
    for (const { path } of isByHistory(old.key) ? old.copies : []) {
      const now = [...repos.values()].find((r) => r.key !== old.key && isByHistory(r.key) && r.copies.some((c) => c.path === path));
      if (now === undefined || !(await isWorktreeOf(path, sure))) continue;
      copies.push(now.copies.find((c) => c.path === path)!);
      const rest = now.copies.filter((c) => c.path !== path);
      if (rest.length === 0) repos.delete(now.key);
      else repos.set(now.key, repoOf(now.key, rest, { root, ownerPath: now.defaultCopyBy === "owner" ? now.defaultCopyPath : undefined }));
    }
    if (copies.length === 0) continue;
    const ownerPath = old.defaultCopyBy === "owner" ? old.defaultCopyPath : undefined;
    repos.set(old.key, repoOf(old.key, copies, { root, ownerPath }));
  }
  const all = inOrder([...repos.values()]);
  return { repos: all, ...toldApart(notRead, all), truncated: result.truncated };
}

/** Whether the folder has the `.git` of a copy, a folder or a worktree's file; null when that cannot be told. */
async function hasGit(path: string): Promise<boolean | null> {
  try {
    await fs.lstat(join(path, ".git"));
    return true;
  } catch (err) {
    return saysGone(err) ? false : null;
  }
}

/**
 * R52: breadth-first folder walk; returns the folders that hold a .git entry and, for R378, those that are there and
 * could not be listed (`unread`) and those the walk did not come to (`left`).
 */
async function findCandidates(root: string, maxDepth: number, maxDirs: number): Promise<{ dirs: string[]; unread: string[]; left: string[] }> {
  const dirs: string[] = [];
  const unread: string[] = [];
  let queue: string[] = [root];
  let walked = 0;
  for (let depth = 0; queue.length > 0; depth++) {
    const next: string[] = [];
    for (let i = 0; i < queue.length; i++) {
      if (walked >= maxDirs) return { dirs, unread, left: [...queue.slice(i), ...next] };
      walked++;
      const dir = queue[i]!;
      let entries;
      try {
        entries = await fs.readdir(dir, { withFileTypes: true });
      } catch (err) {
        if (!saysGone(err)) unread.push(dir);
        continue;
      }
      if (entries.some((e) => e.name === ".git")) {
        dirs.push(dir);
        continue;
      }
      if (depth >= maxDepth) continue;
      for (const e of entries) {
        if (!e.isDirectory() || e.isSymbolicLink() || e.name.startsWith(".") || e.name === "node_modules") continue;
        next.push(join(dir, e.name));
      }
    }
    queue = next;
  }
  return { dirs, unread, left: [] };
}

/** R53: the paths of the worktrees listed by `git worktree list --porcelain` (bare and prunable entries left out). */
export function parseWorktreeList(stdout: string): string[] {
  const out: string[] = [];
  for (const block of stdout.split("\n\n")) {
    const lines = block.split("\n").filter((l) => l !== "");
    const first = lines.find((l) => l.startsWith("worktree "));
    if (!first) continue;
    if (lines.some((l) => l === "bare" || l === "prunable" || l.startsWith("prunable "))) continue;
    out.push(first.slice("worktree ".length));
  }
  return out;
}

type GitCall = (cwd: string, args: string[]) => ReturnType<typeof runGit>;

/** R53: --git-dir and --git-common-dir as real paths; null when git fails. */
async function gitDirsAt(path: string, git: GitCall): Promise<{ gitDir: string; common: string } | null> {
  // Without --path-format: a git before 2.31 prints that back as if it were an answer.
  const dirs = await git(path, ["rev-parse", "--git-dir", "--git-common-dir"]);
  if (!dirs.ok) return null;
  const [gitDir, common] = dirs.stdout.split("\n");
  if (!gitDir || !common) return null;
  return { gitDir: await realPathOrSelf(resolve(path, gitDir)), common: await realPathOrSelf(resolve(path, common)) };
}

/** R53: checkout when --git-dir equals --git-common-dir, else worktree; branch from symbolic-ref (null when detached). */
async function copyInfoAt(path: string, dirs: { gitDir: string; common: string }, git: GitCall): Promise<RepoCopyInfo> {
  const br = await git(path, ["symbolic-ref", "--quiet", "--short", "HEAD"]);
  const branch = br.ok ? br.stdout.replace(/\n$/, "") || null : null;
  return { path, kind: dirs.gitDir === dirs.common ? "checkout" : "worktree", branch };
}

/** R52~R55: finds the repos below a workspace root and groups their copies by repo key. Calls git one repo at a time. */
export async function scanWorkspace(
  root: string,
  env: NodeJS.ProcessEnv,
  opts: ScanOptions & { signal?: AbortSignal; budgetMs?: number; now?: () => number } = {},
): Promise<ScanOutcome> {
  const now = opts.now ?? Date.now;
  const startedAt = now();
  const budgetMs = opts.budgetMs ?? SCAN_BUDGET_MS;
  const remaining = (): number => budgetMs - (now() - startedAt);
  const throwIfAborted = (): void => {
    if (opts.signal?.aborted) throw abortError();
  };
  const callTimeoutMs = (): number => Math.max(1, Math.min(GIT_TIMEOUT_MS, remaining()));
  // R226: set when a git call failed because the budget ran out.
  let budgetHit = false;
  // R225, R226: every git call is bounded by the shorter of 10 s and the time left; an abort throws.
  const git: GitCall = async (cwd, args) => {
    throwIfAborted();
    const r = await runGit(cwd, args, { env, signal: opts.signal, timeoutMs: callTimeoutMs() });
    if (!r.ok && r.reason === "aborted") throw abortError();
    if (!r.ok && remaining() <= 1) budgetHit = true;
    return r;
  };
  throwIfAborted();
  const { dirs, unread, left } = await findCandidates(
    root,
    opts.maxDepth ?? DEFAULT_MAX_DEPTH,
    opts.maxDirs ?? DEFAULT_MAX_DIRS,
  );
  const realRoot = await realPathOrSelf(root);
  const skipped: ScanResult["skipped"] = unread.map((path) => ({ path, reason: "unreadable" as const }));
  const byKey = new Map<string, Map<string, RepoCopyInfo>>();
  const seen = new Set<string>();
  const failed: string[] = [...unread, ...left];

  let timedOut = false;
  for (const dir of dirs) {
    throwIfAborted();
    if (remaining() <= 0) {
      timedOut = true;
      break;
    }
    const real = await realPathOrSelf(dir);
    if (seen.has(real)) continue;
    const top = await git(dir, ["rev-parse", "--show-toplevel"]);
    if (!top.ok) {
      failed.push(real);
      skipped.push({ path: dir, reason: "git_failed" });
      continue;
    }
    if ((await realPathOrSelf(top.stdout.replace(/\n$/, ""))) !== real) {
      skipped.push({ path: dir, reason: "not_toplevel" });
      continue;
    }
    const k = await repoKeyAt(real, env, { signal: opts.signal, timeoutMs: GIT_TIMEOUT_MS, remainingMs: remaining });
    if (!k.ok) {
      if (k.reason === "aborted") throw abortError();
      if (remaining() <= 1) budgetHit = true;
      if (k.reason === "git_failed") failed.push(real);
      skipped.push({ path: dir, reason: k.reason });
      continue;
    }
    const own = await gitDirsAt(real, git);
    if (!own) {
      failed.push(real);
      skipped.push({ path: dir, reason: "git_failed" });
      continue;
    }
    seen.add(real);
    const copies = byKey.get(k.key) ?? new Map<string, RepoCopyInfo>();
    byKey.set(k.key, copies);
    copies.set(real, await copyInfoAt(real, own, git));

    const list = await git(real, ["worktree", "list", "--porcelain"]);
    if (!list.ok) {
      failed.push(real);
      skipped.push({ path: dir, reason: "git_failed" });
      continue;
    }
    for (const wt of parseWorktreeList(list.stdout)) {
      let wtReal: string;
      try {
        wtReal = await fs.realpath(wt);
      } catch {
        continue; // keepUnread tells a stored copy that cannot be looked at from one that is gone
      }
      if (seen.has(wtReal) || (opts.appWorktrees !== undefined && isInsideOrEqual(wtReal, opts.appWorktrees))) continue;
      // A repo made with --separate-git-dir lists its git dir as the main worktree; that folder is not a copy.
      if (wtReal === own.common) continue;
      const wtTop = await git(wtReal, ["rev-parse", "--show-toplevel"]);
      if (!wtTop.ok) {
        failed.push(wtReal);
        skipped.push({ path: wtReal, reason: "git_failed" });
        continue;
      }
      if ((await realPathOrSelf(wtTop.stdout.replace(/\n$/, ""))) !== wtReal) continue;
      const wtDirs = await gitDirsAt(wtReal, git);
      if (!wtDirs) {
        failed.push(wtReal);
        skipped.push({ path: wtReal, reason: "git_failed" });
        continue;
      }
      // R53: a deleted worktree's folder reused by another repo is still listed. It is not a copy and
      // is not marked seen, so the walk can still take it as its own candidate.
      if (wtDirs.common !== own.common) continue;
      seen.add(wtReal);
      copies.set(wtReal, await copyInfoAt(wtReal, wtDirs, git));
    }
  }

  timedOut ||= budgetHit;
  const repos = inOrder([...byKey].map(([key, copies]) => repoOf(key, copies.values(), { root: realRoot, ownerPath: opts.ownerDefaults?.get(key) })));
  return { result: { repos, ...toldApart(skipped, repos), truncated: left.length > 0 || timedOut }, timedOut, failed };
}
