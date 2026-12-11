import type { DataDir } from "../dataDir";
import { readServerInfo, type ServerInfo } from "../lifecycle/serverInfo";
import { withStartLock } from "../lifecycle/startLock";
import { health, requestOpenToken, requestStop, waitUntilDown } from "./client";
import { CliError, describeError } from "./errors";
import { spawnDetachedServer, waitForReady } from "./spawnServer";

/** W1 and "open decision" (R5-R7, R10, R38). Returns the exit code. */
export async function openCommand(opts: {
  d: DataDir;
  version: string;
  serverScript: string;
  env: NodeJS.ProcessEnv;
  out: (line: string) => void;
  timeouts?: { stopMs?: number; readyMs?: number };
}): Promise<number> {
  const { d, version, out } = opts;
  const { stopMs = 10000, readyMs = 10000 } = opts.timeouts ?? {};
  let notice: string | null = null;
  try {
    const target = await withStartLock(d.startLock, async (): Promise<ServerInfo> => {
      const info = readServerInfo(d.serverJson);
      const h = info ? await health(info) : null;
      if (info && h && h.version === version) return info;
      if (info && h && h.busy) {
        notice = `옛 버전 서버(${h.version})가 분석 중이라 그대로 씁니다.`;
        return info;
      }
      if (info && h) {
        // R7: a failed stop request means the old server may have ended in between; the wait decides.
        await requestStop(info).catch(() => {});
        if (!(await waitUntilDown(info, stopMs))) throw new CliError("옛 서버가 멈추지 않습니다.");
      }
      const pid = await spawnDetachedServer({ serverScript: opts.serverScript, d, env: opts.env });
      const ready = await waitForReady(d, pid, readyMs);
      if (!ready) {
        try {
          process.kill(pid, "SIGTERM");
        } catch {
          // already gone
        }
        throw new CliError(`서버가 시작하지 않았습니다. 로그: ${d.serverLog}`);
      }
      return ready;
    });
    const url = await requestOpenToken(target);
    out(`code-flow-viewer 화면: ${url}`);
    if (notice) out(notice);
    return 0;
  } catch (err) {
    out(`code-flow-viewer 오류: ${describeError(err)}`);
    return 1;
  }
}
