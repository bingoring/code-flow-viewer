import { request, type IncomingHttpHeaders } from "node:http";

export interface EventStreamClient {
  status: number;
  headers: IncomingHttpHeaders;
  /** Everything the body has brought so far. */
  text(): string;
  /** Settles when the response is over: true only for a clean end (res.complete), false for a reset or an error. */
  ended: Promise<boolean>;
  destroy(): void;
}

/** A raw GET /api/events on its own connection that keeps the response open and collects what arrives (R178). */
export function openEventStream(port: number, screen?: { cookie: string; "x-cfv-page": string }): Promise<EventStreamClient> {
  return new Promise((resolve, reject) => {
    const req = request(
      { host: "127.0.0.1", port, path: `/api/events${screen ? `?page=${screen["x-cfv-page"]}` : ""}`, agent: false, headers: { host: `127.0.0.1:${port}`, ...(screen ? { cookie: screen.cookie } : {}) } },
      (res) => {
        let text = "";
        res.setEncoding("utf8");
        res.on("data", (c: string) => (text += c));
        const ended = new Promise<boolean>((r) => {
          res.on("end", () => r(res.complete));
          res.on("close", () => r(res.complete));
          res.on("error", () => r(false));
        });
        resolve({ status: res.statusCode ?? 0, headers: res.headers, text: () => text, ended, destroy: () => req.destroy() });
      },
    );
    req.on("error", reject);
    req.end();
  });
}
