// One analysis of the examples/shop repos with the fake claude, through a real server: for integration tests and the
// demo server. The demo calls these helpers too, so they throw plain errors and use nothing from vitest.
import { screenHeadersOf } from "./appSession";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { startServer, type RunningServer } from "../../src/server/serve";
import type { FlowCallOutput } from "../../src/shared/analyzerSchema";
import type {
  AnalysisDetailResponse,
  AnalysisRunDetail,
  FlowGraphResponse,
  FlowListResponse,
  OpenTokenResponse,
  RegisterWorkspaceResponse,
  StartAnalysisResponse,
  StatusResponse,
} from "../../src/shared/api";
import { exampleGit, materializeShop } from "./exampleRepos";
import { installFakeClaude, type FakeScenario } from "./fakeClaude";
import { SessionBuilder } from "./sessionBuilder";
import { makeTestHome, type TestHome } from "./testHome";
import { waitFor } from "./wait";

const ANALYSIS_TIMEOUT_MS = 30_000;

export type AnalyzerFlow = FlowCallOutput["flows"][number];
type AnalyzerStep = AnalyzerFlow["steps"][number];
type AnalyzerNode = NonNullable<AnalyzerStep["node"]>;
type AnalyzerLink = AnalyzerFlow["links"][number];
export type BatchActivities = NonNullable<FakeScenario["batchActivities"]>;
/** What the explaining calls answer (2-14), by the name of the step. A step that is not in it gets an explanation that says nothing. */
export type Explanations = NonNullable<FakeScenario["explanations"]>;

export interface AnalysisRun {
  /** The test home, which holds everything of the run. */
  home: string;
  server: RunningServer;
  workspaceId: number;
  sessionId: string;
  runId: string;
  analysis: AnalysisDetailResponse["analysis"];
  list: FlowListResponse;
  graph: FlowGraphResponse;
  flowId: number;
  /** GET of an API path with the web session; throws unless the answer is 200. */
  get<T>(path: string): Promise<T>;
  call(method: string, path: string, body?: unknown): Promise<Response>;
  /** Analyzes the same session once more. */
  analyzeAgain(): Promise<{ runId: string; flowId: number }>;
  /** A new address that signs a browser in and leads to the flow's screen. It holds an open token: it works once, for 10 minutes. */
  openUrl(flowId: number): Promise<string>;
  /** Stops the server and removes the test home. */
  stop(): Promise<void>;
}

/** The 1-based number of the first line holding `needle`. Numbers come from the file text so that a comment added to an example file cannot break the test. */
export function lineOf(text: string, needle: string): number {
  const i = text.split("\n").findIndex((l) => l.includes(needle));
  if (i < 0) throw new Error(`no line with ${needle}`);
  return i + 1;
}

/** The first line holding `needle` and the first line after it that closes the block (`closer`, default: a lone `}` at the same indent). */
export function blockOf(text: string, needle: string, closer?: string): [number, number] {
  const all = text.split("\n");
  const start = lineOf(text, needle);
  const indent = /^\s*/.exec(all[start - 1]!)![0];
  const want = closer ?? `${indent}}`;
  for (let i = start; i < all.length; i++) if (all[i]!.trimEnd() === want) return [start, i + 1];
  throw new Error(`no end of the block of ${needle}`);
}

/** A step's node as the analyzer gives it, without input and output values. */
export function claimedNode(repo: string, kind: AnalyzerNode["kind"], locator: string, name: string, path: string, [lineStart, lineEnd]: [number, number]): AnalyzerNode {
  return { repo, kind, locator, name, path, lineStart, lineEnd, inputs: [], outputs: [] };
}

/** A link as the analyzer gives it. */
export function claimedLink(from: string, to: string, kind: AnalyzerLink["kind"], evidence: AnalyzerLink["evidence"], linkKey?: AnalyzerLink["linkKey"]): AnalyzerLink {
  return { from, to, kind, evidence, ...(linkKey ? { linkKey } : {}) };
}

/** A server in a test home and a browser's sign-in to it, as the screen talks to it. */
export interface SignedInServer {
  server: RunningServer;
  /** GET of an API path with the web session; throws unless the answer is 200. */
  get<T>(path: string): Promise<T>;
  call(method: string, path: string, body?: unknown): Promise<Response>;
  /** A call that throws unless the answer has `status`. */
  answer<T>(method: string, path: string, status: number, body?: unknown): Promise<T>;
  /** A new address that signs a browser in and leads to "/". It holds an open token: it works once, for 10 minutes. */
  signInUrl(): Promise<string>;
}

/** Starts the server in t.home (no log) and signs a web session in. A failure after the start stops the server again. */
export async function serveSignedIn(t: TestHome, opts: { webDir?: string } = {}): Promise<SignedInServer> {
  const server = await startServer({ home: t.home, version: "test", env: t.env, webDir: opts.webDir ?? join(t.home, "no-web"), log: () => {} });
  try {
    const { key, port } = server.info;
    const origin = `http://127.0.0.1:${port}`;
    const signInUrl = async (): Promise<string> => {
      const r = await fetch(`${origin}/cli/open-token`, { method: "POST", headers: { "x-cfv-key": key } });
      return ((await r.json()) as OpenTokenResponse).url;
    };
    const opened = await fetch(await signInUrl(), { redirect: "manual" });
    const screen = await screenHeadersOf(opened);
    const call = (method: string, path: string, body?: unknown): Promise<Response> =>
      fetch(`${origin}${path}`, {
        method,
        headers: { ...screen, origin, ...(body === undefined ? {} : { "content-type": "application/json" }) },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    const answer = async <T>(method: string, path: string, status: number, body?: unknown): Promise<T> => {
      const r = await call(method, path, body);
      if (r.status !== status) throw new Error(`${method} ${path} answered ${r.status}, not ${status}`);
      return (await r.json()) as T;
    };
    return { server, get: (path) => answer("GET", path, 200), call, answer, signInUrl };
  } catch (err) {
    await server.stop("test");
    throw err;
  }
}

/** Starts an analysis of a session, confirmed (so a long one needs no confirm), and gives its run id. */
export async function startRun(api: SignedInServer, workspaceId: number, sessionId: string): Promise<string> {
  const started = await api.answer<StartAnalysisResponse>("POST", `/api/workspaces/${workspaceId}/analyses`, 202, { sessionId, confirm: true });
  return started.analysis.id;
}

export const runEnded = (a: AnalysisRunDetail): boolean => ["completed", "failed", "cancelled"].includes(a.status);

/**
 * Waits until the run passes `until` (default: it ended, and so did the explaining after it, which holds the slot too)
 * and gives it then. Aborting `signal`, or 30 s without it, throws.
 */
export async function waitForRun(
  api: SignedInServer,
  runId: string,
  opts: { until?: (a: AnalysisRunDetail) => boolean; signal?: AbortSignal } = {},
): Promise<AnalysisRunDetail> {
  const until = opts.until ?? runEnded;
  let last: AnalysisRunDetail | null = null;
  const passed = async (): Promise<boolean> => {
    opts.signal?.throwIfAborted();
    last = (await api.get<AnalysisDetailResponse>(`/api/analyses/${runId}`)).analysis;
    if (!until(last)) return false;
    return until !== runEnded || (await api.get<StatusResponse>("/api/status")).activeRun?.runId !== runId;
  };
  if (!(await waitFor(passed, ANALYSIS_TIMEOUT_MS, 50))) {
    throw new Error(until === runEnded ? "the analysis did not finish in time" : `the analysis did not get there in time (it is ${last!.status})`);
  }
  return last!;
}

/**
 * Analyzes one session of the repos in workspaceDir with the fake claude and returns the finished run with an API caller.
 * It takes over `t`: stop() removes the home, and so does a failure. So workspaceDir has to be inside t.home.
 */
export async function runAnalysis(args: {
  t: TestHome;
  workspaceDir: string;
  sessionId: string;
  flows: unknown[];
  batchActivities: BatchActivities;
  explanations?: Explanations;
  /** The built screen; left out, the server has none. */
  webDir?: string;
  /** Aborting it ends the wait for an analysis, which is a failure like any other: nothing is left behind. */
  signal?: AbortSignal;
}): Promise<AnalysisRun> {
  const { t, sessionId, signal } = args;
  let server: RunningServer | null = null;
  const stop = async (): Promise<void> => {
    try {
      await server?.stop("test");
    } finally {
      t.cleanup();
    }
  };
  try {
    installFakeClaude(t, { name: "analyzer", flows: args.flows, batchActivities: args.batchActivities, explanations: args.explanations });
    const api = await serveSignedIn(t, { webDir: args.webDir });
    server = api.server;
    const { get, call, answer, signInUrl } = api;

    const { workspace } = await answer<RegisterWorkspaceResponse>("POST", "/api/workspaces", 201, { path: args.workspaceDir });

    const analyze = async () => {
      const runId = await startRun(api, workspace.id, sessionId);
      const analysis = await waitForRun(api, runId, { signal });
      if (analysis.status !== "completed") throw new Error(`the analysis ended as ${analysis.status} (${analysis.failureCode}): ${analysis.failureDetail}`);
      const list = await get<FlowListResponse>(`/api/analyses/${runId}/flows`);
      const flowId = list.flows[0]?.id;
      if (flowId === undefined) throw new Error("the analysis made no flow");
      return { runId, analysis, list, flowId };
    };

    const first = await analyze();
    const graph = await get<FlowGraphResponse>(`/api/flows/${first.flowId}`);
    return {
      home: t.home,
      server,
      workspaceId: workspace.id,
      sessionId,
      ...first,
      graph,
      get,
      call,
      analyzeAgain: async () => {
        const { runId, flowId } = await analyze();
        return { runId, flowId };
      },
      // /open always leads to "/", and the browser carries the hash over.
      openUrl: async (flowId) => `${await signInUrl()}#/flows/${flowId}`,
      stop,
    };
  } catch (err) {
    await stop();
    throw err;
  }
}

/** The copies the analysis reads. `worker` is the copy the session worked in. */
export interface Shop {
  web: string;
  api: string;
  worker: string;
}

type PayBoundaryLine = (sendLine: number, lastLine: number) => number;

/** The analyzer's flow for the shop, with real line numbers read from the materialized files. `payBoundaryLine` moves the claimed evidence line of the payment side's boundary. */
function shopFlow(shop: Shop, beforeLine: number, opts: { payBoundaryLine?: PayBoundaryLine } = {}): AnalyzerFlow {
  const read = (repo: string, rel: string): string => readFileSync(join(repo, rel), "utf8");
  const checkout = read(shop.web, "src/pages/checkout.tsx");
  const app = read(shop.api, "src/app.ts");
  const orders = read(shop.api, "src/routes/orders.ts");
  const subs = read(shop.api, "src/routes/subscriptions.ts");
  const auth = read(shop.api, "src/middleware/auth.ts");
  const rate = read(shop.api, "src/middleware/rateLimit.ts");
  const orderSvc = read(shop.api, "src/orders/service.ts");
  const subSvc = read(shop.api, "src/subscriptions/service.ts");
  const index = read(shop.worker, "src/actions/index.ts");
  const payment = read(shop.worker, "src/actions/payment.ts");
  const gateway = read(shop.worker, "src/gateway.ts");
  const response = read(shop.worker, "src/gateway-response.ts");

  const node = claimedNode;
  const link = claimedLink;
  const one = (n: number): [number, number] => [n, n];
  const ev = (repo: string, path: string, line: number) => [{ repo, path, line }];

  const checkoutPath = "src/pages/checkout.tsx";
  const appPath = "src/app.ts";
  const ordersPath = "src/routes/orders.ts";
  const subsPath = "src/routes/subscriptions.ts";
  const orderSvcPath = "src/orders/service.ts";
  const subSvcPath = "src/subscriptions/service.ts";
  const payLine = lineOf(orders, "router.post('/:id/pay'");
  const orderSend = lineOf(orderSvc, "queue.send({ action: 'paymentRequested'");
  const subSend = lineOf(subSvc, "queue.send({ action: 'paymentRequested'");
  const payBoundary = opts.payBoundaryLine?.(orderSend, orderSvc.trimEnd().split("\n").length) ?? orderSend;

  /** The two filters without a name that the app takes above its mounts: the n-th `app.use((` of app.ts, to its `});`. */
  const unnamed = (n: 1 | 2): [number, number] => {
    const lines = app.split("\n");
    const start = lines.flatMap((l, i) => (l.startsWith("app.use((") ? [i] : []))[n - 1]!;
    return [start + 1, lines.indexOf("});", start) + 1];
  };

  const step = (ref: string, n: AnalyzerNode, extra: Pick<AnalyzerStep, "child" | "isError"> = {}): AnalyzerStep => ({ ref, node: n, ...extra });
  const steps: AnalyzerStep[] = [
    step("screen", node(shop.web, "screen", "screen:/checkout", "Checkout page", checkoutPath, blockOf(checkout, "export default function CheckoutPage"))),
    step("sendWeb", node(shop.web, "send", `send:http:POST /orders/:id/pay@${checkoutPath}#submitPayment`, "send http POST /orders/:id/pay", checkoutPath, blockOf(checkout, "async function submitPayment"))),
    step("epPay", node(shop.api, "endpoint", "POST /orders/:id/pay", "POST /orders/:id/pay", ordersPath, blockOf(orders, "router.post('/:id/pay'", "});"))),
    { ref: "filters", group: { name: "필터", ownerRef: "epPay" } },
    step("siteCheck", node(shop.api, "filter", `${appPath}#app.use#1`, "다른 사이트의 요청 막기", appPath, unnamed(1)), { child: { groupRef: "filters", order: 0 } }),
    step("requestId", node(shop.api, "filter", `${appPath}#app.use#2`, "요청 번호 붙이기", appPath, unnamed(2)), { child: { groupRef: "filters", order: 1 } }),
    step("requireUser", node(shop.api, "filter", "src/middleware/auth.ts#requireUser", "requireUser", "src/middleware/auth.ts", blockOf(auth, "export function requireUser")), { child: { groupRef: "filters", order: 2 } }),
    step("rateLimit", node(shop.api, "filter", "src/middleware/rateLimit.ts#rateLimit", "rateLimit", "src/middleware/rateLimit.ts", blockOf(rate, "export function rateLimit")), { child: { groupRef: "filters", order: 3 } }),
    step("requireAdmin", node(shop.api, "filter", "src/middleware/auth.ts#requireAdmin", "requireAdmin", "src/middleware/auth.ts", blockOf(auth, "export function requireAdmin")), { child: { groupRef: "filters", order: 4 } }),
    step("orderPay", node(shop.api, "function", `${orderSvcPath}#OrderService.pay`, "OrderService.pay", orderSvcPath, blockOf(orderSvc, "async pay("))),
    step("sendPay", node(shop.api, "send", `send:action:paymentRequested@${orderSvcPath}#OrderService.pay`, "send action paymentRequested", orderSvcPath, one(orderSend))),
    step("action", node(shop.worker, "queue_action", "action:paymentRequested", "action paymentRequested", "src/actions/index.ts", one(lineOf(index, "export const actions")))),
    step("handler", node(shop.worker, "function", "src/actions/payment.ts#handlePaymentRequested", "handlePaymentRequested", "src/actions/payment.ts", blockOf(payment, "export async function handlePaymentRequested"))),
    step("charge", node(shop.worker, "external_call", "src/gateway.ts#PaymentGateway.charge@http:pay.example.com", "PaymentGateway.charge", "src/gateway.ts", blockOf(gateway, "async charge(")), {}),
    step("parse", node(shop.worker, "function", "src/gateway-response.ts#parseGatewayResponse", "parseGatewayResponse", "src/gateway-response.ts", blockOf(response, "export function parseGatewayResponse")), { isError: true }),
    step("epSub", node(shop.api, "endpoint", "POST /subscriptions/renew", "POST /subscriptions/renew", subsPath, blockOf(subs, "router.post('/renew'", "});"))),
    step("subRenew", node(shop.api, "function", `${subSvcPath}#SubscriptionService.renew`, "SubscriptionService.renew", subSvcPath, blockOf(subSvc, "async renew("))),
    step("sendSub", node(shop.api, "send", `send:action:paymentRequested@${subSvcPath}#SubscriptionService.renew`, "send action paymentRequested (renew)", subSvcPath, one(subSend))),
  ];

  const links = [
    link("screen", "sendWeb", "call", ev(shop.web, checkoutPath, lineOf(checkout, "submitPayment(orderId)"))),
    link("sendWeb", "epPay", "boundary", ev(shop.web, checkoutPath, lineOf(checkout, "method: 'POST'")), { type: "http", value: "POST /orders/:id/pay" }),
    link("epPay", "siteCheck", "register", ev(shop.api, appPath, unnamed(1)[0])),
    link("epPay", "requestId", "register", ev(shop.api, appPath, unnamed(2)[0])),
    link("epPay", "requireUser", "register", ev(shop.api, ordersPath, payLine)),
    link("epPay", "rateLimit", "register", ev(shop.api, ordersPath, payLine)),
    // requireAdmin is not in the payment endpoint's registration statement: its link is the one unconfirmed link.
    link("epPay", "requireAdmin", "register", ev(shop.api, ordersPath, payLine)),
    link("epPay", "orderPay", "call", ev(shop.api, ordersPath, lineOf(orders, "orderService.pay("))),
    link("orderPay", "sendPay", "contain", []),
    link("sendPay", "action", "boundary", ev(shop.api, orderSvcPath, payBoundary), { type: "action", value: "paymentRequested" }),
    link("action", "handler", "register", []),
    link("handler", "charge", "call", ev(shop.worker, "src/actions/payment.ts", lineOf(payment, ".charge("))),
    link("charge", "parse", "call", ev(shop.worker, "src/gateway.ts", lineOf(gateway, "parseGatewayResponse(await"))),
    link("epSub", "subRenew", "call", ev(shop.api, subsPath, lineOf(subs, "subscriptionService.renew("))),
    link("subRenew", "sendSub", "contain", []),
    link("sendSub", "action", "boundary", ev(shop.api, subSvcPath, subSend), { type: "action", value: "paymentRequested" }),
  ];

  return {
    title: "결제 요청 흐름",
    sessionTaskIndex: 1,
    steps,
    links,
    entries: [
      { step: "screen", basis: "error_request" },
      { step: "epSub", basis: "none" },
    ],
    debug: {
      symptom: { source: "errtrack", errorType: "ParseError", message: "gateway status was not recognized", count: 12, requestPath: "/orders/42/pay", activitySeq: 1 },
      errorStep: "parse",
      causes: [{ step: "parse", line: { repo: shop.worker, path: "src/gateway-response.ts", beforeLine }, name: "status compared to APPROVED", activitySeqs: [3] }],
    },
  };
}

/** What a shop run is made of, before the session file is written. */
export interface ShopParts {
  shop: Shop;
  session: SessionBuilder;
  flow: AnalyzerFlow;
  batch: BatchActivities;
  explanations?: Explanations;
}

export interface ShopRun extends AnalysisRun {
  shop: Shop;
  /** The line of the session's fix before the edit. */
  causeBeforeLine: number;
}

interface ShopOptions {
  payBoundaryLine?: PayBoundaryLine;
  /** false: the worker copy never gets the session's fix, so the analysis falls back to the code as it is. */
  fix?: boolean;
  /** The session works in a worktree of the worker, where Claude Code puts them. Next to the repos, a worktree with a short path would become the repo's default copy. */
  worktree?: boolean;
  /** The time of the session's first line (default 2026-01-01T00:00:00Z); its edit comes 10 minutes later. */
  start?: string;
}

/**
 * Builds the shop repos in workspaceDir, applies the session's fix to the worker copy (uncommitted) and makes the parts of
 * its analysis: the session (not written yet), the analyzer's flow and its batch answers.
 */
export function shopParts(t: TestHome, workspaceDir: string, opts: ShopOptions = {}): ShopParts & { causeBeforeLine: number } {
  const shop = materializeShop(workspaceDir, t.env);
  if (opts.worktree) {
    const path = join(shop.worker, ".claude/worktrees/fix");
    exampleGit(shop.worker, ["worktree", "add", "-q", "-b", "fix", path], t.env);
    shop.worker = path;
  }

  // The session's fix: parseGatewayResponse compared to 'APPROVED' while the gateway sends 'approved'. It stays uncommitted.
  const fixed = join(shop.worker, "src/gateway-response.ts");
  const original = readFileSync(fixed, "utf8");
  const causeBeforeLine = lineOf(original, "=== 'APPROVED'");
  if (opts.fix ?? true) writeFileSync(fixed, original.replace("'APPROVED'", "'approved'"));

  const start = Date.parse(opts.start ?? "2026-01-01T00:00:00.000Z");
  const at = (ms: number): string => new Date(start + ms).toISOString();
  const session = new SessionBuilder({ home: t.home, cwd: shop.worker, branch: opts.worktree ? "fix" : "main", start: at(0) });
  session.user("결제 버튼을 누르면 가끔 결제가 실패해요. 원인을 찾아서 고쳐 줘");
  session.toolUse("mcp__errtrack__search_issues", { query: "parseGatewayResponse", requestPath: "/orders/42/pay" }); // seq 1
  session.toolUse("Bash", { command: `sed -n '1,40p' ${fixed}`, description: "read the gateway response parser" }); // seq 2
  session.toolUse("Edit", { file_path: fixed, old_string: "'APPROVED'", new_string: "'approved'" }, { timestamp: at(600_000), resultTimestamp: at(601_000) }); // seq 3
  session.delta({ path: fixed, version: 1, backupFileName: "gwresponse0001@v1", backupTime: at(600_500) });
  session.backupFile("gwresponse0001@v1", original);
  session.assistant("parseGatewayResponse compared the status to the wrong spelling; fixed.");

  const flow = shopFlow(shop, causeBeforeLine, opts);
  const gw = { repo: shop.worker, path: "src/gateway-response.ts" };
  const batch: BatchActivities = {
    1: { kind: "external", targets: [], summary: "error tracker lookup", mapping: [{ flow: 0, step: null }] },
    2: { kind: "read", targets: [{ ...gw, lineStart: 1, lineEnd: 40 }], summary: "read the response parser", mapping: [{ flow: 0, step: "parse" }] },
    3: { kind: "edit", targets: [{ ...gw }], summary: "fix the status spelling", mapping: [{ flow: 0, step: "parse" }] },
  };
  return { shop, session, flow, batch, causeBeforeLine };
}

/** Builds the shop repos, applies the session's fix to the worker copy (uncommitted), writes the session and analyzes it. */
export async function runShop(
  opts: ShopOptions & {
    webDir?: string;
    signal?: AbortSignal;
    /** Changes the parts. Activities added here need a time after the edit's (00:10:01): without one they come before the edit and take its number. */
    extend?: (parts: ShopParts) => void;
  } = {},
): Promise<ShopRun> {
  const t = makeTestHome();
  try {
    const workspaceDir = join(t.home, "shop");
    mkdirSync(workspaceDir);
    const { causeBeforeLine, ...parts } = shopParts(t, workspaceDir, opts);
    opts.extend?.(parts);
    const { shop, session, flow, batch, explanations } = parts;

    const { sessionId } = session.write();
    const run = await runAnalysis({ t, workspaceDir, sessionId, flows: [flow], batchActivities: batch, explanations, webDir: opts.webDir, signal: opts.signal });
    return { ...run, shop, causeBeforeLine };
  } catch (err) {
    t.cleanup();
    throw err;
  }
}
