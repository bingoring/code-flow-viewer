import { spawn, type ChildProcess } from "node:child_process";
import { join } from "node:path";
import { allowlistedEnv } from "../env";
import { MAX_CONTENT_BYTES } from "../limits";
import { groupAlive, signalGroup } from "../processGroup";

/** Default time limit of one git call. */
export const GIT_TIMEOUT_MS = 10_000;

type GitFailure = { ok: false; reason: "exit" | "timeout" | "output_limit" | "spawn" | "aborted"; code: number | null };
export type GitResult = { ok: true; stdout: string } | GitFailure;

/**
 * R138, R368: no call gets an object that a partial clone lacks. The settings of the repo name the programs that would do
 * it, and what a fetch leaves running in the background drops worktrees of the user (R349). For a git that does not know
 * GIT_NO_LAZY_FETCH, the empty GIT_ALLOW_PROTOCOL stops every transport; protocol.allow=never alone gives way to a
 * protocol.<name>.allow in the settings of the repo or the user.
 */
const NO_FETCH = { GIT_NO_LAZY_FETCH: "1", GIT_ALLOW_PROTOCOL: "" };

/** How long a call that was ended waits for its processes to be gone. */
const GONE_WITHIN_MS = 2000;

async function groupGone(pid: number): Promise<void> {
  const until = Date.now() + GONE_WITHIN_MS;
  while (groupAlive(pid) && Date.now() < until) await new Promise((r) => setTimeout(r, 5));
}

/**
 * Runs git in a process group of its own. A call that is ended takes the processes with it that git started (the files of
 * `worktree add` are written by one), and answers when they are gone.
 */
function execGit(
  args: string[],
  opts: { env: NodeJS.ProcessEnv; timeoutMs?: number; maxBuffer?: number; signal?: AbortSignal },
  extraEnv: Record<string, string>,
): Promise<{ ok: true; stdout: Buffer } | GitFailure> {
  return new Promise((resolve) => {
    // R225: an already aborted signal starts no process.
    if (opts.signal?.aborted) return resolve({ ok: false, reason: "aborted", code: null });
    const env = { ...allowlistedEnv(opts.env), ...extraEnv, ...NO_FETCH, GIT_TERMINAL_PROMPT: "0", LC_ALL: "C" };
    let child: ChildProcess;
    try {
      child = spawn("git", args, { env, detached: true, stdio: ["ignore", "pipe", "ignore"] });
    } catch {
      return resolve({ ok: false, reason: "spawn", code: null }); // more arguments and environment than the system takes
    }
    const maxBuffer = opts.maxBuffer ?? 1024 * 1024;
    const chunks: Buffer[] = [];
    let size = 0;
    let settled = false;
    const settle = (): boolean => {
      if (settled) return false;
      settled = true;
      clearTimeout(timer);
      opts.signal?.removeEventListener("abort", onAbort);
      return true;
    };
    const end = (reason: GitFailure["reason"]): void => {
      if (!settle()) return;
      child.stdout?.destroy();
      if (child.pid === undefined) return resolve({ ok: false, reason, code: null }); // it was not started
      signalGroup(child.pid, "SIGKILL");
      void groupGone(child.pid).then(() => resolve({ ok: false, reason, code: null }));
    };
    const onAbort = (): void => end("aborted");
    const timer = setTimeout(() => end("timeout"), opts.timeoutMs ?? GIT_TIMEOUT_MS);
    opts.signal?.addEventListener("abort", onAbort, { once: true });
    child.stdout?.on("data", (d: Buffer) => {
      size += d.length;
      if (size > maxBuffer) end("output_limit");
      else chunks.push(d);
    });
    child.on("error", () => {
      if (settle()) resolve({ ok: false, reason: "spawn", code: null });
    });
    child.on("close", (code) => {
      if (!settle()) return;
      if (code === 0) resolve({ ok: true, stdout: Buffer.concat(chunks) });
      else resolve({ ok: false, reason: code === null ? "timeout" : "exit", code });
    });
  });
}

interface GitOptions {
  env: NodeJS.ProcessEnv;
  timeoutMs?: number;
  maxBuffer?: number;
  signal?: AbortSignal;
}

async function execGitText(...args: Parameters<typeof execGit>): Promise<GitResult> {
  const r = await execGit(...args);
  return r.ok ? { ok: true, stdout: r.stdout.toString("utf8") } : r;
}

const NOT_CERTAIN: GitFailure = { ok: false, reason: "exit", code: null };

/**
 * Settings that name a command which `git status` runs: content filters and the hooks of git 2.54. And those of git-lfs,
 * a filter that many users have in their own settings: it runs the programs that `lfs.extension.<name>` names.
 */
const COMMAND_SETTINGS = String.raw`^(filter|hook|lfs)\.`;

/** The names of such settings, and whether they come from the repo itself (its own includes too). */
async function commandSettings(cwd: string, opts: GitOptions): Promise<{ key: string; isOwn: boolean }[] | GitFailure> {
  const r = await execGit(["-C", cwd, "config", "--includes", "--show-scope", "--name-only", "-z", "--get-regexp", COMMAND_SETTINGS], opts, {});
  if (!r.ok) return r.reason === "exit" && r.code === 1 ? [] : r; // 1: none has such a name
  const text = r.stdout.toString("utf8");
  // A name of other bytes cannot be told to git again, so nothing could turn off what it names.
  if (!Buffer.from(text).equals(r.stdout)) return NOT_CERTAIN;
  const parts = text.split("\0");
  const out: { key: string; isOwn: boolean }[] = [];
  for (let i = 0; i + 1 < parts.length; i += 2) out.push({ key: parts[i + 1]!, isOwn: parts[i] === "local" || parts[i] === "worktree" });
  return out;
}

/**
 * R368: the environment in which `git status` runs no hook and none of the commands that the settings of the repo itself
 * name (a repo that came as an archive or over a share brings its `.git/config` along). The filters of the user's own
 * settings stay. A failure when it is not certain that all of them are off.
 */
async function withoutRepoCommands(cwd: string, opts: GitOptions): Promise<{ ok: true; env: Record<string, string> } | GitFailure> {
  const named = await commandSettings(cwd, opts);
  if (!Array.isArray(named)) return named;
  // git-lfs takes the name in any case. Whether it would do without a program that it is told to run is its own matter.
  if (named.some((s) => s.isOwn && s.key.toLowerCase().startsWith("lfs.extension."))) return NOT_CERTAIN;
  const off: [string, string][] = [];
  // The name between the first and the last dot can hold dots itself, and any other character.
  const nameOf = (key: string): string => key.slice(0, key.lastIndexOf("."));
  for (const name of new Set(named.filter((s) => s.key.startsWith("hook.")).map((s) => nameOf(s.key)))) off.push([`${name}.enabled`, "false"]);
  for (const name of new Set(named.filter((s) => s.isOwn && s.key.startsWith("filter.")).map((s) => nameOf(s.key)))) {
    off.push([`${name}.clean`, ""], [`${name}.smudge`, ""], [`${name}.process`, ""], [`${name}.required`, "false"]);
  }
  const env: Record<string, string> = { GIT_CONFIG_COUNT: String(off.length) };
  off.forEach(([key, value], i) => Object.assign(env, { [`GIT_CONFIG_KEY_${i}`]: key, [`GIT_CONFIG_VALUE_${i}`]: value }));
  if (off.length > 0) {
    // A git before 2.31 does not know these variables.
    const [key, value] = off[0]!;
    const seen = await execGitText(["-C", cwd, "config", "--get", key], opts, env);
    if (!seen.ok) return seen;
    if (seen.stdout !== `${value}\n`) return NOT_CERTAIN;
  }
  return { ok: true, env };
}

/** R368: no program that watches files, whoever's setting names it: git would start it, or leave a socket in the repo. */
const NO_WATCHER = ["-c", "core.fsmonitor=false"];

/** The time limit of a call that reads or writes every file of a copy (R90). */
const FILES_TIMEOUT_MS = 30_000;

/** R90, R368: `git status --porcelain` that runs no command of the repo. A submodule has settings of its own, so nothing is run inside of one. */
export async function readGitStatus(cwd: string, opts: GitOptions): Promise<GitResult> {
  const off = await withoutRepoCommands(cwd, opts);
  if (!off.ok) return off;
  return execGitText(["--no-optional-locks", ...NO_WATCHER, "-C", cwd, "status", "--porcelain", "--untracked-files=normal", "--ignore-submodules=dirty"], { ...opts, timeoutMs: opts.timeoutMs ?? FILES_TIMEOUT_MS }, { ...off.env, GIT_OPTIONAL_LOCKS: "0" });
}

/** R49: read-only git call without a shell; failures are returned, never thrown. */
export function runGit(cwd: string, args: string[], opts: GitOptions): Promise<GitResult> {
  return execGitText(["--no-optional-locks", "-C", cwd, ...args], opts, { GIT_OPTIONAL_LOCKS: "0" });
}

/**
 * R411: a call in the repo of our own in `dir`, which is named instead of looked for, with no settings but the few that
 * git itself wrote there: those of the computer and of the user are left out, and so are the attributes of the computer and
 * the kind of hash that a git may have been built to prefer. HOME is for a git before 2.32, which does not
 * know GIT_CONFIG_GLOBAL; `.git` is the one place where no file of a commit can stand in for them.
 */
export function runGitInOwnRepo(dir: string, args: string[], opts: GitOptions): Promise<GitResult> {
  const gitDir = join(dir, ".git");
  return execGitText(
    [...NO_WATCHER, "-c", "core.hooksPath=/dev/null", "-C", dir, ...args],
    { ...opts, timeoutMs: opts.timeoutMs ?? FILES_TIMEOUT_MS },
    { GIT_DIR: gitDir, GIT_WORK_TREE: dir, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_ATTR_NOSYSTEM: "1", GIT_DEFAULT_HASH: "sha1", HOME: gitDir, XDG_CONFIG_HOME: gitDir },
  );
}

/**
 * R138: the bytes of the blob with this hash, or null when the repo at cwd does not give them for any reason.
 * git may answer a replaced object with other bytes, so the caller checks the hash.
 */
export async function readGitBlob(cwd: string, sha1: string, opts: { env: NodeJS.ProcessEnv; timeoutMs?: number }): Promise<Buffer | null> {
  if (!/^[0-9a-f]{40}$/i.test(sha1)) return null;
  const r = await execGit(
    ["-c", "protocol.allow=never", "--no-optional-locks", "-C", cwd, "cat-file", "blob", sha1],
    { ...opts, maxBuffer: MAX_CONTENT_BYTES },
    { GIT_OPTIONAL_LOCKS: "0" },
  );
  return r.ok ? r.stdout : null;
}
