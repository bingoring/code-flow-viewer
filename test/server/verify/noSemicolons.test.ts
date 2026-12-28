import { afterAll, describe, expect, it } from "vitest";
import type { LinkKind, NodeKind } from "../../../src/shared/analyzerSchema";
import { codeRepo } from "../../helpers/codeRepo";
import { scratch } from "../../helpers/scratch";

// R398, R399 (R-1): code without semicolons means what it does with them.

const s = scratch();
afterAll(() => s.cleanup());

const FNS = ["charge", "ship", "refund", "audit", "list", "create", "purge"];
const SHOP = { "src/shop.ts": FNS.map((n) => `export function ${n}(o) {}`) };
const HANDLER = "export default function handler(req, res) {";

/** The lines with a `;` behind each one that marks the end of a statement with a `◆`, and without any. */
const written = (lines: string[], sign: string): string[] => lines.map((l) => l.replaceAll("◆", sign));

/** The functions that a step over all lines leads to, by a link on any of them. */
async function ledTo(kind: NodeKind, locator: string, path: string, lines: string[]): Promise<string[]> {
  const repo = codeRepo(s, { [path]: lines, ...SHOP });
  const start = await repo.node(kind, locator, `${path}:1-${lines.length}`);
  expect.soft(start.verdict).toEqual({ confirmed: true });
  const out: string[] = [];
  for (const [i, name] of FNS.entries()) {
    const to = await repo.node("function", `src/shop.ts#${name}`, `src/shop.ts:${i + 1}`);
    const kinds: LinkKind[] = ["call", "register"];
    const said = await Promise.all(lines.flatMap((_, j) => kinds.map((k) => repo.link(k, start, to, `${path}:${j + 1}`))));
    if (said.includes("confirmed")) out.push(name);
  }
  return out;
}

it("Kotlin, which has none", async () => {
  const lines = ['if (x.action == "paid")', "  charge(x)", 'if (x.action == "cancel") refund(x)', "audit(x)"];
  expect(await ledTo("queue_action", "action:paid", "src/A.kt", lines)).toEqual(["charge"]);
  expect(await ledTo("queue_action", "action:paid", "src/A.kt", ['if (x.action != "paid") refund(x)', "charge(x)"])).toEqual(["charge"]);
});

describe.each([["with semicolons", ";"], ["without semicolons", ""]])("%s", (_, sign) => {
  it.each<[string, string[], string[]]>([
    ["an `if` below another one", ["if (x.action === 'paid')", "  charge(x)◆", "if (x.action === 'cancel') refund(x)◆"], ["charge"]],
    ["a loop in an `if`", ["if (x.action === 'paid')", "  for (const y of x.all)", "    charge(y)◆", "if (x.action === 'cancel') refund(x)◆"], ["charge"]],
    ["a loop that waits", ["if (x.action === 'paid')", "  for await (const y of x.all)", "    charge(y)◆", "refund(x)◆"], ["charge"]],
    ["what is below an `if` for the others", ["if (x.action !== 'paid') refund(x)◆", "charge(x)◆"], ["charge"]],
    ["an object behind an `if` for the others", ["if (x.action !== 'paid') x.out = { a: refund(x) }◆", "charge(x)◆"], ["charge"]],
    ["a call named like a loop", ["if (x.action !== 'paid') x.with(1, 2)◆", "charge(x)◆"], ["charge"]],
    ["a call that goes on below", ["if (x.action === 'paid')", "  run(x)", "    .then(() => charge(x))◆", "refund(x)◆"], ["charge"]],
    ["`&&` below another one", ["x.action === 'paid' &&", "  charge(x)◆", "x.action === 'cancel' && refund(x)◆"], ["charge"]],
  ])("a condition for a name: %s", async (__, lines, calls) => {
    expect(await ledTo("queue_action", "action:paid", "src/a.ts", written(lines, sign))).toEqual(calls);
  });

  it.each<[string, string[], string[]]>([
    ["a `return` below a call", ["if (req.method === 'GET') {", "  list(req)◆", "  return◆", "}", "create(req)◆"], ["list"]],
    ["a `return` below an answer", ["if (req.method !== 'POST') {", "  res.status(405).end()◆", "  return◆", "}", "create(req)◆"], []],
    ["a `return` on the line of the `if`", ["if (req.method === 'GET') return list(req)◆", "create(req)◆"], ["list"]],
    ["a `return` that hangs on something else", ["if (req.method === 'GET') {", "  if (req.ok)", "    return◆", "  list(req)◆", "}", "audit(req)◆"], ["audit", "list"]],
    ["one line for each method", ["if (req.method === 'POST') create(req)◆", "if (req.method === 'GET') list(req)◆", "audit(req)◆"], ["audit", "list"]],
    ["`&&`", ["const { id } = req◆", "req.method === 'POST' && create(req)◆", "list(req)◆"], ["list"]],
    ["`||`", ["req.method === 'GET' || create(req)◆", "list(req)◆"], ["list"]],
    ["a choice below a call", ["audit(req)◆", "req.method === 'POST' ? create(req) : list(req)◆", "purge(req)◆"], ["audit", "list", "purge"]],
  ])("a handler of several methods: %s", async (__, lines, calls) => {
    expect(await ledTo("endpoint", "GET /api/orders", "pages/api/orders.ts", written([HANDLER, ...lines, "}"], sign))).toEqual(calls);
  });

  it.each<[string, string[]]>([
    ["a module that the file exports", ["module.exports = require('./v2')◆"]],
    ["a module in a member", ["app.locals.log = require('./log')◆"]],
    ["a module on a condition", ["if (process.env.V2) module.exports = require('./v2')◆"]],
    ["a module for a name", ["const v2 = require('./v2')◆"]],
  ])("a registration above %s is still there", async (__, below) => {
    const lines = written(["const app = express()◆", "app.get('/orders', list)◆", ...below], sign);
    expect(await codeRepo(s, { "src/a.ts": lines }).step("endpoint", "GET /orders", "src/a.ts:2")).toBe("confirmed");
  });

  it("a module over several lines is still taken out", async () => {
    const lines = written(["const {", "  paid,", "  // on('paid')", "}: Handlers =", "  require('./paid')◆", "const pay = worker", "  .on('paid', paid)◆"], sign);
    const repo = codeRepo(s, { "src/a.ts": lines });
    expect(await repo.step("function", "src/a.ts#paid", "src/a.ts:2")).toBe("symbol_missing");
    expect(await repo.step("queue_action", "action:paid", "src/a.ts:6-7")).toBe("confirmed");
  });

  it("a router with a second name is the same one, and what a name begins is not", async () => {
    const above = async (...lines: string[]): Promise<string> => {
      const code = written([...lines, "router.use(guard)◆", "", "router.get('/orders', list)◆"], sign);
      const repo = codeRepo(s, {
        "src/app.ts": written(["import { orders } from './orders'◆", "app.use(guard)◆", "app.use(orders)◆"], sign),
        "src/orders.ts": code,
        "src/auth.ts": ["export function guard(req, res, next) {}"],
      });
      const start = await repo.node("endpoint", "GET /orders", `src/orders.ts:${code.length}`);
      expect.soft(start.verdict).toEqual({ confirmed: true });
      return repo.link("register", start, await repo.node("filter", "src/auth.ts#guard", "src/auth.ts:1"), "src/app.ts:2");
    };
    expect(await above("export const orders = Router()◆", "const router = orders◆")).toBe("confirmed");
    expect(await above("export const orders = Router()◆", "const router = orders", "  .area('/admin')◆")).toBe("registration_misplaced");
  });
});
