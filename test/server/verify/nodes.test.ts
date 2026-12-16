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
    expect(findRegistrationEnd(lines, 2, 4)).toBe(2);
  });
  it("R115: a multi-line statement ends at the first line with => (three lines)", () => {
    const lines = ["r.get(", "  '/daily/:day',", "  async (req, res) => {", "    body();", "  },", ");"];
    expect(findRegistrationEnd(lines, 1, 6)).toBe(3);
  });
  it("R115: a generic argument with { in the middle of the first line does not end the statement", () => {
    const lines = ["r.post<{ id: string }>(", "  '/:id/export',", "  async (req, res) => {"];
    expect(findRegistrationEnd(lines, 1, 3)).toBe(3);
  });
  it("R115: function or a line ending in { also ends the statement", () => {
    expect(findRegistrationEnd(["app.on('x', function () {", "a"], 1, 2)).toBe(1);
    expect(findRegistrationEnd(["a(  ", "b {  ", "c"], 1, 3)).toBe(2);
  });
  it("R115: a line that ends in ); ends the statement", () => {
    expect(findRegistrationEnd(["r.post('/a', h);  ", "s.get('/b', k);", "s.get('/c', m);"], 1, 3)).toBe(1);
    expect(findRegistrationEnd(["r.post(", "  '/a',", "  h", ");", "s.get('/b', k);"], 1, 5)).toBe(4);
    // ")," closes an argument, not the statement.
    expect(findRegistrationEnd(["r.post(", "  validate(x),", "  h);"], 1, 3)).toBe(3);
  });
  it("R115: a next line that starts with the same variable ends the statement", () => {
    expect(findRegistrationEnd(["r.post('/a', h)", "r.get('/b', k)", "r.get('/c', m)"], 1, 3)).toBe(1);
    expect(findRegistrationEnd(["  r.post('/a',", "    h)", "  r.get('/b', k)"], 1, 3)).toBe(2);
    // Another variable, also one that only begins with the same letters, is an argument on its own line.
    expect(findRegistrationEnd(["r.post(", "  reports.guard,", "  s.h)"], 1, 3)).toBe(3);
  });
  it("R115: at most 5 lines and never past the range", () => {
    const lines = ["a(", "b,", "c,", "d,", "e,", "f,", "g => {"];
    expect(findRegistrationEnd(lines, 1, 7)).toBe(5);
    expect(findRegistrationEnd(lines, 1, 3)).toBe(3);
  });
  it("R115: a one-line range (worker action table entry) is its own statement", () => {
    expect(findRegistrationEnd(["paymentRequested: handlePaymentRequested,", "next"], 1, 1)).toBe(1);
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
    expect(await run(claim("worker", "queue_action", "action:paymentRequested", "src/actions/index.ts", 4))).toEqual(ok(4));
    expect(await run(claim("worker", "queue_action", "action:chargeBack", "src/actions/index.ts", 4))).toEqual(no("not_in_registration", 4));
    const dir = s.realDir("nodes-start-");
    mkdirSync(join(dir, "src"));
    writeFileSync(join(dir, "src", "events.ts"), "io.on('chat:send', (m) => {\n  x();\n});\ncron.schedule('nightlyClean', () => {\n});\n");
    reader = new CodeReader(new Map([["svc", dir]]));
    expect(await run(claim("svc", "socket_event", "socket:chat:send", "src/events.ts", 1, 3))).toEqual(ok(1));
    expect(await run(claim("svc", "cron", "cron:nightlyClean", "src/events.ts", 4, 5))).toEqual(ok(4));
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

  it("R116: send nodes need every string on one line", async () => {
    expect(await run(claim("api", "send", "send:action:paymentRequested@src/orders/service.ts#OrderService.pay", "src/orders/service.ts", 5, 7))).toEqual(ok(null));
    expect(await run(claim("web", "send", "send:http:POST /orders/:id/pay@src/pages/checkout.tsx#submitPayment", "src/pages/checkout.tsx", 4, 7))).toEqual(ok(null));
    // a wrong action name fails
    expect(await run(claim("api", "send", "send:action:refundIssued@src/orders/service.ts#OrderService.pay", "src/orders/service.ts", 5, 7))).toEqual(no("not_in_registration"));
    // method and path on different lines never pass
    expect(await run(claim("worker", "send", "send:http:POST /charge@src/gateway.ts#PaymentGateway.charge", "src/gateway.ts", 5, 10))).toEqual(no("not_in_registration"));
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
