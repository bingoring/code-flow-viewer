import { afterAll, describe, expect, it } from "vitest";
import { codeRepo } from "../../helpers/codeRepo";
import { scratch } from "../../helpers/scratch";

// R364, R365, R366 (R-1): what of a file is code, which variable a name is, and files and lines of any shape.

const s = scratch();
afterAll(() => s.cleanup());

const OK = "confirmed";
const MISPLACED = "registration_misplaced";

const HEAD = ["import { Router } from 'express';", "const router = Router();"];
const USE = "router.use(requireUser);";
/** Enough lines between the filter and the route that the search near the evidence line does not reach the route. */
const GAP = ["log('a');", "log('b');", "log('c');", "log('d');"];
const ROUTE = ["router.get('/:id', async (req, res) => {", "  res.json({});", "});"];
const AUTH = { "src/auth.ts": ["export const requireUser = (req, res, next) => next();"] };

/** The verdict of the filter on the first line with `requireUser` for the route on the last line with `/:id` (or the event). */
async function judge(lines: string[], { path = "src/a.ts", start = "GET /orders/:id", mark = "'/:id'", more, at }: { path?: string; start?: string; mark?: string; more?: Record<string, string[]>; at?: string } = {}): Promise<string> {
  const repo = codeRepo(s, { ...AUTH, [path]: lines, ...more });
  const file = at === undefined ? lines : more![at]!;
  const first = file.findLastIndex((l) => l.includes(mark)) + 1;
  const from = await repo.node(start.startsWith("socket:") ? "socket_event" : "endpoint", start, `${at ?? path}:${first}-${Math.min(first + 2, file.length)}`);
  expect(from.verdict).toEqual({ confirmed: true });
  return repo.link("register", from, await repo.node("filter", "src/auth.ts#requireUser", "src/auth.ts:1"), `${path}:${lines.findIndex((l) => l.includes("requireUser") && !l.includes("import")) + 1}`);
}

describe("a text is no code (R364)", () => {
  it.each<[string, string[]]>([
    ["behind a line of JSX that is code", ["const help = <pre>", "const r = Router();", USE, "</pre>;"]],
    ["behind words", ["const help = <pre>", "Put this above the routes", USE, "</pre>;"]],
    ["behind an element", ["const help = <pre>", "<b>Usage</b>", USE, "</pre>;"]],
    ["behind a value", ["const help = <pre>{title}", USE, "</pre>;"]],
    ["in a fragment", ["const help = <>", "log();", USE, "</>;"]],
  ])("a filter in the text of JSX %s is none", async (_, lines) => {
    expect(await judge([...HEAD, ...lines, ...ROUTE], { path: "src/a.tsx" })).toBe("string_missing");
  });

  it.each(["const a = <p>Do {name} <b>go</b></p>;", "const b = <img src='x' />;", "const id = <T,>(x: T) => x;", "if (a < b && c > d) log();", "const c = <>{list.map((x) => <li key={x}>{x}</li>)}</>;"])("a filter next to %s is one", async (line) => {
    expect(await judge([...HEAD, line, USE, line, ...GAP, ...ROUTE], { path: "src/a.tsx" })).toBe(OK);
  });

  it.each([
    ["a value that is never null", "const half = total! / 2; /* was:"],
    ["a count", "const half = n++ / 2; /* was:"],
    ["a count down", "const half = n-- / 2; /* was:"],
    ["a member with the name of a word", "const half = stats.in / total; /* was:"],
    ["an optional member with the name of a word", "const half = stats?.of / total; /* was:"],
  ])("a filter in a comment behind a division of %s is none", async (_, line) => {
    expect(await judge([...HEAD, line, "log();", USE, "*/", "log('a');", ...ROUTE])).toBe(MISPLACED);
  });

  it("an assignment between two divisions is one", async () => {
    expect(await judge([...HEAD.slice(0, 1), "let router = Router();", USE, ...GAP, "x = y++ / 2; router = Router(); z = y / 3;", ...ROUTE])).toBe(MISPLACED);
  });

  it("a pattern behind a value that is turned around is a pattern", async () => {
    expect(await judge([...HEAD, USE, "if (!/a'b/.test(x)) log();", "const y = a + /it's/.source;", ...GAP, ...ROUTE])).toBe(OK);
  });

  it("an assignment in a template is one", async () => {
    expect(await judge([HEAD[0]!, "let router = Router();", USE, ...GAP, "log(`new ${(router = Router())}`);", ...ROUTE])).toBe(MISPLACED);
  });

  it("the text of a template is none", async () => {
    expect(await judge([HEAD[0]!, "let router = Router();", USE, ...GAP, "log(`new ${name} router = 1`);", ...ROUTE])).toBe(OK);
  });

  it("a comparison is no type", async () => {
    expect(await judge([...HEAD, "if (off) x = y < z >", USE, ...GAP, ...ROUTE])).toBe(MISPLACED);
  });

  it("a member named `with` is no head of a statement", async () => {
    expect(await judge([...HEAD, "const l = list.with(0, 1)", USE, ...GAP, ...ROUTE])).toBe(OK);
  });

  it("a filter behind a comma is none", async () => {
    expect(await judge([...HEAD, "if (off) list", "  .with(0, 1),", USE, ...GAP, ...ROUTE])).toBe(MISPLACED);
  });
});

describe("the variable of a name (R365)", () => {
  it.each([
    ["a type", "(this as any).app = express();"],
    ["an old type", "(<any>this).app = express();"],
    ["a value that is never null", "this!.app = express();"],
    ["a key", "this['app'] = express();"],
    ["a key of a type", "(this as any)['app'] = express();"],
    ["a list", "[this.app] = [express()];"],
    ["its name", "this.app = express();"],
  ])("a member of `this` is set through %s", async (_, line) => {
    expect(await judge(["class S {", "  start() {", "    this.app.use(requireUser);", `    ${line}`, "    log('a');", "    this.app.get('/:id', (req, res) => {", "      res.json({});", "    });", "  }", "}"])).toBe(MISPLACED);
  });

  it("a member of something else is another one", async () => {
    expect(await judge(["class S {", "  start() {", "    this.app.use(requireUser);", "    other.app = express();", "    log(this['name'], this.apps = 1);", "    this.app.get('/:id', (req, res) => {", "      res.json({});", "    });", "  }", "}"])).toBe(OK);
  });

  it.each(["if (require.main === module) {", "if (namespace) {", "if (x && namespace) {", "for (const m of module) {", "if (on) {"])("a `var` in the block of %s is that of the file", async (line) => {
    expect(await judge(["var router = Router();", USE, line, "  var router = Router();", "}", ...ROUTE])).toBe(MISPLACED);
  });

  it.each(["list.forEach(on ? !(router) : x => { router = Router(); });", "list.forEach(on ? a && (router) : x => { router = Router(); });", "list.forEach(on ? typeof (router) : x => { router = Router(); });", "list.forEach(on ? last === (router) : x => { router = Router(); });", "switch (a) { case (router): x => { router = Router(); } }", "list.forEach(x => { router = Router(); });"])("%s sets the variable of the file", async (line) => {
    expect(await judge([HEAD[0]!, "let router = Router();", USE, ...GAP, line, ...ROUTE])).toBe(MISPLACED);
  });

  it.each([
    ["a type with a condition", ["function build<T>(orders): T extends string ? A : B {"], "}"],
    ["a list of types with a condition", ["function build<T extends string ? A : B>(orders) {"], "}"],
    ["a promise with a condition", ["function build<T>(orders): Promise<T extends string ? A : B> {"], "}"],
    ["an arrow with a condition", ["const build = <T,>(orders): T extends string ? A : B => {"], "}"],
    ["a method named `for`", ["class B { for(orders) {"], "} }"],
    ["a method named `if`", ["const b = { if(orders) {"], "} };"],
    ["a method named `with`", ["class B { with(orders) {"], "} }"],
    ["a method of an object behind a condition", ["const x = on ? null : { build(orders) {"], "} };"],
    ["an enum", ["{ enum orders { A }"], "}"],
    ["a parameter", ["function build(orders) {"], "}"],
  ])("%s has its own", async (_, open, close) => {
    const more = {
      "src/routes/index.ts": ["const orders = require('./orders');", ...open, "const router = Router();", "router.use('/orders', orders);", "module.exports = router;", close],
      "src/routes/orders.ts": [...HEAD, ...ROUTE, "module.exports = router;"],
    };
    expect(await judge(["const api = require('./routes');", "app.use(requireUser);", "app.use('/api', api);"], { path: "src/app.ts", more, at: "src/routes/orders.ts" })).toBe(MISPLACED);
  });

  it("a mount outside of such a function has that of the file", async () => {
    const more = {
      "src/routes/index.ts": ["const orders = require('./orders');", "const router = Router();", "function count(orders) {", "  return orders.length;", "}", "router.use('/orders', orders);", "module.exports = router;"],
      "src/routes/orders.ts": [...HEAD, ...ROUTE, "module.exports = router;"],
    };
    expect(await judge(["const api = require('./routes');", "app.use(requireUser);", "app.use('/api', api);"], { path: "src/app.ts", more, at: "src/routes/orders.ts" })).toBe(OK);
  });
});

describe("a filter that is written in another way (R367)", () => {
  it("a filter of a `.use(` over several lines is one", async () => {
    expect(await judge([...HEAD, "router.use(", "  log,", "  requireUser,", ");", ...GAP, ...ROUTE])).toBe(OK);
  });

  it.each([
    ["the path of another route", ["router.use(", "  '/admin',", "  requireUser,", ");"], MISPLACED],
    ["the path of another route far below", ["router.use(", ...Array.from({ length: 6 }, () => "  // all"), "  '/admin',", "  requireUser,", ");"], MISPLACED],
    ["a path that is not read", ["router.use( // all", "  /admin/,", "  requireUser,", ");"], MISPLACED],
    ["a comment before it", ["router.use( // all", "  requireUser,", ");"], OK],
    ["its name in the function of another", ["router.use(", "  (req, res, next) => requireUser(req, next),", ");"], "string_missing"],
    ["its name as an option", ["router.use(guard({", "  requireUser: true,", "}));"], "string_missing"],
  ])("over several lines with %s", async (_, use, verdict) => {
    // The evidence is the line of the `.use(`.
    const lines = [...HEAD, ...use, ...GAP, ...ROUTE];
    const repo = codeRepo(s, { ...AUTH, "src/a.ts": lines });
    const first = lines.findLastIndex((l) => l.includes("'/:id'")) + 1;
    const from = await repo.node("endpoint", "GET /orders/:id", `src/a.ts:${first}-${first + 2}`);
    expect(await repo.link("register", from, await repo.node("filter", "src/auth.ts#requireUser", "src/auth.ts:1"), "src/a.ts:3")).toBe(verdict);
  });

  it.each([
    ["the statement of a loop", ["log('x'); while (on)"], MISPLACED],
    ["the statement of a loop behind a call of `do`", ["job.do(1); while (on)"], MISPLACED],
    ["the statement of a loop in a loop", ["do { log('x'); while (on)"], MISPLACED],
    ["below a loop", ["do log('x'); while (on)"], OK],
    ["below a type", ["type Orders = Map<string, Order>"], OK],
    ["below an exported type", ["export type Orders = api.List<Order>"], OK],
    ["below a variable with a type", ["let orders: Map<string, Order>"], OK],
    ["the end of a comparison", ["const isLow = left < 1 && 2 >"], MISPLACED],
  ])("is %s", async (_, above, verdict) => {
    const closing = above[0]!.startsWith("do {") ? ["} while (on);"] : [];
    expect(await judge([...HEAD, ...above, USE, ...closing, ...GAP, ...ROUTE])).toBe(verdict);
  });

  it("a route below a loop without braces is one", async () => {
    expect(await judge([...HEAD, USE, ...GAP, "do log(); while (off)", ...ROUTE])).toBe(OK);
  });
});

describe("a server of sockets (R347)", () => {
  const event = (...lines: string[]): Promise<string> => judge([...lines, "hub.use(requireUser);", ...GAP, "hub.on('order.updated', (id) => {", "  log();", "});", ...(lines.at(-1)!.endsWith("{") ? ["}"] : [])], { start: "socket:order.updated", mark: "'order.updated'" });

  it.each([
    ["by its library", ["const socketio = require('socket.io');", "const hub = socketio.listen(http);"]],
    ["by a name for the whole library", ["import SocketServer from 'socket.io';", "const hub = new SocketServer(http);"]],
    ["by a list of the library", ["import { Server as Hub } from 'socket.io';", "const hub = new Hub(http);"]],
    ["by a type with the name of the whole library", ["import SocketServer from 'socket.io';", "export function f(hub: SocketServer) {"]],
    ["by a type in another", ["import type { Server as IOServer } from 'socket.io';", "export function f(hub: Readonly<IOServer>) {"]],
  ])("%s has no filter for the events that it gets", async (_, lines) => {
    expect(await event(...lines)).toBe(MISPLACED);
  });

  it.each([[["import type { Socket } from 'socket.io';", "export function f(hub: Socket) {"]], [["import type { Socket as Hub } from 'socket.io';", "export function f(hub: Readonly<Hub>) {"]], [["export function f(hub) {"]]])("a socket has: %s", async (lines) => {
    expect(await event(...lines)).toBe(OK);
  });
});

describe("a file of any shape (R366)", () => {
  it.each(["module.exports.", "exports.", "module.exports", "export", "export {", "export default", "export * from", "module.", "router."])("a router file that ends with %s is judged", async (end) => {
    const more = { "src/routes/users.ts": [...HEAD, end], "src/routes/orders.ts": [...HEAD, ...ROUTE, "export default router;"] };
    const app = ["import users from './routes/users';", "import orders from './routes/orders';", "app.use(requireUser);", "app.use('/users', users);", "app.use('/orders', orders);"];
    expect([OK, MISPLACED]).toContain(await judge(app, { path: "src/app.ts", more, at: "src/routes/orders.ts" }));
  });

  it.each(["wss = new", "wss =", "const wss = new", "wss: ", "new", "wss.", "wss.of(", "this.wss = new"])("a file of sockets that ends with %s is judged", async (end) => {
    expect([OK, MISPLACED]).toContain(await judge(["wss.use(requireUser);", ...GAP, "wss.on('order.updated', (id) => {", "  log();", "});", end], { start: "socket:order.updated", mark: "'order.updated'" }));
  });
});

describe("the time a file takes (R366)", () => {
  /** Far above what these take alone (0.3 s), as other tests run beside them, and far below a time that grows with the square (10 s). */
  const LIMIT = 4000;
  const many = (n: number, f: (i: number) => string): string[] => Array.from({ length: n }, (_, i) => f(i));
  const deep = (n: number, open: string, inside: string): string[] => [...many(n, () => open), ...many(n, () => inside), ...many(n, () => "}")];

  it.each<[string, string[]]>([
    ["texts on a line", [`const all = [${many(320_000, (i) => `'name${i}'`).join(", ")}];`]],
    ["comments on a line", [many(400_000, () => "/* a */").join(" ")]],
    ["blocks in blocks", deep(80_000, "{", "var a;")],
    ["conditions in conditions", deep(80_000, "if (on) {", "var a;")],
    ["modules on a line", [many(64_000, (i) => `a${i} = require('b');`).join(" ")]],
    ["spaces behind a variable", [`const pay =${" ".repeat(64_000)}1;`]],
    ["spaces behind a module", [`const pay = await import('a')${" ".repeat(64_000)}+ 1;`]],
    ["types in types", [`type A = ${"B<".repeat(16_000)}C${">".repeat(16_000)};`]],
    ["comparisons", [`const pay = [${many(32_000, (i) => `a${i}<b`).join(", ")}];`]],
  ])("grows with its size: %s", async (_, lines) => {
    const start = performance.now();
    expect(await judge([...HEAD, USE, ...GAP, ...lines, ...ROUTE])).toBe(OK);
    expect(performance.now() - start).toBeLessThan(LIMIT);
  });

  it("grows with its size: calls in calls of a registration", async () => {
    const start = performance.now();
    await judge([...HEAD, USE, ...GAP, `router.get('/:id', get, ${"a.has('x' + ".repeat(80_000)}1${")".repeat(80_000)});`], { mark: "'/:id'" });
    expect(performance.now() - start).toBeLessThan(LIMIT);
  });

  it("grows with its size: a chain of members", async () => {
    const start = performance.now();
    await judge(["wss.use(requireUser);", ...GAP, `${"wss.".repeat(40_000)}wss;`, "wss.on('order.updated', (id) => {", "  log();", "});"], { start: "socket:order.updated", mark: "'order.updated'" });
    expect(performance.now() - start).toBeLessThan(LIMIT);
  });

  it.each<[string, string]>([
    ["an object", `const x = { ${many(16_000, (i) => `a${i}: { pay() {} }`).join(", ")} };`],
    ["variables", `var ${many(16_000, (i) => `a${i}={pay(){}}`).join(",")};`],
    ["functions", `const x = { ${many(16_000, (i) => `a${i}: function () { return { pay() {} }; }`).join(", ")} };`],
  ])("grows with its size: the owners of many methods in %s", async (_, line) => {
    const repo = codeRepo(s, { "src/a.js": [line] });
    const start = performance.now();
    expect.soft(await repo.step("function", "src/a.js#B.pay", "src/a.js:1")).toBe("symbol_missing");
    expect(performance.now() - start).toBeLessThan(LIMIT);
  });

  // R515
  it.each<[string, string, string[]]>([
    ["the same name in an object", "'paid'", ["  const names = {", ...many(32_000, (i) => `    k${i}: 'paid',`), "  };"]],
    ["the same name in the arguments of a call", "'paid'", ["  store(", ...many(32_000, () => "    'paid',"), "  );"]],
  ])("grows with its size: %s", async (_, name, lines) => {
    const repo = codeRepo(s, { "src/a.ts": ["export function run(o) {", ...lines, `  queue.add(${name}, o);`, "}"] });
    const start = performance.now();
    expect.soft(await repo.step("send", "send:action:paid@src/a.ts#run", `src/a.ts:1-${lines.length + 3}`)).toBe(OK);
    expect(performance.now() - start).toBeLessThan(LIMIT);
  });

  it.each<[string, string, string[], string[]]>([
    ["the arguments and values that are names", "src/a.ts", many(8_000, (i) => `  if (req.a${i}) return null;`), []],
    ["the elements of a page", "src/a.tsx", [], ["export const Icon = () => <svg>", ...many(16_000, () => '  <path d="M1" fill="red" />'), "</svg>;"]],
    ["calls with the name of a method in each other", "src/a.ts", [`  run(${"cache.put(a, ".repeat(40_000)}1${")".repeat(40_000)});`], []],
  ])("grows with its size: %s", async (_, path, body, below) => {
    const lines = ["app.get('/orders', (req, res) => {", ...body, "  pay(req);", "});", ...below];
    const repo = codeRepo(s, { [path]: lines, "src/pay.ts": ["export function pay(o) {}"] });
    const start = performance.now();
    const from = await repo.node("endpoint", "GET /orders", `${path}:1-${body.length + 3}`);
    expect.soft(await repo.link("call", from, await repo.node("function", "src/pay.ts#pay", "src/pay.ts:1"), `${path}:${body.length + 2}`)).toBe(OK);
    expect(performance.now() - start).toBeLessThan(LIMIT);
  });

  it("a sum with a bracket that does not close leaves the rest of the file readable", async () => {
    const repo = codeRepo(s, { "src/a.js": ["export function pay(o) {", "  return 1;", "}", 'const url = base + (id + "/x";'] });
    expect(await repo.step("function", "src/a.js#pay", "src/a.js:1-3")).toBe(OK);
  });

  it("grows with its size: open brackets in a registration", async () => {
    const repo = codeRepo(s, { "src/a.ts": [`const t = { paid: h ${",[".repeat(120_000)}`], "src/h.ts": ["export function h() {}"] });
    const from = await repo.node("queue_action", "action:paid", "src/a.ts:1");
    const start = performance.now();
    await repo.link("register", from, await repo.node("function", "src/h.ts#h", "src/h.ts:1"));
    expect(performance.now() - start).toBeLessThan(LIMIT);
  });
});
