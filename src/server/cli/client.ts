import { isAlive } from "../lifecycle/processAlive";
import type { ServerInfo } from "../lifecycle/serverInfo";
import type { HealthResponse, OpenTokenResponse } from "../../shared/api";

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

export async function requestOpenToken(info: ServerInfo): Promise<string> {
  const res = await fetch(`${base(info)}/cli/open-token`, { method: "POST", headers: headers(info), signal: AbortSignal.timeout(5000) });
  if (res.status !== 200) throw new Error(`open-token request failed with status ${res.status}`);
  return ((await res.json()) as OpenTokenResponse).url;
}

export async function requestStop(info: ServerInfo): Promise<void> {
  const res = await fetch(`${base(info)}/cli/stop`, { method: "POST", headers: headers(info), signal: AbortSignal.timeout(5000) });
  if (res.status !== 200) throw new Error(`stop request failed with status ${res.status}`);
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
