import type { DataDir } from "../dataDir";
import { readServerInfo, type ServerInfo } from "../lifecycle/serverInfo";
import { StartLockTimeoutError, withStartLock } from "../lifecycle/startLock";
import { health, requestOpenToken, requestStop, waitUntilDown } from "./client";
import { spawnDetachedServer, waitForReady } from "./spawnServer";

class OpenFailure extends Error {}

/** W1 and "open decision" (R5-R7, R10, R38). Returns the exit code. */
export async function openCommand(opts: {
  d: DataDir;
  version: string;
  serverScript: string;
  env: NodeJS.ProcessEnv;
  out: (line: string) => void;
}): Promise<number> {
  const { d, version, out } = opts;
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
        await requestStop(info);
        if (!(await waitUntilDown(info, 10000))) throw new OpenFailure("옛 서버가 멈추지 않습니다.");
      }
      const pid = spawnDetachedServer({ serverScript: opts.serverScript, d, env: opts.env });
      const ready = await waitForReady(d, pid, 10000);
      if (!ready) {
        try {
          process.kill(pid, "SIGTERM");
        } catch {
          // already gone
        }
        throw new OpenFailure(`서버가 시작하지 않았습니다. 로그: ${d.serverLog}`);
      }
      return ready;
    });
    const url = await requestOpenToken(target);
    out(`code-flow-viewer 화면: ${url}`);
    if (notice) out(notice);
    return 0;
  } catch (err) {
    if (err instanceof StartLockTimeoutError) {
      out("code-flow-viewer 오류: 다른 열기 명령이 서버를 띄우는 중입니다. 잠시 뒤 다시 실행하세요.");
    } else if (err instanceof OpenFailure) {
      out(`code-flow-viewer 오류: ${err.message}`);
    } else {
      out(`code-flow-viewer 오류: ${(err as Error).message}`);
    }
    return 1;
  }
}
