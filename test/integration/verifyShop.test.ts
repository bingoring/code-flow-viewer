import { describe, it, expect, afterEach } from "vitest";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { runShop as startShop, type ShopRun } from "../helpers/shopRun";
import { dataDirPaths } from "../../src/server/dataDir";
import type { CodeStatusResponse, FlowGraph, FlowGraphResponse, SessionRead, StatusResponse } from "../../src/shared/api";

// R128: the examples/shop scenario (domain-model §12, items 1 to 6) through the whole path: a session file, code
// preparation, the fake analyzer, merge, verify, store and the HTTP API, with real git repos and a real file edit.

let current: ShopRun | null = null;
afterEach(async () => {
  await current?.stop();
  current = null;
});
const runShop = async (opts?: Parameters<typeof startShop>[0]): Promise<ShopRun> => (current = await startShop(opts));

/** The run's database, for what the API does not show. */
async function openDb(run: ShopRun): Promise<DatabaseSync> {
  const { dataDir } = await run.get<StatusResponse>("/api/status");
  return new DatabaseSync(dataDirPaths(dirname(dataDir)).db, { readOnly: true });
}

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
  "screen", "sendWeb", "epPay", "filters", "siteCheck", "requestId", "requireUser", "rateLimit", "requireAdmin", "orderPay", "sendPay",
  "action", "handler", "charge", "parse", "epSub", "subRenew", "sendSub",
].sort();

// Steps reachable from the payment entry (the main path). The group step is in the scope but not counted.
const MAIN_SCOPE = ["screen", "sendWeb", "epPay", "filters", "siteCheck", "requestId", "requireUser", "rateLimit", "requireAdmin", "orderPay", "sendPay", "action", "handler", "charge", "parse"].sort();
const COUNTED_MAIN = MAIN_SCOPE.length - 1; // 14 steps without the group
const OTHER_ONLY = ["epSub", "subRenew", "sendSub"];

function expectCompleted(run: ShopRun): FlowGraph {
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
      siteCheck: "src/app.ts#app.use#1",
      requestId: "src/app.ts#app.use#2",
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
    expect(["siteCheck", "requestId", "requireUser", "rateLimit", "requireAdmin"].map((r) => v.stepOf(r).child)).toEqual([0, 1, 2, 3, 4].map((order) => ({ groupStepId: v.stepOf("filters").id, order })));
    expect(v.stepOf("parse").isError).toBe(true);
    const edges = flow.links.map((l) => `${v.refOf.get(l.fromStepId)}>${v.refOf.get(l.toStepId)}:${l.kind}`).sort();
    expect(edges).toEqual(
      [
        "screen>sendWeb:call", "sendWeb>epPay:boundary", "epPay>siteCheck:register", "epPay>requestId:register", "epPay>requireUser:register", "epPay>rateLimit:register",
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
    // R340: the filters without a name of the app that mounts the router
    expect(v.linkOf("epPay", "siteCheck").verdict).toEqual({ confirmed: true });
    expect(v.linkOf("epPay", "requestId").verdict).toEqual({ confirmed: true });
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
    const unseen = ["screen", "sendWeb", "epPay", "siteCheck", "requestId", "requireUser", "rateLimit", "requireAdmin", "orderPay", "sendPay", "epSub", "subRenew", "sendSub"];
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
    const db = await openDb(run);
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
    expect(v.verdictRefs(true)).toEqual(["charge", "epPay", "handler", "orderPay", "parse", "rateLimit", "requestId", "requireUser", "screen", "sendPay", "sendWeb", "siteCheck"]);
    expect([v.verdicts.confirmedSteps, v.verdicts.countedSteps]).toEqual([COUNTED_MAIN - 2, COUNTED_MAIN]);
    expect(run.list.flows[0]).toMatchObject({ confirmedSteps: COUNTED_MAIN - 2, countedSteps: COUNTED_MAIN });
    expect(flow.entries.find((e) => e.stepId === v.stepOf("screen").id)).toMatchObject({ role: "main", basisVerdict: "accepted" });

    // the stored observations of the two boundaries: one run, two map links, two verdicts
    const db = await openDb(run);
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
