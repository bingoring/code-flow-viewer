import { spawn } from "node:child_process";
import { closeSync, openSync } from "node:fs";
import type { DataDir } from "../dataDir";
import { allowlistedEnv } from "../env";
import { isAlive } from "../lifecycle/processAlive";
import { readServerInfo, type ServerInfo } from "../lifecycle/serverInfo";
import { health } from "./client";

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** R4: detached server with only allowlisted env; stdout and stderr go to the server log. */
export function spawnDetachedServer(opts: { serverScript: string; d: DataDir; env: NodeJS.ProcessEnv }): number {
  const fd = openSync(opts.d.serverLog, "a", 0o600);
  try {
    const child = spawn(process.execPath, [opts.serverScript, "serve"], {
      detached: true,
      stdio: ["ignore", fd, fd],
      env: allowlistedEnv(opts.env),
      cwd: opts.d.root,
    });
    child.unref();
    if (child.pid === undefined) throw new Error("could not spawn the server process");
    return child.pid;
  } finally {
    closeSync(fd);
  }
}

/** R10: ready when server.json names the child and health passes; null on timeout or when the child exits first. */
export async function waitForReady(d: DataDir, pid: number, timeoutMs = 10000): Promise<ServerInfo | null> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const info = readServerInfo(d.serverJson);
    if (info && info.pid === pid && (await health(info)) !== null) return info;
    if (!isAlive(pid)) return null;
    if (Date.now() >= deadline) return null;
    await sleep(100);
  }
}
