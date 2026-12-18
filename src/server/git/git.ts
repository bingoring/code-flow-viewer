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

/** R49: read-only git call without a shell; failures are returned, never thrown. */
export function runGit(
  cwd: string,
  args: string[],
  opts: { env: NodeJS.ProcessEnv; timeoutMs?: number; signal?: AbortSignal },
): Promise<GitResult> {
  return execGitText(["--no-optional-locks", "-C", cwd, ...args], opts, { GIT_OPTIONAL_LOCKS: "0" });
}

/** R90: git call that may write (worktree add/remove/prune); no shell, LFS smudge off, 30 s default timeout. Callers put any `-c` options first in args. */
export function runGitWrite(
  cwd: string,
  args: string[],
  opts: { env: NodeJS.ProcessEnv; timeoutMs?: number; signal?: AbortSignal },
): Promise<GitResult> {
  return execGitText(["-C", cwd, ...args], { ...opts, timeoutMs: opts.timeoutMs ?? 30000 }, { GIT_LFS_SKIP_SMUDGE: "1" });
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
