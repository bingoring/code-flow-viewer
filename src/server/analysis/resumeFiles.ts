import { createHash } from "node:crypto";
import type { RepoCodeState } from "../../shared/api";
import { isDirectory } from "../flow/copies";
import { readNow } from "../flow/snippet";
import { runGit } from "../git/git";
import type { StoredFile } from "../store/partialStore";
import { relativeOk, stripDot } from "../verify/sanitize";
import type { Flows } from "./merge";
import { hasLocalBranch } from "./worktree";

// R309, R312: the files the flows name, and which of them hold something else now.

/** Paths of one `git ls-tree`, so that a command line never gets too long. */
const PATHS_PER_CALL = 200;

/**
 * Where the files of a repo are read: a copy on disk, or a commit. A temporary worktree is compared by its commit, so
 * that the same files can be compared again when the worktree is gone. null: nowhere, every file counts as missing.
 */
export type FileSource = { kind: "disk"; root: string } | { kind: "commit"; repoPath: string; rev: string } | null;

/** The files of the steps, the link evidence, the trigger lines and the cause lines, each once. */
export function flowFiles(flows: Flows): { repoKey: string; path: string }[] {
  const out = new Map<string, { repoKey: string; path: string }>();
  const add = (at: { repo: string; path: string } | undefined): void => {
    if (at === undefined) return;
    const path = stripDot(at.path);
    // The verifier reads no other path either (R108).
    if (relativeOk(path)) out.set(`${at.repo}\0${path}`, { repoKey: at.repo, path });
  };
  for (const flow of flows) {
    for (const s of flow.steps) add(s.node);
    for (const l of flow.links) l.evidence.forEach(add);
    for (const e of flow.entries) add(e.trigger?.line);
    for (const c of flow.debug?.causes ?? []) add(c.line);
  }
  return [...out.values()];
}

/** The source of a copy the run has prepared. */
export const preparedSource = (c: RepoCodeState): FileSource =>
  c.usedTempWorktree ? { kind: "commit", repoPath: c.baseCopyPath, rev: c.commit } : { kind: "disk", root: c.copyPath };

/** R309: where the files of an ended run are now, before the next run prepares its code. */
export async function sourceNow(c: RepoCodeState | undefined, defaultCopyPath: string, env: NodeJS.ProcessEnv): Promise<FileSource> {
  const wanted = c === undefined ? defaultCopyPath : c.usedTempWorktree ? c.baseCopyPath : c.copyPath;
  const root = (await isDirectory(wanted)) ? wanted : (await isDirectory(defaultCopyPath)) ? defaultCopyPath : null;
  if (root === null) return null;
  if (c?.usedTempWorktree && c.targetBranch !== null && (await hasLocalBranch(root, c.targetBranch, env))) {
    return { kind: "commit", repoPath: root, rev: `refs/heads/${c.targetBranch}` };
  }
  return { kind: "disk", root };
}

async function blobsOf(source: { repoPath: string; rev: string }, paths: string[], env: NodeJS.ProcessEnv): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for (let i = 0; i < paths.length; i += PATHS_PER_CALL) {
    const r = await runGit(
      source.repoPath,
      ["--literal-pathspecs", "ls-tree", "-z", "--full-tree", source.rev, "--", ...paths.slice(i, i + PATHS_PER_CALL)],
      { env },
    );
    // Not the same as a file that is gone: nobody may be told that the code changed.
    if (!r.ok) throw Object.assign(new Error(`git ls-tree failed: ${r.reason}`), { code: "GIT_LS_TREE" });
    for (const line of r.stdout.split("\0")) {
      const m = /^\d+ blob ([0-9a-f]+)\t([\s\S]+)$/.exec(line);
      if (m) out.set(m[2]!, m[1]!);
    }
  }
  return out;
}

/** What the files hold in their sources; a file that is not there, or cannot be read, has the hash null. Rejects when git fails. */
export async function hashFiles(files: { repoKey: string; path: string }[], sourceOf: Map<string, FileSource>, env: NodeJS.ProcessEnv): Promise<StoredFile[]> {
  const blobs = new Map<string, Map<string, string>>();
  for (const [repoKey, source] of sourceOf) {
    if (source?.kind === "commit") blobs.set(repoKey, await blobsOf(source, files.filter((f) => f.repoKey === repoKey).map((f) => f.path), env));
  }
  const out: StoredFile[] = [];
  for (const { repoKey, path } of files) {
    const source = sourceOf.get(repoKey) ?? null;
    let sha1: string | null = null;
    if (source?.kind === "commit") sha1 = blobs.get(repoKey)!.get(path) ?? null;
    else if (source !== null) {
      const now = await readNow(source.root, path);
      sha1 = typeof now === "string" ? null : now.sha1;
    }
    out.push({ repoKey, path, sha1 });
  }
  return out;
}

/** R327: the same files a while later in the same run. Only those on disk are read again: a commit holds what it held. */
export async function hashAgain(files: StoredFile[], sourceOf: Map<string, FileSource>, env: NodeJS.ProcessEnv): Promise<StoredFile[]> {
  const onDisk = (f: StoredFile): boolean => sourceOf.get(f.repoKey)?.kind === "disk";
  return [...files.filter((f) => !onDisk(f)), ...(await hashFiles(files.filter(onDisk), new Map([...sourceOf].filter(([, s]) => s?.kind === "disk")), env))];
}

export const keyOf = (f: { repoKey: string; path: string }): string => `${f.repoKey}\0${f.path}`;

/** The files of `now` that are not as they were in `before`. */
export function changedSince(before: StoredFile[], now: StoredFile[]): StoredFile[] {
  const was = new Map(before.map((f) => [keyOf(f), f.sha1]));
  return now.filter((f) => was.get(keyOf(f)) !== f.sha1);
}

/** R309: one value for the changed files and what they hold; the same as long as none of that changes. */
export function codeVersionOf(changed: StoredFile[]): string {
  const rows = changed.map((f) => [f.repoKey, f.path, f.sha1]).sort((a, b) => (keyOf({ repoKey: a[0]!, path: a[1]! }) < keyOf({ repoKey: b[0]!, path: b[1]! }) ? -1 : 1));
  return createHash("sha256").update(JSON.stringify(rows)).digest("hex");
}
