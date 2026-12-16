import { promises as fs } from "node:fs";
import { dirname, join } from "node:path";

export type NormalizeRootResult =
  | { ok: true; root: string }
  | { ok: false; error: "invalid_path" | "path_not_found" | "not_a_directory" };

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/;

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
