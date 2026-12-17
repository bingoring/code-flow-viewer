import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const read = (p: string): string => readFileSync(join(__dirname, "..", "..", "examples", "shop", p), "utf8");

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
