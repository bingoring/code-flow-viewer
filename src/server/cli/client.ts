import { isAlive } from "../lifecycle/processAlive";
import type { DataDir } from "../dataDir";
import { instanceHeld } from "../lifecycle/instanceLock";
import { readServerInfo, type ServerInfo } from "../lifecycle/serverInfo";
import type { HealthResponse, OpenTokenResponse } from "../../shared/api";
import { CliError, errorCode } from "./errors";

const base = (info: ServerInfo): string => `http://127.0.0.1:${info.port}`;
// Never send an Origin header: the server rejects /cli/* requests that carry one (R20).
const headers = (info: ServerInfo): Record<string, string> => ({ "x-cfv-key": info.key });
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** R6: a server answers only with 200, the app name and the instanceId from server.json. Anything else is null. */
export async function health(info: ServerInfo, timeoutMs = 1000): Promise<HealthResponse | null> {
  try {
    const res = await fetch(`${base(info)}/cli/health`, { headers: headers(info), signal: AbortSignal.timeout(timeoutMs) });
    if (res.status !== 200) return null;
    const body = (await res.json()) as Partial<HealthResponse>;
    if (body.app !== "code-flow-viewer" || body.instanceId !== info.instanceId) return null;
    return body as HealthResponse;
  } catch {
    return null;
  }
}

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
export function silentError(d: DataDir): CliError {
  const info = readServerInfo(d.serverJson);
  const how = info && isAlive(info.pid) ? ` 계속 응답하지 않으면 프로세스 ${info.pid}번을 끝내세요.` : "";
  return new CliError(`${SILENT} 잠시 뒤 다시 실행하세요.${how} 로그: ${d.serverLog}`);
}

// R38: a request that never got an answer (refused, dropped, timed out).
async function post(info: ServerInfo, path: string): Promise<Response> {
  try {
    return await fetch(`${base(info)}${path}`, { method: "POST", headers: headers(info), signal: AbortSignal.timeout(5000) });
  } catch {
    throw new CliError("서버에 연결하지 못했습니다.");
  }
}

export async function requestOpenToken(info: ServerInfo): Promise<string> {
  const res = await post(info, "/cli/open-token");
  const failed = new CliError(`서버에 열기 링크를 요청하지 못했습니다(상태 ${res.status}).`);
  if (res.status !== 200) throw failed;
  let url: unknown;
  try {
    url = ((await res.json()) as Partial<OpenTokenResponse> | null)?.url;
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
  if (res.status !== 200) throw new CliError(`서버에 멈춤을 요청하지 못했습니다(상태 ${res.status}).`);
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
