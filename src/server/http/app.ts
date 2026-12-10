import Fastify, { type FastifyInstance, type FastifyReply } from "fastify";
import type { HealthResponse, OpenTokenResponse, ProbeResult, StatusResponse, StopResponse } from "../../shared/api";
import { ProbeBusyError } from "../analyzer/probe";
import type { OpenTokens, WebSessions } from "./openTokens";
import { isAllowedHost, isAllowedOrigin, keysEqual, readCookie, SECURITY_HEADERS } from "./security";
import type { WebAsset } from "./webAssets";

export interface AppDeps {
  key: string;
  port: () => number;
  health: () => HealthResponse;
  status: () => StatusResponse;
  tokens: OpenTokens;
  sessions: WebSessions;
  assets: Map<string, WebAsset>;
  probe: { run(): Promise<ProbeResult> };
  onStopRequested: () => void;
  log: (line: string) => void;
}

const COOKIE_NAME = "cfv_session";
const HTML = "text/html; charset=utf-8";

const page = (message: string): string =>
  `<!doctype html><html lang="ko"><head><meta charset="utf-8"><title>code-flow-viewer</title></head><body><p>${message}</p></body></html>`;

const OPEN_EXPIRED = page("열기 링크가 만료되었거나 이미 쓰였습니다. 열기 명령(/code-flow-viewer:open)을 다시 실행하세요.");
const NO_SESSION = page("화면을 열려면 열기 명령(/code-flow-viewer:open)을 실행하세요.");
const NO_ASSETS = page("화면 파일이 없습니다. 레포에서 pnpm build를 실행하세요.");

function pathOf(url: string): string {
  const q = url.indexOf("?");
  return q < 0 ? url : url.slice(0, q);
}

function reject(reply: FastifyReply, status: number, error: string): FastifyReply {
  return reply.code(status).send({ error });
}

export function buildApp(deps: AppDeps): FastifyInstance {
  const app = Fastify({ logger: false });

  app.addHook("onRequest", async (request, reply) => {
    const port = deps.port();
    // R14: every route, before anything else.
    if (!isAllowedHost(request.headers.host, port)) return reject(reply, 403, "host_not_allowed");

    const path = pathOf(request.url);
    const origin = request.headers.origin;
    if (path.startsWith("/cli/")) {
      // R15: CLI routes never see browsers and use the access key, not the cookie.
      if (origin !== undefined) return reject(reply, 403, "origin_not_allowed");
      const given = request.headers["x-cfv-key"];
      if (typeof given !== "string" || !keysEqual(given, deps.key)) return reject(reply, 401, "bad_key");
      return;
    }

    // R19: everything except /open needs a valid session cookie.
    if (path !== "/open") {
      if (!deps.sessions.has(readCookie(request.headers.cookie, COOKIE_NAME))) {
        if (path.startsWith("/api/")) return reject(reply, 401, "no_session");
        return reply.code(401).header("content-type", HTML).send(NO_SESSION);
      }
    }

    // R20: state-changing requests must come from our own origin.
    if (request.method !== "GET" && request.method !== "HEAD" && !isAllowedOrigin(origin, port)) {
      return reject(reply, 403, "origin_not_allowed");
    }
  });

  app.addHook("onSend", async (request, reply, payload) => {
    for (const [name, value] of Object.entries(SECURITY_HEADERS)) reply.header(name, value);
    const path = pathOf(request.url);
    if (path.startsWith("/cli/") || path === "/open" || path.startsWith("/api/")) reply.header("cache-control", "no-store");
    return payload;
  });

  // R23: method, path without query, status, elapsed ms; never a secret.
  app.addHook("onResponse", async (request, reply) => {
    deps.log(`${request.method} ${pathOf(request.url)} ${reply.statusCode} ${Math.round(reply.elapsedTime)}ms`);
  });

  app.get("/cli/health", async () => deps.health());

  app.post("/cli/open-token", async (): Promise<OpenTokenResponse> => ({
    url: `http://127.0.0.1:${deps.port()}/open?token=${deps.tokens.issue()}`,
  }));

  app.post("/cli/stop", async (): Promise<StopResponse> => {
    setImmediate(deps.onStopRequested);
    return { stopping: true };
  });

  // R16, R18
  app.get("/open", async (request, reply) => {
    const token = (request.query as { token?: unknown }).token;
    if (typeof token !== "string" || !deps.tokens.consume(token)) {
      return reply.code(401).header("content-type", HTML).send(OPEN_EXPIRED);
    }
    const id = deps.sessions.create();
    return reply
      .code(303)
      .header("set-cookie", `${COOKIE_NAME}=${id}; HttpOnly; SameSite=Strict; Path=/`)
      .header("location", "/")
      .send();
  });

  app.get("/api/status", async () => deps.status());

  app.post("/api/analyzer/probe", async (_request, reply) => {
    try {
      return await deps.probe.run();
    } catch (err) {
      if (err instanceof ProbeBusyError) return reject(reply, 409, "probe_running");
      throw err;
    }
  });

  // R33, R34: screen files; unknown paths are 404 (no client-side routing in 2-1).
  app.get("/*", async (request, reply) => {
    const path = pathOf(request.url);
    const asset = deps.assets.get(path === "/" ? "/index.html" : path);
    if (asset) return reply.header("content-type", asset.contentType).send(asset.body);
    if (path === "/" && deps.assets.size === 0) return reply.code(503).header("content-type", HTML).send(NO_ASSETS);
    return reply.code(404).header("content-type", HTML).send(page("찾을 수 없습니다."));
  });

  return app;
}
