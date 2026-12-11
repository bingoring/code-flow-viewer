import type { DataDir } from "../dataDir";
import { readServerInfo } from "../lifecycle/serverInfo";
import { health, requestStop, waitUntilDown } from "./client";
import { describeError } from "./errors";

/** W3 and R38. Returns the exit code. */
export async function stopCommand(opts: {
  d: DataDir;
  force: boolean;
  launcherPath: string;
  out: (line: string) => void;
  timeoutMs?: number;
}): Promise<number> {
  const { d, out } = opts;
  const info = readServerInfo(d.serverJson);
  const h = info ? await health(info) : null;
  if (!info || !h) {
    out("서버가 꺼져 있습니다.");
    return 0;
  }
  if (h.busy && !opts.force) {
    out(`분석이 진행 중입니다. 그래도 멈추려면 다음 명령을 실행하세요: "${opts.launcherPath}" stop --force`);
    return 3;
  }
  try {
    await requestStop(info);
  } catch (err) {
    out(`code-flow-viewer 오류: ${describeError(err)}`);
    return 1;
  }
  if (!(await waitUntilDown(info, opts.timeoutMs ?? 10000))) {
    out("code-flow-viewer 오류: 서버가 10초 안에 멈추지 않았습니다.");
    return 1;
  }
  out("서버를 멈췄습니다.");
  return 0;
}
