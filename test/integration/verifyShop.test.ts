import { describe, it, expect, afterEach } from "vitest";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { makeTestHome, type TestHome } from "../helpers/testHome";
import { scratch } from "../helpers/scratch";
import { materializeShop } from "../helpers/exampleRepos";
import { installFakeClaude } from "../helpers/fakeClaude";
import { SessionBuilder } from "../helpers/sessionBuilder";
import { waitFor } from "../helpers/wait";
import { dataDirPaths } from "../../src/server/dataDir";
import { startServer, type RunningServer } from "../../src/server/serve";
import type {
  AnalysisDetailResponse,
  CodeStatusResponse,
  FlowGraph,
  FlowGraphResponse,
  FlowListResponse,
  SessionRead,
} from "../../src/shared/api";

// R128: the examples/shop scenario (domain-model §12, items 1 to 6) through the whole path: a session file, code
// preparation, the fake analyzer, merge, verify, store and the HTTP API, with real git repos and a real file edit.

const s = scratch();
let t: TestHome;
let server: RunningServer | null = null;
afterEach(async () => {
  await server?.stop("test");
  server = null;
  t?.cleanup();
  s.cleanup();
});

/** The 1-based number of the first line holding `needle`. Numbers come from the file text so that a comment added to an example file cannot break the test. */
function lineOf(text: string, needle: string): number {
  const i = text.split("\n").findIndex((l) => l.includes(needle));
  if (i < 0) throw new Error(`no line with ${needle}`);
  return i + 1;
}

/** The first line holding `needle` and the first line after it that closes the block (`closer`, default: a lone `}` at the same indent). */
function blockOf(text: string, needle: string, closer?: string): [number, number] {
  const all = text.split("\n");
  const start = lineOf(text, needle);
  const indent = /^\s*/.exec(all[start - 1]!)![0];
  const want = closer ?? `${indent}}`;
  for (let i = start; i < all.length; i++) if (all[i]!.trimEnd() === want) return [start, i + 1];
  throw new Error(`no end of the block of ${needle}`);
}

interface Shop {
  web: string;
  api: string;
  worker: string;
}

/** The analyzer's flow for the shop, with real line numbers read from the materialized files. `payBoundaryLine` moves the claimed evidence line of the payment side's boundary. */
function shopFlow(shop: Shop, beforeLine: number, opts: { payBoundaryLine?: (sendLine: number, lastLine: number) => number } = {}) {
  const read = (repo: string, rel: string): string => readFileSync(join(repo, rel), "utf8");
  const checkout = read(shop.web, "src/pages/checkout.tsx");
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

  const node = (repo: string, kind: string, locator: string, name: string, path: string, [lineStart, lineEnd]: [number, number]) => ({
    repo,
    kind,
    locator,
    name,
    path,
    lineStart,
    lineEnd,
    inputs: [],
    outputs: [],
  });
  const one = (n: number): [number, number] => [n, n];
  const ev = (repo: string, path: string, line: number) => [{ repo, path, line }];

  const checkoutPath = "src/pages/checkout.tsx";
  const ordersPath = "src/routes/orders.ts";
  const subsPath = "src/routes/subscriptions.ts";
  const orderSvcPath = "src/orders/service.ts";
  const subSvcPath = "src/subscriptions/service.ts";
  const payLine = lineOf(orders, "router.post('/:id/pay'");
  const orderSend = lineOf(orderSvc, "queue.send({ action: 'paymentRequested'");
  const subSend = lineOf(subSvc, "queue.send({ action: 'paymentRequested'");
  const payBoundary = opts.payBoundaryLine?.(orderSend, orderSvc.trimEnd().split("\n").length) ?? orderSend;

  const step = (ref: string, n: ReturnType<typeof node>, extra: Record<string, unknown> = {}) => ({ ref, node: n, ...extra });
  const steps = [
    step("screen", node(shop.web, "screen", "screen:/checkout", "Checkout page", checkoutPath, blockOf(checkout, "export default function CheckoutPage"))),
    step("sendWeb", node(shop.web, "send", `send:http:POST /orders/:id/pay@${checkoutPath}#submitPayment`, "send http POST /orders/:id/pay", checkoutPath, blockOf(checkout, "async function submitPayment"))),
    step("epPay", node(shop.api, "endpoint", "POST /orders/:id/pay", "POST /orders/:id/pay", ordersPath, blockOf(orders, "router.post('/:id/pay'", "});"))),
    { ref: "filters", group: { name: "필터", ownerRef: "epPay" } },
    step("requireUser", node(shop.api, "filter", "src/middleware/auth.ts#requireUser", "requireUser", "src/middleware/auth.ts", blockOf(auth, "export function requireUser")), { child: { groupRef: "filters", order: 0 } }),
    step("rateLimit", node(shop.api, "filter", "src/middleware/rateLimit.ts#rateLimit", "rateLimit", "src/middleware/rateLimit.ts", blockOf(rate, "export function rateLimit")), { child: { groupRef: "filters", order: 1 } }),
    step("requireAdmin", node(shop.api, "filter", "src/middleware/auth.ts#requireAdmin", "requireAdmin", "src/middleware/auth.ts", blockOf(auth, "export function requireAdmin")), { child: { groupRef: "filters", order: 2 } }),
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

  const link = (from: string, to: string, kind: string, evidence: unknown[], linkKey?: unknown) => ({ from, to, kind, evidence, ...(linkKey ? { linkKey } : {}) });
  const links = [
    link("screen", "sendWeb", "call", ev(shop.web, checkoutPath, lineOf(checkout, "submitPayment(orderId)"))),
    link("sendWeb", "epPay", "boundary", ev(shop.web, checkoutPath, lineOf(checkout, "method: 'POST'")), { type: "http", value: "POST /orders/:id/pay" }),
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

/** Builds the shop repos, applies the session's fix to the worker copy (uncommitted), writes the session, runs the analysis through a real server and returns an API caller. */
async function runShop(opts: { payBoundaryLine?: (sendLine: number, lastLine: number) => number } = {}) {
  t = makeTestHome();
  const base = s.realDir("cfv-shop-");
  const shop = materializeShop(base, t.env);

  // The session's fix: parseGatewayResponse compared to 'APPROVED' while the gateway sends 'approved'. It stays uncommitted.
  const fixed = join(shop.worker, "src/gateway-response.ts");
  const original = readFileSync(fixed, "utf8");
  const causeBeforeLine = lineOf(original, "=== 'APPROVED'");
  writeFileSync(fixed, original.replace("'APPROVED'", "'approved'"));

  const b = new SessionBuilder({ home: t.home, cwd: shop.worker, branch: "main" });
  b.user("결제 버튼을 누르면 가끔 결제가 실패해요. 원인을 찾아서 고쳐 줘");
  b.toolUse("mcp__errtrack__search_issues", { query: "parseGatewayResponse", requestPath: "/orders/42/pay" }); // seq 1
  b.toolUse("Bash", { command: `sed -n '1,40p' ${fixed}`, description: "read the gateway response parser" }); // seq 2
  b.toolUse(
    "Edit",
    { file_path: fixed, old_string: "'APPROVED'", new_string: "'approved'" },
    { timestamp: "2026-01-01T00:10:00.000Z", resultTimestamp: "2026-01-01T00:10:01.000Z" },
  ); // seq 3
  b.delta({ path: fixed, version: 1, backupFileName: "gwresponse0001@v1", backupTime: "2026-01-01T00:10:00.500Z" });
  b.backupFile("gwresponse0001@v1", original);
  b.assistant("parseGatewayResponse compared the status to the wrong spelling; fixed.");
  const { sessionId } = b.write();

  const flow = shopFlow(shop, causeBeforeLine, opts);
  const gw = { repo: shop.worker, path: "src/gateway-response.ts" };
  installFakeClaude(t, {
    name: "analyzer",
    flows: [flow],
    batchActivities: {
      1: { kind: "external", targets: [], summary: "error tracker lookup", mapping: [{ flow: 0, step: null }] },
      2: { kind: "read", targets: [{ ...gw, lineStart: 1, lineEnd: 40 }], summary: "read the response parser", mapping: [{ flow: 0, step: "parse" }] },
      3: { kind: "edit", targets: [{ ...gw }], summary: "fix the status spelling", mapping: [{ flow: 0, step: "parse" }] },
    },
  });

  server = await startServer({ home: t.home, version: "test", env: t.env, webDir: join(t.home, "no-web"), preferredPort: 0, log: () => {} });
  const origin = `http://127.0.0.1:${server.info.port}`;
  const tok = (await (await fetch(`${origin}/cli/open-token`, { method: "POST", headers: { "x-cfv-key": server.info.key } })).json()) as { url: string };
  const cookie = (await fetch(tok.url, { redirect: "manual" })).headers.get("set-cookie")!.split(";")[0]!;
  const call = (method: string, path: string, body?: unknown) =>
    fetch(`${origin}${path}`, {
      method,
      headers: { cookie, origin, ...(body === undefined ? {} : { "content-type": "application/json" }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const get = async <T>(path: string): Promise<T> => {
    const r = await call("GET", path);
    expect([path, r.status]).toEqual([path, 200]);
    return (await r.json()) as T;
  };

  const reg = await call("POST", "/api/workspaces", { path: base });
  expect(reg.status).toBe(201);
  const workspaceId = ((await reg.json()) as { workspace: { id: number } }).workspace.id;
  const url = `/api/workspaces/${workspaceId}/analyses`;
  let started = await call("POST", url, { sessionId });
  if (started.status === 409) started = await call("POST", url, { sessionId, confirm: true });
  expect(started.status).toBe(202);
  const runId = ((await started.json()) as { analysis: { id: string } }).analysis.id;
  expect(
    await waitFor(async () => {
      const st = (await get<AnalysisDetailResponse>(`/api/analyses/${runId}`)).analysis.status;
      return ["completed", "failed", "cancelled"].includes(st);
    }, 30_000, 50),
  ).toBe(true);
  const analysis = (await get<AnalysisDetailResponse>(`/api/analyses/${runId}`)).analysis;

  const list = await get<FlowListResponse>(`/api/analyses/${runId}/flows`);
  const flowId = list.flows[0]?.id;
  const graph = flowId === undefined ? null : await get<FlowGraphResponse>(`/api/flows/${flowId}`);
  return { shop, base, sessionId, runId, analysis, list, graph, flowId, get, causeBeforeLine };
}

type Run = Awaited<ReturnType<typeof runShop>>;

/** The graph's helpers by step ref. */
function views(graph: FlowGraphResponse) {
  const { flow, verdicts } = graph;
  const refOf = new Map(flow.steps.map((st) => [st.id, st.ref]));
  const stepOf = (ref: string) => {
    const st = flow.steps.find((x) => x.ref === ref);
    if (!st) throw new Error(`no step ${ref}`);
    return st;
  };
  const linkOf = (from: string, to: string) => {
    const l = flow.links.find((x) => refOf.get(x.fromStepId) === from && refOf.get(x.toStepId) === to);
    if (!l) throw new Error(`no link ${from} -> ${to}`);
    return l;
  };
  const verdictRefs = (value: boolean) =>
    Object.entries(verdicts.stepVerdicts)
      .filter(([, v]) => v === value)
      .map(([id]) => refOf.get(Number(id))!)
      .sort();
  return { flow, verdicts, refOf, stepOf, linkOf, verdictRefs };
}

const ALL_REFS = [
  "screen", "sendWeb", "epPay", "filters", "requireUser", "rateLimit", "requireAdmin", "orderPay", "sendPay",
  "action", "handler", "charge", "parse", "epSub", "subRenew", "sendSub",
].sort();

// Steps reachable from the payment entry (the main path). The group step is in the scope but not counted.
const MAIN_SCOPE = ["screen", "sendWeb", "epPay", "filters", "requireUser", "rateLimit", "requireAdmin", "orderPay", "sendPay", "action", "handler", "charge", "parse"].sort();
const COUNTED_MAIN = MAIN_SCOPE.length - 1; // 12 steps without the group
const OTHER_ONLY = ["epSub", "subRenew", "sendSub"];

function expectCompleted(run: Run): FlowGraph {
  const a = run.analysis;
  expect([a.status, a.failureCode, a.failureDetail, a.verified, a.codeBasis]).toEqual(["completed", null, null, true, "session_copy"]);
  expect(run.graph).not.toBeNull();
  expect(run.graph!.flow.codeBasis).toBe("session_copy");
  return run.graph!.flow;
}

describe("R128: the shop scenario through the whole path", () => {
  it("R128: the flow has every step and link; all but requireAdmin's are confirmed and the verdict ratio counts the main path only", async () => {
    const run = await runShop();
    const flow = expectCompleted(run);
    const v = views(run.graph!);

    // 1: every step and link of the decided chain, with the §5.1 locators
    expect(flow.steps.map((x) => x.ref).sort()).toEqual(ALL_REFS);
    expect(Object.fromEntries(flow.steps.filter((x) => x.node).map((x) => [x.ref, x.node!.locator]))).toEqual({
      screen: "screen:/checkout",
      sendWeb: "send:http:POST /orders/:id/pay@src/pages/checkout.tsx#submitPayment",
      epPay: "POST /orders/:id/pay",
      requireUser: "src/middleware/auth.ts#requireUser",
      rateLimit: "src/middleware/rateLimit.ts#rateLimit",
      requireAdmin: "src/middleware/auth.ts#requireAdmin",
      orderPay: "src/orders/service.ts#OrderService.pay",
      sendPay: "send:action:paymentRequested@src/orders/service.ts#OrderService.pay",
      action: "action:paymentRequested",
      handler: "src/actions/payment.ts#handlePaymentRequested",
      charge: "src/gateway.ts#PaymentGateway.charge@http:pay.example.com",
      parse: "src/gateway-response.ts#parseGatewayResponse",
      epSub: "POST /subscriptions/renew",
      subRenew: "src/subscriptions/service.ts#SubscriptionService.renew",
      sendSub: "send:action:paymentRequested@src/subscriptions/service.ts#SubscriptionService.renew",
    });
    expect(v.stepOf("filters").group).toMatchObject({ name: "필터", ownerStepId: v.stepOf("epPay").id });
    expect(["requireUser", "rateLimit", "requireAdmin"].map((r) => v.stepOf(r).child)).toEqual([0, 1, 2].map((order) => ({ groupStepId: v.stepOf("filters").id, order })));
    expect(v.stepOf("parse").isError).toBe(true);
    const edges = flow.links.map((l) => `${v.refOf.get(l.fromStepId)}>${v.refOf.get(l.toStepId)}:${l.kind}`).sort();
    expect(edges).toEqual(
      [
        "screen>sendWeb:call", "sendWeb>epPay:boundary", "epPay>requireUser:register", "epPay>rateLimit:register",
        "epPay>requireAdmin:register", "epPay>orderPay:call", "orderPay>sendPay:contain", "sendPay>action:boundary",
        "action>handler:register", "handler>charge:call", "charge>parse:call", "epSub>subRenew:call",
        "subRenew>sendSub:contain", "sendSub>action:boundary",
      ].sort(),
    );
    expect(v.linkOf("sendPay", "action").linkKey).toEqual({ type: "action", value: "paymentRequested" });
    expect(v.linkOf("sendWeb", "epPay").linkKey).toEqual({ type: "http", value: "POST /orders/:id/pay" });

    // every node is confirmed; every link is confirmed but requireAdmin's, which cites a line without requireAdmin
    expect(flow.steps.filter((x) => x.node && !x.node.verdict.confirmed).map((x) => x.ref)).toEqual([]);
    expect(flow.links.filter((l) => !l.verdict.confirmed).map((l) => `${v.refOf.get(l.fromStepId)}>${v.refOf.get(l.toStepId)}`)).toEqual(["epPay>requireAdmin"]);
    expect(v.linkOf("epPay", "requireAdmin").verdict).toEqual({ confirmed: false, reason: "string_missing" });
    expect(v.linkOf("epPay", "requireUser").verdict).toEqual({ confirmed: true });
    expect(v.linkOf("epPay", "rateLimit").verdict).toEqual({ confirmed: true });

    // 3 (entries): the payment entry is main on the request path of the symptom, the subscription entry is other
    const entry = (ref: string) => flow.entries.find((e) => e.stepId === v.stepOf(ref).id);
    expect(entry("screen")).toMatchObject({ role: "main", basis: "error_request", basisVerdict: "accepted" });
    expect(entry("epSub")).toMatchObject({ role: "other", basis: "none" });
    expect(flow.entries).toHaveLength(2);

    // 2: only requireAdmin (and the group) is unconfirmed; later steps stay confirmed; steps of the other entry are out of scope
    expect(v.verdicts.scope).toBe("main");
    expect(v.verdictRefs(false)).toEqual(["filters", "requireAdmin"]);
    expect(v.verdictRefs(true)).toEqual(MAIN_SCOPE.filter((r) => r !== "filters" && r !== "requireAdmin"));
    for (const r of OTHER_ONLY) expect(v.verdicts.stepVerdicts[v.stepOf(r).id]).toBeUndefined();
    expect([v.verdicts.confirmedSteps, v.verdicts.countedSteps]).toEqual([COUNTED_MAIN - 1, COUNTED_MAIN]);
    expect(run.list.flows[0]).toMatchObject({ stepCount: ALL_REFS.length, confirmedSteps: COUNTED_MAIN - 1, countedSteps: COUNTED_MAIN, status: "latest" });
  });

  it("R128: the session layer and the cause line", async () => {
    const run = await runShop();
    const flow = expectCompleted(run);
    const v = views(run.graph!);

    // 4: the lookup is outside the flow; the sed read matches the parser step; web and api steps were never seen
    const act = (seq: number) => flow.activities.find((a) => a.seq === seq);
    expect(act(1)).toMatchObject({ kind: "external", stepId: null, verdict: null });
    expect(act(2)).toMatchObject({ kind: "read", stepId: v.stepOf("parse").id, verdict: "match" });
    expect(v.stepOf("parse").sessionSeen).toBe(true);
    const unseen = ["screen", "sendWeb", "epPay", "requireUser", "rateLimit", "requireAdmin", "orderPay", "sendPay", "epSub", "subRenew", "sendSub"];
    expect(unseen.filter((r) => v.stepOf(r).sessionSeen)).toEqual([]);

    // 5: the cause line is the line before the edit, matched to the gateway-response.ts edit of the stored snapshot
    expect(flow.debug).not.toBeNull();
    expect(flow.debug!.errorStepId).toBe(v.stepOf("parse").id);
    expect(flow.debug!.symptom).toMatchObject({ requestPath: "/orders/42/pay", activitySeq: 1 });
    expect(flow.debug!.causes).toHaveLength(1);
    const cause = flow.debug!.causes[0]!;
    expect(cause).toMatchObject({ stepId: v.stepOf("parse").id, activitySeqs: [3], verdict: { confirmed: true } });
    expect(cause.line).toEqual({ kind: "edit", fileEditIndex: expect.any(Number), beforeLine: run.causeBeforeLine });
    if (cause.line.kind !== "edit") throw new Error("unreachable");
    const db = new DatabaseSync(dataDirPaths(t.home).db, { readOnly: true });
    try {
      const row = db.prepare("SELECT session_snapshot_json FROM analysis_runs WHERE id = ?").get(run.runId) as { session_snapshot_json: string };
      const snap = JSON.parse(row.session_snapshot_json) as SessionRead;
      expect(snap.fileEdits[cause.line.fileEditIndex]!.path).toBe(join(run.shop.worker, "src/gateway-response.ts"));
      expect(snap.fileEdits[cause.line.fileEditIndex]!.source).toBe("checkpoint");
    } finally {
      db.close();
    }
  });

  it("R128: code status is same everywhere right after the run and changed only for the edited worker file afterwards", async () => {
    const run = await runShop();
    const flow = expectCompleted(run);
    const status = () => run.get<CodeStatusResponse>(`/api/flows/${run.flowId}/code-status`);

    const first = await status();
    expect(first.comparedWithDefault).toBe(false);
    expect(first.files.filter((f) => f.state !== "same")).toEqual([]);
    const byRepo = (files: CodeStatusResponse["files"]) => new Set(files.map((f) => f.repoKey));
    expect(byRepo(first.files).size).toBe(3); // web, api and worker
    const keyOf = (ref: string) => flow.steps.find((x) => x.ref === ref)!.node!.repoKey;
    expect([...byRepo(first.files)].sort()).toEqual([keyOf("screen"), keyOf("epPay"), keyOf("parse")].sort());
    expect(first.files.map((f) => f.path)).toEqual(expect.arrayContaining(["src/pages/checkout.tsx", "src/routes/orders.ts", "src/gateway-response.ts", "src/actions/index.ts"]));

    // the owner changes the fix a little (same copy): that file is changed, the rest stays same
    const file = join(run.shop.worker, "src/gateway-response.ts");
    writeFileSync(file, readFileSync(file, "utf8").replace("approved: true", "approved: true, via: 'gateway'"));
    const second = await status();
    expect(second.comparedWithDefault).toBe(false);
    expect(second.files.filter((f) => f.state === "changed").map((f) => `${f.repoKey}:${f.path}`)).toEqual([`${keyOf("parse")}:src/gateway-response.ts`]);
    expect(second.files.filter((f) => f.state !== "changed" && f.state !== "same")).toEqual([]);
    expect(second.files).toHaveLength(first.files.length);
  });

  it("R128: when the payment side's boundary fails, action:paymentRequested is unconfirmed in the main scope while the steps after it stay confirmed and the subscription boundary is stored as confirmed", async () => {
    // The claimed evidence line is the last line of the file, far from the send.
    const run = await runShop({ payBoundaryLine: (_send, last) => last });
    const flow = expectCompleted(run);
    const v = views(run.graph!);

    expect(v.linkOf("sendPay", "action").verdict).toEqual({ confirmed: false, reason: "evidence_outside_from" });
    expect(v.linkOf("sendPay", "action").evidence).toBeNull();
    expect(v.linkOf("sendSub", "action").verdict).toEqual({ confirmed: true });
    // the node itself and the steps after it are judged by their own place and their own incoming link
    expect(v.stepOf("action").node!.verdict).toEqual({ confirmed: true });
    expect(v.linkOf("action", "handler").verdict).toEqual({ confirmed: true });
    expect(v.linkOf("handler", "charge").verdict).toEqual({ confirmed: true });
    expect(v.linkOf("charge", "parse").verdict).toEqual({ confirmed: true });

    expect(v.verdicts.scope).toBe("main");
    expect(v.verdictRefs(false)).toEqual(["action", "filters", "requireAdmin"]);
    expect(v.verdictRefs(true)).toEqual(["charge", "epPay", "handler", "orderPay", "parse", "rateLimit", "requireUser", "screen", "sendPay", "sendWeb"]);
    expect([v.verdicts.confirmedSteps, v.verdicts.countedSteps]).toEqual([COUNTED_MAIN - 2, COUNTED_MAIN]);
    expect(run.list.flows[0]).toMatchObject({ confirmedSteps: COUNTED_MAIN - 2, countedSteps: COUNTED_MAIN });
    expect(flow.entries.find((e) => e.stepId === v.stepOf("screen").id)).toMatchObject({ role: "main", basisVerdict: "accepted" });

    // the stored observations of the two boundaries: one run, two map links, two verdicts
    const db = new DatabaseSync(dataDirPaths(t.home).db, { readOnly: true });
    try {
      const rows = db
        .prepare(
          `SELECT f.locator AS locator, o.verdict AS verdict, o.reason AS reason
             FROM link_observations o
             JOIN map_links l ON l.id = o.link_id
             JOIN map_nodes f ON f.id = l.from_node_id
            WHERE o.run_id = ? AND l.kind = 'boundary' AND f.kind = 'send' AND f.locator LIKE 'send:action:%'`,
        )
        .all(run.runId) as { locator: string; verdict: string; reason: string | null }[];
      const byLocator = Object.fromEntries(rows.map((r) => [r.locator.split("#")[1], [r.verdict, r.reason]]));
      expect(byLocator).toEqual({
        "OrderService.pay": ["unconfirmed", "evidence_outside_from"],
        "SubscriptionService.renew": ["confirmed", null],
      });
    } finally {
      db.close();
    }
  });
});
