import { execFile } from "node:child_process";
import { allowlistedEnv } from "../env";

export type GitResult =
  | { ok: true; stdout: string }
  | { ok: false; reason: "exit" | "timeout" | "output_limit" | "spawn"; code: number | null };

function execGit(
  args: string[],
  opts: { env: NodeJS.ProcessEnv; timeoutMs?: number },
  extraEnv: Record<string, string>,
): Promise<GitResult> {
  return new Promise((resolve) => {
    execFile(
      "git",
      args,
      {
        env: { ...allowlistedEnv(opts.env), ...extraEnv, GIT_TERMINAL_PROMPT: "0", LC_ALL: "C" },
        timeout: opts.timeoutMs ?? 10000,
        maxBuffer: 1024 * 1024,
        killSignal: "SIGKILL",
      },
      (err, stdout) => {
        if (!err) return resolve({ ok: true, stdout: String(stdout) });
        const e = err as NodeJS.ErrnoException & { killed?: boolean; signal?: string | null };
        if (e.code === "ENOENT") return resolve({ ok: false, reason: "spawn", code: null });
        if (e.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") return resolve({ ok: false, reason: "output_limit", code: null });
        if (e.killed || e.signal) return resolve({ ok: false, reason: "timeout", code: null });
        return resolve({ ok: false, reason: "exit", code: typeof e.code === "number" ? e.code : null });
      },
    );
  });
}

/** R49: read-only git call without a shell; failures are returned, never thrown. */
export function runGit(
  cwd: string,
  args: string[],
  opts: { env: NodeJS.ProcessEnv; timeoutMs?: number },
): Promise<GitResult> {
  return execGit(["--no-optional-locks", "-C", cwd, ...args], opts, { GIT_OPTIONAL_LOCKS: "0" });
}

/** R90: git call that may write (worktree add/remove/prune); no shell, LFS smudge off, 30 s default timeout. Callers put any `-c` options first in args. */
export function runGitWrite(
  cwd: string,
  args: string[],
  opts: { env: NodeJS.ProcessEnv; timeoutMs?: number },
): Promise<GitResult> {
  return execGit(["-C", cwd, ...args], { ...opts, timeoutMs: opts.timeoutMs ?? 30000 }, { GIT_LFS_SKIP_SMUDGE: "1" });
}
