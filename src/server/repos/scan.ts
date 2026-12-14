import { promises as fs } from "node:fs";
import { basename, join } from "node:path";
import type { ScanResult } from "../../shared/api";
import { runGit } from "../git/git";
import { isInsideOrEqual, realPathOrSelf } from "../paths";
import { repoKeyAt } from "./repoKey";

export type RepoCopyInfo = { path: string; kind: "checkout" | "worktree"; branch: string | null };
export type { ScanResult };

export type ScanOptions = { maxDepth?: number; maxDirs?: number; ownerDefaults?: Map<string, string> };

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

/** R52: breadth-first folder walk; returns the folders that hold a .git entry. */
async function findCandidates(root: string, maxDepth: number, maxDirs: number): Promise<{ dirs: string[]; truncated: boolean }> {
  const dirs: string[] = [];
  let queue: string[] = [root];
  let walked = 0;
  for (let depth = 0; queue.length > 0; depth++) {
    const next: string[] = [];
    for (let i = 0; i < queue.length; i++) {
      if (walked >= maxDirs) return { dirs, truncated: true };
      walked++;
      const dir = queue[i]!;
      let entries;
      try {
        entries = await fs.readdir(dir, { withFileTypes: true });
      } catch {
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
  return { dirs, truncated: false };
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

/** R53: --git-dir and --git-common-dir as real paths; null when git fails. */
async function gitDirsAt(path: string, env: NodeJS.ProcessEnv): Promise<{ gitDir: string; common: string } | null> {
  const dirs = await runGit(path, ["rev-parse", "--path-format=absolute", "--git-dir", "--git-common-dir"], { env });
  if (!dirs.ok) return null;
  const [gitDir, common] = dirs.stdout.split("\n");
  if (!gitDir || !common) return null;
  return { gitDir: await realPathOrSelf(gitDir), common: await realPathOrSelf(common) };
}

/** R53: checkout when --git-dir equals --git-common-dir, else worktree; branch from symbolic-ref (null when detached). */
async function copyInfoAt(path: string, dirs: { gitDir: string; common: string }, env: NodeJS.ProcessEnv): Promise<RepoCopyInfo> {
  const br = await runGit(path, ["symbolic-ref", "--quiet", "--short", "HEAD"], { env });
  const branch = br.ok ? br.stdout.replace(/\n$/, "") || null : null;
  return { path, kind: dirs.gitDir === dirs.common ? "checkout" : "worktree", branch };
}

/** R52~R55: finds the repos below a workspace root and groups their copies by repo key. Calls git one repo at a time. */
export async function scanWorkspace(root: string, env: NodeJS.ProcessEnv, opts: ScanOptions = {}): Promise<ScanResult> {
  const { dirs, truncated } = await findCandidates(
    root,
    opts.maxDepth ?? DEFAULT_MAX_DEPTH,
    opts.maxDirs ?? DEFAULT_MAX_DIRS,
  );
  const realRoot = await realPathOrSelf(root);
  const skipped: ScanResult["skipped"] = [];
  const byKey = new Map<string, Map<string, RepoCopyInfo>>();
  const seen = new Set<string>();

  for (const dir of dirs) {
    const real = await realPathOrSelf(dir);
    if (seen.has(real)) continue;
    const top = await runGit(dir, ["rev-parse", "--show-toplevel"], { env });
    if (!top.ok) {
      skipped.push({ path: dir, reason: "git_failed" });
      continue;
    }
    if ((await realPathOrSelf(top.stdout.replace(/\n$/, ""))) !== real) {
      skipped.push({ path: dir, reason: "not_toplevel" });
      continue;
    }
    const k = await repoKeyAt(real, env);
    if (!k.ok) {
      skipped.push({ path: dir, reason: k.reason });
      continue;
    }
    const own = await gitDirsAt(real, env);
    if (!own) {
      skipped.push({ path: dir, reason: "git_failed" });
      continue;
    }
    seen.add(real);
    const copies = byKey.get(k.key) ?? new Map<string, RepoCopyInfo>();
    byKey.set(k.key, copies);
    copies.set(real, await copyInfoAt(real, own, env));

    const list = await runGit(real, ["worktree", "list", "--porcelain"], { env });
    if (!list.ok) {
      skipped.push({ path: dir, reason: "git_failed" });
      continue;
    }
    for (const wt of parseWorktreeList(list.stdout)) {
      let wtReal: string;
      try {
        wtReal = await fs.realpath(wt);
      } catch {
        continue; // the folder is gone
      }
      if (seen.has(wtReal)) continue;
      // A repo made with --separate-git-dir lists its git dir as the main worktree; that folder has no top level, so it is not a copy.
      const wtTop = await runGit(wtReal, ["rev-parse", "--show-toplevel"], { env });
      if (!wtTop.ok || (await realPathOrSelf(wtTop.stdout.replace(/\n$/, ""))) !== wtReal) continue;
      const wtDirs = await gitDirsAt(wtReal, env);
      if (!wtDirs) {
        skipped.push({ path: wt, reason: "git_failed" });
        continue;
      }
      // R53: a deleted worktree's folder reused by another repo is still listed. It is not a copy and
      // is not marked seen, so the walk can still take it as its own candidate.
      if (wtDirs.common !== own.common) continue;
      seen.add(wtReal);
      copies.set(wtReal, await copyInfoAt(wtReal, wtDirs, env));
    }
  }

  const repos: ScanResult["repos"] = [];
  for (const [key, map] of byKey) {
    const copies = [...map.values()].sort(
      (a, b) => (a.kind === b.kind ? 0 : a.kind === "checkout" ? -1 : 1) || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0),
    );
    const def = chooseDefaultCopy(key, copies, { root: realRoot, ownerPath: opts.ownerDefaults?.get(key) });
    const name = repoNameOf(key) ?? basename(def.path);
    repos.push({
      key,
      displayName: [...name].slice(0, NAME_LIMIT).join(""),
      defaultCopyPath: def.path,
      defaultCopyBy: def.by,
      copies,
    });
  }
  repos.sort((a, b) => (a.displayName < b.displayName ? -1 : a.displayName > b.displayName ? 1 : a.key < b.key ? -1 : 1));
  return { repos, skipped, truncated };
}
