import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { CodeReader } from "../../../src/server/verify/codeReader";
import { claimedEvidence, findNearLine, verifyLink, type LinkClaim, type LinkVerdict } from "../../../src/server/verify/links";
import { verifyNode } from "../../../src/server/verify/nodes";
import type { VerifiedNode } from "../../../src/server/verify/types";
import { NODE_KINDS, type LinkKey, type LinkKind, type NodeKind } from "../../../src/shared/analyzerSchema";
import { nodeKey, type Needle } from "../../../src/shared/locator";
import type { ReasonCode } from "../../../src/shared/verdicts";
import { materializeShop } from "../../helpers/exampleRepos";
import { scratch } from "../../helpers/scratch";

const s = scratch();
afterAll(() => s.cleanup());

const name = (text: string): Needle => ({ text, kind: "name" });

describe("findNearLine", () => {
  const anywhere = () => true;
  /** Nine lines where the given ones hold `hit`. */
  const nine = (...hits: number[]): string[] => Array.from({ length: 9 }, (_, i) => (hits.includes(i + 1) ? "hit" : "-"));
  const find = (lines: string[], claimed: number, placeOk: (j: number) => boolean = anywhere) =>
    findNearLine(lines, claimed, placeOk, (j) => lines[j - 1]!, [name("hit")]);

  it("R117: distances 0, 1 and 2 pass on both sides and 3 fails", () => {
    for (const claimed of [3, 4, 5, 6, 7]) expect(find(nine(5), claimed)).toEqual({ line: 5 });
    expect(find(nine(5), 2)).toEqual({ fail: "string" });
    expect(find(nine(5), 8)).toEqual({ fail: "string" });
  });
  it("R117: the nearest line wins and the earlier one at the same distance", () => {
    expect(find(nine(3, 4, 5, 6, 7), 5)).toEqual({ line: 5 });
    expect(find(nine(3, 4, 6, 7), 5)).toEqual({ line: 4 });
    expect(find(nine(3, 6, 7), 5)).toEqual({ line: 6 });
    expect(find(nine(3, 7), 5)).toEqual({ line: 3 });
  });
  it("R117: no candidate in place is a place failure, even when the string is there", () => {
    expect(find(nine(5), 5, () => false)).toEqual({ fail: "place" });
  });
  it("R117: a candidate in place without the string is a string failure", () => {
    expect(find(nine(5), 5, (j) => j === 6)).toEqual({ fail: "string" });
  });
  it("R117: a line out of place is skipped for a farther line in place", () => {
    expect(find(nine(5, 7), 5, (j) => j >= 6)).toEqual({ line: 7 });
  });
  it("R117: candidates stay inside the file", () => {
    const asked: number[] = [];
    const lines = ["hit", "-"];
    const near = (claimed: number) =>
      findNearLine(lines, claimed, (j) => asked.push(j) > 0, (j) => lines[j - 1]!, [name("nope")]);
    expect(near(1)).toEqual({ fail: "string" });
    expect(near(4)).toEqual({ fail: "string" });
    expect(near(5)).toEqual({ fail: "place" });
    expect(asked.every((j) => j === 1 || j === 2)).toBe(true);
  });
  it("R117: every needle must be in the text of one candidate", () => {
    const lines = ["a", "b", "a b"];
    const near = (claimed: number, upTo: number) =>
      findNearLine(lines, claimed, (j) => j <= upTo, (j) => lines[j - 1]!, [name("a"), name("b")]);
    expect(near(1, 2)).toEqual({ fail: "string" });
    expect(near(1, 3)).toEqual({ line: 3 });
  });
  it("R117: text and needles may depend on the candidate line", () => {
    const lines = ["x.use(a)", "x.get(", "  '/p', b)"];
    const near = (n: string) =>
      findNearLine(lines, 2, () => true, (j) => (j >= 2 ? lines.slice(1).join("\n") : lines[0]!), (j) => (j >= 2 ? [name(n), name("get")] : [name(n)]));
    expect(near("b")).toEqual({ line: 2 });
    expect(near("a")).toEqual({ line: 1 });
  });
  it("R114: an empty needle list never passes; place is still judged first", () => {
    expect(findNearLine(["a"], 1, () => true, () => "a", [])).toEqual({ fail: "string" });
    expect(findNearLine(["a"], 1, () => true, () => "a", () => [])).toEqual({ fail: "string" });
    expect(findNearLine(["a"], 1, () => false, () => "a", [])).toEqual({ fail: "place" });
  });
});

describe("verifyLink", () => {
  let shop: { web: string; api: string; worker: string };
  let reader: CodeReader;
  let pathIssues: Set<string>;
  beforeAll(() => {
    shop = materializeShop(s.realDir("links-shop-"));
  });
  const shopRoots = () => new Map([["web", shop.web], ["api", shop.api], ["worker", shop.worker]]);
  beforeEach(() => {
    reader = new CodeReader(shopRoots());
    pathIssues = new Set();
  });

  /** Points the reader at scratch repos: { repoKey: { path: lines } }. */
  const useRepos = (repos: Record<string, Record<string, string[]>>): void => {
    const roots = new Map<string, string>();
    for (const [key, files] of Object.entries(repos)) {
      const dir = s.realDir("links-f-");
      for (const [f, lines] of Object.entries(files)) {
        mkdirSync(dirname(join(dir, f)), { recursive: true });
        writeFileSync(join(dir, f), `${lines.join("\n")}\n`);
      }
      roots.set(key, dir);
    }
    reader = new CodeReader(roots);
  };

  /** A node judged by the real verifyNode, so `verdict` and `registrationEnd` are honest. */
  const node = async (repoKey: string, kind: NodeKind, locator: string, path: string, lineStart: number, lineEnd = lineStart): Promise<VerifiedNode> => ({
    key: nodeKey(repoKey, kind, locator),
    repoKey,
    kind,
    locator,
    name: locator,
    path,
    lineStart,
    lineEnd,
    inputs: [],
    outputs: [], role: null, notes: [],
    ...(await verifyNode({ node: { repo: repoKey, kind, locator, path, lineStart, lineEnd } }, reader, new Set())),
  });
  /** For checks that an honest confirmed node can never reach: the same node with its verdict forced to confirmed. */
  const forced = (n: VerifiedNode): VerifiedNode => ({ ...n, verdict: { confirmed: true } });

  const at = (repo: string, path: string, line: number) => ({ repo, path, line });
  const link = (kind: LinkKind, evidence: LinkClaim["evidence"] = [], linkKey?: LinkKey): LinkClaim => ({ kind, evidence, ...(linkKey ? { linkKey } : {}) });
  const judge = (l: LinkClaim, from: VerifiedNode, to: VerifiedNode): Promise<LinkVerdict> => verifyLink(l, from, to, reader, pathIssues);

  type At = ReturnType<typeof at>;
  const found = (e: At) => ({ repoKey: e.repo, path: e.path, line: e.line });
  /** Confirmed; `e` is the line used, `claimed` the line the analyzer wrote. */
  const ok = (e: At | null, claimed: number | null = e?.line ?? null): LinkVerdict => ({ verdict: { confirmed: true }, evidence: e && found(e), claimedLine: claimed });
  const no = (reason: ReasonCode, claimed: number | null, e: At | null = null): LinkVerdict => ({ verdict: { confirmed: false, reason }, evidence: e && found(e), claimedLine: claimed });

  const ORDERS = "src/routes/orders.ts";
  const ADMIN = "src/routes/admin.ts";
  const REPORTS = "src/routes/reports.ts";
  const SERVICE = "src/orders/service.ts";
  const CHECKOUT = "src/pages/checkout.tsx";
  const TABLE = "src/actions/index.ts";
  const orders = (line: number) => at("api", ORDERS, line);
  const reports = (line: number) => at("api", REPORTS, line);
  const service = (line: number) => at("api", SERVICE, line);
  const checkout = (line: number) => at("web", CHECKOUT, line);

  const payRoute = () => node("api", "endpoint", "POST /orders/:id/pay", ORDERS, 10, 13);
  const deleteRoute = () => node("api", "endpoint", "DELETE /orders/:id", ORDERS, 15, 18);
  const statsRoute = () => node("api", "endpoint", "GET /admin/stats", ADMIN, 9, 11);
  const dailyRoute = () => node("api", "endpoint", "GET /reports/daily/:day", REPORTS, 13, 18);
  const exportRoute = () => node("api", "endpoint", "POST /reports/:id/export", REPORTS, 20, 25);
  const payFn = () => node("api", "function", `${SERVICE}#OrderService.pay`, SERVICE, 5, 7);
  const cancelFn = () => node("api", "function", `${SERVICE}#OrderService.cancel`, SERVICE, 9, 11);
  const paySend = () => node("api", "send", `send:action:paymentRequested@${SERVICE}#OrderService.pay`, SERVICE, 5, 7);
  const checkoutScreen = () => node("web", "screen", "screen:/checkout", CHECKOUT, 9, 18);
  const submitSend = () => node("web", "send", `send:http:POST /orders/:id/pay@${CHECKOUT}#submitPayment`, CHECKOUT, 4, 7);
  const filter = (symbol: string) => node("api", "filter", `src/middleware/auth.ts#${symbol}`, "src/middleware/auth.ts", symbol === "requireUser" ? 4 : 12, symbol === "requireUser" ? 10 : 18);
  const rateLimit = () => node("api", "filter", "src/middleware/rateLimit.ts#rateLimit", "src/middleware/rateLimit.ts", 6, 15);
  const payAction = () => node("worker", "queue_action", "action:paymentRequested", TABLE, 5);
  const refundAction = () => node("worker", "queue_action", "action:refundRequested", TABLE, 5);
  const payHandler = () => node("worker", "function", "src/actions/payment.ts#handlePaymentRequested", "src/actions/payment.ts", 5, 8);
  const PAY_KEY: LinkKey = { type: "action", value: "paymentRequested" };
  const HTTP_KEY: LinkKey = { type: "http", value: "POST /orders/:id/pay" };

  /** The from node of the broken variants: its range starts one line late, so the location check fails. */
  const brokenPayRoute = () => node("api", "endpoint", "POST /orders/:id/pay", ORDERS, 11, 13);

  describe("call", () => {
    it("R118: a call is confirmed by the callee's last name inside the from range", async () => {
      expect(await judge(link("call", [orders(11)]), await payRoute(), await payFn())).toEqual(ok(orders(11)));
      expect(await judge(link("call", [at("worker", "src/actions/payment.ts", 6)]), await payHandler(), await node("worker", "external_call", "src/gateway.ts#PaymentGateway.charge@http:pay.example.com", "src/gateway.ts", 5, 10))).toEqual(
        ok(at("worker", "src/actions/payment.ts", 6)),
      );
      expect(await judge(link("call", [reports(16)]), await dailyRoute(), await node("api", "db_query", "src/reports/repo.ts#ReportRepo.find@db:daily_reports", "src/reports/repo.ts", 5, 7))).toEqual(ok(reports(16)));
    });

    it("R118: a call to a send looks for the symbol after #, not for the link key strings", async () => {
      expect(await judge(link("call", [checkout(14)]), await checkoutScreen(), await submitSend())).toEqual(ok(checkout(14)));
    });

    it("R117: the claimed line may be two lines off, not three", async () => {
      expect(await judge(link("call", [orders(13)]), await payRoute(), await payFn())).toEqual(ok(orders(11), 13));
      expect(await judge(link("call", [orders(14)]), await payRoute(), await payFn())).toEqual(no("string_missing", 14));
    });

    it("R118: the registration statement is not part of the from range", async () => {
      // Line 10 holds `requireUser` as a name, but it is a registration there, not a call.
      const user = await node("api", "function", "src/middleware/auth.ts#requireUser", "src/middleware/auth.ts", 4, 10);
      expect(await judge(link("call", [orders(10)]), await payRoute(), user)).toEqual(no("string_missing", 10));
      expect(await judge(link("call", [orders(10)]), await payRoute(), await payFn())).toEqual(ok(orders(11), 10));
      expect(await judge(link("call", [orders(8)]), await payRoute(), await payFn())).toEqual(no("evidence_outside_from", 8));
    });

    it("R118: string_missing when a line is in range, evidence_outside_from when none is", async () => {
      expect(await judge(link("call", [orders(10)]), await payRoute(), await cancelFn())).toEqual(no("string_missing", 10));
      expect(await judge(link("call", [orders(16)]), await payRoute(), await cancelFn())).toEqual(no("evidence_outside_from", 16));
      expect(await judge(link("call", [orders(9999)]), await payRoute(), await payFn())).toEqual(no("evidence_outside_from", 9999));
    });

    it("R118: the range of a from node without a registration statement is used whole", async () => {
      useRepos({ w: { "src/a.tsx": ["export const load = () => fetchAll();", "export const Home = () => <a onClick={fetchAll} />;", "router.get('/x', (req, res) => fetchAll());"] } });
      const to = await node("w", "function", "src/a.tsx#fetchAll", "src/a.tsx", 1);
      expect(await judge(link("call", [at("w", "src/a.tsx", 1)]), await node("w", "function", "src/a.tsx#load", "src/a.tsx", 1), to)).toEqual(ok(at("w", "src/a.tsx", 1)));
      expect(await judge(link("call", [at("w", "src/a.tsx", 2)]), await node("w", "screen", "screen:Home", "src/a.tsx", 2), to)).toEqual(ok(at("w", "src/a.tsx", 2)));
      // A one-line route is all registration statement: nothing is left for a call.
      expect(await judge(link("call", [at("w", "src/a.tsx", 3)]), await node("w", "endpoint", "GET /x", "src/a.tsx", 3), to)).toEqual(no("evidence_outside_from", 3));
    });

    it("R118: the from node's own definition is not a call to a callee of the same name", async () => {
      const gatewayPay = () => node("api", "function", "src/gateway.ts#PaymentGateway.pay", "src/gateway.ts", 1);
      expect(await judge(link("call", [service(5)]), await payFn(), await gatewayPay())).toEqual(no("string_missing", 5));
      // The same for the send inside it: that link is a contain link, not a call.
      expect(await judge(link("call", [service(5)]), await payFn(), await paySend())).toEqual(no("string_missing", 5));
      const oneLine = async (text: string, symbol = "pay") => {
        useRepos({ api: { "src/a.ts": [text] } });
        return judge(link("call", [at("api", "src/a.ts", 1)]), await node("api", "function", `src/a.ts#${symbol}`, "src/a.ts", 1), await gatewayPay());
      };
      const yes = ok(at("api", "src/a.ts", 1));
      expect(await oneLine("const pay = (id) => gateway.pay(id);")).toEqual(yes);
      expect(await oneLine("const pay = (id) => gateway.charge(id);")).toEqual(no("string_missing", 1));
      // The name of an assigned function is a definition too.
      expect(await oneLine("exports.pay = async function pay(id) {")).toEqual(no("string_missing", 1));
      expect(await oneLine("exports.pay = function* pay(id) {")).toEqual(no("string_missing", 1));
      expect(await oneLine("exports.pay = function *pay(id) {")).toEqual(no("string_missing", 1));
      expect(await oneLine("exports.pay = function pay(id) { return gateway.pay(id); }")).toEqual(yes);
      expect(await oneLine("exports.pay = wrap(function (id) { return gateway.pay(id); })")).toEqual(yes);
      // The definition is found by identifier boundaries: `payload` is not it.
      expect(await oneLine("const payload = 1, pay = (id) => send(payload);")).toEqual(no("string_missing", 1));
      // Only the from node's own name is taken out.
      expect(await oneLine("const settle = (id) => gateway.pay(id);", "settle")).toEqual(yes);
    });

    it("R118: the own name is taken out of the first line of the range only", async () => {
      useRepos({ api: { "src/a.ts": ["function pay(id) {", "  return gateway.pay(id);", "}"] } });
      const from = await node("api", "function", "src/a.ts#pay", "src/a.ts", 1, 3);
      const to = await node("api", "function", "src/gateway.ts#PaymentGateway.pay", "src/gateway.ts", 1);
      for (const claimed of [1, 2]) expect(await judge(link("call", [at("api", "src/a.ts", claimed)]), from, to)).toEqual(ok(at("api", "src/a.ts", 2), claimed));
    });

    it("R118: nothing after a registration statement that closes itself belongs to the start point", async () => {
      const called = async (lines: string[], callee: string, line: number, locator = "GET /x") => {
        useRepos({ w: { "src/r.ts": lines } });
        const from = await node("w", "endpoint", locator, "src/r.ts", 1, lines.length);
        expect(from.verdict.confirmed).toBe(true);
        return judge(link("call", [at("w", "src/r.ts", line)]), from, await node("w", "function", `src/svc.ts#${callee}`, "src/svc.ts", 1));
      };
      const outside = no("evidence_outside_from", 2);
      const routes = ["r.post('/:id/pay', requireUser, pay);", "r.delete('/:id', requireAdmin, cancel);", "r.get('/:id', show);"];
      expect(await called(routes, "cancel", 2, "POST /orders/:id/pay")).toEqual(outside);
      expect(await called(routes.map((l) => l.slice(0, -1)), "cancel", 2, "POST /orders/:id/pay")).toEqual(outside);
      // A one-line handler: closed by `);`, or by the next route.
      expect(await called(["r.get('/x', (req, res) => svc.list());", "svc.warm();"], "warm", 2)).toEqual(outside);
      expect(await called(["r.get('/x', (req, res) => svc.list())", "r.get('/y', (req, res) => svc.warm())"], "warm", 2)).toEqual(outside);
      // A handler that opens its body is not closed by a line that starts with the router variable.
      const open = ["r.get('/x', async (req, res) => {", "  r.touch(req);", "  svc.list();", "});"];
      expect(await called(open, "touch", 2)).toEqual(ok(at("w", "src/r.ts", 2)));
      expect(await called(open, "list", 3)).toEqual(ok(at("w", "src/r.ts", 3)));
    });

    it("R118: calls from the body of an endpoint whose path is not in its registration", async () => {
      useRepos({
        w: {
          "src/routes/orders.ts": ["router.get('/', requireUser, async (req, res) => {", "  res.json(await orderService.list());", "});"],
          "src/orders.controller.ts": ["  @UseGuards(JwtAuthGuard)", "  @Get('daily')", "  daily() {", "    return this.orders.listDaily();", "  }"],
          "app/api/orders/[id]/pay/route.ts": ["export async function POST(", "  req: Request,", "  { params }: { params: { id: string } },", ") {", "  await orderService.pay(params.id);", "}"],
          "src/pages/api/orders.ts": ["export default async function handler(req, res) {", "  if (req.method === 'POST') await orderService.create(req.body);", "}"],
        },
      });
      const called = async (locator: string, path: string, last: number, callee: string, line: number) => {
        const from = await node("w", "endpoint", locator, path, 1, last);
        expect([path, from.verdict]).toEqual([path, { confirmed: true }]);
        return (await judge(link("call", [at("w", path, line)]), from, await node("w", "function", `src/orders/service.ts#OrderService.${callee}`, "src/orders/service.ts", 1))).verdict.confirmed;
      };
      const rows = [
        ["GET /orders", "src/routes/orders.ts", 3, "list", 2],
        ["GET /orders/daily", "src/orders.controller.ts", 5, "listDaily", 4],
        ["POST /api/orders/:id/pay", "app/api/orders/[id]/pay/route.ts", 6, "pay", 5],
        ["POST /api/orders", "src/pages/api/orders.ts", 3, "create", 2],
      ] as const;
      for (const [locator, path, last, callee, line] of rows) {
        expect([path, await called(locator, path, last, callee, line)]).toEqual([path, true]);
        expect([path, await called(locator, path, last, "refund", line)]).toEqual([path, false]);
      }
    });

    it("R118: evidence in another file is evidence_outside_from", async () => {
      expect(await judge(link("call", [at("api", "src/routes/subscriptions.ts", 11)]), await payRoute(), await payFn())).toEqual(no("evidence_outside_from", 11));
    });

    it("R118: the same path and line in another repo is evidence_outside_from", async () => {
      const lines = ["function a() {", "  b();", "}"];
      useRepos({ one: { "src/a.ts": lines }, two: { "src/a.ts": lines } });
      const from = await node("one", "function", "src/a.ts#a", "src/a.ts", 1, 3);
      const to = await node("one", "function", "src/b.ts#b", "src/b.ts", 1);
      expect(await judge(link("call", [at("one", "src/a.ts", 2)]), from, to)).toEqual(ok(at("one", "src/a.ts", 2)));
      expect(await judge(link("call", [at("two", "src/a.ts", 2)]), from, to)).toEqual(no("evidence_outside_from", 2));
    });

    it("R118: an unconfirmed from node is from_unconfirmed", async () => {
      expect(await judge(link("call", [orders(11)]), await brokenPayRoute(), await payFn())).toEqual(no("from_unconfirmed", 11));
    });

    it("R118: no evidence is no_evidence and only the first of several is used", async () => {
      expect(await judge(link("call"), await payRoute(), await payFn())).toEqual(no("no_evidence", null));
      expect(await judge(link("call", [orders(11), orders(16)]), await payRoute(), await payFn())).toEqual(ok(orders(11)));
      expect(await judge(link("call", [orders(16), orders(11)]), await payRoute(), await payFn())).toEqual(no("evidence_outside_from", 16));
    });

    it("R118, R362: a call to a screen looks for its receiving-side strings, and none leads to an endpoint", async () => {
      useRepos({
        w: {
          "src/a.tsx": ["function a() {", "  client.get('/stats');", "  x();", "  x();", "  fetch('/stats');", "  x();", "  x();", "  navigate('/checkout');", "  x();", "  x();", "  render(<CheckoutPage />);", "}"],
        },
      });
      const from = await node("w", "function", "src/a.tsx#a", "src/a.tsx", 1, 12);
      const line = (n: number) => at("w", "src/a.tsx", n);
      const stats = await node("w", "endpoint", "GET /stats", "src/r.ts", 1);
      expect(await judge(link("call", [line(2)]), from, stats)).toEqual(no("link_kind_mismatch", 2));
      expect(await judge(link("call", [line(8)]), from, await node("w", "screen", "screen:/checkout", "src/c.tsx", 1))).toEqual(ok(line(8)));
      expect(await judge(link("call", [line(11)]), from, await node("w", "screen", "screen:CheckoutPage", "src/c.tsx", 1))).toEqual(ok(line(11)));
    });

    it("R362: a call to a cron start point is no link: the function that it runs is called", async () => {
      useRepos({ w: { "src/a.ts": ["function a() {", "  scheduler.trigger('nightlyClean');", "  x();", "  x();", "  x();", "}"] } });
      const from = await node("w", "function", "src/a.ts#a", "src/a.ts", 1, 6);
      const cron = await node("w", "cron", "cron:nightlyClean", "src/jobs.ts", 1);
      expect(await judge(link("call", [at("w", "src/a.ts", 2)]), from, cron)).toEqual(no("link_kind_mismatch", 2));
      expect(await judge(link("call", [at("w", "src/a.ts", 5)]), from, cron)).toEqual(no("link_kind_mismatch", 5));
    });

    it("R114: nothing to look for is string_missing, after the place check", async () => {
      const home = await node("web", "screen", "screen:/", "src/pages/index.tsx", 1);
      expect(await judge(link("call", [checkout(14)]), await checkoutScreen(), home)).toEqual(no("string_missing", 14));
      const invalid = await node("api", "function", "no-file-slot", SERVICE, 5, 7);
      expect(await judge(link("call", [orders(11)]), await payRoute(), invalid)).toEqual(no("string_missing", 11));
      expect(await judge(link("call", [orders(16)]), await payRoute(), invalid)).toEqual(no("evidence_outside_from", 16));
    });

    it("R118: a send inside an unnamed handler has no name to call", async () => {
      useRepos({ w: { "src/a.ts": ["function a() {", "  log('POST /orders/:id/pay');", "  updated();", "}"] } });
      const from = await node("w", "function", "src/a.ts#a", "src/a.ts", 1, 4);
      const send = (symbol: string) => node("w", "send", `send:action:x@src/r.ts#${symbol}`, "src/r.ts", 1);
      expect(await judge(link("call", [at("w", "src/a.ts", 2)]), from, await send("POST /orders/:id/pay"))).toEqual(no("string_missing", 2));
      expect(await judge(link("call", [at("w", "src/a.ts", 3)]), from, await send("socket:order.updated"))).toEqual(no("string_missing", 3));
      expect(await judge(link("call", [at("w", "src/a.ts", 3)]), from, await send("updated"))).toEqual(ok(at("w", "src/a.ts", 3)));
    });

    it("R113: a module-import line is never evidence", async () => {
      useRepos({ w: { "src/a.ts": ["function a() {", "  const { pay } = require('./pay');", "  return 1;", "}"] } });
      const from = await node("w", "function", "src/a.ts#a", "src/a.ts", 1, 4);
      expect(await judge(link("call", [at("w", "src/a.ts", 2)]), from, await node("w", "function", "src/pay.ts#pay", "src/pay.ts", 1))).toEqual(no("string_missing", 2));
    });

    it("R118: evidence outside the from file is judged without reading it", async () => {
      const call = [await payRoute(), await payFn()] as const;
      const register = [await payRoute(), await filter("requireUser")] as const;
      const boundary = [await paySend(), await payAction()] as const;
      const reads: string[] = [];
      reader = new CodeReader(shopRoots(), { onDiskRead: (p) => reads.push(p) });
      const outside = "../example-web/src/pages/checkout.tsx";
      pathIssues.add(`api\0${outside}`);
      // R108: a path with an issue keeps its own reason in every row.
      for (const path of [outside, `./${outside}`]) {
        expect(await judge(link("call", [at("api", path, 5)]), ...call)).toEqual(no("path_outside_copy", 5));
        expect(await judge(link("register", [at("api", path, 5)]), ...register)).toEqual(no("path_outside_copy", 5));
        expect(await judge(link("boundary", [at("api", path, 5)], PAY_KEY), ...boundary)).toEqual(no("path_outside_copy", 5));
      }
      // The issue belongs to one repo.
      expect(await judge(link("call", [at("web", outside, 5)]), ...call)).toEqual(no("evidence_outside_from", 5));
      // Another file: the place code of the row, whether the file is there or not.
      for (const path of ["src/app.ts", "src/routes/none.ts"]) {
        expect(await judge(link("call", [at("api", path, 5)]), ...call)).toEqual(no("evidence_outside_from", 5));
        expect(await judge(link("register", [at("web", path, 5)]), ...register)).toEqual(no("registration_misplaced", 5));
        expect(await judge(link("boundary", [at("api", path, 5)], PAY_KEY), ...boundary)).toEqual(no("evidence_outside_from", 5));
      }
      expect(await judge(link("call", [at("nope", ORDERS, 11)]), ...call)).toEqual(no("evidence_outside_from", 11));
      expect(reads).toEqual([]);
      expect(reader.fileStates()).toEqual([]);
      // 2-7: a filter may stand in another file of the same repo, so that file is read (mounts.test.ts).
      expect(await judge(link("register", [at("api", "src/app.ts", 5)]), ...register)).toEqual(no("registration_misplaced", 5));
      expect(await judge(link("register", [at("api", "src/routes/none.ts", 5)]), ...register)).toEqual(no("file_missing", 5));
    });

    it("R111: a from file that can no longer be read gives the reader's reason", async () => {
      // One run reads a file once, so only another reader can disagree with a confirmed from node.
      const from = await payRoute();
      const to = await payFn();
      useRepos({ api: {} });
      expect(await judge(link("call", [orders(11)]), from, to)).toEqual(no("file_missing", 11));
    });

    it("R108: a leading ./ of the evidence path is ignored", async () => {
      expect(await judge(link("call", [at("api", `./${ORDERS}`, 11)]), await payRoute(), await payFn())).toEqual(ok(orders(11)));
    });
  });

  describe("filter registration", () => {
    it("R118: a filter in the registration statement is confirmed there", async () => {
      expect(await judge(link("register", [orders(10)]), await payRoute(), await filter("requireUser"))).toEqual(ok(orders(10)));
      expect(await judge(link("register", [orders(10)]), await payRoute(), await rateLimit())).toEqual(ok(orders(10)));
      expect(await judge(link("register", [orders(8)]), await payRoute(), await rateLimit())).toEqual(ok(orders(10), 8));
      expect(await judge(link("register", [orders(13)]), await payRoute(), await rateLimit())).toEqual(no("registration_misplaced", 13));
    });

    it("R118: the statement is searched as a whole, so the filter may be on another line than the method", async () => {
      useRepos({ w: { "src/r.ts": ["router.post(", "  '/:id/pay',", "  requireUser,", "  async (req, res) => {", "    audit();", "  },", ");"] } });
      const from = await node("w", "endpoint", "POST /orders/:id/pay", "src/r.ts", 1, 7);
      const user = await node("w", "filter", "src/auth.ts#requireUser", "src/auth.ts", 1);
      for (const n of [1, 3, 4]) expect(await judge(link("register", [at("w", "src/r.ts", n)]), from, user)).toEqual(ok(at("w", "src/r.ts", n)));
      // The handler body is not in the statement.
      const audit = await node("w", "filter", "src/audit.ts#audit", "src/audit.ts", 1);
      expect(await judge(link("register", [at("w", "src/r.ts", 5)]), from, audit)).toEqual(no("string_missing", 5));
    });

    it("R113: a filter named like a path piece is not in the statement", async () => {
      expect(await judge(link("register", [orders(10)]), await payRoute(), await node("api", "filter", "src/middleware/pay.ts#pay", "src/middleware/pay.ts", 1))).toEqual(no("string_missing", 10));
    });

    it("R118: in the statement only the filter name is searched: the start point's own path may be elsewhere", async () => {
      useRepos({
        w: {
          "src/routes/orders.ts": ["router.use(requireUser);", "router.get('/', rateLimit, async (req, res) => {", "  res.json([]);", "});"],
          "src/orders.controller.ts": ["@Controller('orders')", "export class OrdersController {", "  @Post()", "  @UseGuards(JwtAuthGuard)", "  create(@Body() body: OrderDto) {", "    return this.orders.create(body);", "  }", "}"],
          "app/api/orders/route.ts": ["export const POST = withAuth(async (req) => {", "  return Response.json({});", "});"],
        },
      });
      const filterOf = (name: string) => node("w", "filter", `src/auth.ts#${name}`, "src/auth.ts", 1);
      const judged = async (from: VerifiedNode, name: string, line: number) => {
        expect(from.verdict.confirmed).toBe(true);
        return judge(link("register", [at("w", from.path, line)]), from, await filterOf(name));
      };
      const list = await node("w", "endpoint", "GET /orders", "src/routes/orders.ts", 2, 4);
      expect(await judged(list, "rateLimit", 2)).toEqual(ok(at("w", "src/routes/orders.ts", 2)));
      expect(await judged(list, "requireUser", 1)).toEqual(ok(at("w", "src/routes/orders.ts", 1)));
      expect(await judged(list, "requireAdmin", 2)).toEqual(no("string_missing", 2));
      const create = await node("w", "endpoint", "POST /orders", "src/orders.controller.ts", 3, 7);
      expect(await judged(create, "JwtAuthGuard", 4)).toEqual(ok(at("w", "src/orders.controller.ts", 4)));
      expect(await judged(create, "RolesGuard", 4)).toEqual(no("string_missing", 4));
      const post = await node("w", "endpoint", "POST /api/orders", "app/api/orders/route.ts", 1, 3);
      expect(await judged(post, "withAuth", 1)).toEqual(ok(at("w", "app/api/orders/route.ts", 1)));
      expect(await judged(post, "withQuota", 1)).toEqual(no("string_missing", 1));
    });

    it("R118: a .use( line of the same router before the statement is confirmed", async () => {
      const admin = (n: number) => at("api", ADMIN, n);
      expect(await judge(link("register", [admin(7)]), await statsRoute(), await filter("requireAdmin"))).toEqual(ok(admin(7)));
      expect(await judge(link("register", [admin(9)]), await statsRoute(), await filter("requireAdmin"))).toEqual(ok(admin(7), 9));
      expect(await judge(link("register", [admin(10)]), await statsRoute(), await filter("requireAdmin"))).toEqual(no("string_missing", 10));
      expect(await judge(link("register", [admin(7)]), await statsRoute(), await filter("requireUser"))).toEqual(no("string_missing", 7));
    });

    it("R118 (2-7): a .use( line that hangs on a condition without braces is out of place", async () => {
      const verdictOf = async (...lines: string[]) => {
        useRepos({ w: { "src/r.ts": [...lines, "r.get('/daily', async (req, res) => {", "});"] } });
        const from = await node("w", "endpoint", "GET /daily", "src/r.ts", lines.length + 1, lines.length + 2);
        return judge(link("register", [at("w", "src/r.ts", lines.length)]), from, await node("w", "filter", "src/auth.ts#guard", "src/auth.ts", 1));
      };
      expect((await verdictOf("if (strict)", "  r.use(guard);")).verdict.confirmed).toBe(false);
      expect((await verdictOf("const secure = () =>", "  r.use(guard);")).verdict.confirmed).toBe(false);
      expect(await verdictOf("setup();", "r.use(guard);")).toEqual(ok(at("w", "src/r.ts", 2)));
    });

    it("R118: a .use( path must be a leading part of the route string in the statement", async () => {
      expect(await judge(link("register", [reports(10)]), await dailyRoute(), await filter("requireAdmin"))).toEqual(ok(reports(10)));
      expect(await judge(link("register", [reports(10)]), await exportRoute(), await filter("requireAdmin"))).toEqual(no("registration_misplaced", 10));
    });

    it("R118: the .use( path is compared piece by piece", async () => {
      const verdictOf = async (useArgs: string, route: string) => {
        useRepos({ w: { "src/r.ts": [`r.use(${useArgs});`, "", "", `r.get(${route}, async (req, res) => {`, "});"] } });
        const from = await node("w", "endpoint", `GET /x${/^["'`](?:\$\{BASE\})?(\/.*)["'`]$/.exec(route)?.[1] ?? "/:id"}`, "src/r.ts", 4, 5);
        return judge(link("register", [at("w", "src/r.ts", 1)]), from, await node("w", "filter", "src/auth.ts#guard", "src/auth.ts", 1));
      };
      const yes = ok(at("w", "src/r.ts", 1));
      const misplaced = no("registration_misplaced", 1);
      expect(await verdictOf("'/daily', guard", "'/daily/:day'")).toEqual(yes);
      expect(await verdictOf('"/daily/", guard', "`/daily/:day`")).toEqual(yes);
      expect(await verdictOf("'/', guard", "'/daily/:day'")).toEqual(yes);
      expect(await verdictOf("'/daily/:day', guard", "'/daily/:day'")).toEqual(yes);
      expect(await verdictOf("'/daily', guard", "'/dailyx/:day'")).toEqual(misplaced);
      expect(await verdictOf("'/dailyx', guard", "'/daily/:day'")).toEqual(misplaced);
      expect(await verdictOf("'/daily/:day/more', guard", "'/daily/:day'")).toEqual(misplaced);
      expect(await verdictOf("'/day', guard", "'/daily/day/:id'")).toEqual(misplaced);
      // A comment in front does not hide the path.
      expect(await verdictOf("/* all days */ '/daily', guard", "'/daily/:day'")).toEqual(yes);
      expect(await verdictOf("/* other */ '/other', guard", "'/daily/:day'")).toEqual(misplaced);
      // No route string to compare with: the endpoint itself is not confirmed.
      expect(await verdictOf("'/daily', guard", "ROUTE")).toEqual(no("from_unconfirmed", 1));
      // A first argument that is not a string literal has no path to compare.
      expect(await verdictOf("guard", "'/daily/:day'")).toEqual(yes);
      expect(await verdictOf("BASE, guard", "'/daily/:day'")).toEqual(yes);
      expect(await verdictOf("guard('/other')", "'/daily/:day'")).toEqual(yes);
    });

    it("R118: a .use( path that cannot be compared is misplaced, an array of filters has no path", async () => {
      const verdictOf = async (useArgs: string, route = "'/daily/:day'") => {
        useRepos({ w: { "src/r.ts": [`r.use(${useArgs});`, "", "", `r.get(${route}, async (req, res) => {`, "});"] } });
        const from = await node("w", "endpoint", `GET /x${/^["'`](?:\$\{BASE\})?(\/.*)["'`]$/.exec(route)?.[1] ?? "/:id"}`, "src/r.ts", 4, 5);
        return judge(link("register", [at("w", "src/r.ts", 1)]), from, await node("w", "filter", "src/auth.ts#guard", "src/auth.ts", 1));
      };
      const yes = ok(at("w", "src/r.ts", 1));
      const misplaced = no("registration_misplaced", 1);
      // A regex.
      expect(await verdictOf("/^\\/daily/, guard")).toEqual(misplaced);
      // A template with a value in it, even when the route is written the same way.
      expect(await verdictOf("`${BASE}/daily`, guard", "`${BASE}/daily/:day`")).toEqual(misplaced);
      expect(await verdictOf("`/daily/${DAY}`, guard", "`/daily/${DAY}`")).toEqual(misplaced);
      expect(await verdictOf("`/daily`, guard")).toEqual(yes);
      expect(await verdictOf("'/${x}', guard", "'/${x}/:id'")).toEqual(yes);
      // An array that starts with a path, also with this very path.
      for (const first of ["'/daily'", '"/daily"', "`/daily`", "/daily/", " /* p */ '/other'"]) expect(await verdictOf(`[${first}, '/b'], guard`)).toEqual(misplaced);
      // An array of filters.
      expect(await verdictOf("[guard, rateLimit]")).toEqual(yes);
      expect(await verdictOf("[ rateLimit, guard ]")).toEqual(yes);
      // The first argument is on a later line; the comment is not it.
      expect(await verdictOf("// guard")).toEqual(misplaced);
    });

    it("R118: the .use( line must be of the router variable that starts the statement", async () => {
      expect(await judge(link("register", [reports(11)]), await exportRoute(), await filter("requireUser"))).toEqual(no("registration_misplaced", 11));
      // `r` is a prefix of `reportsRouter` but not the same variable.
      useRepos({ w: { "src/r.ts": ["r.use(guard);", "", "", "reportsRouter.get('/a', async (req, res) => {", "});"] } });
      const from = await node("w", "endpoint", "GET /a", "src/r.ts", 4, 5);
      expect(await judge(link("register", [at("w", "src/r.ts", 1)]), from, await node("w", "filter", "src/auth.ts#guard", "src/auth.ts", 1))).toEqual(no("registration_misplaced", 1));
    });

    it("R115: the next one-line route is not part of the statement", async () => {
      const routes = ["r.post('/:id/pay', requireUser, pay);", "r.delete('/:id', requireAdmin, cancel);", "r.get('/:id', show);"];
      for (const lines of [routes, routes.map((l) => l.slice(0, -1))]) {
        useRepos({ w: { "src/r.ts": lines } });
        const from = await node("w", "endpoint", "POST /orders/:id/pay", "src/r.ts", 1, 3);
        expect(from).toMatchObject({ verdict: { confirmed: true }, registrationEnd: 1 });
        for (const n of [1, 2]) {
          expect(await judge(link("register", [at("w", "src/r.ts", n)]), from, await node("w", "filter", "src/auth.ts#requireAdmin", "src/auth.ts", 1))).toEqual(no("string_missing", n));
        }
        expect(await judge(link("register", [at("w", "src/r.ts", 1)]), from, await node("w", "filter", "src/auth.ts#requireUser", "src/auth.ts", 1))).toEqual(ok(at("w", "src/r.ts", 1)));
        expect(await judge(link("register"), from, await node("w", "function", "src/h.ts#cancel", "src/h.ts", 1))).toEqual(no("not_in_registration", null));
      }
    });

    it("R118: a .use( line in the same function covers the route, one in another function does not", async () => {
      const guard = () => node("w", "filter", "src/auth.ts#guard", "src/auth.ts", 1);
      const judged = async (lines: string[], use: number, route: number) => {
        useRepos({ w: { "src/r.ts": lines } });
        const from = await node("w", "endpoint", "GET /x", "src/r.ts", route, route + 1);
        expect(from.verdict.confirmed).toBe(true);
        return judge(link("register", [at("w", "src/r.ts", use)]), from, await guard());
      };
      const open = "function publicRoutes(router) {";
      const route = ["  router.get('/x', async (req, res) => {", "  });", "}"];
      expect(await judged([open, "  router.use(guard);", "", "    // deeper", "  x();", ...route], 2, 6)).toEqual(ok(at("w", "src/r.ts", 2)));
      expect(await judged(["function adminRoutes(router) {", "  router.use(guard);", "}", open, ...route], 2, 5)).toEqual(no("registration_misplaced", 2));
      // R342 (2-12): the brackets tell, not the indentation: a line at the edge does not leave the function.
      expect(await judged([open, "  router.use(guard);", "const y = require('./y');", "", ...route], 2, 5)).toEqual(ok(at("w", "src/r.ts", 2)));
    });

    it("R118: inside a class the router is `this.router`, and only that member's .use( covers its routes", async () => {
      const judged = async (use: string, route = "    this.router.get('/daily', async (req, res) => {") => {
        useRepos({ w: { "src/r.ts": ["class ReportRoutes {", "  constructor() {", `    ${use}`, "", "", route, "    });", "  }", "}"] } });
        const from = await node("w", "endpoint", "GET /reports/daily", "src/r.ts", 6, 7);
        return judge(link("register", [at("w", "src/r.ts", 3)]), from, await node("w", "filter", "src/auth.ts#guard", "src/auth.ts", 1));
      };
      const yes = ok(at("w", "src/r.ts", 3));
      const misplaced = no("registration_misplaced", 3);
      expect(await judged("this.router.use(guard);")).toEqual(yes);
      expect(await judged("this.router.use('/daily', guard);")).toEqual(yes);
      expect(await judged("this.router.use('/weekly', guard);")).toEqual(misplaced);
      for (const other of ["this.adminRouter.use(guard);", "router.use(guard);", "this.use(guard);"]) expect([other, await judged(other)]).toEqual([other, misplaced]);
      expect(await judged("this.router.use(guard);", "    router.get('/daily', async (req, res) => {")).toEqual(misplaced);
    });

    it("R115: a multi-line route of `this.router` keeps its filters and its body", async () => {
      const lines = ["    this.router.post(", "      '/:id/pay',", "      this.requireUser,", "      async (req, res) => {", "        await this.orders.pay(req.params.id);", "      },", "    );"];
      useRepos({ w: { "src/r.ts": lines } });
      const from = await node("w", "endpoint", "POST /orders/:id/pay", "src/r.ts", 1, 7);
      expect(from).toMatchObject({ verdict: { confirmed: true }, registrationEnd: 4 });
      expect(await judge(link("register", [at("w", "src/r.ts", 3)]), from, await node("w", "filter", "src/auth.ts#requireUser", "src/auth.ts", 1))).toEqual(ok(at("w", "src/r.ts", 3)));
      expect(await judge(link("call", [at("w", "src/r.ts", 5)]), from, await node("w", "function", "src/o.ts#OrderService.pay", "src/o.ts", 1))).toEqual(ok(at("w", "src/r.ts", 5)));
      expect(await judge(link("call", [at("w", "src/r.ts", 3)]), from, await node("w", "function", "src/auth.ts#requireUser", "src/auth.ts", 1))).toEqual(no("string_missing", 3));
    });

    it("R118: a .use( line of many comments is read in linear time", async () => {
      const comments = "/**/".repeat(40);
      const timed = async (use: string) => {
        useRepos({ w: { "src/r.ts": [use, "", "", "r.get('/daily', async (req, res) => {", "});"] } });
        const from = await node("w", "endpoint", "GET /daily", "src/r.ts", 4, 5);
        const guard = await node("w", "filter", "src/auth.ts#guard", "src/auth.ts", 1);
        const claim = link("register", [at("w", "src/r.ts", 1)]);
        await reader.read("w", "src/r.ts");
        const start = performance.now();
        const verdict = await judge(claim, from, guard);
        expect(performance.now() - start).toBeLessThan(100);
        return verdict;
      };
      // U+2028 ends a line for a regular expression: `.` does not match it.
      expect(await timed(`r.use(${comments}x\u2028, guard);`)).toEqual(ok(at("w", "src/r.ts", 1)));
      expect(await timed(`r.use([${comments}x\u2028, guard]);`)).toEqual(ok(at("w", "src/r.ts", 1)));
      expect(await timed(`r.use([${comments}'/daily'], guard);`)).toEqual(no("registration_misplaced", 1));
      // The slash of a comment is not a regular expression.
      expect(await timed("r.use([/* all routes */ guard, rateLimit]);")).toEqual(ok(at("w", "src/r.ts", 1)));
    });

    it("R118: the .use( path is compared with the first argument of the registration only", async () => {
      const verdictOf = async (args: string, use = "'/reports', guard") => {
        useRepos({ w: { "src/r.ts": [`r.use(${use});`, "", "", `r.get${args}, async (req, res) => {`, "});"] } });
        const from = await node("w", "endpoint", `GET /x${/['"](\/\w+\/:id)/.exec(args)?.[1] ?? "/:id"}`, "src/r.ts", 4, 5);
        return judge(link("register", [at("w", "src/r.ts", 1)]), from, await node("w", "filter", "src/auth.ts#guard", "src/auth.ts", 1));
      };
      const yes = ok(at("w", "src/r.ts", 1));
      const misplaced = no("registration_misplaced", 1);
      expect(await verdictOf("(ROUTES.daily, can('/reports')")).toEqual(no("from_unconfirmed", 1));
      expect(await verdictOf("('/daily/:id', can('/reports')")).toEqual(misplaced);
      expect(await verdictOf("('/reports/:id', can('/other')")).toEqual(yes);
      expect(await verdictOf("(/* list */ '/reports/:id'")).toEqual(yes);
      // A string in the type arguments is not the path.
      expect(await verdictOf("<{ kind: '/reports' }>('/other/:id'")).toEqual(misplaced);
      expect(await verdictOf("<{ kind: '/other' }>('/reports/:id'")).toEqual(yes);
    });

    it("R118: the .use( line must start its line and come before the statement", async () => {
      useRepos({
        w: { "src/r.ts": ["if (strict) router.use(guard);", "", "", "router.get('/a', async (req, res) => {", "  a();", "  b();", "});", "router.use(guard);", "  router.use(late);"] },
      });
      const from = await node("w", "endpoint", "GET /a", "src/r.ts", 4, 7);
      const guard = await node("w", "filter", "src/auth.ts#guard", "src/auth.ts", 1);
      expect(await judge(link("register", [at("w", "src/r.ts", 1)]), from, guard)).toEqual(no("registration_misplaced", 1));
      expect(await judge(link("register", [at("w", "src/r.ts", 8)]), from, guard)).toEqual(no("registration_misplaced", 8));
    });

    it("R118: evidence in another file or repo is registration_misplaced in both branches", async () => {
      // subscriptions.ts line 9 is a registration line with requireUser; admin.ts line 7 is a .use( line.
      expect(await judge(link("register", [at("api", "src/routes/subscriptions.ts", 10)]), await payRoute(), await filter("requireUser"))).toEqual(no("registration_misplaced", 10));
      const lines = ["router.use(guard);", "", "", "router.get('/a', check, async (req, res) => {", "});"];
      useRepos({ one: { "src/r.ts": lines }, two: { "src/r.ts": lines } });
      const from = await node("one", "endpoint", "GET /a", "src/r.ts", 4, 5);
      const guard = await node("one", "filter", "src/auth.ts#guard", "src/auth.ts", 1);
      const check = await node("one", "filter", "src/auth.ts#check", "src/auth.ts", 1);
      expect(await judge(link("register", [at("one", "src/r.ts", 1)]), from, guard)).toEqual(ok(at("one", "src/r.ts", 1)));
      expect(await judge(link("register", [at("two", "src/r.ts", 1)]), from, guard)).toEqual(no("registration_misplaced", 1));
      expect(await judge(link("register", [at("two", "src/r.ts", 4)]), from, check)).toEqual(no("registration_misplaced", 4));
    });

    it("R118: requireAdmin claimed on the pay route is never confirmed (domain-model 12.4)", async () => {
      const from = await payRoute();
      const admin = await filter("requireAdmin");
      // The pay registration statement does not have it.
      expect(await judge(link("register", [orders(10)]), from, admin)).toEqual(no("string_missing", 10));
      // router.use(requireAdmin) of another file.
      expect(await judge(link("register", [at("api", ADMIN, 7)]), from, admin)).toEqual(no("registration_misplaced", 7));
      // router.delete('/:id', requireAdmin, ...) of the same file.
      expect(await judge(link("register", [orders(15)]), from, admin)).toEqual(no("registration_misplaced", 15));
      // The DELETE route itself does have it.
      expect(await judge(link("register", [orders(15)]), await deleteRoute(), admin)).toEqual(ok(orders(15)));
    });

    it("R118: a start point without a registration statement has no place for a filter", async () => {
      useRepos({ w: { "src/h.tsx": ["export function Home() { return guard(1); }"] } });
      const from = await node("w", "screen", "screen:Home", "src/h.tsx", 1);
      expect(await judge(link("register", [at("w", "src/h.tsx", 1)]), from, await node("w", "filter", "src/auth.ts#guard", "src/auth.ts", 1))).toEqual(no("registration_misplaced", 1));
    });

    it("R118: no evidence, an unconfirmed from node and an invalid filter locator", async () => {
      expect(await judge(link("register"), await payRoute(), await filter("requireUser"))).toEqual(no("no_evidence", null));
      expect(await judge(link("register", [orders(10)]), await brokenPayRoute(), await filter("requireUser"))).toEqual(no("from_unconfirmed", 10));
      // The start point's own strings alone never confirm a filter without a name.
      expect(await judge(link("register", [orders(10)]), await payRoute(), await node("api", "filter", "requireUser", "src/middleware/auth.ts", 4, 10))).toEqual(no("string_missing", 10));
    });
  });

  describe("a queue action registered by its file name (2-7)", () => {
    it("R118: it leads the calls in its body, takes the boundary from its sender and registers a handler it exports by name", async () => {
      useRepos({
        w: {
          "src/consumers/refundRequested.ts": ["export default async function ({ orderId }) {", "  const order = await orders.load(orderId);", "  await refundPayment(order);", "}"],
          "src/consumers/pointsEarned.ts": ["async function earn(msg) {", "  await points.add(msg);", "}", "", "export default earn;", "", "function audit(msg) {", "  logEvent(msg);", "}"],
          "src/refund.ts": ["export async function refundPayment(order) {", "  return gateway.refund(order.id);", "}"],
          "src/log.ts": ["export function logEvent(msg) {", "  console.log(msg);", "}"],
        },
        a: { "src/orders.ts": ["export async function cancelOrder(id) {", "  await queue.publish({ type: 'refundRequested', orderId: id });", "}"] },
      });
      const refund = await node("w", "queue_action", "action:refundRequested", "src/consumers/refundRequested.ts", 1, 4);
      const pay = await node("w", "function", "src/refund.ts#refundPayment", "src/refund.ts", 1, 3);
      expect(await judge(link("call", [at("w", "src/consumers/refundRequested.ts", 3)]), refund, pay)).toEqual(ok(at("w", "src/consumers/refundRequested.ts", 3)));
      const send = await node("a", "send", "send:action:refundRequested@src/orders.ts#cancelOrder", "src/orders.ts", 2);
      const key = { type: "action" as const, value: "refundRequested" };
      expect(await judge(link("boundary", [at("a", "src/orders.ts", 2)], key), send, refund)).toEqual(ok(at("a", "src/orders.ts", 2)));
      const points = await node("w", "queue_action", "action:pointsEarned", "src/consumers/pointsEarned.ts", 5);
      const earn = await node("w", "function", "src/consumers/pointsEarned.ts#earn", "src/consumers/pointsEarned.ts", 1, 3);
      expect(await judge(link("register"), points, earn)).toEqual(ok(null));
      // The export line closes the statement: the lines after it are neither handlers nor the start point's body.
      const wide = await node("w", "queue_action", "action:pointsEarned", "src/consumers/pointsEarned.ts", 5, 9);
      const audit = await node("w", "function", "src/consumers/pointsEarned.ts#audit", "src/consumers/pointsEarned.ts", 7, 9);
      expect(await judge(link("register"), wide, audit)).toEqual(no("not_in_registration", null));
      expect(await judge(link("register"), wide, earn)).toEqual(ok(null));
      const log = await node("w", "function", "src/log.ts#logEvent", "src/log.ts", 1, 3);
      expect(await judge(link("call", [at("w", "src/consumers/pointsEarned.ts", 8)]), wide, log)).toEqual(no("evidence_outside_from", 8));
    });
  });

  describe("handler registration", () => {
    it("R118: the handler name in the registration statement confirms it, and evidence is ignored", async () => {
      expect(await judge(link("register"), await payAction(), await payHandler())).toEqual(ok(null));
      expect(await judge(link("register", [at("nope", "src/none.ts", 99)]), await payAction(), await payHandler())).toEqual(ok(null));
    });

    it("R118: a handler that runs a query or an outside call is registered like a function, and evidence is ignored", async () => {
      useRepos({ w: { "src/r.ts": ["router.get('/daily', requireUser, findDaily);", "router.post('/:id/export', exportReport);"], "src/reports.ts": ["export async function findDaily(req, res) {", "  res.json(await db.select().from(dailyReports));", "}", "export async function exportReport(req, res) {", "  await fetch('https://files.example.com');", "}"] } });
      const query = await node("w", "db_query", "src/reports.ts#findDaily@db:dailyReports", "src/reports.ts", 1, 3);
      const outside = await node("w", "external_call", "src/reports.ts#exportReport@http:files.example.com", "src/reports.ts", 4, 6);
      const daily = await node("w", "endpoint", "GET /reports/daily", "src/r.ts", 1);
      const exported = await node("w", "endpoint", "POST /reports/:id/export", "src/r.ts", 2);
      const wrong = [at("nope", "src/none.ts", 99)];
      for (const evidence of [[], wrong]) {
        expect(await judge(link("register", evidence), daily, query)).toEqual(ok(null));
        expect(await judge(link("register", evidence), exported, outside)).toEqual(ok(null));
        expect(await judge(link("register", evidence), daily, outside)).toEqual(no("not_in_registration", null));
        expect(await judge(link("register", evidence), exported, query)).toEqual(no("not_in_registration", null));
      }
    });

    it("R118: a name that is not in the statement is not_in_registration", async () => {
      const other = await node("worker", "function", "src/worker.ts#handleMessage", "src/worker.ts", 5, 8);
      expect(await judge(link("register", [at("worker", TABLE, 5)]), await payAction(), other)).toEqual(no("not_in_registration", null));
      // `cancel` is in the handler body (line 16), not in the statement (line 15).
      expect(await judge(link("register"), await deleteRoute(), await cancelFn())).toEqual(no("not_in_registration", null));
    });

    it("R118: in a table only the value of the own key is the handler", async () => {
      const refundHandler = () => node("worker", "function", "src/actions/payment.ts#handleRefundRequested", "src/actions/payment.ts", 10, 12);
      const missing = no("not_in_registration", null);
      expect(await judge(link("register"), await payAction(), await payHandler())).toEqual(ok(null));
      expect(await judge(link("register"), await payAction(), await refundHandler())).toEqual(missing);
      expect(await judge(link("register"), await refundAction(), await refundHandler())).toEqual(ok(null));
      expect(await judge(link("register"), await refundAction(), await payHandler())).toEqual(missing);
    });

    it("R118: the own key and the next key may be plain, quoted or computed", async () => {
      const handled = async (line: string, handler: string, locator = "action:pay", kind: NodeKind = "queue_action") => {
        const lines = line.split("\n");
        useRepos({ w: { "src/t.ts": lines } });
        const from = await node("w", kind, locator, "src/t.ts", 1, lines.length);
        expect(from.verdict.confirmed).toBe(true);
        return (await judge(link("register"), from, await node("w", "function", `src/h.ts#${handler}`, "src/h.ts", 1))).verdict.confirmed;
      };
      for (const own of ["pay", "'pay'", '"pay"', "`pay`", "['pay']", "[`pay`]"]) {
        expect([own, await handled(`const t = { ship: onShip, ${own}: onPay, refund: onRefund };`, "onPay")]).toEqual([own, true]);
        expect([own, await handled(`const t = { ship: onShip, ${own}: onPay, refund: onRefund };`, "onShip")]).toEqual([own, false]);
        expect([own, await handled(`const t = { ship: onShip, ${own}: onPay, refund: onRefund };`, "onRefund")]).toEqual([own, false]);
      }
      for (const next of ["'refund'", '"refund"', "`refund`", "[REFUND]", "['refund']", "/* r */ refund", "404"]) {
        expect([next, await handled(`const t = { pay: onPay, ${next}: onRefund };`, "onRefund")]).toEqual([next, false]);
      }
      expect(await handled("pay: onPay, // money\nrefund: onRefund,", "onRefund")).toBe(false);
      // The key itself is not the handler.
      expect(await handled("const t = { pay: other.handle };", "pay")).toBe(false);
      // A key that only contains the name is another key.
      expect(await handled("const t = { 'pay:late': onLate, pay: onPay };", "onLate")).toBe(false);
      expect(await handled("const t = { 'pay:late': onLate, pay: onPay };", "onPay")).toBe(true);
      // Every kind that registers by name.
      expect(await handled("const t = { ship: onShip, 'order.paid': onPaid };", "onShip", "socket:order.paid", "socket_event")).toBe(false);
      expect(await handled("const t = { ship: onShip, nightly: onNight };", "onShip", "cron:nightly", "cron")).toBe(false);
      // Not a key: the whole statement is searched.
      expect(await handled("socket.on('pay', onPay);", "onPay", "socket:pay", "socket_event")).toBe(true);
      expect(await handled("add({ handler: onPay, name: 'pay' });", "onPay")).toBe(true);
      expect(await handled("add({ name: 'pay', handler: onPay });", "onPay")).toBe(true);
    });

    it("R118: the handler may be on a later line of the statement", async () => {
      useRepos({ w: { "src/r.ts": ["r.post(", "  '/:id/pay',", "  requireUser,", "  create,", ");"] } });
      expect(await judge(link("register"), await node("w", "endpoint", "POST /:id/pay", "src/r.ts", 1, 5), await node("w", "function", "src/h.ts#create", "src/h.ts", 1))).toEqual(ok(null));
    });

    it("R113: a handler named like a path piece is not in the statement", async () => {
      useRepos({ w: { "src/r.ts": ["r.post('/:id/pay', create, async (req, res) => {", "});", "r.post('/:id/pay', pay);"] } });
      const pay = await node("w", "function", "src/h.ts#pay", "src/h.ts", 1);
      expect(await judge(link("register"), await node("w", "endpoint", "POST /:id/pay", "src/r.ts", 1, 2), pay)).toEqual(no("not_in_registration", null));
      expect(await judge(link("register"), await node("w", "endpoint", "POST /:id/pay", "src/r.ts", 3), pay)).toEqual(ok(null));
    });

    it("R113: an import line inside the statement does not register a handler", async () => {
      useRepos({ w: { "src/t.ts": ["import { handlePay } from './pay';", "export const actions = {", "};"] } });
      const from = await node("w", "queue_action", "action:actions", "src/t.ts", 1, 3);
      expect(from).toMatchObject({ verdict: { confirmed: true }, registrationEnd: 2 });
      expect(await judge(link("register"), from, await node("w", "function", "src/pay.ts#handlePay", "src/pay.ts", 1))).toEqual(no("not_in_registration", null));
    });

    it("R118: a start point without a registration statement registers nothing", async () => {
      const screen = await node("web", "screen", "screen:CheckoutPage", CHECKOUT, 9, 18);
      const page = await node("web", "function", `${CHECKOUT}#CheckoutPage`, CHECKOUT, 9, 18);
      expect(await judge(link("register"), screen, page)).toEqual(no("not_in_registration", null));
    });

    it("R118: an unconfirmed from node is from_unconfirmed; R114: no name to look for is string_missing", async () => {
      expect(await judge(link("register"), await node("worker", "queue_action", "action:chargeBack", TABLE, 5), await payHandler())).toEqual(no("from_unconfirmed", null));
      expect(await judge(link("register"), await payAction(), await node("worker", "function", "handlePaymentRequested", "src/actions/payment.ts", 5, 8))).toEqual(no("string_missing", null));
    });
  });

  describe("contain", () => {
    it("R118: a send inside the function of its symbol is contained, and evidence is ignored", async () => {
      expect(await judge(link("contain"), await payFn(), await paySend())).toEqual(ok(null));
      expect(await judge(link("contain", [at("nope", "src/none.ts", 99)]), await payFn(), await paySend())).toEqual(ok(null));
    });

    it("R118: contain does not ask for a confirmed send", async () => {
      const unknown = await node("api", "send", `send:action:unknownAction@${SERVICE}#OrderService.pay`, SERVICE, 6);
      expect(unknown.verdict.confirmed).toBe(false);
      expect(await judge(link("contain"), await payFn(), unknown)).toEqual(ok(null));
    });

    it("R118: the send must be in the same file and repo", async () => {
      const lines = ["function a() {", "  queue.send({ action: 'x' });", "}"];
      useRepos({ one: { "src/a.ts": lines, "src/b.ts": lines }, two: { "src/a.ts": lines } });
      const from = await node("one", "function", "src/a.ts#a", "src/a.ts", 1, 3);
      const send = (repo: string, file: string) => node(repo, "send", `send:action:x@${file}#a`, file, 1, 3);
      expect(await judge(link("contain"), from, await send("one", "src/a.ts"))).toEqual(ok(null));
      expect(await judge(link("contain"), from, await send("one", "src/b.ts"))).toEqual(no("evidence_outside_from", null));
      expect(await judge(link("contain"), from, await send("two", "src/a.ts"))).toEqual(no("evidence_outside_from", null));
    });

    it("R118: the send locator must name the from file", async () => {
      const send = (file: string) => node("api", "send", `send:action:paymentRequested@${file}#OrderService.pay`, SERVICE, 6);
      expect(await judge(link("contain"), await payFn(), await send(SERVICE))).toEqual(ok(null));
      expect(await judge(link("contain"), await payFn(), await send(`./${SERVICE}`))).toEqual(ok(null));
      expect(await judge(link("contain"), await payFn(), await send("src/subscriptions/service.ts"))).toEqual(no("evidence_outside_from", null));
      // And the other way round: the locator names the file, the send was claimed in another one.
      const elsewhere = await node("api", "send", `send:action:paymentRequested@${SERVICE}#OrderService.pay`, "src/subscriptions/service.ts", 6);
      expect(await judge(link("contain"), await payFn(), elsewhere)).toEqual(no("evidence_outside_from", null));
    });

    it("R118: the symbol slot must be the from symbol", async () => {
      const other = await node("api", "send", `send:action:refundRequested@${SERVICE}#OrderService.pay`, SERVICE, 10);
      expect(await judge(link("contain"), await cancelFn(), other)).toEqual(no("evidence_outside_from", null));
      // The whole symbol path counts, not only its last name.
      const lastOnly = await node("api", "send", `send:action:refundRequested@${SERVICE}#cancel`, SERVICE, 10);
      expect(await judge(link("contain"), await cancelFn(), lastOnly)).toEqual(no("evidence_outside_from", null));
      expect(await judge(link("contain"), await cancelFn(), await node("api", "send", "send:bad", SERVICE, 10))).toEqual(no("evidence_outside_from", null));
    });

    it("R118: the send range must be inside the from range", async () => {
      const send = (start: number, end: number) => node("api", "send", `send:action:paymentRequested@${SERVICE}#OrderService.pay`, SERVICE, start, end);
      expect(await judge(link("contain"), await payFn(), await send(6, 6))).toEqual(ok(null));
      expect(await judge(link("contain"), await payFn(), await send(4, 7))).toEqual(no("evidence_outside_from", null));
      expect(await judge(link("contain"), await payFn(), await send(5, 8))).toEqual(no("evidence_outside_from", null));
    });

    it("R118: a start point contains a send by its own locator, outside its registration statement", async () => {
      useRepos({ w: { "src/r.ts": ["router.post('/:id/pay', async (req, res) => {", "  await queue.send({ action: 'x' });", "});"] } });
      const send = (start: number, end: number, symbol = "POST /orders/:id/pay") => node("w", "send", `send:action:x@src/r.ts#${symbol}`, "src/r.ts", start, end);
      const from = await node("w", "endpoint", "post  /orders/:id/pay", "src/r.ts", 1, 3);
      expect(await judge(link("contain"), from, await send(2, 2))).toEqual(ok(null));
      expect(await judge(link("contain"), from, await send(2, 3, "Post /orders/:id/pay"))).toEqual(ok(null));
      expect(await judge(link("contain"), from, await send(1, 3))).toEqual(no("evidence_outside_from", null));
      expect(await judge(link("contain"), from, await send(2, 2, "POST /orders/:id/cancel"))).toEqual(no("evidence_outside_from", null));
    });

    it("R118: a start point whose registration statement closes itself contains nothing", async () => {
      const contained = async (first: string, second: string) => {
        useRepos({ w: { "src/r.ts": [first, second] } });
        const from = await node("w", "endpoint", "GET /x", "src/r.ts", 1, 2);
        expect(from.verdict.confirmed).toBe(true);
        return judge(link("contain"), from, await node("w", "send", "send:action:a@src/r.ts#GET /x", "src/r.ts", 2));
      };
      expect(await contained("r.get('/x', list);", "queue.send({ action: 'a' });")).toEqual(no("evidence_outside_from", null));
      expect(await contained("r.get('/x', list)", "r.send({ action: 'a' })")).toEqual(no("evidence_outside_from", null));
      expect(await contained("r.get('/x', () => {", "  r.send({ action: 'a' }); });")).toEqual(ok(null));
    });

    it("R118: an unconfirmed from node is from_unconfirmed", async () => {
      expect(await judge(link("contain"), await node("api", "function", `${SERVICE}#OrderService.pay`, SERVICE, 6, 7), await paySend())).toEqual(no("from_unconfirmed", null));
    });
  });

  describe("boundary", () => {
    it("R118: action and http boundaries are confirmed on both sides", async () => {
      expect(await judge(link("boundary", [service(6)], PAY_KEY), await paySend(), await payAction())).toEqual(ok(service(6)));
      expect(await judge(link("boundary", [checkout(5)], HTTP_KEY), await submitSend(), await payRoute())).toEqual(ok(checkout(5)));
      expect(await judge(link("boundary", [checkout(7)], HTTP_KEY), await submitSend(), await payRoute())).toEqual(ok(checkout(5), 7));
    });

    it("R118: a socket boundary is confirmed on both sides", async () => {
      useRepos({ w: { "src/s.ts": ["function push() {", "  io.emit('order.updated', 1);", "}", "socket.on('order.updated', (m) => {", "});"] } });
      const from = await node("w", "send", "send:socket:order.updated@src/s.ts#push", "src/s.ts", 1, 3);
      const to = await node("w", "socket_event", "socket:order.updated", "src/s.ts", 4, 5);
      expect(await judge(link("boundary", [at("w", "src/s.ts", 2)], { type: "socket", value: "order.updated" }), from, to)).toEqual(ok(at("w", "src/s.ts", 2)));
    });

    it("R118: without linkKey or without evidence it is no_evidence", async () => {
      expect(await judge(link("boundary", [service(6)]), await paySend(), await payAction())).toEqual(no("no_evidence", 6));
      expect(await judge(link("boundary", [], PAY_KEY), await paySend(), await payAction())).toEqual(no("no_evidence", null));
    });

    it("R118: the linkKey type must fit the to kind", async () => {
      const at6 = [service(6)];
      expect(await judge(link("boundary", at6, PAY_KEY), await paySend(), await payRoute())).toEqual(no("link_kind_mismatch", 6));
      expect(await judge(link("boundary", at6, HTTP_KEY), await paySend(), await payAction())).toEqual(no("link_kind_mismatch", 6));
      expect(await judge(link("boundary", at6, { type: "socket", value: "paymentRequested" }), await paySend(), await payAction())).toEqual(no("link_kind_mismatch", 6));
      const cron = await node("worker", "cron", "cron:paymentRequested", TABLE, 5);
      const screen = await node("worker", "screen", "screen:paymentRequested", TABLE, 5);
      for (const to of [cron, screen]) expect(await judge(link("boundary", at6, PAY_KEY), await paySend(), to)).toEqual(no("link_kind_mismatch", 6));
    });

    it("R118: a linkKey that differs from the send's link key is not_in_registration", async () => {
      const refundKey: LinkKey = { type: "action", value: "refundRequested" };
      expect(await judge(link("boundary", [service(6)], refundKey), await paySend(), await refundAction())).toEqual(no("not_in_registration", 6));
      // The send is http while the link says action.
      expect(await judge(link("boundary", [checkout(5)], PAY_KEY), await submitSend(), await payAction())).toEqual(no("not_in_registration", 5));
    });

    it("R118: only a path has parameters: event and action names are compared letter for letter", async () => {
      useRepos({ w: { "src/s.ts": ["function push(room) {", "  io.emit('room/:id', 1); queue.send({ action: 'room/:id' });", "}", "socket.on('room/:roomId', (m) => {", "});", "queue.on('room/:roomId', (job) => {", "});"] } });
      for (const [type, kind, prefix, line] of [["socket", "socket_event", "socket", 4], ["action", "queue_action", "action", 6]] as const) {
        const from = await node("w", "send", `send:${type}:room/:id@src/s.ts#push`, "src/s.ts", 1, 3);
        const to = await node("w", kind, `${prefix}:room/:roomId`, "src/s.ts", line, line + 1);
        expect([type, from.verdict.confirmed, to.verdict.confirmed]).toEqual([type, true, true]);
        for (const value of ["room/:id", "room/:roomId"]) expect([type, value, await judge(link("boundary", [at("w", "src/s.ts", 2)], { type, value }), from, to)]).toEqual([type, value, no("not_in_registration", 2)]);
      }
    });

    it("R118: a linkKey that differs from the to locator is not_in_registration", async () => {
      // Line 4 of the action table holds both names, so only the value comparison can tell.
      expect(await judge(link("boundary", [service(6)], PAY_KEY), await paySend(), await refundAction())).toEqual(no("not_in_registration", 6));
      const other = await node("api", "endpoint", "POST /invoices/:id/pay", ORDERS, 10, 13);
      expect(other.verdict.confirmed).toBe(true);
      expect(await judge(link("boundary", [checkout(5)], HTTP_KEY), await submitSend(), other)).toEqual(no("not_in_registration", 5));
    });

    it("R118: a parameter of a link key path is compared by its place, not by its name", async () => {
      const to = (path: string) => node("api", "endpoint", `POST ${path}`, ORDERS, 10, 13);
      const key = (path: string): LinkKey => ({ type: "http", value: `POST ${path}` });
      for (const path of ["/orders/:orderId/pay", "/orders/{id}/pay", "/orders/[orderId]/pay", "/orders/${id}/pay"]) {
        expect([path, await judge(link("boundary", [checkout(5)], HTTP_KEY), await submitSend(), await to(path))]).toEqual([path, ok(checkout(5))]);
        expect([path, await judge(link("boundary", [checkout(5)], key(path)), await submitSend(), await to("/orders/:id/pay"))]).toEqual([path, ok(checkout(5))]);
      }
      // A static piece is not a parameter, and every piece counts.
      for (const path of ["/orders/latest/pay", "/:kind/:id/pay", "/orders/:id/:step/pay", "/api/orders/:id/pay"]) {
        expect([path, await judge(link("boundary", [checkout(5)], key(path)), await submitSend(), await to(path))]).toEqual([path, no("not_in_registration", 5)]);
      }
    });

    it("R107: http values that differ only in method case and spaces are the same", async () => {
      const key: LinkKey = { type: "http", value: " post   /orders/:id/pay " };
      const from = await node("web", "send", `send:http:Post /orders/:id/pay@${CHECKOUT}#submitPayment`, CHECKOUT, 4, 7);
      const to = await node("api", "endpoint", "pOST  /orders/:id/pay", ORDERS, 10, 13);
      expect(await judge(link("boundary", [checkout(5)], key), from, to)).toEqual(ok(checkout(5)));
      // The path stays case sensitive.
      expect(await judge(link("boundary", [checkout(5)], { type: "http", value: "POST /Orders/:id/pay" }), from, to)).toEqual(no("not_in_registration", 5));
    });

    it("R118: a from locator that does not parse reaches step 4, a to locator that does not parse is not_in_registration", async () => {
      const badFrom = await node("api", "send", "send:paymentRequested", SERVICE, 5, 7);
      expect(await judge(link("boundary", [service(6)], PAY_KEY), badFrom, await payAction())).toEqual(no("from_unconfirmed", 6));
      const badTo = await node("worker", "queue_action", "paymentRequested", TABLE, 5);
      expect(await judge(link("boundary", [service(6)], PAY_KEY), await paySend(), badTo)).toEqual(no("not_in_registration", 6));
    });

    it("R118: an unconfirmed send is from_unconfirmed", async () => {
      const from = await node("api", "send", `send:action:paymentRequested@${SERVICE}#OrderService.pay`, SERVICE, 9, 11);
      expect(await judge(link("boundary", [service(10)], PAY_KEY), from, await payAction())).toEqual(no("from_unconfirmed", 10));
    });

    it("R118: the evidence must be in the file and range of the send", async () => {
      expect(await judge(link("boundary", [service(10)], PAY_KEY), await paySend(), await payAction())).toEqual(no("evidence_outside_from", 10));
      expect(await judge(link("boundary", [at("api", "src/subscriptions/service.ts", 6)], PAY_KEY), await paySend(), await payAction())).toEqual(no("evidence_outside_from", 6));
    });

    it("R118: every string of the sending side must be on one near line, or in one call (R292)", async () => {
      useRepos({
        w: { "src/c.ts": ["function a() {", "  fetch('/x/pay', { method: 'POST' });", "  b();", "  b();", "  fetch('/x/pay', {", "    method: 'POST',", "  });", "}"], "src/r.ts": ["r.post('/pay', () => {", "});"] },
      });
      const from = await node("w", "send", "send:http:POST /x/pay@src/c.ts#a", "src/c.ts", 1, 8);
      const to = await node("w", "endpoint", "POST /x/pay", "src/r.ts", 1, 2);
      const key: LinkKey = { type: "http", value: "POST /x/pay" };
      expect(await judge(link("boundary", [at("w", "src/c.ts", 6)], key), from, to)).toEqual(ok(at("w", "src/c.ts", 6)));
      // One line that holds both is taken before a call over several lines.
      expect(await judge(link("boundary", [at("w", "src/c.ts", 4)], key), from, to)).toEqual(ok(at("w", "src/c.ts", 2), 4));
      // Lines of two calls do not add up.
      useRepos({
        w: { "src/c.ts": ["function a() {", "  fetch('/x/pay', { method: 'POST' });", "  b();", "  b();", "  fetch('/x/pay', {", "    cache: 'no-store',", "  });", "  fetch('/y', { method: 'POST' });", "}"], "src/r.ts": ["r.post('/pay', () => {", "});"] },
      });
      const two = await node("w", "send", "send:http:POST /x/pay@src/c.ts#a", "src/c.ts", 1, 9);
      expect(await judge(link("boundary", [at("w", "src/c.ts", 6)], key), two, await node("w", "endpoint", "POST /x/pay", "src/r.ts", 1, 2))).toEqual(no("string_missing", 6));
    });

    it("R114: the sending side does not look for GET, the receiving side does", async () => {
      useRepos({ w: { "src/c.ts": ["function load(id) {", "  return fetch(`/orders/${id}`);", "}"], "src/r.ts": ["router.get('/:id', async (req, res) => {", "});"] } });
      const from = await node("w", "send", "send:http:GET /orders/:id@src/c.ts#load", "src/c.ts", 1, 3);
      const to = await node("w", "endpoint", "GET /orders/:id", "src/r.ts", 1, 2);
      expect(await judge(link("boundary", [at("w", "src/c.ts", 2)], { type: "http", value: "GET /orders/:id" }), from, to)).toEqual(ok(at("w", "src/c.ts", 2)));
    });

    it("R114: a boundary to a path that ends in a parameter is found by the last static segment alone", async () => {
      const key = { type: "http", value: "DELETE /api/orders/:id" } as const;
      const pad = ["  // a", "  // b", "  // c", "  // d"];
      const send = ["function remove(id) {", "  await api.delete(`/orders/${id}`);", ...pad, "  selected.delete(id);", "}"];
      useRepos({ w: { "src/c.ts": send, "src/r.ts": ["router.delete('/:id', async (req, res) => {", "});"] } });
      const from = await node("w", "send", "send:http:DELETE /api/orders/:id@src/c.ts#remove", "src/c.ts", 1, 8);
      const to = await node("w", "endpoint", "DELETE /api/orders/:id", "src/r.ts", 1, 2);
      expect(await judge(link("boundary", [at("w", "src/c.ts", 2)], key), from, to)).toEqual(ok(at("w", "src/c.ts", 2)));
      expect(await judge(link("boundary", [at("w", "src/c.ts", 7)], key), from, to)).toEqual(no("string_missing", 7));
    });

    it("R114: a sending side with nothing to look for is string_missing", async () => {
      useRepos({ w: { "src/c.ts": ["function load(id) {", "  return fetch(`/${id}`);", "}"], "src/r.ts": ["router.get('/:id', async (req, res) => {", "});"] } });
      // verifyNode already rejects such a send (string_missing), so the honest verdict stops at step 4.
      const from = await node("w", "send", "send:http:GET /:id@src/c.ts#load", "src/c.ts", 1, 3);
      const to = await node("w", "endpoint", "GET /:id", "src/r.ts", 1, 2);
      const claim = link("boundary", [at("w", "src/c.ts", 2)], { type: "http", value: "GET /:id" });
      expect(await judge(claim, from, to)).toEqual(no("from_unconfirmed", 2));
      expect(await judge(claim, forced(from), to)).toEqual(no("string_missing", 2));
    });

    it("R118: an unconfirmed to node is not_in_registration and keeps the line that was found", async () => {
      const to = await node("worker", "queue_action", "action:paymentRequested", TABLE, 1);
      expect(to.verdict.confirmed).toBe(false);
      expect(await judge(link("boundary", [service(6)], PAY_KEY), await paySend(), to)).toEqual(no("not_in_registration", 6, service(6)));
      // Unconfirmed although its statement holds the string.
      expect(await judge(link("boundary", [service(6)], PAY_KEY), await paySend(), { ...(await payAction()), verdict: { confirmed: false, reason: "file_missing" } })).toEqual(
        no("not_in_registration", 6, service(6)),
      );
    });

    it("R118: the strings of a confirmed receiver are not searched again", async () => {
      useRepos({
        web: { "src/pages/orders.tsx": ["async function createOrder(body) {", "  await fetch('/api/orders', { method: 'POST', body });", "}"], "app/api/orders/route.ts": ["export async function POST(req: Request) {", "  return Response.json({});", "}"] },
        api: {
          "src/routes/orders.ts": ["router.post('/', requireUser, async (req, res) => {", "  res.end();", "});", "router.get('/', async (req, res) => {", "});"],
          "src/orders.controller.ts": ["  @Post()", "  create(@Body() body: OrderDto) {", "    return this.orders.create(body);", "  }"],
        },
      });
      const from = await node("web", "send", "send:http:POST /api/orders@src/pages/orders.tsx#createOrder", "src/pages/orders.tsx", 1, 3);
      const evidence = at("web", "src/pages/orders.tsx", 2);
      const judged = (to: VerifiedNode) => judge(link("boundary", [evidence], { type: "http", value: "POST /api/orders" }), from, to);
      for (const to of [
        await node("web", "endpoint", "POST /api/orders", "app/api/orders/route.ts", 1, 3),
        await node("api", "endpoint", "POST /api/orders", "src/routes/orders.ts", 1, 3),
        await node("api", "endpoint", "POST /api/orders", "src/orders.controller.ts", 1, 4),
      ]) {
        expect([to.path, await judged(to)]).toEqual([to.path, ok(evidence)]);
      }
      // The GET route at the same root is not confirmed as a POST, so it receives nothing.
      expect(await judged(await node("api", "endpoint", "POST /api/orders", "src/routes/orders.ts", 4, 5))).toEqual(no("not_in_registration", 2, evidence));
    });

    it("R118: the sender's own line is not the receiver", async () => {
      // The worker repo is not registered, so the send line is claimed as the consumer: what is sent registers nothing (R406).
      const consumer = (from: number, to: number) => node("api", "queue_action", "action:paymentRequested", SERVICE, from, to);
      for (const to of [await consumer(6, 6), await consumer(6, 7)]) {
        expect(to.verdict).toEqual({ confirmed: false, reason: "not_in_registration" });
        expect((await judge(link("boundary", [service(6)], PAY_KEY), await paySend(), to)).verdict.confirmed).toBe(false);
      }
      // One line does both: the place passes, and is still the sender's own.
      useRepos({ both: { "src/jobs.ts": ["function start() {", "  queue.on('paymentRequested', run); queue.send({ action: 'paymentRequested' });", "}"] } });
      const start = await node("both", "send", "send:action:paymentRequested@src/jobs.ts#start", "src/jobs.ts", 1, 3);
      const own = await node("both", "queue_action", "action:paymentRequested", "src/jobs.ts", 2);
      const line = at("both", "src/jobs.ts", 2);
      expect([start.verdict.confirmed, own.verdict.confirmed]).toEqual([true, true]);
      expect(await judge(link("boundary", [line], PAY_KEY), start, own)).toEqual(no("not_in_registration", 2, line));
      // Another file or repo at the same lines, and a consumer below the sender in one file, are real receivers.
      useRepos({
        one: { "src/jobs.ts": ["function requestPayment() {", "  queue.send({ action: 'paymentRequested' });", "}", "queue.on('paymentRequested', (job) => {", "});"], "src/consumer.ts": ["", "queue.on('paymentRequested', (job) => {", "});"] },
        two: { "src/jobs.ts": ["", "queue.on('paymentRequested', (job) => {", "});"] },
      });
      const from = await node("one", "send", "send:action:paymentRequested@src/jobs.ts#requestPayment", "src/jobs.ts", 1, 3);
      const sent = at("one", "src/jobs.ts", 2);
      for (const [repo, path, line] of [["one", "src/jobs.ts", 4], ["one", "src/consumer.ts", 2], ["two", "src/jobs.ts", 2]] as const) {
        const to = await node(repo, "queue_action", "action:paymentRequested", path, line, line + 1);
        expect([repo, path, await judge(link("boundary", [sent], PAY_KEY), from, to)]).toEqual([repo, path, ok(sent)]);
      }
    });
  });

  describe("kinds and order", () => {
    const START: NodeKind[] = ["endpoint", "socket_event", "queue_action", "cron", "screen"];
    /** Only the kind matters for step 1, so these nodes are not judged. */
    const ofKind = (kind: NodeKind): VerifiedNode => ({
      key: kind, repoKey: "api", kind, locator: "?", name: kind, path: "src/x.ts", lineStart: 1, lineEnd: 1, inputs: [], outputs: [], role: null, notes: [], verdict: { confirmed: false, reason: "locator_invalid" }, registrationEnd: null,
    });
    const reasonOf = async (kind: LinkKind, from: NodeKind, to: NodeKind): Promise<string> => {
      const r = await judge(link(kind), ofKind(from), ofKind(to));
      return r.verdict.confirmed ? "confirmed" : r.verdict.reason;
    };

    it("R118: the node kind condition of every link kind", async () => {
      for (const from of NODE_KINDS) {
        for (const to of NODE_KINDS) {
          const start = START.includes(from);
          const overBoundary = to === "endpoint" || to === "socket_event" || to === "queue_action" || to === "cron"; // R362
          expect([from, to, await reasonOf("call", from, to)]).toEqual([from, to, overBoundary ? "link_kind_mismatch" : "no_evidence"]);
          const handler = to === "function" || to === "db_query" || to === "external_call";
          const register = start && to === "filter" ? "no_evidence" : start && handler ? "from_unconfirmed" : "link_kind_mismatch";
          expect([from, to, await reasonOf("register", from, to)]).toEqual([from, to, register]);
          expect([from, to, await reasonOf("contain", from, to)]).toEqual([from, to, to === "send" ? "from_unconfirmed" : "link_kind_mismatch"]);
          expect([from, to, await reasonOf("boundary", from, to)]).toEqual([from, to, from === "send" && START.includes(to) ? "no_evidence" : "link_kind_mismatch"]);
        }
      }
    });

    it("R118: claimedLine is kept on a kind mismatch unless the kind ignores evidence", async () => {
      expect(await judge(link("register", [orders(11)]), await payRoute(), await paySend())).toEqual(no("link_kind_mismatch", 11));
      expect(await judge(link("boundary", [service(6)], PAY_KEY), await payFn(), await payAction())).toEqual(no("link_kind_mismatch", 6));
      expect(await judge(link("contain", [service(6)]), await payRoute(), await payFn())).toEqual(no("link_kind_mismatch", null));
      expect(await judge(link("register", [service(6)]), await payFn(), await cancelFn())).toEqual(no("link_kind_mismatch", null));
    });

    it("R118: step 1 comes before step 2", async () => {
      expect(await judge(link("boundary"), await payFn(), await payAction())).toEqual(no("link_kind_mismatch", null));
    });

    it("R118: step 2 comes before step 3", async () => {
      expect(await judge(link("boundary", [], HTTP_KEY), await paySend(), await payAction())).toEqual(no("no_evidence", null));
    });

    it("R118: step 2 comes before step 4", async () => {
      expect(await judge(link("call"), await brokenPayRoute(), await payFn())).toEqual(no("no_evidence", null));
    });

    it("R118: step 3 comes before step 4", async () => {
      const broken = await node("api", "send", `send:action:paymentRequested@${SERVICE}#OrderService.pay`, SERVICE, 9, 11);
      expect(await judge(link("boundary", [service(6)], HTTP_KEY), broken, await payAction())).toEqual(no("link_kind_mismatch", 6));
      expect(await judge(link("boundary", [service(6)], PAY_KEY), broken, await refundAction())).toEqual(no("not_in_registration", 6));
    });

    it("R118: step 4 comes before the evidence path check and before step 5", async () => {
      pathIssues.add("api\0../x.ts");
      expect(await judge(link("call", [at("api", "../x.ts", 1)]), await brokenPayRoute(), await payFn())).toEqual(no("from_unconfirmed", 1));
      expect(await judge(link("call", [orders(16)]), await brokenPayRoute(), await payFn())).toEqual(no("from_unconfirmed", 16));
      expect(await judge(link("register", [orders(15)]), await brokenPayRoute(), await filter("requireUser"))).toEqual(no("from_unconfirmed", 15));
    });

    it("R118: steps 5 and 6 come before step 7", async () => {
      const to = await node("worker", "queue_action", "action:paymentRequested", TABLE, 1);
      expect(await judge(link("boundary", [service(10)], PAY_KEY), await paySend(), to)).toEqual(no("evidence_outside_from", 10));
      const wide = await node("api", "send", `send:action:paymentRequested@${SERVICE}#OrderService.pay`, SERVICE, 5, 12);
      expect(await judge(link("boundary", [service(10)], PAY_KEY), wide, to)).toEqual(no("string_missing", 10));
    });
  });
});

describe("claimedEvidence", () => {
  const ofKind = (kind: NodeKind): VerifiedNode => ({
    key: `k:${kind}`, repoKey: "api", kind, locator: "src/a.ts#a", name: "a", path: "src/a.ts", lineStart: 1, lineEnd: 2,
    inputs: [], outputs: [], role: null, notes: [], verdict: { confirmed: false, reason: "symbol_missing" }, registrationEnd: null,
  });
  const at = (path: string, line: number) => ({ repo: "api", path, line });
  const none = new Set<string>();

  it("R172: the first evidence entry as it was written: repo, path and line", () => {
    const link: LinkClaim = { kind: "call", evidence: [at("src/b.ts", 7), at("src/c.ts", 9)] };
    expect(claimedEvidence(link, ofKind("function"), none)).toEqual({ repoKey: "api", path: "src/b.ts", line: 7 });
    expect(claimedEvidence({ kind: "call", evidence: [at("./src/b.ts", 7)] }, ofKind("function"), none)).toEqual({ repoKey: "api", path: "src/b.ts", line: 7 });
  });

  it("R172: no evidence is null", () => {
    expect(claimedEvidence({ kind: "call", evidence: [] }, ofKind("function"), none)).toBeNull();
  });

  it("R172: a path outside the copy is null, in the repo it was written for only", () => {
    const issues = new Set(["api\0../x.ts"]);
    for (const path of ["../x.ts", "./../x.ts"]) expect(claimedEvidence({ kind: "call", evidence: [at(path, 1)] }, ofKind("function"), issues)).toBeNull();
    expect(claimedEvidence({ kind: "call", evidence: [{ repo: "web", path: "../x.ts", line: 1 }] }, ofKind("function"), issues)).toEqual({ repoKey: "web", path: "../x.ts", line: 1 });
  });

  it("R172: the kinds that use no evidence are the ones whose verdict has no claimed line", async () => {
    const reader = new CodeReader(new Map());
    const evidence = [at("src/b.ts", 7)];
    for (const kind of ["call", "register", "contain", "boundary"] as const) {
      for (const to of NODE_KINDS) {
        const { claimedLine } = await verifyLink({ kind, evidence }, ofKind("endpoint"), ofKind(to), reader, none);
        expect([kind, to, claimedEvidence({ kind, evidence }, ofKind(to), none)?.line ?? null]).toEqual([kind, to, claimedLine]);
      }
    }
    expect(claimedEvidence({ kind: "contain", evidence }, ofKind("send"), none)).toBeNull();
    expect(claimedEvidence({ kind: "register", evidence }, ofKind("function"), none)).toBeNull();
    expect(claimedEvidence({ kind: "register", evidence }, ofKind("filter"), none)).not.toBeNull();
  });
});
