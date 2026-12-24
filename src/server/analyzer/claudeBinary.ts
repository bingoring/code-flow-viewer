import { spawn } from "node:child_process";
import { accessSync, constants, statSync } from "node:fs";
import { join } from "node:path";
import { killProcessGroup } from "../processGroup";

export const MIN_CLAUDE_VERSION = "2.1.248";
export const DEFAULT_CLAUDE_FALLBACKS = ["/opt/homebrew/bin/claude", "/usr/local/bin/claude"];

function isExecutableFile(p: string): boolean {
  try {
    if (!statSync(p).isFile()) return false;
    accessSync(p, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** Looks up claude: PATH folders, <HOME>/.local/bin/claude, then the fallbacks (R24). */
export function findClaude(
  env: { PATH?: string; HOME?: string },
  fallbacks: string[] = DEFAULT_CLAUDE_FALLBACKS,
): string | null {
  const candidates: string[] = [];
  for (const dir of (env.PATH ?? "").split(":")) {
    if (dir !== "") candidates.push(join(dir, "claude"));
  }
  if (env.HOME) candidates.push(join(env.HOME, ".local/bin/claude"));
  candidates.push(...fallbacks);
  return candidates.find(isExecutableFile) ?? null;
}

/** How long the rest of the output is waited for once the command has ended. */
const EXIT_GRACE_MS = 500;

/**
 * A short claude command that calls no model: its stdout up to a limit, and its exit code. An aborted signal or the time
 * limit ends the process group (SIGTERM, then SIGKILL after 3 seconds) and resolves null at once (R11, R82). What the
 * command leaves behind can hold its stdout open (R350), so the end of the command counts, not that of the output.
 */
export function captureClaude(
  path: string,
  args: string[],
  env: Record<string, string>,
  opts: { timeoutMs: number; maxChars: number; signal?: AbortSignal },
): Promise<{ stdout: string; code: number | null } | null> {
  const { signal } = opts;
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve(null);
    let done = false;
    let out = "";
    let timer: NodeJS.Timeout | undefined;
    let grace: NodeJS.Timeout | undefined;
    const child = spawn(path, args, { env, detached: true, stdio: ["ignore", "pipe", "ignore"] });
    const finish = (v: { stdout: string; code: number | null } | null, kill: boolean): void => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      clearTimeout(grace);
      child.stdout.destroy();
      signal?.removeEventListener("abort", onAbort);
      if (kill && child.pid !== undefined) killProcessGroup(child.pid);
      resolve(v);
    };
    const onAbort = (): void => finish(null, true);
    timer = setTimeout(() => finish(null, true), opts.timeoutMs);
    signal?.addEventListener("abort", onAbort, { once: true });
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (d: string) => {
      out += d.slice(0, opts.maxChars - out.length);
    });
    child.on("error", () => finish(null, false));
    child.on("close", (code) => finish({ stdout: out, code }, false));
    child.on("exit", (code) => {
      if (!done) grace = setTimeout(() => finish({ stdout: out, code }, false), EXIT_GRACE_MS);
    });
  });
}

/** `claude --version`; null when it fails or does not answer within 10 seconds. */
export async function claudeVersion(path: string, env: Record<string, string>, signal?: AbortSignal): Promise<string | null> {
  const r = await captureClaude(path, ["--version"], env, { timeoutMs: 10_000, maxChars: 4096, signal });
  return r?.code === 0 ? (/^(\d+\.\d+\.\d+)/.exec(r.stdout.trim())?.[1] ?? null) : null;
}

export function isVersionAtLeast(v: string, min: string): boolean {
  const a = v.split(".").map(Number);
  const b = min.split(".").map(Number);
  for (let i = 0; i < 3; i++) {
    const x = a[i] ?? 0;
    const y = b[i] ?? 0;
    if (x !== y) return x > y;
  }
  return true;
}
