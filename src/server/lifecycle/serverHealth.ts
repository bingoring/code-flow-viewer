import { request } from "node:http";
import type { HealthResponse } from "../../shared/api";
import type { ServerInfo } from "./serverInfo";

/** The most bytes of an answer: what listens under the port of a server that ended may send anything. */
const MAX_ANSWER_BYTES = 1024 * 1024;

export interface Answer {
  status: number;
  body: string;
}

/**
 * A request to the server that `info` names; rejects when no whole answer comes in time. Not with `fetch`: in Node 24 on
 * macOS, a connection that is reset right away then ends the process with an error (`setTypeOfService EINVAL`) that no
 * caller gets.
 */
export function ask(info: ServerInfo, path: string, opts: { method?: "GET" | "POST"; timeoutMs: number }): Promise<Answer> {
  return new Promise((resolve, reject) => {
    // Never send an Origin header: the server rejects /cli/* requests that carry one (R20).
    const req = request(
      { host: "127.0.0.1", port: info.port, path, method: opts.method ?? "GET", headers: { "x-cfv-key": info.key }, agent: false, signal: AbortSignal.timeout(opts.timeoutMs) },
      (res) => {
        const chunks: Buffer[] = [];
        let size = 0;
        res.on("data", (d: Buffer) => {
          size += d.length;
          if (size > MAX_ANSWER_BYTES) req.destroy(new Error("answer too large"));
          else chunks.push(d);
        });
        res.on("error", reject);
        res.on("end", () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8") }));
      },
    );
    req.on("error", reject);
    // Comes after the end of a whole answer. One that switches to another protocol (101) has nothing but this.
    req.on("close", () => reject(new Error("closed without a whole answer")));
    req.end();
  });
}

/** R6: a server answers only with 200, the app name and the instanceId from server.json. Anything else is null. */
export async function health(info: ServerInfo, timeoutMs = 1000): Promise<HealthResponse | null> {
  try {
    const res = await ask(info, "/cli/health", { timeoutMs });
    if (res.status !== 200) return null;
    const body = JSON.parse(res.body) as Partial<HealthResponse> | null;
    if (body?.app !== "code-flow-viewer" || body.instanceId !== info.instanceId) return null;
    return body as HealthResponse;
  } catch {
    return null;
  }
}
