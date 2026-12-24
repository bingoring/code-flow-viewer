import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CodeReader } from "../../../src/server/verify/codeReader";
import { findRegistrationEnd, verifyNode, type NodeClaim } from "../../../src/server/verify/nodes";
import { materializeShop } from "../../helpers/exampleRepos";
import { scratch } from "../../helpers/scratch";

const s = scratch();
afterEach(() => s.cleanup());

describe("findRegistrationEnd", () => {
  it("R115: a one-line registration statement is that line", () => {
    const lines = ["x", "router.post('/:id/pay', requireUser, rateLimit, async (req, res) => {", "  body();", "});"];
    expect(findRegistrationEnd("src/a.ts", lines, 2, 4)).toBe(2);
  });
  it("R115: a multi-line statement ends at the first line with => (three lines)", () => {
    const lines = ["r.get(", "  '/daily/:day',", "  async (req, res) => {", "    body();", "  },", ");"];
    expect(findRegistrationEnd("src/a.ts", lines, 1, 6)).toBe(3);
  });
  it("R115: a generic argument with { in the middle of the first line does not end the statement", () => {
    const lines = ["r.post<{ id: string }>(", "  '/:id/export',", "  async (req, res) => {"];
    expect(findRegistrationEnd("src/a.ts", lines, 1, 3)).toBe(3);
  });
  it("R115: function or a line ending in { also ends the statement", () => {
    expect(findRegistrationEnd("src/a.ts", ["app.on('x', function () {", "a"], 1, 2)).toBe(1);
    expect(findRegistrationEnd("src/a.ts", ["a(  ", "b {  ", "c"], 1, 3)).toBe(2);
  });
  it("R115: a line that ends in ); ends the statement", () => {
    expect(findRegistrationEnd("src/a.ts", ["r.post('/a', h);  ", "s.get('/b', k);", "s.get('/c', m);"], 1, 3)).toBe(1);
    expect(findRegistrationEnd("src/a.ts", ["r.post(", "  '/a',", "  h", ");", "s.get('/b', k);"], 1, 5)).toBe(4);
    // ")," closes an argument, not the statement.
    expect(findRegistrationEnd("src/a.ts", ["r.post(", "  validate(x),", "  h);"], 1, 3)).toBe(3);
  });
  it("R115: a next line that starts with the same variable ends the statement", () => {
    expect(findRegistrationEnd("src/a.ts", ["r.post('/a', h)", "r.get('/b', k)", "r.get('/c', m)"], 1, 3)).toBe(1);
    expect(findRegistrationEnd("src/a.ts", ["  r.post('/a',", "    h)", "  r.get('/b', k)"], 1, 3)).toBe(2);
    // Another variable, also one that only begins with the same letters, is an argument on its own line.
    expect(findRegistrationEnd("src/a.ts", ["r.post(", "  reports.guard,", "  s.h)"], 1, 3)).toBe(3);
  });
  it("R115: inside a class the variable is `this.<name>`, so an argument that starts with `this.` goes on", () => {
    const lines = ["    this.router.post(", "      '/:id/pay',", "      this.requireUser,", "      this.pay.bind(this),", "    );", "    this.router.get('/', this.list);"];
    expect(findRegistrationEnd("src/a.ts", lines, 1, 6)).toBe(5);
    expect(findRegistrationEnd("src/a.ts", ["this.router.post('/a', this.add)", "this.router.get('/b', this.list)"], 1, 2)).toBe(1);
    // Another member is another variable.
    expect(findRegistrationEnd("src/a.ts", ["this.router.post('/a',", "  this.routerGuard.check,", "  this.add)"], 1, 3)).toBe(3);
    // A class that is the router itself.
    expect(findRegistrationEnd("src/a.ts", ["this.post('/a', add)", "this.get('/b', list)"], 1, 2)).toBe(1);
  });
  it("R115: at most 5 lines and never past the range", () => {
    const lines = ["a(", "b,", "c,", "d,", "e,", "f,", "g => {"];
    expect(findRegistrationEnd("src/a.ts", lines, 1, 7)).toBe(5);
    expect(findRegistrationEnd("src/a.ts", lines, 1, 3)).toBe(3);
  });
  it("R115: a one-line range (worker action table entry) is its own statement", () => {
    expect(findRegistrationEnd("src/a.ts", ["paymentRequested: handlePaymentRequested,", "next"], 1, 1)).toBe(1);
  });
});

describe("verifyNode", () => {
  let reader: CodeReader;
  let pathIssues: Set<string>;
  beforeEach(() => {
    const base = s.realDir("nodes-shop-");
    const shop = materializeShop(base);
    reader = new CodeReader(new Map([["web", shop.web], ["api", shop.api], ["worker", shop.worker]]));
    pathIssues = new Set();
  });

  const claim = (repo: string, kind: NodeClaim["kind"], locator: string, path: string, lineStart: number, lineEnd = lineStart): { node: NodeClaim } => ({
    node: { repo, kind, locator, path, lineStart, lineEnd },
  });
  const ok = (end: number | null) => ({ verdict: { confirmed: true }, registrationEnd: end });
  const no = (reason: string, end: number | null = null) => ({ verdict: { confirmed: false, reason }, registrationEnd: end });
  const run = (c: { node: NodeClaim }) => verifyNode(c, reader, pathIssues);

  it("R116: endpoint registration statements of the shop are confirmed with registrationEnd", async () => {
    expect(await run(claim("api", "endpoint", "POST /orders/:id/pay", "src/routes/orders.ts", 10, 13))).toEqual(ok(10));
    expect(await run(claim("api", "endpoint", "DELETE /orders/:id", "src/routes/orders.ts", 15, 18))).toEqual(ok(15));
    expect(await run(claim("api", "endpoint", "post /orders/:id/pay", "./src/routes/orders.ts", 10, 13))).toEqual(ok(10));
  });

  it("R116: multi-line registrations of reports.ts are judged on the whole statement", async () => {
    expect(await run(claim("api", "endpoint", "GET /reports/daily/:day", "src/routes/reports.ts", 13, 18))).toEqual(ok(15));
    expect(await run(claim("api", "endpoint", "POST /reports/:id/export", "src/routes/reports.ts", 20, 25))).toEqual(ok(22));
  });

  it("R116: registrationEnd is kept when only check 6 fails", async () => {
    expect(await run(claim("api", "endpoint", "POST /orders/:id/refund", "src/routes/orders.ts", 10, 13))).toEqual(no("not_in_registration", 10));
    expect(await run(claim("api", "endpoint", "GET /orders/:id/pay", "src/routes/orders.ts", 10, 13))).toEqual(no("not_in_registration", 10));
  });

  it("R116: all registration strings must be in the statement as a whole, not only in the first line", async () => {
    // "/export" is on line 21, method on line 20: found only because the lines are joined.
    expect((await run(claim("api", "endpoint", "POST /:id/export", "src/routes/reports.ts", 20, 25))).verdict).toEqual({ confirmed: true });
  });

  it("R116: a queue action table line and other start points", async () => {
    expect(await run(claim("worker", "queue_action", "action:paymentRequested", "src/actions/index.ts", 5))).toEqual(ok(5));
    expect(await run(claim("worker", "queue_action", "action:chargeBack", "src/actions/index.ts", 5))).toEqual(no("not_in_registration", 5));
    const dir = s.realDir("nodes-start-");
    mkdirSync(join(dir, "src"));
    writeFileSync(join(dir, "src", "events.ts"), "io.on('chat:send', (m) => {\n  x();\n});\ncron.schedule('nightlyClean', () => {\n});\n");
    reader = new CodeReader(new Map([["svc", dir]]));
    expect(await run(claim("svc", "socket_event", "socket:chat:send", "src/events.ts", 1, 3))).toEqual(ok(1));
    expect(await run(claim("svc", "cron", "cron:nightlyClean", "src/events.ts", 4, 5))).toEqual(ok(4));
  });

  it("R113 (2-7): a route registered with a closing $ is confirmed", async () => {
    const dir = s.realDir("nodes-dollar-");
    mkdirSync(join(dir, "src"));
    const lines = [
      "const carts = Router();",
      'carts.post("/carts/:cartId/checkout$", requireLogin, async (req, res) => {',
      "  await checkout(req.params.cartId);",
      "});",
      'carts.get("/carts$", requireLogin, async (req, res) => {',
      "  res.json(await listCarts(req.user));",
      "});",
    ];
    writeFileSync(join(dir, "src", "carts.ts"), `${lines.join("\n")}\n`);
    reader = new CodeReader(new Map([["svc", dir]]));
    expect(await run(claim("svc", "endpoint", "POST /carts/:cartId/checkout", "src/carts.ts", 2, 4))).toEqual(ok(2));
    expect(await run(claim("svc", "endpoint", "GET /carts", "src/carts.ts", 5, 7))).toEqual(ok(5));
    expect(await run(claim("svc", "endpoint", "GET /cart", "src/carts.ts", 5, 7))).toEqual(no("not_in_registration", 5));
    // Only the endpoint's own registration statement drops the mark: a line that sends to "/checkout$" is no send.
    writeFileSync(join(dir, "src", "client.ts"), "export async function pay(id) {\n  await http.post('/carts/' + id + '/checkout$');\n}\n");
    expect(await run(claim("svc", "send", "send:http:POST /carts/:cartId/checkout@src/client.ts#pay", "src/client.ts", 2))).toEqual(no("not_in_registration"));
  });

  describe("R116 (2-7): a queue action registered by its file name", () => {
    const files: Record<string, string[]> = {
      "src/consumers/refundRequested.ts": ["import type { Refund } from '../types';", "", "export default async function ({ orderId }: Refund) {", "  await refunds.start(orderId);", "}"],
      "src/consumers/stockReserved.ts": ["export default function stockReserved(msg) {", "  return reserve(msg);", "}"],
      "src/consumers/cartAbandoned.ts": ["export default async (msg) => {", "  await remind(msg.cartId);", "};"],
      "src/consumers/couponIssued.js": ["module.exports = async function (msg) {", "  await coupons.issue(msg);", "};"],
      "src/consumers/pointsEarned.ts": ["async function earn(msg) {", "  await points.add(msg);", "}", "", "export default earn;", "", "function audit(msg) {", "  log(msg);", "}"],
      "src/consumers/levelReached.ts": ["const levelReached: Handler = async (msg) => {", "  await levels.bump(msg);", "};", "module.exports = levelReached;"],
      "src/consumers/refundIssued.ts": ["export default async ({ orderId }: Refund): Promise<void> => {", "  await notify(orderId);", "};"],
      "src/consumers/ticketClosed.ts": ["export default async (", "  msg: Ticket,", ") => {", "  await close(msg);", "};"],
      "src/consumers/settingsSaved.ts": ["const defaults = { retries: 3 };", "export default defaults;"],
      "src/consumers/badgeGranted.ts": ["import grant from '../grant';", "export default grant;"],
      "src/consumers/limitsLoaded.ts": ["export default ({ max: 3, pick: (a) => a });"],
      "src/consumers/feedRefreshed.ts": ["export default wrap(refresh);"],
      "src/consumers/mailQueued.ts": ["export default {", "  run(msg) {},", "};"],
      "src/consumers/badgeRevoked.ts": ["import revoke from '../revoke';", "// function revoke() moved to ../revoke", "log('function revoke() is gone');", "function audit() {", "  const revoke = (x) => x;", "}", "export default revoke;"],
      "src/consumers/quotaReset.ts": ["export default null;"],
      "src/consumers/seatHeld.ts": ["const hold: Handler = async (msg) => {", "  await seats.hold(msg);", "};", "export default hold;"],
      "src/consumers/seatFreed.ts": ["let free = function (msg) {", "  seats.free(msg);", "};", "module.exports = free;"],
      "src/consumers/cacheWarmed.ts": ["const cfg = (load());", "export default cfg;"],
      "src/consumers/cacheCleared.ts": ["const run = (", "  msg,", ") => clear(msg);", "export default run;"],
      "src/consumers/fileUploaded.ts": ["const settings = { retries: 3 };", "export default fileUploaded;", "const fileUploaded = settings;"],
      "src/consumers/ReviewPosted.ts": ["export default async function (msg) {", "  await reviews.publish(msg);", "}"],
      "src/consumers/orderShipped.d.ts": ["export default interface OrderShipped {", "  id: string;", "}"],
      "src/consumers/giftWrapped.ts": ["export default class Wrapper {", "  run() {}", "}"],
      "src/consumers/bundle.ts": ["const table = new Map();", "for (const name of readdirSync(here)) {", "  table.set(basename(name, '.ts'), require(join(here, name)).default);", "}"],
    };
    beforeEach(() => {
      const dir = s.realDir("nodes-file-action-");
      for (const [f, lines] of Object.entries(files)) {
        mkdirSync(join(dir, f, ".."), { recursive: true });
        writeFileSync(join(dir, f), `${lines.join("\n")}\n`);
      }
      reader = new CodeReader(new Map([["w", dir]]));
    });
    const action = (name: string, path: string, lineStart: number, lineEnd = lineStart) => run(claim("w", "queue_action", `action:${name}`, path, lineStart, lineEnd));

    it("the default export of the file named like the action is its start point", async () => {
      expect(await action("refundRequested", "src/consumers/refundRequested.ts", 3, 5)).toEqual(ok(3));
      expect(await action("stockReserved", "src/consumers/stockReserved.ts", 1, 3)).toEqual(ok(1));
      expect(await action("cartAbandoned", "src/consumers/cartAbandoned.ts", 1, 3)).toEqual(ok(1));
      expect(await action("couponIssued", "src/consumers/couponIssued.js", 1, 3)).toEqual(ok(1));
      expect(await action("pointsEarned", "src/consumers/pointsEarned.ts", 5)).toEqual(ok(5));
      // A line that exports a bare name is a whole statement, even when the range goes on.
      expect(await action("pointsEarned", "src/consumers/pointsEarned.ts", 5, 9)).toEqual(ok(5));
      expect(await action("levelReached", "src/consumers/levelReached.ts", 4)).toEqual(ok(4));
      expect(await action("refundIssued", "src/consumers/refundIssued.ts", 1, 3)).toEqual(ok(1));
      expect(await action("ticketClosed", "src/consumers/ticketClosed.ts", 1, 5)).toEqual(ok(3));
      // A name other than the action's, bound to a function in the same file.
      expect(await action("seatHeld", "src/consumers/seatHeld.ts", 4)).toEqual(ok(4));
      expect(await action("seatFreed", "src/consumers/seatFreed.ts", 4)).toEqual(ok(4));
    });

    it("a name bound to anything but a function written on its line is not_in_registration", async () => {
      expect(await action("cacheWarmed", "src/consumers/cacheWarmed.ts", 2)).toEqual(no("not_in_registration", 2));
      // Parameters over several lines are not followed: it misses, which is the safe side.
      expect(await action("cacheCleared", "src/consumers/cacheCleared.ts", 4)).toEqual(no("not_in_registration", 4));
    });

    it("R406 (R-1): a statement that exports the name registers it only where it holds a function", async () => {
      expect(await action("fileUploaded", "src/consumers/fileUploaded.ts", 2)).toEqual(no("not_in_registration", 2));
    });

    it("a value that is no function is not_in_registration", async () => {
      // A bare name must be a function declared in the same file; an imported name is not looked up.
      expect(await action("settingsSaved", "src/consumers/settingsSaved.ts", 2)).toEqual(no("not_in_registration", 2));
      expect(await action("badgeGranted", "src/consumers/badgeGranted.ts", 2)).toEqual(no("not_in_registration", 2));
      // The name in a comment, in a string or inside another function declares nothing.
      expect(await action("badgeRevoked", "src/consumers/badgeRevoked.ts", 7)).toEqual(no("not_in_registration", 7));
      expect(await action("quotaReset", "src/consumers/quotaReset.ts", 1)).toEqual(no("not_in_registration", 1));
      // Parentheses must close a parameter list followed by =>.
      expect(await action("limitsLoaded", "src/consumers/limitsLoaded.ts", 1)).toEqual(no("not_in_registration", 1));
      expect(await action("feedRefreshed", "src/consumers/feedRefreshed.ts", 1)).toEqual(no("not_in_registration", 1));
      expect(await action("mailQueued", "src/consumers/mailQueued.ts", 1, 3)).toEqual(no("not_in_registration", 1));
    });

    it("another first line, another file name, a type, a class or the loading file is not_in_registration", async () => {
      // The range starts inside the handler, not at the export.
      expect(await action("refundRequested", "src/consumers/refundRequested.ts", 4, 5)).toEqual(no("not_in_registration", 4));
      // The file name must equal the action name, case included.
      expect(await action("reviewPosted", "src/consumers/ReviewPosted.ts", 1, 3)).toEqual(no("not_in_registration", 1));
      expect(await action("stockReleased", "src/consumers/stockReserved.ts", 1, 3)).toEqual(no("not_in_registration", 1));
      // Only the last extension is dropped, and a type or a class is no handler.
      expect(await action("orderShipped", "src/consumers/orderShipped.d.ts", 1, 3)).toEqual(no("not_in_registration", 1));
      expect(await action("giftWrapped", "src/consumers/giftWrapped.ts", 1, 3)).toEqual(no("not_in_registration", 1));
      // The loop that loads the folder does not name the action.
      expect(await action("refundRequested", "src/consumers/bundle.ts", 2, 4)).toEqual(no("not_in_registration", 2));
    });
  });

  it("R116: non-start nodes have registrationEnd null", async () => {
    expect(await run(claim("api", "function", "src/middleware/auth.ts#requireUser", "src/middleware/auth.ts", 4, 10))).toEqual(ok(null));
    expect(await run(claim("api", "function", "src/middleware/auth.ts#requireUser", "src/middleware/auth.ts", 5, 10))).toEqual(no("symbol_missing"));
  });

  it("R116: function and filter look only at the first line of the range", async () => {
    expect(await run(claim("api", "function", "src/orders/service.ts#OrderService.pay", "src/orders/service.ts", 5, 7))).toEqual(ok(null));
    expect(await run(claim("api", "function", "src/orders/service.ts#OrderService.cancel", "src/orders/service.ts", 5, 11))).toEqual(no("symbol_missing"));
    expect(await run(claim("api", "filter", "src/routes/admin.ts#requireAdmin", "src/routes/admin.ts", 7))).toEqual(ok(null));
  });

  it("R116: identifier boundaries apply (pay does not match payment)", async () => {
    expect(await run(claim("api", "function", "src/orders/service.ts#OrderService.pa", "src/orders/service.ts", 5, 7))).toEqual(no("symbol_missing"));
  });

  it("R116: send nodes need every string on one line, or in one call (R290)", async () => {
    expect(await run(claim("api", "send", "send:action:paymentRequested@src/orders/service.ts#OrderService.pay", "src/orders/service.ts", 5, 7))).toEqual(ok(null));
    expect(await run(claim("web", "send", "send:http:POST /orders/:id/pay@src/pages/checkout.tsx#submitPayment", "src/pages/checkout.tsx", 4, 7))).toEqual(ok(null));
    // a wrong action name fails
    expect(await run(claim("api", "send", "send:action:refundIssued@src/orders/service.ts#OrderService.pay", "src/orders/service.ts", 5, 7))).toEqual(no("not_in_registration"));
    // 2-10: `fetch('…/charge', {` with `method: 'POST'` on the next line; another method is not there.
    expect(await run(claim("worker", "send", "send:http:POST /charge@src/gateway.ts#PaymentGateway.charge", "src/gateway.ts", 5, 10))).toEqual(ok(null));
    expect(await run(claim("worker", "send", "send:http:PUT /charge@src/gateway.ts#PaymentGateway.charge", "src/gateway.ts", 5, 10))).toEqual(no("not_in_registration"));
  });

  it("R116: an empty search list never passes", async () => {
    expect(await run(claim("web", "send", "send:http:GET /:id@src/pages/checkout.tsx#submitPayment", "src/pages/checkout.tsx", 4, 7))).toEqual(no("string_missing"));
  });

  it("R116: external calls need the name anywhere in the range", async () => {
    expect(await run(claim("worker", "external_call", "src/gateway.ts#PaymentGateway.charge@http:pay.example.com", "src/gateway.ts", 5, 10))).toEqual(ok(null));
    expect(await run(claim("worker", "external_call", "src/gateway.ts#PaymentGateway.refund@http:pay.example.com", "src/gateway.ts", 5, 10))).toEqual(no("symbol_missing"));
  });

  it("R116: db queries need the name and the table, not necessarily on one line", async () => {
    expect(await run(claim("api", "db_query", "src/reports/repo.ts#ReportRepo.find@db:daily_reports", "src/reports/repo.ts", 5, 7))).toEqual(ok(null));
    expect(await run(claim("api", "db_query", "src/reports/repo.ts#ReportRepo.find@db:orders", "src/reports/repo.ts", 5, 7))).toEqual(no("symbol_missing"));
    expect(await run(claim("api", "db_query", "src/reports/repo.ts#ReportRepo.find@db:daily", "src/reports/repo.ts", 5, 7))).toEqual(no("symbol_missing"));
  });

  it("R116: route screens match file-based routing piece by piece", async () => {
    expect(await run(claim("web", "screen", "screen:/checkout", "src/pages/checkout.tsx", 9, 18))).toEqual(ok(null));
    expect(await run(claim("web", "screen", "screen:/checkout/extra", "src/pages/checkout.tsx", 9, 18))).toEqual(no("not_in_registration"));
    expect(await run(claim("web", "screen", "screen:/account", "src/pages/checkout.tsx", 9, 18))).toEqual(no("not_in_registration"));
  });

  it("R116: file-based routing rules (segments, index/page, groups, params)", async () => {
    const dir = s.realDir("nodes-fs-");
    for (const f of ["src/pages/index.tsx", "src/pages/settings/profile.tsx", "app/orders/[id]/page.tsx", "app/(shop)/cart/page.tsx", "myapp/pages/index.tsx", "lib/app.tsx", "src/pages/a/pages/b.tsx", "src/pages/index/x.tsx", "src/other/x.tsx"]) {
      mkdirSync(join(dir, f, ".."), { recursive: true });
      writeFileSync(join(dir, f), "export default function X() {\n}\n");
    }
    reader = new CodeReader(new Map([["w", dir]]));
    const v = async (route: string, file: string) => (await run(claim("w", "screen", `screen:${route}`, file, 1, 2))).verdict.confirmed;
    expect(await v("/", "src/pages/index.tsx")).toBe(true);
    expect(await v("/settings/profile", "src/pages/settings/profile.tsx")).toBe(true);
    expect(await v("/orders/:id", "app/orders/[id]/page.tsx")).toBe(true);
    expect(await v("/orders/[id]", "app/orders/[id]/page.tsx")).toBe(true);
    expect(await v("/orders/pay", "app/orders/[id]/page.tsx")).toBe(false);
    expect(await v("/cart", "app/(shop)/cart/page.tsx")).toBe(true);
    expect(await v("/", "myapp/pages/index.tsx")).toBe(true); // "pages" is a whole segment here
    expect(await v("/", "lib/app.tsx")).toBe(false); // the file name is not a directory segment
    expect(await v("/b", "src/pages/a/pages/b.tsx")).toBe(true); // the last pages segment is used
    expect(await v("/index/x", "src/pages/index/x.tsx")).toBe(true); // index is dropped only as the file name
    expect(await v("/x", "src/other/x.tsx")).toBe(false); // no pages/app segment
  });

  it("R116: a route screen whose route string is in the registration statement gets registrationEnd", async () => {
    const dir = s.realDir("nodes-route-");
    mkdirSync(join(dir, "src"));
    writeFileSync(join(dir, "src", "routes.tsx"), "export const routes = [\n  { path: '/settings/profile', element: <ProfilePage />, load: () => import('./p') },\n];\n");
    reader = new CodeReader(new Map([["w", dir]]));
    expect(await run(claim("w", "screen", "screen:/settings/profile", "src/routes.tsx", 2, 2))).toEqual(ok(2));
  });

  it("R116: component screens look at the first line of the range", async () => {
    expect(await run(claim("web", "screen", "screen:CheckoutPage", "src/pages/checkout.tsx", 9, 18))).toEqual(ok(null));
    expect(await run(claim("web", "screen", "screen:AccountPage", "src/pages/checkout.tsx", 9, 18))).toEqual(no("symbol_missing"));
  });

  it("R116: a locator that does not parse, or whose file differs from node.path, is locator_invalid", async () => {
    expect(await run(claim("api", "endpoint", "FETCH /x", "src/routes/orders.ts", 10))).toEqual(no("locator_invalid"));
    expect(await run(claim("api", "function", "src/orders/service.ts#OrderService.pay", "src/routes/orders.ts", 5, 7))).toEqual(no("locator_invalid"));
    expect(await run(claim("api", "send", "send:action:a@src/x.ts#f", "src/orders/service.ts", 5, 7))).toEqual(no("locator_invalid"));
    // locator_invalid comes before any file check
    expect(await run(claim("api", "function", "src/a.ts#f", "src/missing.ts", 1))).toEqual(no("locator_invalid"));
    // "./" in front is ignored on both sides
    expect((await run(claim("api", "function", "./src/orders/service.ts#OrderService.pay", "src/orders/service.ts", 5, 7))).verdict).toEqual({ confirmed: true });
  });

  it("R116: path_outside_copy comes from pathIssues or from the reader and reads nothing", async () => {
    expect(await run(claim("api", "endpoint", "GET /x", "../secret.ts", 1))).toEqual(no("path_outside_copy"));
    pathIssues.add("api\0src/routes/orders.ts");
    expect(await run(claim("api", "endpoint", "POST /orders/:id/pay", "src/routes/orders.ts", 10, 13))).toEqual(no("path_outside_copy"));
    expect(reader.fileStates().some((r) => r.path === "../secret.ts")).toBe(false);
  });

  it("R108: a path in pathIssues reads no file and leaves no file state", async () => {
    const dir = s.realDir("nodes-pi-");
    mkdirSync(join(dir, "src"));
    writeFileSync(join(dir, "src", "a.ts"), "router.get('/x', () => {\n});\n");
    const reads: string[] = [];
    reader = new CodeReader(new Map([["w", dir]]), { onDiskRead: (p) => reads.push(p) });
    pathIssues.add("w\0src/a.ts");
    expect(await run(claim("w", "endpoint", "GET /x", "src/a.ts", 1, 2))).toEqual(no("path_outside_copy"));
    expect(reads).toEqual([]);
    expect(reader.fileStates()).toEqual([]);
    // a missing repo is still repo_missing even when the key is in pathIssues
    pathIssues.add("zz\0src/a.ts");
    expect(await run(claim("zz", "endpoint", "GET /x", "src/a.ts", 1, 2))).toEqual(no("repo_missing"));
  });

  it("R116: file_missing, file_unreadable and repo_missing pass through from the reader", async () => {
    expect(await run(claim("api", "endpoint", "GET /x", "src/routes/none.ts", 1))).toEqual(no("file_missing"));
    expect(await run(claim("nope", "endpoint", "GET /x", "src/routes/orders.ts", 1))).toEqual(no("repo_missing"));
    const dir = s.realDir("nodes-bin-");
    writeFileSync(join(dir, "a.bin"), Buffer.from([65, 0, 66]));
    reader = new CodeReader(new Map([["b", dir]]));
    expect(await run(claim("b", "endpoint", "GET /x", "a.bin", 1))).toEqual(no("file_unreadable"));
  });

  it("R116: line_out_of_range for 0, reversed and past-the-end ranges", async () => {
    expect(await run(claim("api", "endpoint", "POST /orders/:id/pay", "src/routes/orders.ts", 0, 5))).toEqual(no("line_out_of_range"));
    expect(await run(claim("api", "endpoint", "POST /orders/:id/pay", "src/routes/orders.ts", 12, 10))).toEqual(no("line_out_of_range"));
    expect(await run(claim("api", "endpoint", "POST /orders/:id/pay", "src/routes/orders.ts", 10, 19))).toEqual(no("line_out_of_range"));
    expect((await run(claim("api", "endpoint", "POST /orders/:id/pay", "src/routes/orders.ts", 10, 18))).verdict).toEqual({ confirmed: true });
  });

  const scratchRepo = (files: Record<string, string>): void => {
    const dir = s.realDir("nodes-f-");
    for (const [f, c] of Object.entries(files)) {
      mkdirSync(join(dir, f, ".."), { recursive: true });
      writeFileSync(join(dir, f), c);
    }
    reader = new CodeReader(new Map([["w", dir]]));
  };

  it("R116: start points search the registration statement, not the whole range", async () => {
    scratchRepo({ "src/r.ts": "router.post('/:id/pay', async (req, res) => {\n  x();\n  router.get('/status');\n});\n" });
    expect(await run(claim("w", "endpoint", "GET /orders/status", "src/r.ts", 1, 4))).toEqual(no("not_in_registration", 1));
    expect(await run(claim("w", "queue_action", "action:status", "src/r.ts", 1, 4))).toEqual(no("not_in_registration", 1));
  });

  it("R116: a route screen searches the registration statement only", async () => {
    scratchRepo({ "src/routes.tsx": "const routes = [\n  { element: <A />, load: () => 1 },\n  { path: '/settings/profile' },\n];\n" });
    expect(await run(claim("w", "screen", "screen:/settings/profile", "src/routes.tsx", 2, 3))).toEqual(no("not_in_registration"));
  });

  it("R116: a component screen looks at the first line of the range only", async () => {
    expect(await run(claim("web", "screen", "screen:CheckoutPage", "src/pages/checkout.tsx", 10, 18))).toEqual(no("symbol_missing"));
    scratchRepo({ "src/o.tsx": "export function Other() {\n  return <CheckoutPage />;\n}\n" });
    expect(await run(claim("w", "screen", "screen:CheckoutPage", "src/o.tsx", 1, 3))).toEqual(no("symbol_missing"));
  });

  it("R116: a send node on the sending side does not search GET", async () => {
    scratchRepo({ "src/c.ts": "async function load(id: string) {\n  return fetch(`/orders/${id}`);\n}\n" });
    expect(await run(claim("w", "send", "send:http:GET /orders/:id@src/c.ts#load", "src/c.ts", 1, 3))).toEqual(ok(null));
  });

  it("R113: a path piece named like the method does not confirm an endpoint", async () => {
    scratchRepo({ "src/r.ts": "router.post('/:id/delete', async (req, res) => {\n});\nrouter.delete('/:id', async (req, res) => {\n});\n" });
    expect(await run(claim("w", "endpoint", "DELETE /orders/:id", "src/r.ts", 1, 2))).toEqual(no("not_in_registration", 1));
    expect(await run(claim("w", "endpoint", "DELETE /orders/:id", "src/r.ts", 3, 4))).toEqual(ok(3));
  });

  it("R113: a route whose path only starts with the claimed one does not confirm an endpoint", async () => {
    scratchRepo({
      "src/routes/orders.ts": "router.post('/:id/pay/cancel', requireUser, cancelPayment);\nrouter.get('/orders/:id', showOrder);\nrouter.get('/orders/', listOrders);\n",
      "src/routes.tsx": "const routes = [\n  { path: '/orders/:id', element: <OrderPage /> },\n];\n",
    });
    const at = (kind: NodeClaim["kind"], locator: string, line: number, file = "src/routes/orders.ts") => run(claim("w", kind, locator, file, line));
    expect(await at("endpoint", "POST /orders/:id/pay", 1)).toEqual(no("not_in_registration", 1));
    expect(await at("endpoint", "POST /orders/:id/pay/cancel", 1)).toEqual(ok(1));
    expect(await at("endpoint", "GET /orders", 2)).toEqual(no("not_in_registration", 2));
    expect(await at("endpoint", "GET /orders/:id", 2)).toEqual(ok(2));
    expect(await at("endpoint", "GET /orders", 3)).toEqual(ok(3));
    expect(await at("screen", "screen:/orders/:id", 2, "src/routes.tsx")).toEqual(ok(2));
    expect(await at("screen", "screen:/orders", 2, "src/routes.tsx")).toEqual(no("not_in_registration"));
  });

  it("R114: a send to a path that ends in a parameter needs the static part, not the method alone", async () => {
    scratchRepo({
      "src/pages/cart.tsx": "function toggle(id: string) {\n  selected.delete(id);\n}\nasync function removeOrder(id: string) {\n  await api.delete(`/orders/${id}`);\n}\n",
    });
    const send = (symbol: string, from: number, to: number) => run(claim("w", "send", `send:http:DELETE /orders/:id@src/pages/cart.tsx#${symbol}`, "src/pages/cart.tsx", from, to));
    expect(await send("toggle", 1, 3)).toEqual(no("not_in_registration"));
    expect(await send("removeOrder", 4, 6)).toEqual(ok(null));
  });

  it("R114: a send to a path that ends in a parameter is found by its last static segment alone", async () => {
    const sendOf = async (line: string) => {
      scratchRepo({ "src/pages/cart.tsx": `async function act(id: string) {\n  ${line}\n}\n` });
      return run(claim("w", "send", "send:http:DELETE /api/orders/:id@src/pages/cart.tsx#act", "src/pages/cart.tsx", 1, 3));
    };
    expect(await sendOf("await api.delete(`/orders/${id}`);")).toEqual(ok(null));
    expect(await sendOf("await fetch(`/api/orders/${id}`, { method: 'DELETE' });")).toEqual(ok(null));
    expect(await sendOf("selected.delete(id);")).toEqual(no("not_in_registration"));
    expect(await sendOf("await api.delete(`/carts/${id}`);")).toEqual(no("not_in_registration"));
    expect(await sendOf("await api.delete(`/orders-archive/${id}`);")).toEqual(no("not_in_registration"));
  });

  it("R116: a route file is judged in linear time on a long run of bare carriage returns", async () => {
    const endpoint = async (code: string) => {
      scratchRepo({ "app/api/orders/route.ts": code });
      const start = performance.now();
      const verdict = await run(claim("w", "endpoint", "GET /api/orders", "app/api/orders/route.ts", 1, 1));
      return { verdict, ms: performance.now() - start };
    };
    const slow = await endpoint("\r".repeat(100_000));
    expect(slow.verdict).toEqual(no("not_in_registration", 1));
    expect(slow.ms).toBeLessThan(1000);
    // An indented export still confirms.
    expect((await endpoint("  export async function GET() {}")).verdict.verdict.confirmed).toBe(true);
  });

  it("R116: a route at the root of its router is confirmed by the method alone, for a path without parameters", async () => {
    const at = async (line: string, locator: string) => {
      scratchRepo({ "src/routes/orders.ts": `${line}\n  res.json([]);\n});\n` });
      return (await run(claim("w", "endpoint", locator, "src/routes/orders.ts", 1, 3))).verdict.confirmed;
    };
    for (const first of ["'/'", '"/"', "`/`", "''", "/* list */ '/'", "['/', '/all']"]) {
      expect([first, await at(`router.get(${first}, requireUser, async (req, res) => {`, "GET /orders")]).toEqual([first, true]);
    }
    expect(await at("router.get<{}, Order[]>('/', async (req, res) => {", "GET /orders")).toBe(true);
    expect(await at("export const list = this.router.get('/', async (req, res) => {", "GET /api/orders")).toBe(true);
    // Another method, a path with a parameter, and a first argument that is not the root.
    expect(await at("router.post('/', requireUser, async (req, res) => {", "GET /orders")).toBe(false);
    expect(await at("router.get('/', async (req, res) => {", "GET /shops/:shopId/orders")).toBe(false);
    for (const first of ["'/:id'", "'/daily'", "'/' + NAME", "ROOT", "/^\\/$/"]) {
      expect([first, await at(`router.get(${first}, async (req, res) => {`, "GET /orders")]).toEqual([first, false]);
    }
    // The root argument must be of the call that registers, not of one inside it.
    expect(await at("router.post('/import', cache.get('/'), async (req, res) => {", "GET /orders")).toBe(false);
    expect(await at("router.post('/', cached('/'), async (req, res) => {", "GET /orders")).toBe(false);
    // Text in a string or a comment is not a call.
    expect(await at("router.post('/import', '.get(\"/\")', async (req, res) => { // .get('/')", "GET /orders")).toBe(false);
    // Only a decorator may leave the arguments out.
    expect(await at("const one = cache.get(); run(async (req, res) => {", "GET /orders")).toBe(false);
  });

  it("R116: a multi-line root registration is judged on the whole statement", async () => {
    scratchRepo({ "src/routes/orders.ts": "router.post(\n  '/',\n  requireUser,\n  async (req, res) => {\n    res.end();\n  },\n);\n" });
    expect(await run(claim("w", "endpoint", "POST /orders", "src/routes/orders.ts", 1, 7))).toEqual(ok(4));
    expect(await run(claim("w", "endpoint", "PUT /orders", "src/routes/orders.ts", 1, 7))).toEqual(no("not_in_registration", 4));
  });

  it("R116: NestJS decorators without a leading slash or without an argument", async () => {
    const controller = [
      "@Controller('orders')", // 1
      "export class OrdersController {",
      "  @Get()",
      "  @UseGuards(JwtAuthGuard)",
      "  async findAll(@Query('page') page: number) {",
      "    return this.orders.findAll(page);",
      "  }",
      "",
      "  @Roles('weekly', '/')", // 9
      "  @Get('daily')",
      "  @Header('cache-control', 'weekly')",
      "  daily(): Promise<Order[]> {",
      "    return this.orders.daily();",
      "  }",
      "",
      "  @Post(':id/pay')", // 16
      "  pay(@Param('id') id: string) {",
      "    return this.orders.pay(id);",
      "  }",
      "",
      "  @Post('refunds/bulk')", // 21
      "  refunds(@Body() body: RefundDto) {",
      "    return this.orders.refund(body);",
      "  }",
      "}",
    ];
    scratchRepo({ "src/orders/orders.controller.ts": `${controller.join("\n")}\n` });
    const at = (locator: string, from: number, to: number) => run(claim("w", "endpoint", locator, "src/orders/orders.controller.ts", from, to));
    expect(await at("GET /orders", 3, 7)).toEqual(ok(5));
    expect(await at("POST /orders", 3, 7)).toEqual(no("not_in_registration", 5));
    // The argument is that of the decorator named like the method, whichever decorators stand around it.
    for (const from of [9, 10]) {
      expect(await at("GET /orders/daily", from, 14)).toEqual(ok(12));
      expect(await at("GET /orders/weekly", from, 14)).toEqual(no("not_in_registration", 12));
      expect(await at("GET /orders", from, 14)).toEqual(no("not_in_registration", 12));
    }
    expect(await at("POST /orders/:id/pay", 16, 19)).toEqual(ok(17));
    expect(await at("POST /refunds/bulk", 21, 24)).toEqual(ok(22));
    // `refunds` is followed by another piece.
    expect(await at("POST /orders/refunds", 21, 24)).toEqual(no("not_in_registration", 22));
  });

  it("R116: only a decorator takes a path without a leading slash: a lookup by key is not a route", async () => {
    scratchRepo({ "src/reports/cache.ts": "const report = cache.get('daily');\nconst page = searchParams.get('page');\n" });
    expect(await run(claim("w", "endpoint", "GET /reports/daily", "src/reports/cache.ts", 1))).toEqual(no("not_in_registration", 1));
    expect(await run(claim("w", "endpoint", "GET /page", "src/reports/cache.ts", 2))).toEqual(no("not_in_registration", 2));
  });

  it("R116: Next.js route handlers match an exported method and the file path", async () => {
    const route = "const load = async () => client.request(URL, { method: GET });\n\nexport async function GET(req: Request) {\n  return Response.json(await load());\n}\n\nexport const POST = withAuth(async (req) => {\n  return Response.json({});\n});\n";
    const files = ["app/api/orders/route.ts", "src/app/api/orders/[id]/pay/route.ts", "src/app/(shop)/api/carts/route.js", "src/api/orders/route.ts", "src/app/api/orders/handler.ts"];
    scratchRepo(Object.fromEntries(files.map((f) => [f, route])));
    const get = (locator: string, file: string) => run(claim("w", "endpoint", locator, file, 3, 5));
    expect(await get("GET /api/orders", files[0]!)).toEqual(ok(3));
    expect(await run(claim("w", "endpoint", "POST /api/orders", files[0]!, 7, 9))).toEqual(ok(7));
    expect(await get("GET /api/orders/:id/pay", files[1]!)).toEqual(ok(3));
    expect(await get("GET /api/orders/[orderId]/pay", files[1]!)).toEqual(ok(3));
    expect(await get("GET /api/carts", files[2]!)).toEqual(ok(3));
    // Another method of the same file, and paths that differ in one piece.
    expect(await get("POST /api/orders", files[0]!)).toEqual(no("not_in_registration", 3));
    for (const path of ["/orders", "/api/orders/route", "/api/carts", "/api/orders/pay", "/api"]) expect(await get(`GET ${path}`, files[0]!)).toEqual(no("not_in_registration", 3));
    expect(await get("GET /api/orders/latest/pay", files[1]!)).toEqual(no("not_in_registration", 3));
    // A line that names the method but exports nothing, a file outside app/, and a file that is not a route file.
    expect(await run(claim("w", "endpoint", "GET /api/orders", files[0]!, 1))).toEqual(no("not_in_registration", 1));
    expect(await get("GET /api/orders", files[3]!)).toEqual(no("not_in_registration", 3));
    expect(await get("GET /api/orders", files[4]!)).toEqual(no("not_in_registration", 3));
    // A screen is still never a route file.
    expect(await run(claim("w", "screen", "screen:/api/orders", files[0]!, 3, 5))).toEqual(no("not_in_registration"));
  });

  it("R116: Next.js API routes match the method in the range and the file path", async () => {
    const pay = "export default async function handler(req: NextApiRequest, res: NextApiResponse) {\n  if (req.method !== 'POST') return res.status(405).end();\n  await db.draft.delete({ id: req.query.id });\n  res.status(202).end();\n}\n";
    scratchRepo({ "pages/api/orders/[id]/pay.ts": pay, "src/pages/api/orders/index.ts": pay, "src/pages/orders/api.ts": pay, "src/pages/api/page.ts": pay });
    const at = (locator: string, file: string, from = 1) => run(claim("w", "endpoint", locator, file, from, 5));
    expect(await at("POST /api/orders/:id/pay", "pages/api/orders/[id]/pay.ts")).toEqual(ok(1));
    // GET has no text in such a handler.
    expect(await at("GET /api/orders/:id/pay", "pages/api/orders/[id]/pay.ts")).toEqual(ok(1));
    expect(await at("POST /api/orders", "src/pages/api/orders/index.ts")).toEqual(ok(1));
    expect(await at("POST /api/page", "src/pages/api/page.ts")).toEqual(ok(1));
    // `db.draft.delete(` is not the DELETE method of the handler.
    expect(await at("DELETE /api/orders/:id/pay", "pages/api/orders/[id]/pay.ts")).toEqual(no("not_in_registration", 1));
    expect(await at("POST /api/orders/:id/pay", "pages/api/orders/[id]/pay.ts", 3)).toEqual(no("not_in_registration", 3));
    expect(await at("POST /api/orders/pay", "pages/api/orders/[id]/pay.ts")).toEqual(no("not_in_registration", 1));
    expect(await at("POST /orders", "src/pages/api/orders/index.ts")).toEqual(no("not_in_registration", 1));
    // Outside pages/api a page file is no endpoint.
    expect(await at("POST /orders/api", "src/pages/orders/api.ts")).toEqual(no("not_in_registration", 1));
  });

  it("R113: an import line never confirms a node", async () => {
    scratchRepo({
      "src/pages/home.tsx": "// home\nimport { listOrders } from '../api/orders';\nimport type { A } from './a';\n\nexport default function Home() {\n  return null;\n}\n",
      "src/lib.ts": "import { handlePay } from './pay';\nimport {\n  chargeCard,\n} from './gateway';\nconst r = require('./x');\nexport const l = async () => import('./orders');\n",
      "src/routes.ts": "import { x } from './x';\nrouter.get('/orders', lazy(() => import('./orders')), async (req, res) => {\n});\n",
    });
    expect(await run(claim("w", "screen", "screen:/orders", "src/pages/home.tsx", 1, 6))).toEqual(no("not_in_registration"));
    expect(await run(claim("w", "function", "src/lib.ts#handlePay", "src/lib.ts", 1, 1))).toEqual(no("symbol_missing"));
    expect(await run(claim("w", "function", "src/lib.ts#chargeCard", "src/lib.ts", 3, 3))).toEqual(no("symbol_missing"));
    expect(await run(claim("w", "queue_action", "action:handlePay", "src/lib.ts", 1, 1))).toEqual(no("not_in_registration", 1));
    expect(await run(claim("w", "external_call", "src/lib.ts#l@http:x.test", "src/lib.ts", 1, 6))).toEqual(ok(null));
    expect(await run(claim("w", "function", "src/lib.ts#l", "src/lib.ts", 6, 6))).toEqual(ok(null));
    expect(await run(claim("w", "endpoint", "GET /orders", "src/routes.ts", 2, 3))).toEqual(ok(2));
  });
});
