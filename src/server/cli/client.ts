import { execFile } from "node:child_process";
import { isAlive } from "../lifecycle/processAlive";
import type { DataDir } from "../dataDir";
import { instanceHeld } from "../lifecycle/instanceLock";
import { ask, health, type Answer } from "../lifecycle/serverHealth";
import { readServerInfo, type ServerInfo } from "../lifecycle/serverInfo";
import type { HealthResponse, OpenTokenResponse } from "../../shared/api";
import { CliError, errorCode, NoAnswerError } from "./errors";

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

function held(d: DataDir): boolean {
  try {
    return instanceHeld(d.instanceLock);
  } catch (err) {
    throw new CliError(`서버의 잠금 파일을 열지 못했습니다(${errorCode(err)}). 이 파일을 확인하세요: ${d.instanceLock}`);
  }
}

export type FoundServer = { kind: "answers"; info: ServerInfo; health: HealthResponse } | { kind: "none" } | { kind: "silent" };

/**
 * R6, R382: the server of this data folder. One that holds the folder and does not answer (it is starting, or busy for
 * more than a second) is asked again for `waitMs`, and is then "silent", not "none": a second one cannot run beside it.
 */
export async function findServer(d: DataDir, waitMs: number): Promise<FoundServer> {
  const deadline = Date.now() + waitMs;
  for (;;) {
    const info = readServerInfo(d.serverJson);
    const h = info ? await health(info) : null;
    if (info && h) return { kind: "answers", info, health: h };
    if (!held(d)) return { kind: "none" };
    if (Date.now() >= deadline) return { kind: "silent" };
    await sleep(100);
  }
}

export const SILENT = "서버가 켜져 있지만 응답하지 않습니다.";
/** Whether the process is a server: server.json can be that of one that ended, whose number another program has by now. */
const isServer = (pid: number): Promise<boolean> =>
  new Promise((resolve) => {
    execFile("ps", ["-ww", "-o", "command=", "-p", String(pid)], { timeout: 5000 }, (err, stdout) => resolve(err === null && /server\.mjs serve$/.test(stdout.trim())));
  });

export async function silentError(d: DataDir): Promise<NoAnswerError> {
  const info = readServerInfo(d.serverJson);
  const how = info && (await isServer(info.pid)) ? ` 계속 응답하지 않으면 프로세스 ${info.pid}번을 끝내세요.` : "";
  return new NoAnswerError(`${SILENT} 잠시 뒤 다시 실행하세요.${how} 로그: ${d.serverLog}`);
}

// R38: a request that never got an answer (refused, dropped, timed out).
async function post(info: ServerInfo, path: string): Promise<Answer> {
  try {
    return await ask(info, path, { method: "POST", timeoutMs: 5000 });
  } catch {
    throw new NoAnswerError("서버에 연결하지 못했습니다.");
  }
}

export async function requestOpenToken(info: ServerInfo): Promise<string> {
  const res = await post(info, "/cli/open-token");
  const failed = new (res.status === 503 ? NoAnswerError : CliError)(`서버에 열기 링크를 요청하지 못했습니다(상태 ${res.status}).`);
  if (res.status !== 200) throw failed;
  let url: unknown;
  try {
    url = (JSON.parse(res.body) as Partial<OpenTokenResponse> | null)?.url;
  } catch {
    throw failed;
  }
  if (typeof url !== "string") throw failed;
  return url;
}

/** R384: without `force` the server refuses with "busy" when it is analyzing by the time the request comes. */
export async function requestStop(info: ServerInfo, opts: { force: boolean }): Promise<"stopping" | "busy"> {
  const res = await post(info, opts.force ? "/cli/stop" : "/cli/stop?unless=busy");
  if (res.status === 409) return "busy";
  if (res.status !== 200) throw new (res.status === 503 ? NoAnswerError : CliError)(`서버에 멈춤을 요청하지 못했습니다(상태 ${res.status}).`);
  return "stopping";
}

/** R7: true once health fails and the server process has ended. */
export async function waitUntilDown(info: ServerInfo, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if ((await health(info, 500)) === null && !isAlive(info.pid)) return true;
    if (Date.now() >= deadline) return false;
    await sleep(100);
  }
}
