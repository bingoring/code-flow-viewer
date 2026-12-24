import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { CodeReader } from "../../../src/server/verify/codeReader";
import { verifyLink } from "../../../src/server/verify/links";
import { verifyNode } from "../../../src/server/verify/nodes";
import { mountedFilters } from "../../../src/server/verify/mounts";
import type { VerifiedNode } from "../../../src/server/verify/types";
import type { NodeKind } from "../../../src/shared/analyzerSchema";
import { nodeKey } from "../../../src/shared/locator";
import { scratch } from "../../helpers/scratch";

// R118 (2-7): a filter that the app or a parent router takes in another file than the endpoint. Every repo here is made up.

const s = scratch();
afterAll(() => s.cleanup());

type Files = Record<string, string[]>;

const APP = "src/app.ts";
const ORDERS = "src/routes/orders.ts";
const INDEX = "src/routes/index.ts";
const AUTH = "src/auth.ts";

const route = (receiver: string): string[] => [`${receiver}.get('/:id', async (req, res) => {`, "  res.json({});", "});"];
/** A route file that default-exports its router. */
const ordersFile = (...tail: string[]): string[] => ["import { Router } from 'express';", "const router = Router();", ...route("router"), ...(tail.length ? tail : ["export default router;"])];
const app = (...body: string[]): string[] => ["import express from 'express';", "import ordersRouter from './routes/orders';", "import { requireUser } from './auth';", "const app = express();", ...body];
/** The usual app: the filter above the line that mounts the router. */
const GOOD = app("app.use(requireUser);", "app.use('/orders', ordersRouter);");

/** Judges `requireUser` as a filter of GET /orders/:id, with the first line of `file` that holds `mark` (by default its `.use(` line) as evidence. */
async function judge(files: Files, { file = APP, mark = "", endpoint = ORDERS, filterRepo = "api", evidenceRepo = "api", kind = "endpoint" as NodeKind, locator = "GET /orders/:id" } = {}) {
  const all: Files = { [ORDERS]: ordersFile(), [AUTH]: ["export const requireUser = (req, res, next) => next();"], ...files };
  const dir = s.realDir("mounts-");
  for (const [path, lines] of Object.entries(all)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), `${lines.join("\n")}\n`);
  }
  const reader = new CodeReader(new Map([["api", dir], ["other", dir]]));
  const node = async (repoKey: string, k: NodeKind, loc: string, path: string, lineStart: number, lineEnd: number): Promise<VerifiedNode> => ({
    key: nodeKey(repoKey, k, loc), repoKey, kind: k, locator: loc, name: loc, path, lineStart, lineEnd, inputs: [], outputs: [], role: null, notes: [],
    ...(await verifyNode({ node: { repo: repoKey, kind: k, locator: loc, path, lineStart, lineEnd } }, reader, new Set())),
  });
  const lineOf = (path: string, text: string): number => all[path]!.findIndex((l) => l.includes(text)) + 1;
  const start = lineOf(endpoint, kind === "endpoint" ? ".get(" : locator.split(":")[1]!);
  const from = await node("api", kind, locator, endpoint, start, start + 2);
  expect(from.verdict).toEqual({ confirmed: true });
  const to = await node(filterRepo, "filter", `${AUTH}#requireUser`, AUTH, 1, 1);
  const line = mark ? lineOf(file, mark) : all[file]!.findIndex((l) => l.includes(".use(") && l.includes("requireUser")) + 1;
  expect(line).toBeGreaterThan(0);
  const verdict = await verifyLink({ kind: "register", evidence: [{ repo: evidenceRepo, path: file, line }] }, from, to, reader, new Set());
  return { result: verdict.verdict.confirmed ? "confirmed" : verdict.verdict.reason, used: verdict.evidence, line, states: reader.fileStates().map((f) => f.path).sort() };
}
const result = async (...args: Parameters<typeof judge>) => (await judge(...args)).result;

describe("a filter above the mount of the endpoint's router (R118, 2-7)", () => {
  it("is confirmed on its `.use(` line", async () => {
    const r = await judge({ [APP]: GOOD });
    expect(r.result).toBe("confirmed");
    expect(r.used).toEqual({ repoKey: "api", path: APP, line: r.line });
  });

  it("R117: a claimed line that is off by up to two still finds it", async () => {
    const lines = app("app.use(requireUser);", "", "app.use('/orders', ordersRouter); // mount");
    const r = await judge({ [APP]: lines }, { mark: "// mount" });
    expect(r).toMatchObject({ result: "confirmed", used: { path: APP, line: lines.indexOf("app.use(requireUser);") + 1 } });
  });

  it.each<[string, Files]>([
    ["a named import", { [APP]: ["import { ordersRouter } from './routes/orders';", "app.use(requireUser);", "app.use(ordersRouter);"], [ORDERS]: ["export const ordersRouter = Router();", ...route("ordersRouter")] }],
    ["a renamed import", { [APP]: ["import { ordersRouter as orders } from './routes/orders';", "app.use(requireUser);", "app.use(orders);"], [ORDERS]: ["export const ordersRouter = Router();", ...route("ordersRouter")] }],
    ["a default import by name", { [APP]: ["import { default as orders } from './routes/orders';", "app.use(requireUser);", "app.use(orders);"] }],
    ["an import list over several lines", { [APP]: ["import express, {", "  type Express,", "} from 'express';", "import {", "  other,", "  ordersRouter,", "} from './routes/orders';", "app.use(requireUser);", "app.use(ordersRouter);"], [ORDERS]: ["export const ordersRouter = Router();", ...route("ordersRouter")] }],
    ["a namespace import of a module that is the router", { [APP]: ["import * as orders from './routes/orders';", "app.use(requireUser);", "app.use(orders);"], [ORDERS]: ordersFile("export = router;") }],
    ["import with require", { [APP]: ["import orders = require('./routes/orders');", "app.use(requireUser);", "app.use(orders);"], [ORDERS]: ordersFile("module.exports = router;") }],
    ["a required module", { [APP]: ["const orders = require('./routes/orders');", "app.use(requireUser);", "app.use('/orders', orders);"], [ORDERS]: ["const router = require('express').Router();", ...route("router"), "module.exports = router;"] }],
    ["a module required in the mount", { [APP]: ["app.use(requireUser);", "app.use(require('./routes/orders'));"], [ORDERS]: ordersFile("module.exports = router;") }],
    ["a name with the file extension of the output", { [APP]: ["import orders from './routes/orders.js';", "app.use(requireUser);", "app.use(orders);"] }],
    ["a router with a second name", { [APP]: ["import { ordersRouter } from './routes/orders';", "app.use(requireUser);", "app.use(ordersRouter);"], [ORDERS]: ["export const ordersRouter = Router();", "const router = ordersRouter;", ...route("router")] }],
    ["other lines and blocks between", { [APP]: app("app.use(requireUser);", "app.use(express.json({", "  limit: '1mb',", "}));", "if (debug) {", "  app.use(logBody);", "}", "app.use('/orders', ordersRouter);") }],
    ["a mount over several lines", { [APP]: app("app.use(requireUser);", "app.use(", "  '/orders',", "  ordersRouter,", ");") }],
    ["an export list", { [APP]: GOOD, [ORDERS]: ordersFile("export { router as default };") }],
    ["a name in an export list", { [APP]: ["import { orders } from './routes/orders';", "app.use(requireUser);", "app.use(orders);"], [ORDERS]: ordersFile("export { router as orders, type Order };") }],
    ["a later name in an export list", { [APP]: ["import { orders } from './routes/orders';", "app.use(requireUser);", "app.use(orders);"], [ORDERS]: ordersFile("export { audit, router as orders };", "function audit() {}") }],
    ["an import list with comments", { [APP]: ["import {", "  // the shop", "  orders, // all of them", "} from './routes/orders';", "app.use(requireUser);", "app.use(orders);"], [ORDERS]: ordersFile("export { router as orders };") }],
    ["a type of the route file", { [APP]: ["import type { Order } from './routes/orders';", "import orders, { type Item } from './routes/orders';", "const last: Order | Item | null = null;", "app.use(requireUser);", "app.use(orders);"] }],
    ["an import back from a file that mounts something", { [APP]: ["import orders from './routes/orders';", "import { listen } from './socket';", "app.use(requireUser);", "app.use(orders);", "listen(app);"], "src/socket.ts": ["import { app } from './app';", "io.use(allow);", "export const listen = () => io.attach(app);"] }],
    ["two names of one module", { [APP]: ["import orders from './routes/orders';", "import { requireUser, audit } from './auth';", "app.use(requireUser);", "app.use(orders);", "audit(app);"] }],
    ["two mounts below the filter", { [APP]: app("app.use(requireUser);", "app.use('/orders', ordersRouter);", "app.use('/v1/orders', ordersRouter);") }],
    ["the router named in comments", { [APP]: app("// ordersRouter needs a user", "/** ordersRouter:", " * ordersRouter */", "app.use(requireUser); // before ordersRouter", "app.use('/orders', ordersRouter);") }],
    ["a comment that opens and closes in the middle of lines", { [APP]: app("app.set('x', /* a */ 1); /* b */", "docs({ files: ['./src/**/*.md'] });", "app.use(requireUser);", "app.use('/orders', ordersRouter);") }],
    ["a string with an escaped quote and the start of a comment", { [APP]: app("log('it\\'s /* open');", "app.use(requireUser);", "app.use('/orders', ordersRouter);") }],
    ["another router in front of a filter in the mount", { [APP]: ["import users from './routes/users';", ...app("app.use('/orders', users, requireUser, ordersRouter);")], "src/routes/users.ts": ["const router = Router();", "export default router;"] }],
    ["a comment that ends above the filter", { [APP]: app("app.set('x', 1); /* off:", "app.use(legacy);", "*/", "app.use(requireUser);", "app.use('/orders', ordersRouter);") }],
    ["the name of the router as a piece of a path", { [APP]: ["import routes from './routes/orders';", "app.use(requireUser);", "app.use(routes);", "docs({ files: ['./routes/**/*.ts'] });"] }],
    ["a member of a module as the filter", { [APP]: ["import * as auth from './auth';", "import orders from './routes/orders';", "app.use(auth.requireUser);", "app.use(orders);"] }],
    ["a filter made by a call", { [APP]: app("app.use(requireUser({ optional: false }));", "app.use('/orders', ordersRouter);") }],
    ["an app inside a function and a class member", { [APP]: ["import orders from './routes/orders';", "class Server {", "  start() {", "    this.app.use(requireUser);", "    this.app.use(orders);", "  }", "}"] }],
  ])("follows %s", async (_, files) => {
    expect(await result(files)).toBe("confirmed");
  });

  it("follows routers that mount routers, through index files", async () => {
    const files: Files = {
      [APP]: ["import routes from './routes';", "app.use(requireUser);", "app.use(routes);"],
      [INDEX]: ["import users from './users';", "import v1 from './v1';", "const router = Router();", "router.use(users);", "router.use('/v1', v1);", "export default router;"],
      "src/routes/users.ts": ["const router = Router();", "export default router;"],
      "src/routes/v1/index.ts": ["const router = Router();", "router.use('/orders', require('../orders'));", "module.exports = router;"],
    };
    expect(await result(files)).toBe("confirmed");
  });

  it("confirms a filter of a parent router", async () => {
    const index = (...body: string[]) => ["import orders from './orders';", "import { requireUser } from '../auth';", "const router = Router();", ...body, "export default router;"];
    expect(await result({ [INDEX]: index("router.use(requireUser);", "router.use('/orders', orders);") }, { file: INDEX })).toBe("confirmed");
    expect(await result({ [INDEX]: index("router.use('/orders', orders);", "router.use(requireUser);") }, { file: INDEX })).toBe("registration_misplaced");
  });

  it("confirms a filter written before the router in the mount itself, also with a path", async () => {
    expect(await result({ [APP]: app("app.use('/orders', requireUser, ordersRouter);") }, { mark: "requireUser, ordersRouter" })).toBe("confirmed");
    expect(await result({ [APP]: app("app.use(", "  '/orders',", "  requireUser,", "  ordersRouter,", ");") }, { mark: "  requireUser," })).toBe("confirmed");
    // Written after the router, it runs after the endpoint.
    expect(await result({ [APP]: app("app.use('/orders', ordersRouter, requireUser);") }, { mark: "ordersRouter, requireUser" })).toBe("registration_misplaced");
    // A path with the name of the filter is no filter.
    expect(await result({ [APP]: app("app.use('requireUser', rateLimit, ordersRouter);") }, { mark: "rateLimit" })).toBe("string_missing");
  });
});

describe("what is not a filter of the endpoint (R118, 2-7)", () => {
  it.each<[string, Files]>([
    ["a filter below the mount", { [APP]: app("app.use('/orders', ordersRouter);", "app.use(requireUser);") }],
    ["a filter between two mounts of the same router", { [APP]: app("app.use('/a', ordersRouter);", "app.use(requireUser);", "app.use('/b', ordersRouter);") }],
    ["a filter of another app", { [APP]: app("admin.use(requireUser);", "app.use('/orders', ordersRouter);") }],
    ["a filter inside a condition", { [APP]: app("if (strict) {", "  app.use(requireUser);", "}", "app.use('/orders', ordersRouter);") }],
    ["a filter under a condition without braces", { [APP]: app("if (strict)", "  app.use(requireUser);", "app.use('/orders', ordersRouter);") }],
    ["a filter in an arrow function without braces", { [APP]: app("const secure = () =>", "  app.use(requireUser);", "app.use('/orders', ordersRouter);") }],
    ["a mount inside a condition: not looked into", { [APP]: app("app.use(requireUser);", "if (enabled) {", "  app.use('/orders', ordersRouter);", "}") }],
    ["a mount on an app of another function", { [APP]: app("app.use(requireUser);", "export function createPublicApp() {", "  const app = express();", "  app.use('/orders', ordersRouter);", "  return app;", "}") }],
    ["a mount in a function that is called before the filter", { [APP]: app("mountRoutes();", "app.use(requireUser);", "function mountRoutes() {", "  app.use('/orders', ordersRouter);", "}") }],
    ["a filter in another function", { [APP]: app("function a(app) {", "  app.use(requireUser);", "}", "function b(app) {", "  app.use('/orders', ordersRouter);", "}") }],
    ["a filter for a path", { [APP]: app("app.use('/admin', requireUser);", "app.use('/orders', ordersRouter);") }],
    ["a filter for a list of paths", { [APP]: app("app.use(['/a', '/b'], requireUser);", "app.use('/orders', ordersRouter);") }],
    ["a filter for a pattern", { [APP]: app("app.use(/admin/, requireUser);", "app.use('/orders', ordersRouter);") }],
    ["no mount at all", { [APP]: app("app.use(requireUser);") }],
    ["a filter in a comment over several lines", { [APP]: app("/*", "app.use(requireUser);", "*/", "app.use('/orders', ordersRouter);") }],
    // `legacy.ts` hands the app to `older.ts`, which mounts the router, or passes a request on itself.
    ...[
      ["  mountOlder(app);"],
      ["  mountOlder(this.app);"],
      ["  mountOlder(", "    server,", "  );"],
      ["  mountOlder({ app });"],
      ["  mountOlder(loadConfig(), app as Express);"],
      ["  new Older().register(app);"],
      ["  versions.forEach((version) => {", "    older[version](app);", "  });"],
      ["  server.get('*', (req, res, next) => orders(req, res, next));"],
      ["  server.get('*', (req, res, next) => orders.handle(req, res, next));"],
      ["  server.get('/legacy/:id', makeOrders());"],
    ].map((body): [string, Files] => [`an earlier call of a function with ${body.join(" ")}`, {
      [APP]: ["import { mountLegacy } from './legacy';", ...app("mountLegacy(app);", "app.use(requireUser);", "app.use('/orders', ordersRouter);")],
      "src/legacy.ts": [body.some((l) => /\borders\b/.test(l)) ? "import orders from './routes/orders';" : "import { Older, makeOrders, mountOlder, older } from './older';", "export function mountLegacy(server) {", ...body, "}"],
      "src/older.ts": ["import orders from './routes/orders';", "export function mountOlder(server) {", "  server.get('/older/:id', orders);", "}", "export const makeOrders = () => orders;"],
    }]),
    ["an earlier import of a file that mounts the router when it is loaded", { [APP]: app("require('./legacy');", "app.use(requireUser);", "app.use('/orders', ordersRouter);"), "src/legacy.ts": ["import { mountOlder } from './older';", "function main() {", "  mountOlder(server);", "}", "main();"], "src/older.ts": ["import orders from './routes/orders';", "export const mountOlder = (server) => server.get('/older/:id', orders);"] }],
    ["a module that takes a constant from the route file", { [APP]: ["import { audit } from './audit';", ...app("app.use(requireUser);", "app.use('/orders', ordersRouter);", "audit(app);")], "src/audit.ts": ["import { LIMIT } from './routes/orders';", "export const audit = (app) => log(app, LIMIT);"] }],
    ["a filter in a comment that opens after code", { [APP]: app("app.set('x', 1); /* off for now:", "app.use(requireUser);", "*/", "app.use('/orders', ordersRouter);") }],
    ["a filter in a comment that opens after another one", { [APP]: app("/* a */ /* off for now:", "app.use(requireUser);", "*/", "app.use('/orders', ordersRouter);") }],
    ["a filter in the second of two comments that open after code", { [APP]: app("app.set('x', 1); /* a", "*/ app.set('y', 1); /* off for now:", "app.use(requireUser);", "*/", "app.use('/orders', ordersRouter);") }],
    ["an earlier mount behind a comment with slashes in it", { [APP]: app("init(); /* see // */ app.use('/legacy', ordersRouter);", "app.use(requireUser);", "app.use('/orders', ordersRouter);") }],
    ["a filter in the second comment of a line, which stays open", { [APP]: app("init(); /* a */ go(); /* off for now:", "app.use(requireUser);", "*/", "app.use('/orders', ordersRouter);") }],
    ["an earlier use of the router behind an address in a text over several lines", { [APP]: app("const page = `", "  http://shop.test/${link(ordersRouter)}", "`;", "app.use(requireUser);", "app.use('/orders', ordersRouter);") }],
    ["a filter in the mount behind a module that reaches the router", { [APP]: ["import open from './open';", ...app("app.use('/orders', open, requireUser, ordersRouter);")], "src/open.ts": ["import orders from './routes/orders';", "const router = Router();", "router.use(orders);", "export default wrap(router);"] }],
    ["a filter in the mount behind a call of the router", { [APP]: app("app.use('/orders', (req, res, next) => ordersRouter(req, res, next), requireUser, ordersRouter);") }],
    ["a mount in a comment that opens after code", { [APP]: app("app.use(requireUser);", "app.set('x', 1); /* off for now:", "app.use('/orders', ordersRouter);", "*/") }],
    ["a mount in a comment over several lines", { [APP]: app("app.use(requireUser);", "/* off:", "app.use('/orders', ordersRouter);", "*/") }],
    ["a mount after a sign at the start of a line", { [APP]: app("const n = 2", "* mount(ordersRouter);", "app.use(requireUser);", "app.use('/orders', ordersRouter);") }],
    ["a mount that is a comment", { [APP]: app("app.use(requireUser);", "// app.use('/orders', ordersRouter);") }],
    // The request may reach the router through a mount that the filter does not cover, whatever that mount looks like.
    ...[
      "app.use('/orders', cors()).use('/orders', ordersRouter);",
      "if (legacy) app.use('/orders', ordersRouter);",
      "app.use('/orders', wrap(ordersRouter));",
      "app.use('/orders', [ordersRouter]);",
      "this.server.app.use('/orders', ordersRouter);",
      "app.use('/orders', cors({ origin: /^https?:\\/\\// }), ordersRouter);",
      "app.use('/orders', require('./routes/orders'));",
      "app.use('/orders', /* v1 */ ordersRouter);",
      "/* v1 */ app.use('/orders', ordersRouter);",
      "app.use('/orders', wrap(/* v1 */ordersRouter));",
      "admin.use('/orders', ordersRouter);",
      "const legacy = ordersRouter;",
      "app.use('/orders', ...ordersRouter);",
      "app.get('/orders', tag(' //'), ordersRouter);",
      "if (legacy) app.use('/orders', require('./routes/orders'));",
      "app.use('/orders', require('./routes/orders').router);",
      "app.use('/orders', (await import('./routes/orders')).default);",
      "const legacy = require('./routes/orders'); app.use('/orders', legacy);",
      "const cors = require('cors'), legacy = require('./routes/orders');",
      "const { router: legacy } = require('./routes/orders');",
      "require('./routes/orders').mount(app);",
      "for (const file of ['./routes/orders', './routes/users']) app.use(load(file));",
    ].map((earlier): [string, Files] => [`an earlier mount: ${earlier}`, { [APP]: app(earlier, "app.use(requireUser);", "app.use('/legacy', ordersRouter);") }]),
    ...([
      ["a namespace", ["import * as all from './routes/orders';", "app.use('/orders', all.router);"]],
      ["an import list with a comment inside", ["import {", "  /* old */ router as legacy", "} from './routes/orders';", "app.use('/orders', legacy);"]],
      ["the line that ends a comment", ["/* legacy", "*/ app.use('/orders', ordersRouter);"]],
      ["the lines after an import with require", ["import cfg = require('./cfg');", "app.use('/orders', ordersRouter);", "// copied from 'legacy'"]],
      ["a name that is imported twice", ["import legacy from './routes/orders';", "import legacy from './routes/users';", "app.use('/orders', legacy);"]],
    ] as [string, string[]][]).map(([name, earlier]): [string, Files] => [`an earlier mount through ${name}`, { [APP]: app(...earlier, "app.use(requireUser);", "app.use('/legacy', ordersRouter);"), [ORDERS]: ordersFile("export default router;", "export { router };") }]),
    // The same through a file that mounts or hands on the router in a way that is not followed.
    ...([
      ["wraps it", ["import orders from './orders';", "const router = Router();", "router.use('/o', wrap(orders));", "export default router;"]],
      ["chains it", ["import orders from './orders';", "const router = Router();", "router.use(cors()).use('/o', orders);", "export default router;"]],
      ["takes it with .all", ["import orders from './orders';", "const router = Router();", "router.all('/o/*', orders);", "export default router;"]],
      ["is a function", ["import orders from './orders';", "export default (app) => {", "  app.use('/o', orders);", "};"]],
      ["re-exports it", ["export { default } from './orders';"]],
      ["re-exports all of it", ["export * from './orders';"]],
      ["exports what it imported", ["import orders from './orders';", "export default orders;"]],
      ["lists what it imported", ["import orders from './orders';", "export { orders as default };"]],
      ["is another module's require", ["module.exports = require('./orders');"]],
      ...[
        ["export {", "  orders,", "  users,", "};"],
        ["module.exports = { orders };"],
        ["module.exports = {", "  orders,", "};"],
        ["exports.orders = orders;"],
        ["export default { orders };"],
        ["export default {", "  list: () => {", "    log();", "  },", "  orders,", "};"],
        ["export default {", "  list: () => {", "    log();", "  },", "  v1: {", "    orders,", "  },", "};"],
        ["export const routes = [orders];"],
        ["export const legacy = orders;"],
        ["const routes = { orders };", "export default routes;"],
        ["module.exports = {", "  orders: require('./orders'),", "};"],
        ["const router = Router();", "router.all('*', orders);", "export default router;"],
        ["const router = Router();", "router.all(/^\\/legacy/, orders);", "export default router;"],
        ["const router = Router();", "router.all(LEGACY, orders);", "export default router;"],
        ["const router = Router();", "router.route('/legacy').all(orders);", "export default router;"],
        ["const router = Router();", "router.get('/legacy', orders);", "export default router;"],
        ["const router = Router();", "router.get(", "  '/legacy',", "  orders,", ");", "export default router;"],
        ["const router = Router();", "if (legacy) {", "  router.get('/legacy', orders);", "}", "export default router;"],
        ["export default () => orders;"],
        ["const router = Router();", "legacyPaths.forEach((path) => {", "  router.get(path, orders);", "});", "export default router;"],
        ["module.exports = (app) => {", "  app.get('/legacy', orders);", "};"],
        ["export default (app) => {", "  app.all(LEGACY, orders);", "};"],
        ["export function mount(server) {", "  server.get(", "    '/legacy',", "    wrap(orders),", "  );", "}"],
        ["export class Legacy {", "  mount(server) {", "    server.post('/legacy', orders);", "  }", "}"],
        ["export function routes() {", "  return orders;", "}"],
        ["export function routes() {", "  return { orders };", "}"],
        ["export function mount(server) {", "  server.get('/legacy', orders.router);", "}"],
        ["export function mount(server) {", "  server.get('/legacy', require('./orders'));", "}"],
        ["export default (app) => {", "  app.all('*', orders);", "};"],
        ["export default (app) => {", "  app.route('/legacy').all(orders);", "};"],
      ].map((lines): [string, string[]] => [`has ${lines.join(" ")}`, ["import orders from './orders';", "import users from './users';", ...lines]]),
      ["cannot be read whole", ["import router from './v1';", "export default router;"]],
    ] as [string, string[]][]).map(([name, index]): [string, Files] => [`an earlier mount of a file that ${name}`, {
      [APP]: app("import api from './routes';", "app.use('/api', api);", "app.use(requireUser);", "app.use('/orders', ordersRouter);"),
      [INDEX]: index,
      "src/routes/v1.ts": ["import orders from './orders';", "const router = Router();", "if (v1) router.use(orders);", "export default router;"],
    }]),
    ["a second mount on the line of the first", { [APP]: app("app.use('/admin', requireUser, ordersRouter); app.use('/orders', ordersRouter);") }],
    ["the router in use on the line after its mount", { [APP]: app("app.use(requireUser);", "app.use('/orders', ordersRouter);", "publish(ordersRouter);") }],
    ["two names of a router whose own name is declared twice", { [APP]: GOOD, [ORDERS]: ["const base = Router();", "const router = base;", "const open = base;", "function other() {", "  const base = Router();", "}", ...route("open"), "export default router;"] }],
    ["the name of two imports", { [APP]: ["import orders from './routes/orders';", "import orders from './routes/users';", "app.use(requireUser);", "app.use(orders);"] }],
    ["a later mount on another app", { [APP]: app("app.use(requireUser);", "app.use('/orders', ordersRouter);", "publicApp.use('/orders', ordersRouter);") }],
    ["a filter in one of two mounts", { [APP]: app("app.use('/admin', requireUser, ordersRouter);", "app.use('/orders', ordersRouter);") }],
    ["a filter in the second of two mounts", { [APP]: app("app.use('/orders', ordersRouter);", "app.use('/admin', requireUser, ordersRouter);") }],
    ["a router of another file", { [APP]: ["import ordersRouter from './routes/users';", "app.use(requireUser);", "app.use(ordersRouter);"], "src/routes/users.ts": ordersFile() }],
    ["a file that exports another router", { [APP]: GOOD, [ORDERS]: ordersFile("const publicRouter = Router();", "export default publicRouter;") }],
    ["a named import that is another router", { [APP]: ["import { publicRouter } from './routes/orders';", "app.use(requireUser);", "app.use(publicRouter);"], [ORDERS]: ordersFile("export const publicRouter = Router();", "export default router;") }],
    ["a file with a router of the same name in every function", { [APP]: GOOD, [ORDERS]: ["function make() {", "  const router = Router();", ...route("  router"), "}", "const router = Router();", "export default router;"] }],
    ["a file with two default exports", { [APP]: GOOD, [ORDERS]: ordersFile("const second = Router();", "module.exports = router;", "module.exports = second;") }],
    ["a route on a parameter with the name of the router", { [APP]: GOOD, [ORDERS]: ["const router = Router();", "export default router;", "export function attach(router) {", ...route("  router"), "}"] }],
    ["a route on a loop variable with the name of the router", { [APP]: GOOD, [ORDERS]: ["const router = Router();", "export default router;", "for (const router of others) {", ...route("  router"), "}"] }],
    ["two routers made on two lines from the same name", { [APP]: ["import orders from './routes/orders';", "app.use(requireUser);", "app.use(orders);"], [ORDERS]: ["const express = load();", "const router = express", "  .Router();", "const open = express", "  .Router();", ...route("open"), "export default router;"] }],
    ["a parameter with the name of the import", { [APP]: ["import ordersRouter from './routes/orders';", "export function boot(ordersRouter) {", "  app.use(requireUser);", "  app.use(ordersRouter);", "}"] }],
    ["an export list with two defaults", { [APP]: GOOD, [ORDERS]: ordersFile("const second = Router();", "export { second as default };", "export default router;") }],
    ["the result of a call", { [APP]: ["import make from './routes/orders';", "app.use(requireUser);", "app.use(make());"] }],
    ["a package", { [APP]: ["import ordersRouter from 'routes/orders';", "app.use(requireUser);", "app.use(ordersRouter);"] }],
    ["a path alias", { [APP]: ["import ordersRouter from '@/routes/orders';", "app.use(requireUser);", "app.use(ordersRouter);"] }],
    ["a path out of the repo", { [APP]: ["import ordersRouter from '../../src/routes/orders';", "app.use(requireUser);", "app.use(ordersRouter);"] }],
    ["a name without an import", { [APP]: ["app.use(requireUser);", "app.use(ordersRouter);"] }],
  ])("%s", async (_, files) => {
    expect(await result(files)).toBe("registration_misplaced");
  });

  it("an earlier mount of a file that cannot be read", async () => {
    const files = (api: string): Files => ({ [APP]: app("import api from './routes';", "app.use('/api', api);", "app.use(requireUser);", "app.use('/orders', ordersRouter);"), [INDEX]: [api] });
    expect(await result(files("export default Router();"))).toBe("confirmed");
    expect(await result(files("export default Router();\0"))).toBe("registration_misplaced");
  });

  it("a path in a variable hides what comes after it", async () => {
    expect(await result({ [APP]: app("app.use(ADMIN, requireUser);", "app.use('/orders', ordersRouter);") }, { mark: "ADMIN" })).toBe("string_missing");
  });

  it.each(["createAdminRouter({ guard: requireUser })", "admin(requireUser)", "unless('/login', requireUser)", "requireUser.unless({ path: '/login' })", "requireUser({ secret }).unless({ path: [/^\\/orders/] })", "requireUser().if(isAdmin)", "requireUser() || pass", "(req, res, next) => requireUser(req, res, next)", "strict ? requireUser : pass"])(
    "a first argument that only holds the name: %s",
    async (arg) => {
      expect(await result({ [APP]: app(`app.use(${arg});`, "app.use('/orders', ordersRouter);") })).toBe("string_missing");
    },
  );

  it("a filter with another name", async () => {
    expect(await result({ [APP]: app("app.use(requireAdmin);", "app.use('/orders', ordersRouter);") }, { mark: "requireAdmin" })).toBe("string_missing");
  });

  it("a file that another file hides: `orders.ts` comes before `orders/index.ts`", async () => {
    const files: Files = { [APP]: GOOD, "src/routes/orders/index.ts": ordersFile() };
    expect(await result(files, { endpoint: "src/routes/orders/index.ts" })).toBe("registration_misplaced");
    expect(await result(files)).toBe("confirmed");
  });

  it("the file that the importing language takes first", async () => {
    // Node reads orders.js for a .js app, whatever TypeScript source lies beside it.
    const js: Files = { "src/app.js": GOOD, "src/routes/orders.js": ordersFile("module.exports = router;") };
    expect(await result(js, { file: "src/app.js" })).toBe("registration_misplaced");
    expect(await result(js, { file: "src/app.js", endpoint: "src/routes/orders.js" })).toBe("confirmed");
    expect(await result({ [APP]: GOOD, "src/routes/orders.js": ordersFile("module.exports = router;") })).toBe("confirmed");
  });

  it("routers that mount each other end the search", async () => {
    const files: Files = {
      [APP]: ["import a from './a';", "app.use(requireUser);", "app.use(a);"],
      "src/a.ts": ["import b from './b';", "const router = Router();", "router.use(b);", "export default router;"],
      "src/b.ts": ["import a from './a';", "const router = Router();", "router.use(a);", "export default router;"],
    };
    expect(await result(files)).toBe("registration_misplaced");
  });

  it("a router far away is found, a search through too many files confirms nothing", async () => {
    const chain: Files = { [APP]: ["import r1 from './r1';", "app.use(requireUser);", "app.use(r1);"] };
    for (let i = 1; i <= 8; i++) {
      chain[`src/r${i}.ts`] = [`import next from '${i === 8 ? "./routes/orders" : `./r${i + 1}`}';`, "const router = Router();", "router.use(next);", "export default router;"];
    }
    expect(await result(chain)).toBe("confirmed");

    // Files without a disk: each names the next one, for ever or up to `last`.
    const chainReader = (last: number): CodeReader => {
      const files: Files = { [APP]: ["import orders from './routes/orders';", "import start from './m0';", "app.use(requireUser);", "app.use(orders);"], [ORDERS]: ordersFile() };
      const text = (path: string): string[] | undefined => files[path] ?? (/^src\/m\d+\.ts$/.test(path) ? [Number(path.slice(5, -3)) < last ? `import './m${Number(path.slice(5, -3)) + 1}';` : ""] : undefined);
      return { peek: async (_repo: string, path: string) => ({ ok: true, lines: text(path)! }) } as unknown as CodeReader;
    };
    const goal = { repoKey: "api", path: ORDERS, line: 3, router: "router" };
    expect([...(await mountedFilters(chainReader(4000), goal, APP, [3]))]).toEqual([[3, "requireUser"]]);
    expect([...(await mountedFilters(chainReader(Infinity), goal, APP, [3]))]).toEqual([]);
  });

  it("answers for one endpoint and one file are not taken for another", async () => {
    const two = ["const router = Router();", ...route("router"), "const open = Router();", ...route("open"), "export { router, open };"];
    const files: Files = {
      [ORDERS]: two,
      [APP]: ["import { router } from './routes/orders';", "app.use(requireUser);", "app.use(router);"],
      "src/server.ts": ["import { start } from './app';", "import { router } from './routes/orders';", "app.use(requireUser);", "app.use(router);", "start();"],
    };
    const reader = { peek: async (_repo: string, path: string) => (files[path] ? { ok: true, lines: files[path] } : { ok: false, reason: "file_missing" }) } as unknown as CodeReader;
    const filters = async (router: string, line: number, path: string) => [...(await mountedFilters(reader, { repoKey: "api", path: ORDERS, line, router }, path, [2, 3])).values()];
    // The app file is where the first search starts, so it is no way to the router there. It is one for the file that names it.
    expect(await filters("router", 2, APP)).toEqual(["requireUser"]);
    expect(await filters("open", 6, APP)).toEqual([]);
    expect(await filters("router", 2, "src/server.ts")).toEqual([]);
    expect(await filters("router", 2, APP)).toEqual(["requireUser"]);
  });

  it("each file is read once for all endpoints of a run", async () => {
    const files: Files = { [ORDERS]: ordersFile(), "src/routes/users.ts": ordersFile(), [APP]: ["import orders from './routes/orders';", "import users from './routes/users';", "import { audit } from './audit';", "app.use(requireUser);", "app.use(orders);", "app.use(users);"], "src/audit.ts": ["export const audit = 1;"] };
    const opened: string[] = [];
    const reader = { peek: async (_repo: string, path: string) => (files[path] ? (opened.push(path), { ok: true, lines: files[path] }) : { ok: false, reason: "file_missing" }) } as unknown as CodeReader;
    for (const path of [ORDERS, "src/routes/users.ts"]) expect((await mountedFilters(reader, { repoKey: "api", path, line: 3, router: "router" }, APP, [4])).size).toBe(1);
    expect(opened.sort()).toEqual(Object.keys(files).sort());
  });

  it("a file that cannot be read may reach the router, wherever it is named", async () => {
    const files: Files = { [ORDERS]: ordersFile(), [APP]: ["import { a } from './a';", "import router from './routes/orders';", "a(app);", "app.use(requireUser);", "app.use(router);"], "src/a.ts": ["import { b } from './b';", "export const a = b;"] };
    const reader = (reason: string) => ({ peek: async (_repo: string, path: string) => (files[path] ? { ok: true, lines: files[path] } : { ok: false, reason: path === "src/b.ts" ? reason : "file_missing" }) }) as unknown as CodeReader;
    const goal = { repoKey: "api", path: ORDERS, line: 3, router: "router" };
    expect([...(await mountedFilters(reader("file_missing"), goal, APP, [4]))]).toEqual([[4, "requireUser"]]);
    expect([...(await mountedFilters(reader("file_unreadable"), goal, APP, [4]))]).toEqual([]);
  });

  it("evidence in another repo, in a missing file, or for a start point that is no endpoint", async () => {
    expect(await result({ [APP]: GOOD }, { evidenceRepo: "other" })).toBe("registration_misplaced");
    const handlers = ["const bus = createBus();", "bus.on('orderPaid', async (msg) => {", "  save(msg);", "});", "export default bus;"];
    const queue = { kind: "queue_action" as NodeKind, locator: "action:orderPaid" };
    expect(await judge({ [APP]: app("app.use(requireUser);", "app.use(ordersRouter);"), [ORDERS]: handlers }, queue)).toMatchObject({ result: "registration_misplaced", states: [AUTH, ORDERS].sort() });
  });
});

describe("odd input (R118, 2-7)", () => {
  it("long runs of spaces and long lines are read in linear time", async () => {
    const gap = " ".repeat(200_000);
    const odd = [`const x:${gap}z`, `const y = z${gap}z`, `const y = z;${gap}z`, `export default x${gap}z`, `export { x }${gap}z`, `const q = require('./q'${gap}z`, `const q = require('./q')${gap}z`, `import x${gap}z`, `;${gap}z`, `app.use(${gap}`, `x${gap}// z`, `x.y(${"a,".repeat(100_000)}`];
    const judged = async (...tail: string[]): Promise<string> => {
      const start = performance.now();
      // R344 (2-12): a second default export that is no single name would hide the router.
      const inOrders = odd.filter((l) => !l.startsWith("export default"));
      const r = await result({ [APP]: [...odd, ...tail, "app.use(requireUser);", "app.use(require('./routes/orders'));"], [ORDERS]: [...inOrders, ...tail, ...ordersFile()] });
      // Alone it takes 0.2 s, among all tests at once up to eight times that. A pattern that goes back over the spaces takes far more than 3 s.
      expect(performance.now() - start).toBeLessThan(3000);
      return r;
    };
    expect(await judged(")))")).toBe("confirmed");
    // R341 (2-12): a file whose brackets do not all have their pair takes no filter.
    expect(await judged()).toBe("registration_misplaced");
  });
});

describe("many mounts (R118, 2-7)", () => {
  it("are read in linear time", async () => {
    const mounts = Array.from({ length: 20_000 }, () => "app.use('/orders', ordersRouter);");
    const start = performance.now();
    expect(await result({ [APP]: app("app.use(requireUser);", ...mounts) })).toBe("confirmed");
    expect(performance.now() - start).toBeLessThan(1500);
  });
});

describe("file states of the search (R112, 2-7)", () => {
  it("keeps the evidence file and leaves out the files opened to follow the mounts", async () => {
    const files: Files = {
      [APP]: ["import routes from './routes';", "app.use(requireUser);", "app.use(routes);"],
      [INDEX]: ["import users from './users';", "import orders from './orders';", "const router = Router();", "router.use(users);", "router.use(orders);", "export default router;"],
      "src/routes/users.ts": ["const router = Router();", "export default router;"],
    };
    expect(await judge(files)).toMatchObject({ result: "confirmed", states: [APP, AUTH, ORDERS].sort() });
  });
});
