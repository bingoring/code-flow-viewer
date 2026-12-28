import { STATUS_CODES } from "node:http";
import type { Socket } from "node:net";
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import { PAGE_KEY_HEADER, PAGE_KEY_META, PAGE_KEY_QUERY } from "../../shared/pageKey";
import type { HealthResponse, OpenTokenResponse, ProbeResult, StatusResponse, StopResponse } from "../../shared/api";
import { ProbeBusyError } from "../analyzer/probe";
import { registerAnalysisRoutes, type AnalysisRouteDeps } from "./analysisRoutes";
import { EVENTS_PATH, registerEventRoutes, type EventHub } from "./events";
import { registerSettingsRoutes, type SettingsRouteDeps } from "./settingsRoutes";
import { registerExplainRoutes, type ExplainRouteDeps } from "./explainRoutes";
import { registerFlowRoutes, type FlowRouteDeps } from "./flowRoutes";
import type { OpenTokens, WebSessions } from "./openTokens";
import { isAllowedHost, isAllowedOrigin, keysEqual, readCookies, SECURITY_HEADERS } from "./security";
import type { WebAsset } from "./webAssets";
import { registerWorkspaceRoutes, type WorkspaceRouteDeps } from "./workspaceRoutes";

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
  /** R397: true from the moment the server began to stop. */
  stopping: () => boolean;
  log: (line: string) => void;
  workspaces?: WorkspaceRouteDeps; // 2-2: absent in tests that do not need the workspace API
  analyses?: AnalysisRouteDeps; // 2-3: absent in tests that do not need the analysis API
  flows?: FlowRouteDeps; // 2-4: absent in tests that do not need the flow API
  explanations?: ExplainRouteDeps; // 2-14: absent in tests that do not need the explanation API
  settings?: SettingsRouteDeps; // 2-6 R213: absent in tests that do not need the settings API
  events?: EventHub; // 2-6 R178: absent in tests that do not need the event stream
}

const COOKIE_NAME = "cfv_session";
const HTML = "text/html; charset=utf-8";

const page = (message: string): string =>
  `<!doctype html><html lang="ko"><head><meta charset="utf-8"><title>code-flow-viewer</title></head><body><p>${message}</p></body></html>`;

const OPEN_EXPIRED = page("열기 링크가 만료되었거나 이미 쓰였습니다. 열기 명령(/code-flow-viewer:open)을 다시 실행하세요.");
const NO_SESSION = page("화면을 열려면 열기 명령(/code-flow-viewer:open)을 실행하세요.");
/** R373: `html` with the page key in front of its title. */
const withPageKey = (html: string, key: string): string => html.replace("<title>", `<meta name="${PAGE_KEY_META}" content="${key}"><title>`);
const NO_ASSETS = page("화면 파일이 없습니다. 레포에서 pnpm build를 실행하세요.");

function pathOf(url: string): string {
  const q = url.indexOf("?");
  return q < 0 ? url : url.slice(0, q);
}

/** No path of ours is that long. One that is not known can have 16 KB. */
const MAX_LOGGED_PATH = 200;

// Log-safe path: no query, also when its question mark came as %3F, and never an absolute-form target. R412: nor more of it than tells what was asked for.
function logPath(url: string): string {
  const p = pathOf(url).replace(/%3f.*/is, "");
  if (!p.startsWith("/")) return "/-";
  return p.length > MAX_LOGGED_PATH ? `${p.slice(0, MAX_LOGGED_PATH)}…` : p;
}

function reject(reply: FastifyReply, status: number, error: string): FastifyReply {
  return reply.code(status).send({ error });
}

// R14, R21, R23: Node's HTTP parser rejected the request before Fastify saw it. Host cannot be trusted
// yet, so there is no Host check; the log line names only the parser's error code, never request data.
function clientErrorHandler(log: (line: string) => void) {
  return (err: Error & { code?: string }, socket: Socket): void => {
    if (err.code === "ECONNRESET" || socket.destroyed) {
      socket.destroy();
      return;
    }
    const code = typeof err.code === "string" && /^[A-Z0-9_]+$/.test(err.code) ? err.code : "-";
    if (!socket.writable) {
      log(`client error ${code} socket closed`);
      socket.destroy();
      return;
    }
    const status = code === "HPE_HEADER_OVERFLOW" ? 431 : 400;
    const body = '{"error":"bad_request"}';
    const head = [
      `HTTP/1.1 ${status} ${STATUS_CODES[status]}`,
      "Content-Type: application/json; charset=utf-8",
      `Content-Length: ${Buffer.byteLength(body)}`,
      ...Object.entries(SECURITY_HEADERS).map(([name, value]) => `${name}: ${value}`),
      "Cache-Control: no-store",
      "Connection: close",
    ];
    socket.write(`${head.join("\r\n")}\r\n\r\n${body}`);
    log(`client error ${code} ${status}`);
    socket.destroy();
  };
}

type Kind = "cli" | "open" | "api" | "other";

// R15: classify once from the raw path and the route Fastify matched; either one saying CLI makes it CLI.
function classify(request: FastifyRequest): Kind {
  const raw = pathOf(request.url);
  const route = request.routeOptions?.url ?? "";
  if (raw.startsWith("/cli/") || route.startsWith("/cli/")) return "cli";
  if (raw === "/open" || route === "/open") return "open";
  if (raw.startsWith("/api/") || route.startsWith("/api/")) return "api";
  return "other";
}

export type App = FastifyInstance & { /** Requests that reached the handler pipeline and have not finished (R11). */ inFlight(): number };

export function buildApp(deps: AppDeps): App {
  const app = Fastify({
    logger: false,
    // R14: requests during close must still pass the hooks.
    return503OnClosing: false,
    clientErrorHandler: clientErrorHandler(deps.log),
    // R14, R21, R23: Fastify answers some requests itself (bad URL); that reply skips onSend, so do it here.
    frameworkErrors: (_err, request, reply) => {
      for (const [name, value] of Object.entries(SECURITY_HEADERS)) reply.header(name, value);
      reply.header("cache-control", "no-store");
      const allowed = isAllowedHost(request.headers.host, deps.port());
      reject(reply, allowed ? 400 : 403, allowed ? "bad_url" : "host_not_allowed");
      deps.log(`${request.method} ${logPath(request.url)} ${reply.statusCode} ${Math.round(reply.elapsedTime ?? 0)}ms`);
    },
  });

  // R11: count requests in the handler pipeline; each one is released exactly once (response or abort).
  const open = new WeakSet<object>();
  let inFlight = 0;
  const release = (request: FastifyRequest): void => {
    if (open.delete(request)) inFlight--;
  };
  app.addHook("onRequest", async (request, reply) => {
    open.add(request);
    inFlight++;
    // A client that aborts after its body was fully read triggers neither onResponse nor onRequestAbort.
    reply.raw.once("close", () => release(request));
  });
  app.addHook("onResponse", async (request) => release(request));
  app.addHook("onRequestAbort", async (request) => release(request));

  app.addHook("onRequest", async (request, reply) => {
    const port = deps.port();
    // R14: every route, before anything else.
    if (!isAllowedHost(request.headers.host, port)) return reject(reply, 403, "host_not_allowed");
    if (!request.url.startsWith("/")) return reject(reply, 400, "bad_url");

    const kind = classify(request);
    const origin = request.headers.origin;
    if (kind === "cli") {
      // R15: CLI routes never see browsers and use the access key, not the cookie.
      if (origin !== undefined) return reject(reply, 403, "origin_not_allowed");
      const given = request.headers["x-cfv-key"];
      if (typeof given !== "string" || !keysEqual(given, deps.key)) return reject(reply, 401, "bad_key");
      // R397: a link of a server that ends leads nowhere. A command takes this for no answer, and waits.
      if (deps.stopping()) return reject(reply, 503, "stopping");
      return;
    }

    // R19: everything except /open needs a valid session cookie, and R373 every API request the page key too.
    if (kind !== "open") {
      const page = request.headers[PAGE_KEY_HEADER] ?? (request.routeOptions?.url === EVENTS_PATH ? (request.query as Record<string, unknown>)[PAGE_KEY_QUERY] : undefined);
      if (!deps.sessions.has(readCookies(request.headers.cookie, COOKIE_NAME)) || (kind === "api" && !deps.sessions.isPageKey(page))) {
        if (kind === "api") return reject(reply, 401, "no_session");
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
    if (classify(request) !== "other") reply.header("cache-control", "no-store");
    return payload;
  });

  // R23: method, path without query, status, elapsed ms; never a secret.
  app.addHook("onResponse", async (request, reply) => {
    deps.log(`${request.method} ${logPath(request.url)} ${reply.statusCode} ${Math.round(reply.elapsedTime)}ms`);
  });

  // R34: fixed bodies; never echo the URL or the error message.
  app.setErrorHandler((error: Error & { statusCode?: number }, _request, reply) => {
    const err = error;
    const status = err.statusCode !== undefined && err.statusCode >= 400 && err.statusCode < 500 ? err.statusCode : 500;
    if (status === 500) deps.log(`error ${err.name}: ${err.message}`);
    return reject(reply, status, status === 500 ? "internal" : "bad_request");
  });
  app.setNotFoundHandler((_request, reply) => reject(reply, 404, "not_found"));

  app.get("/cli/health", async () => deps.health());

  app.post("/cli/open-token", async (): Promise<OpenTokenResponse> => ({
    url: `http://127.0.0.1:${deps.port()}/open?token=${deps.tokens.issue()}`,
  }));

  app.post("/cli/stop", async (request, reply): Promise<StopResponse> => {
    // R384: an analysis may have started since the command looked at /cli/health.
    if ((request.query as { unless?: unknown }).unless === "busy" && deps.health().busy) return reject(reply, 409, "busy");
    setImmediate(deps.onStopRequested);
    return { stopping: true };
  });

  // R16, R17, R18, R373: the answer is the screen itself, with the page key in it. GET only, so a HEAD that previews the link cannot use up the token (HEAD is 404).
  app.get("/open", { exposeHeadRoute: false }, async (request, reply) => {
    const token = (request.query as { token?: unknown }).token;
    if (typeof token !== "string" || !deps.tokens.consume(token)) {
      return reply.code(401).header("content-type", HTML).send(OPEN_EXPIRED);
    }
    const id = deps.sessions.create();
    const index = deps.assets.get("/index.html");
    return reply
      .code(index ? 200 : 503)
      .header("set-cookie", `${COOKIE_NAME}=${id}; HttpOnly; SameSite=Strict; Path=/`)
      .header("content-type", HTML)
      .send(withPageKey(index?.body.toString("utf8") ?? NO_ASSETS, deps.sessions.pageKey));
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

  if (deps.workspaces) registerWorkspaceRoutes(app, deps.workspaces);
  if (deps.analyses) registerAnalysisRoutes(app, deps.analyses);
  if (deps.flows) registerFlowRoutes(app, deps.flows);
  if (deps.explanations) registerExplainRoutes(app, deps.explanations);
  if (deps.settings) registerSettingsRoutes(app, deps.settings);
  if (deps.events) registerEventRoutes(app, deps.events);

  // R33, R34: screen files; unknown paths are 404 (no client-side routing in 2-1).
  app.get("/*", async (request, reply) => {
    const path = pathOf(request.url);
    const asset = deps.assets.get(path === "/" ? "/index.html" : path);
    if (asset) return reply.header("content-type", asset.contentType).send(asset.body);
    if (path === "/" && deps.assets.size === 0) return reply.code(503).header("content-type", HTML).send(NO_ASSETS);
    return reply.code(404).header("content-type", HTML).send(page("찾을 수 없습니다."));
  });

  return Object.assign(app, { inFlight: () => inFlight });
}
