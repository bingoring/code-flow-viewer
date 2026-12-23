import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { unnamedUses } from "../../src/server/verify/unnamedUses";

const SHOP = join(__dirname, "..", "..", "examples", "shop");
const read = (p: string): string => readFileSync(join(SHOP, p), "utf8");

describe("examples/shop", () => {
  it("R79: the shop repos contain every node and link of domain-model §12", () => {
    expect(read("example-api/src/routes/orders.ts")).toContain("router.post('/:id/pay', requireUser, rateLimit, async (req, res) => {");
    expect(read("example-api/src/routes/orders.ts")).toContain("router.delete('/:id', requireAdmin,");
    expect(read("example-api/src/routes/admin.ts")).toContain("router.use(requireAdmin)");
    expect(read("example-api/src/orders/service.ts")).toMatch(/class OrderService[\s\S]*pay\([\s\S]*'paymentRequested'/);
    expect(read("example-api/src/subscriptions/service.ts")).toMatch(/renew\([\s\S]*'paymentRequested'/);
    expect(read("example-api/src/queue/messages.ts")).toBe(read("example-worker/src/queue/messages.ts"));
    expect(read("example-worker/src/actions/index.ts")).toContain("paymentRequested: handlePaymentRequested");
    expect(read("example-worker/src/gateway.ts")).toMatch(/class PaymentGateway[\s\S]*charge\(/);
    expect(read("example-worker/src/gateway-response.ts")).toContain("if (body.status === 'APPROVED')");
    expect(read("example-web/src/pages/checkout.tsx")).toContain("fetch(`/orders/${id}/pay`, { method: 'POST' })");
    expect(read("example-web/src/pages/account.tsx")).toContain("fetch('/subscriptions/renew', { method: 'POST' })");
    expect(read("example-api/src/app.ts")).toContain("app.use('/admin', adminRouter)");
  });

  it("R281: the settlement starts outside the repos: one line says that it runs every night, and no code calls it or sends its message", () => {
    const repos = ["example-api", "example-web", "example-worker"];
    const files = repos.flatMap((repo) => readdirSync(join(SHOP, repo), { recursive: true, encoding: "utf8" }).filter((f) => /\.tsx?$/.test(f)).map((f) => join(repo, f)));
    const lines = files.flatMap((f) => read(f).split("\n").map((text) => ({ f, text })));
    const having = (word: RegExp) => lines.filter((l) => word.test(l.text)).map((l) => l.f);
    expect(having(/runNightlySettlement/)).toEqual(["example-worker/src/jobs/settlement.ts"]);
    expect(having(/night|schedule|cron/i)).toEqual(["example-worker/src/jobs/settlement.ts", "example-worker/src/jobs/settlement.ts"]);
    // Its name is in the two copies of the type, in its row of the actions and in the message of an error, but in no send.
    expect(having(/settlementRequested/).sort()).toEqual([
      "example-api/src/queue/messages.ts",
      "example-worker/src/actions/index.ts",
      "example-worker/src/actions/settlement.ts",
      "example-worker/src/queue/messages.ts",
    ]);
    expect(read("example-worker/src/jobs/settlement.ts")).toContain("/** Runs once a night at 02:00. The schedule is kept on the server, not in this repo. */\nexport async function runNightlySettlement(");
    expect(read("example-worker/src/settlement/payout.ts")).toContain("sum + record.amount");
  });

  it("R340: the api has unnamed filters above its mounts, look-alikes below them, and nothing that says which is which", () => {
    const uses = (f: string) => unnamedUses(f, read(join("example-api", f)).split("\n"));
    const app = read("example-api/src/app.ts").split("\n");
    const lineWith = (text: string): number => app.findIndex((l) => l.includes(text)) + 1;
    const [first, second, notFound, failed, ...rest] = uses("src/app.ts");
    expect(rest).toEqual([]);
    expect([first, second, notFound, failed].map((u) => [u?.symbol, u?.filter])).toEqual([["app.use#1", true], ["app.use#2", true], ["app.use#3", true], ["app.use#4", false]]);
    expect(first!.line).toBeGreaterThan(lineWith("express.json()"));
    expect(second!.lastLine).toBeLessThan(lineWith("app.use('/orders', ordersRouter)"));
    expect(notFound!.line).toBeGreaterThan(lineWith("app.use('/reports', reportsRouter)"));
    // A filter that turns requests away, with a pattern that a reader of text takes for a comment.
    const body = app.slice(first!.line - 1, first!.lastLine).join("\n");
    expect(body).toContain("res.status(403)");
    expect(body).toContain("\\/\\//");
    expect(uses("src/routes/subscriptions.ts").map((u) => [u.symbol, u.filter])).toEqual([["router.use#1", true]]);
    for (const f of ["src/app.ts", "src/routes/subscriptions.ts"]) expect(read(join("example-api", f))).not.toMatch(/filter|middleware(?!\/)|guard/i);
  });

  it("R115: the reports router has multi-line registrations, two router variables and a mount", () => {
    const reports = read("example-api/src/routes/reports.ts");
    expect(reports).toContain("export const reportsRouter = Router();\nconst r = reportsRouter;");
    expect(reports).toContain("r.use('/daily', requireAdmin);\nreportsRouter.use(requireUser);");
    expect(reports).toContain("r.get(\n  '/daily/:day',\n  async (req, res) => {");
    expect(reports).toContain("r.post<{ id: string }>(\n  '/:id/export',\n  async (req, res) => {");
    expect(read("example-api/src/reports/repo.ts")).toMatch(/class ReportRepo[\s\S]*find\(\)[\s\S]*db\.query\('SELECT \* FROM daily_reports'\)/);
    expect(read("example-api/src/app.ts")).toContain("app.use('/reports', reportsRouter)");
  });
});
