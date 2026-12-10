import { spawn, spawnSync } from "node:child_process";
import { waitFor } from "./wait";

export interface RunOptions {
  env: NodeJS.ProcessEnv;
  cwd?: string;
  input?: string;
  timeoutMs?: number;
}

export function runProcess(
  cmd: string,
  args: string[],
  opts: RunOptions,
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { env: opts.env, cwd: opts.cwd, stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (d: string) => (stdout += d));
    child.stderr.setEncoding("utf8").on("data", (d: string) => (stderr += d));
    const timer = setTimeout(() => child.kill("SIGKILL"), opts.timeoutMs ?? 30000);
    child.on("error", (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
    child.stdin.on("error", () => {});
    child.stdin.end(opts.input ?? "");
  });
}

export function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

// SIGKILLs the given pids plus every process whose command line matches pattern,
// then waits up to 5s for them to exit.
export async function killAll(opts: { pattern?: string; pids?: number[] }): Promise<void> {
  const pids = new Set<number>(opts.pids ?? []);
  if (opts.pattern) {
    const r = spawnSync("pgrep", ["-f", opts.pattern], { encoding: "utf8" });
    for (const line of (r.stdout ?? "").split("\n")) {
      const n = Number(line.trim());
      if (Number.isInteger(n) && n > 0) pids.add(n);
    }
  }
  pids.delete(process.pid);
  for (const pid of pids) {
    if (!isAlive(pid)) continue;
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // already gone
    }
  }
  await waitFor(() => [...pids].every((pid) => !isAlive(pid)), 5000, 50);
}
