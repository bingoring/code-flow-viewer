import type { DataDir } from "../dataDir";
import { findServer, requestStop, silentError, waitUntilDown } from "./client";
import type { ServerInfo } from "../lifecycle/serverInfo";
import { describeError, NoAnswerError } from "./errors";

/** W3 and R38. Returns the exit code. */
export async function stopCommand(opts: {
  d: DataDir;
  force: boolean;
  launcherPath: string;
  out: (line: string) => void;
  timeoutMs?: number;
  /** R382: how long a server that holds the data folder is asked again. */
  slowMs?: number;
}): Promise<number> {
  const { d, out } = opts;
  let info: ServerInfo;
  /** R397: a request without an answer says nothing about the server, which may stop already: its end decides. */
  let unanswered: NoAnswerError | null = null;
  try {
    const found = await findServer(d, opts.slowMs ?? 5000);
    if (found.kind === "none") {
      out("서버가 꺼져 있습니다.");
      return 0;
    }
    if (found.kind === "silent") throw await silentError(d);
    info = found.info;
    const asked = found.health.busy && !opts.force ? "busy" : await requestStop(info, { force: opts.force }).catch((err: unknown) => {
      if (!(err instanceof NoAnswerError)) throw err;
      unanswered = err;
    });
    if (asked === "busy") {
      out(`분석이 진행 중입니다. 그래도 멈추려면 다음 명령을 실행하세요: "${opts.launcherPath}" stop --force`);
      return 3;
    }
  } catch (err) {
    out(`code-flow-viewer 오류: ${describeError(err)}`);
    return 1;
  }
  if (!(await waitUntilDown(info, opts.timeoutMs ?? 10000))) {
    out(`code-flow-viewer 오류: ${unanswered ? describeError(unanswered) : "서버가 10초 안에 멈추지 않았습니다."}`);
    return 1;
  }
  out("서버를 멈췄습니다.");
  return 0;
}
