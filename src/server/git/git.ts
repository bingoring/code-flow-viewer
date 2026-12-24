import { execFile } from "node:child_process";
import { allowlistedEnv } from "../env";
import { MAX_CONTENT_BYTES } from "../limits";

/** Default time limit of one git call. */
export const GIT_TIMEOUT_MS = 10_000;

type GitFailure = { ok: false; reason: "exit" | "timeout" | "output_limit" | "spawn" | "aborted"; code: number | null };
export type GitResult = { ok: true; stdout: string } | GitFailure;

function execGit(
  args: string[],
  opts: { env: NodeJS.ProcessEnv; timeoutMs?: number; maxBuffer?: number; signal?: AbortSignal },
  extraEnv: Record<string, string>,
): Promise<{ ok: true; stdout: Buffer } | GitFailure> {
  return new Promise((resolve) => {
    // R225: an already aborted signal starts no process.
    if (opts.signal?.aborted) return resolve({ ok: false, reason: "aborted", code: null });
    execFile(
      "git",
      args,
      {
        env: { ...allowlistedEnv(opts.env), ...extraEnv, GIT_TERMINAL_PROMPT: "0", LC_ALL: "C" },
        timeout: opts.timeoutMs ?? GIT_TIMEOUT_MS,
        maxBuffer: opts.maxBuffer ?? 1024 * 1024,
        killSignal: "SIGKILL",
        encoding: "buffer",
        ...(opts.signal ? { signal: opts.signal } : {}),
      },
      (err, stdout) => {
        if (!err) return resolve({ ok: true, stdout });
        const e = err as NodeJS.ErrnoException & { killed?: boolean; signal?: string | null };
        if (e.name === "AbortError" || e.code === "ABORT_ERR") return resolve({ ok: false, reason: "aborted", code: null });
        if (e.code === "ENOENT") return resolve({ ok: false, reason: "spawn", code: null });
        if (e.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") return resolve({ ok: false, reason: "output_limit", code: null });
        if (e.killed || e.signal) return resolve({ ok: false, reason: "timeout", code: null });
        return resolve({ ok: false, reason: "exit", code: typeof e.code === "number" ? e.code : null });
      },
    );
  });
}

async function execGitText(...args: Parameters<typeof execGit>): Promise<GitResult> {
  const r = await execGit(...args);
  return r.ok ? { ok: true, stdout: r.stdout.toString("utf8") } : r;
}

/** Settings that name a command which `git status` or `git worktree add` runs: content filters and the hooks of git 2.54. */
const COMMAND_SETTINGS = String.raw`^(filter|hook)\.`;
/** Settings of a repo that name a command, or allow one, for the time objects are fetched. */
const FETCH_COMMANDS = String.raw`^(core\.(sshcommand|gitproxy|askpass)|credential\.(.*\.)?helper|remote\..*\.(uploadpack|vcs|url|promisor)|url\..*\.insteadof|protocol\..*)$`;
/** Those of them that a clone always has; an address counts only when it names a program (`ext::sh -c …`). */
const HARMLESS = /^(?:remote\..*\.promisor\n|remote\..*\.url\n(?!\w+::))/s;

interface Setting {
  key: string;
  value: string;
}

/** The settings with such names that come from the repo itself, its includes too. */
async function ownSettings(cwd: string, pattern: string, opts: { env: NodeJS.ProcessEnv; signal?: AbortSignal }): Promise<Setting[] | GitFailure> {
  const r = await runGit(cwd, ["config", "--includes", "--show-scope", "-z", "--get-regexp", pattern], opts);
  if (!r.ok) return r.reason === "exit" && r.code === 1 ? [] : r; // 1: none has such a name
  const parts = r.stdout.split("\0");
  const out: Setting[] = [];
  for (let i = 0; i + 1 < parts.length; i += 2) {
    if (parts[i] !== "local" && parts[i] !== "worktree") continue;
    const end = parts[i + 1]!.indexOf("\n");
    out.push(end < 0 ? { key: parts[i + 1]!, value: "" } : { key: parts[i + 1]!.slice(0, end), value: parts[i + 1]!.slice(end + 1) });
  }
  return out;
}

/**
 * R368: the environment in which git runs none of the commands that the settings of the repo itself name (a repo that came
 * as an archive or over a share brings its `.git/config` along). Those of the user's own settings stay. A failure when they cannot be listed.
 */
async function withoutRepoCommands(cwd: string, opts: { env: NodeJS.ProcessEnv; signal?: AbortSignal }): Promise<{ ok: true; env: Record<string, string> } | GitFailure> {
  const named = await ownSettings(cwd, COMMAND_SETTINGS, opts);
  if ("ok" in named) return named;
  const fetching = await ownSettings(cwd, FETCH_COMMANDS, opts);
  if ("ok" in fetching) return fetching;
  const off: [string, string][] = [];
  // The name between the first and the last dot can hold dots itself, and any other character.
  for (const name of new Set(named.map((s) => s.key.slice(0, s.key.lastIndexOf("."))))) {
    if (name.startsWith("hook.")) off.push([`${name}.enabled`, "false"]);
    else off.push([`${name}.clean`, ""], [`${name}.smudge`, ""], [`${name}.process`, ""], [`${name}.required`, "false"]);
  }
  const env: Record<string, string> = { GIT_CONFIG_COUNT: String(off.length) };
  off.forEach(([key, value], i) => Object.assign(env, { [`GIT_CONFIG_KEY_${i}`]: key, [`GIT_CONFIG_VALUE_${i}`]: value }));
  // A partial clone may fetch what a checkout needs, unless its own settings say which program does that.
  if (fetching.some((s) => !HARMLESS.test(`${s.key}\n${s.value}`))) env.GIT_NO_LAZY_FETCH = "1";
  return { ok: true, env };
}

/** R368: no program that watches files, whoever's setting names it: git would start it, or leave a socket in the repo. */
const NO_WATCHER = ["-c", "core.fsmonitor=false"];

/** R90, R368: `git status --porcelain` that runs no command of the repo. A submodule has settings of its own, so nothing is run inside of one. */
export async function readGitStatus(cwd: string, opts: { env: NodeJS.ProcessEnv; signal?: AbortSignal }): Promise<GitResult> {
  const off = await withoutRepoCommands(cwd, opts);
  if (!off.ok) return off;
  return execGitText(["--no-optional-locks", ...NO_WATCHER, "-C", cwd, "status", "--porcelain", "--ignore-submodules=dirty"], opts, {
    ...off.env,
    GIT_OPTIONAL_LOCKS: "0",
    GIT_NO_LAZY_FETCH: "1",
  });
}

/** R49: read-only git call without a shell; failures are returned, never thrown. */
export function runGit(
  cwd: string,
  args: string[],
  opts: { env: NodeJS.ProcessEnv; timeoutMs?: number; signal?: AbortSignal },
): Promise<GitResult> {
  return execGitText(["--no-optional-locks", "-C", cwd, ...args], opts, { GIT_OPTIONAL_LOCKS: "0" });
}

/** R90, R368: git call that may write (worktree add/remove); no shell, no hook, no command of the repo, LFS smudge off, 30 s default timeout. */
export async function runGitWrite(
  cwd: string,
  args: string[],
  opts: { env: NodeJS.ProcessEnv; timeoutMs?: number; signal?: AbortSignal },
): Promise<GitResult> {
  const off = await withoutRepoCommands(cwd, opts);
  if (!off.ok) return off;
  return execGitText([...NO_WATCHER, "-c", "core.hooksPath=/dev/null", "-C", cwd, ...args], { ...opts, timeoutMs: opts.timeoutMs ?? 30000 }, { ...off.env, GIT_LFS_SKIP_SMUDGE: "1" });
}

/**
 * R138: the bytes of the blob with this hash, or null when the repo at cwd does not give them for any reason.
 * In a partial clone a missing blob is not fetched: GIT_NO_LAZY_FETCH stops git from trying. For a git that does not know
 * that variable, the empty GIT_ALLOW_PROTOCOL stops every transport; protocol.allow=never alone gives way to a
 * protocol.<name>.allow in the settings of the repo or the user.
 * git may answer a replaced object with other bytes, so the caller checks the hash.
 */
export async function readGitBlob(cwd: string, sha1: string, opts: { env: NodeJS.ProcessEnv; timeoutMs?: number }): Promise<Buffer | null> {
  if (!/^[0-9a-f]{40}$/i.test(sha1)) return null;
  const r = await execGit(
    ["-c", "protocol.allow=never", "--no-optional-locks", "-C", cwd, "cat-file", "blob", sha1],
    { ...opts, maxBuffer: MAX_CONTENT_BYTES },
    { GIT_OPTIONAL_LOCKS: "0", GIT_NO_LAZY_FETCH: "1", GIT_ALLOW_PROTOCOL: "" },
  );
  return r.ok ? r.stdout : null;
}
