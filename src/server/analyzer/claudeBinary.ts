import { execFile } from "node:child_process";
import { accessSync, constants, statSync } from "node:fs";
import { join } from "node:path";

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

/** `claude --version`; an aborted signal ends the process at once and resolves null (R11). */
export function claudeVersion(path: string, env: Record<string, string>, signal?: AbortSignal): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(path, ["--version"], { env, timeout: 10_000, signal }, (err, stdout) => {
      if (err) return resolve(null);
      resolve(/^(\d+\.\d+\.\d+)/.exec(String(stdout).trim())?.[1] ?? null);
    });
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
