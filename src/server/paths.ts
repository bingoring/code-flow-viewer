import { promises as fs } from "node:fs";
import { dirname, join } from "node:path";

export type NormalizeRootResult =
  | { ok: true; root: string }
  | { ok: false; error: "invalid_path" | "path_not_found" | "not_a_directory" };

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/;
const DATA_VOLUME = "/System/Volumes/Data";

/** R44: validates a registration path and resolves it with the OS realpath(3) (no trailing slash). */
export async function normalizeRoot(input: string): Promise<NormalizeRootResult> {
  if (typeof input !== "string" || input.length < 1 || input.length > 4096) return { ok: false, error: "invalid_path" };
  if (!input.startsWith("/") || CONTROL.test(input)) return { ok: false, error: "invalid_path" };
  let real: string;
  try {
    real = await fs.realpath(input);
  } catch {
    return { ok: false, error: "path_not_found" };
  }
  // One name for one folder: what a macOS firmlink shows at two places is known by the shorter one.
  const short = real.startsWith(`${DATA_VOLUME}/`) ? real.slice(DATA_VOLUME.length) : null;
  if (short !== null && (await sameFolder(short, real))) real = short;
  if (real === "/" || CONTROL.test(real)) return { ok: false, error: "invalid_path" };
  try {
    if (!(await fs.stat(real)).isDirectory()) return { ok: false, error: "not_a_directory" };
  } catch {
    return { ok: false, error: "path_not_found" };
  }
  return { ok: true, root: real };
}

/** The real path when the path exists, otherwise the path itself (R68). */
export async function realPathOrSelf(path: string): Promise<string> {
  try {
    return await fs.realpath(path);
  } catch {
    return path;
  }
}

/** R85: realpath of the longest existing ancestor, plus the missing tail (an absolute path). */
export async function realPathWithMissingTail(absPath: string): Promise<string> {
  const tail: string[] = [];
  let cur = absPath;
  for (;;) {
    try {
      return join(await fs.realpath(cur), ...tail.reverse());
    } catch {
      const parent = dirname(cur);
      if (parent === cur) return absPath;
      tail.push(cur.slice(parent === "/" ? 1 : parent.length + 1));
      cur = parent;
    }
  }
}

/** R45, R63: equal to, or inside, by path segment. */
export function isInsideOrEqual(child: string, parent: string): boolean {
  return child === parent || child.startsWith(parent.endsWith("/") ? parent : parent + "/");
}

/**
 * R120, R121: a repo-relative path without the folder of a Claude Code worktree (`.claude/worktrees/<name>/`) in front.
 * That folder is the root of a copy of the same repo; once the worktree is gone its files are known by the repo root only.
 */
export function stripClaudeWorktree(relPath: string): string {
  return relPath.replace(/^\.claude\/worktrees\/[^/]+\/(?=.)/, "");
}

/** R45: one path equals or contains the other. */
export function pathsOverlap(a: string, b: string): boolean {
  return isInsideOrEqual(a, b) || isInsideOrEqual(b, a);
}

/**
 * R370: pathsOverlap of two folders as they are on the disk. realpath(3) leaves two names of one folder apart: a macOS
 * firmlink (`/System/Volumes/Data/Users` is `/Users`) and a bind mount.
 */
export async function foldersOverlap(a: string, b: string): Promise<boolean> {
  const [x, y] = await Promise.all([realPathOrSelf(a), realPathOrSelf(b)]);
  return pathsOverlap(x, y) || (await holdsFolder(x, y)) || (await holdsFolder(y, x));
}

async function holdsFolder(outer: string, inner: string): Promise<boolean> {
  const id = await folderId(outer);
  if (id === null) return false;
  // What a firmlink shows in place also lies in the folders of the volume it is on.
  const onVolume = DATA_VOLUME + inner;
  const names = (await sameFolder(inner, onVolume)) ? [inner, onVolume] : [inner];
  for (const name of names) {
    for (let p = name; p !== dirname(p); p = dirname(p)) if ((await folderId(p)) === id) return true;
  }
  return false;
}

async function sameFolder(a: string, b: string): Promise<boolean> {
  const id = await folderId(a);
  return id !== null && id === (await folderId(b));
}

async function folderId(path: string): Promise<string | null> {
  try {
    const st = await fs.stat(path, { bigint: true });
    return `${st.dev}:${st.ino}`;
  } catch {
    return null;
  }
}

/** Whether a failed file system call says that nothing is there; any other failure leaves that open. */
export const saysGone = (err: unknown): boolean => ["ENOENT", "ENOTDIR"].includes((err as NodeJS.ErrnoException).code ?? "");
