import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { closeSync, openSync } from "node:fs";
import type { DataDir } from "../dataDir";
import { allowlistedEnv } from "../env";
import { isAlive } from "../lifecycle/processAlive";
import { health } from "../lifecycle/serverHealth";
import { readServerInfo, type ServerInfo } from "../lifecycle/serverInfo";
import { CliError, errorCode } from "./errors";

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

const spawnFailure = (err: unknown): CliError => new CliError(`서버를 띄우지 못했습니다(${errorCode(err)}).`);

/** R4: detached server with only allowlisted env; stdout and stderr go to the server log. */
export async function spawnDetachedServer(opts: { serverScript: string; d: DataDir; env: NodeJS.ProcessEnv }): Promise<number> {
  let fd: number;
  try {
    fd = openSync(opts.d.serverLog, "a", 0o600);
  } catch (err) {
    throw spawnFailure(err);
  }
  let child: ChildProcess;
  try {
    child = spawn(process.execPath, [opts.serverScript, "serve"], {
      detached: true,
      stdio: ["ignore", fd, fd],
      env: allowlistedEnv(opts.env),
      cwd: opts.d.root,
    });
  } catch (err) {
    throw spawnFailure(err);
  } finally {
    closeSync(fd);
  }
  if (child.pid === undefined) {
    // R38: spawn reports ENOENT, EACCES and the like only through the async 'error' event.
    const [err] = (await once(child, "error")) as [unknown];
    throw spawnFailure(err);
  }
  child.on("error", () => {}); // a later 'error' (none expected) must not crash the command
  child.unref();
  return child.pid;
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
