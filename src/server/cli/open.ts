import type { DataDir } from "../dataDir";
import { isLaterVersion } from "../../shared/version";
import type { ServerInfo } from "../lifecycle/serverInfo";
import { withStartLock } from "../lifecycle/startLock";
import { findServer, requestOpenToken, requestStop, silentError, waitUntilDown } from "./client";
import { CliError, describeError, NoAnswerError } from "./errors";
import { spawnDetachedServer, waitForReady } from "./spawnServer";

/** How often an open looks for a server when the one it found gives no answer any more. */
const TRIES = 3;

/** W1 and "open decision" (R5-R7, R10, R38). Returns the exit code. */
export async function openCommand(opts: {
  d: DataDir;
  version: string;
  serverScript: string;
  env: NodeJS.ProcessEnv;
  out: (line: string) => void;
  timeouts?: { slowMs?: number; stopMs?: number; readyMs?: number };
}): Promise<number> {
  const { d, version, out } = opts;
  const { slowMs = 10000, stopMs = 10000, readyMs = 10000 } = opts.timeouts ?? {};
  let notice: string | null = null;
  /** The server that gives the link: the one that runs, or a new one. Called under the start lock. */
  const serverToUse = async (): Promise<ServerInfo> => {
    const found = await findServer(d, 0);
    if (found.kind === "silent") throw await silentError(d);
    if (found.kind === "answers") {
      const { info, health: h } = found;
      if (h.version === version) return info;
      // R383: what a later server stored would be lost to this one, or not readable for it.
      if (isLaterVersion(h.version, version)) {
        notice = `더 새 버전의 서버(${h.version})가 켜져 있어 그대로 씁니다.`;
        return info;
      }
      const keep = (): ServerInfo => {
        notice = `옛 버전 서버(${h.version})가 분석 중이라 그대로 씁니다.`;
        return info;
      };
      if (h.busy) return keep();
      // R7: a failed stop request means the old server may have ended in between; the wait decides.
      if ((await requestStop(info, { force: false }).catch(() => null)) === "busy") return keep();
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
  };
  try {
    let url: string | null = null;
    for (let tries = 1; url === null; tries++) {
      notice = null;
      // R382: a slow server is waited for before the start lock is taken, which may be held for 30 s only.
      if ((await findServer(d, slowMs)).kind === "silent") throw await silentError(d);
      try {
        url = await requestOpenToken(await withStartLock(d.startLock, () => serverToUse()));
      } catch (err) {
        // R397: the server that answered a moment ago began to stop. Its end is waited for like that of any other.
        if (!(err instanceof NoAnswerError) || tries === TRIES) throw err;
      }
    }
    out(`code-flow-viewer 화면: ${url}`);
    if (notice) out(notice);
    return 0;
  } catch (err) {
    out(`code-flow-viewer 오류: ${describeError(err)}`);
    return 1;
  }
}
