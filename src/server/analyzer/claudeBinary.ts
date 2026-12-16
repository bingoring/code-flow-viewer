import { spawn } from "node:child_process";
import { accessSync, constants, statSync } from "node:fs";
import { join } from "node:path";
import { killProcessGroup } from "./runClaude";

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

/**
 * `claude --version`; an aborted signal or the 10 second timeout ends the process group (SIGTERM, then SIGKILL after
 * 3 seconds) and resolves null at once (R11, R82).
 */
export function claudeVersion(path: string, env: Record<string, string>, signal?: AbortSignal): Promise<string | null> {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve(null);
    let done = false;
    let out = "";
    let timer: NodeJS.Timeout | undefined;
    const child = spawn(path, ["--version"], { env, detached: true, stdio: ["ignore", "pipe", "ignore"] });
    const finish = (v: string | null, kill: boolean): void => {
      if (done) return;
      done = true;
      if (timer) clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      if (kill && child.pid !== undefined) killProcessGroup(child.pid);
      resolve(v);
    };
    const onAbort = (): void => finish(null, true);
    timer = setTimeout(() => finish(null, true), 10_000);
    signal?.addEventListener("abort", onAbort, { once: true });
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (d: string) => {
      if (out.length < 4096) out += d;
    });
    child.on("error", () => finish(null, false));
    child.on("close", (code) => finish(code === 0 ? (/^(\d+\.\d+\.\d+)/.exec(out.trim())?.[1] ?? null) : null, false));
  });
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
