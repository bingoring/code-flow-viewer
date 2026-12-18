import { promises as fs } from "node:fs";
import { dirname } from "node:path";
import { GIT_TIMEOUT_MS, runGit } from "../git/git";
import { realPathOrSelf, realPathWithMissingTail } from "../paths";

const REMOTE_SCHEMES = new Set(["http", "https", "ssh", "git", "git+ssh"]);

function joinKey(host: string, path: string): string | null {
  const segs = path.split("/").filter((s) => s !== "");
  if (segs.length > 0) segs[segs.length - 1] = segs[segs.length - 1]!.replace(/\.git$/, "");
  const clean = segs.filter((s) => s !== "").join("/");
  if (host === "" || clean === "") return null;
  return `${host.toLowerCase()}/${clean}`;
}

/** R50: normalizes a remote URL into <host>/<path>; null means "no remote" (local path, file://, other scheme). */
export function remoteKey(url: string): string | null {
  const u = url.trim();
  const scheme = /^([a-z][a-z0-9+.-]*):\/\//i.exec(u);
  if (scheme) {
    if (!REMOTE_SCHEMES.has(scheme[1]!.toLowerCase())) return null;
    try {
      const parsed = new URL(u);
      return joinKey(parsed.hostname, parsed.pathname);
    } catch {
      return null;
    }
  }
  const scp = /^(?:[^@/]+@)?([^:/]+):(.+)$/.exec(u);
  return scp ? joinKey(scp[1]!, scp[2]!) : null;
}

export type RepoKeyResult = { ok: true; key: string; remote: boolean } | { ok: false; reason: "no_commits" | "git_failed" | "aborted" };

/** R50, R51: origin-based key, else root:<smallest root commit>. */
export type RepoKeyOptions = {
  signal?: AbortSignal;
  timeoutMs?: number;
  /** R226: time left in the caller's budget; each git call is limited to the shorter of timeoutMs (10 s when unset) and this. */
  remainingMs?: () => number;
};

function callTimeout(opts: RepoKeyOptions): number | undefined {
  if (!opts.remainingMs) return opts.timeoutMs;
  return Math.max(1, Math.min(opts.timeoutMs ?? GIT_TIMEOUT_MS, opts.remainingMs()));
}

export async function repoKeyAt(topLevel: string, env: NodeJS.ProcessEnv, opts: RepoKeyOptions = {}): Promise<RepoKeyResult> {
  const o = (): { env: NodeJS.ProcessEnv; signal?: AbortSignal; timeoutMs?: number } => ({ env, signal: opts.signal, timeoutMs: callTimeout(opts) });
  const cfg = await runGit(topLevel, ["config", "--get", "remote.origin.url"], o());
  if (!cfg.ok && cfg.reason === "aborted") return { ok: false, reason: "aborted" };
  if (cfg.ok) {
    const key = remoteKey(cfg.stdout.split("\n")[0] ?? "");
    if (key !== null) return { ok: true, key, remote: true };
  } else if (!(cfg.reason === "exit" && cfg.code === 1)) {
    return { ok: false, reason: "git_failed" };
  }
  const head = await runGit(topLevel, ["rev-parse", "--verify", "--quiet", "HEAD"], o());
  if (!head.ok && head.reason === "aborted") return { ok: false, reason: "aborted" };
  if (!head.ok) return { ok: false, reason: head.reason === "exit" && head.code === 1 ? "no_commits" : "git_failed" };
  const roots = await runGit(topLevel, ["rev-list", "--max-parents=0", "HEAD"], o());
  if (!roots.ok && roots.reason === "aborted") return { ok: false, reason: "aborted" };
  if (!roots.ok) return { ok: false, reason: "git_failed" };
  const first = roots.stdout.split("\n").filter((l) => l !== "").sort()[0];
  return first ? { ok: true, key: `root:${first}`, remote: false } : { ok: false, reason: "git_failed" };
}

export type IdentifyResult =
  | { ok: true; topLevel: string; key: string }
  | { ok: false; reason: "not_a_repo" | "no_commits" | "git_failed" | "aborted" };

/** R53, R85: finds the repo top level and key for any path (a file uses its folder; a missing path uses its nearest existing ancestor). */
export async function identifyRepoAt(
  path: string,
  env: NodeJS.ProcessEnv,
  opts: RepoKeyOptions = {},
): Promise<IdentifyResult> {
  let dir = await realPathWithMissingTail(path);
  for (;;) {
    try {
      if (!(await fs.stat(dir)).isDirectory()) dir = dirname(dir);
      break;
    } catch (e) {
      const parent = dirname(dir);
      if ((e as NodeJS.ErrnoException).code !== "ENOENT" && (e as NodeJS.ErrnoException).code !== "ENOTDIR") return { ok: false, reason: "not_a_repo" };
      if (parent === dir) return { ok: false, reason: "not_a_repo" };
      dir = parent;
    }
  }
  const top = await runGit(dir, ["rev-parse", "--show-toplevel"], { env, signal: opts.signal, timeoutMs: callTimeout(opts) });
  if (!top.ok && top.reason === "aborted") return { ok: false, reason: "aborted" };
  if (!top.ok) return { ok: false, reason: top.reason === "exit" && top.code === 128 ? "not_a_repo" : "git_failed" };
  const topLevel = await realPathOrSelf(top.stdout.replace(/\n$/, ""));
  if (topLevel === "") return { ok: false, reason: "git_failed" };
  const k = await repoKeyAt(topLevel, env, opts);
  return k.ok ? { ok: true, topLevel, key: k.key } : { ok: false, reason: k.reason };
}
