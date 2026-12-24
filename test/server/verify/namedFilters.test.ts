import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { CodeReader } from "../../../src/server/verify/codeReader";
import { verifyLink } from "../../../src/server/verify/links";
import { verifyNode } from "../../../src/server/verify/nodes";
import type { VerifiedNode } from "../../../src/server/verify/types";
import type { NodeKind } from "../../../src/shared/analyzerSchema";
import { nodeKey } from "../../../src/shared/locator";
import { scratch } from "../../helpers/scratch";

// R341-R345 (2-12): the place of a filter with a name, and the routers between a filter and the endpoint. Every repo here is made up.

const s = scratch();
afterAll(() => s.cleanup());

type Files = Record<string, string[]>;
const APP = "src/app.ts";
const API = "src/routes/index.ts";
const ORDERS = "src/routes/orders.ts";
const AUTH = "src/auth.ts";

const MISPLACED = "registration_misplaced";
const OK = "confirmed";

interface Claim {
  /** The file with the filter, and a text of its line. */
  file?: string;
  mark?: string;
  /** The start point: its file, and a text of the line it begins at (the last one that has it). */
  start?: string;
  startMark?: string;
  kind?: NodeKind;
  locator?: string;
  /** The locator of the filter. */
  filter?: string;
}

/** Judges a claimed filter of a start point, with the first line that holds the mark as evidence. */
async function judge(files: Files, claim: Claim = {}): Promise<string> {
  const { file = APP, mark = ".use(requireUser", start = ORDERS, startMark = ".get('/:id'", kind = "endpoint", locator = "GET /orders/:id", filter = `${AUTH}#requireUser` } = claim;
  const all: Files = { [AUTH]: ["export const requireUser = (req, res, next) => next();"], ...files };
  const dir = s.realDir("named-");
  for (const [path, lines] of Object.entries(all)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), `${lines.join("\n")}\n`);
  }
  const reader = new CodeReader(new Map([["api", dir]]));
  const node = async (k: NodeKind, loc: string, path: string, lineStart: number, lineEnd: number): Promise<VerifiedNode> => ({
    key: nodeKey("api", k, loc), repoKey: "api", kind: k, locator: loc, name: loc, path, lineStart, lineEnd, inputs: [], outputs: [], role: null, notes: [],
    ...(await verifyNode({ node: { repo: "api", kind: k, locator: loc, path, lineStart, lineEnd } }, reader, new Set())),
  });
  const first = all[start]!.findLastIndex((l) => l.includes(startMark)) + 1;
  const from = await node(kind, locator, start, first, Math.min(first + 2, all[start]!.length));
  expect(from.verdict).toEqual({ confirmed: true });
  const line = all[file]!.findIndex((l) => l.includes(mark)) + 1;
  expect(line).toBeGreaterThan(0);
  const at = filter.startsWith(`${AUTH}#`) ? { path: AUTH, line: 1 } : { path: file, line };
  const to = await node("filter", filter, at.path, at.line, at.line);
  expect(to.verdict).toEqual({ confirmed: true });
  const { verdict } = await verifyLink({ kind: "register", evidence: [{ repo: "api", path: file, line }] }, from, to, reader, new Set());
  return verdict.confirmed ? "confirmed" : verdict.reason;
}

const HEAD = ["import { Router } from 'express';", "const router = Router();"];
/** Enough lines between the filter and the route that the search near the evidence line does not reach the route. */
const GAP = ["", "log('a');", "log('b');", ""];
const ROUTE = ["router.get('/:id', async (req, res) => {", "  res.json({});", "});"];
const DEEP = ROUTE.map((l) => `  ${l}`);
const FILTER = "router.use(requireUser);";

describe("a filter with a name in the file of the start point (R341, R342)", () => {
  const own = (lines: string[], claim: Claim = {}): Promise<string> => judge({ [ORDERS]: lines }, { file: ORDERS, ...claim });

  it.each<[string, string[]]>([
    ["a function with its own router", [...HEAD, FILTER, ...GAP, "export function publicOrders() {", "  const router = Router();", ...DEEP, "  return router;", "}"]],
    ["a function that gets a router", [...HEAD, FILTER, ...GAP, "export function mountPublic(router) {", ...DEEP, "}"]],
    ["a function handed to a call", [...HEAD, FILTER, ...GAP, "group('/public', (router) => {", ...DEEP, "});"]],
    ["a loop over routers", [...HEAD, FILTER, ...GAP, "for (const router of versions) {", ...DEEP, "}"]],
    ["a loop without brackets", [...HEAD, FILTER, ...GAP, "for (const router of versions)", ...DEEP]],
    ["a function that runs before the filter", [...HEAD, "registerPublic();", FILTER, ...GAP, "function registerPublic() {", ...DEEP, "}"]],
    ["a function whose body is the route", [...HEAD, FILTER, ...GAP, "export const mount = (router) =>", ...DEEP]],
    ["another branch of a switch", ["switch (mode) {", "  case 'a':", `    ${FILTER}`, "    break;", "  default:", "    prepare();", "    log();", ...DEEP.map((l) => `  ${l}`), "}"]],
    ["another function, without indentation", ["function a(router) {", FILTER, "}", ...GAP, "function b(router) {", ...ROUTE, "}"]],
    // Known to be passed over: the request does pass the filter (domain-model 5.7).
    ["a condition below the filter", [...HEAD, FILTER, ...GAP, "if (open) {", ...DEEP, "}"]],
  ])("is out of place when the route is in %s", async (_, lines) => {
    expect(await own(lines)).toBe(MISPLACED);
  });

  it.each<[string, string[], Claim?]>([
    ["hangs on a condition without brackets or indentation", [...HEAD, "if (process.env.DEBUG)", FILTER, ...GAP, ...ROUTE]],
    ["stands in a condition without indentation", [...HEAD, "if (process.env.DEBUG) {", FILTER, "}", ...GAP, ...ROUTE]],
    ["hangs on an operator without indentation", [...HEAD, "process.env.DEBUG &&", FILTER, ...GAP, ...ROUTE]],
    ["hangs on an else", [...HEAD, "if (quiet) skip();", "else", FILTER, ...GAP, ...ROUTE]],
    ["stands in another function without indentation", [...HEAD, "function setup(router) {", FILTER, "}", ...GAP, ...ROUTE]],
    ["is taken by a router that is replaced", ["let router = Router();", FILTER, "admin.listen(router);", "router = Router();", ...GAP, ...ROUTE]],
    ["is taken by a router that an operator replaces", ["let router = Router();", FILTER, "router &&= Router();", ...GAP, ...ROUTE]],
    ["is taken by a router that is replaced in brackets", ["let router = Router();", FILTER, "(router) = Router();", ...GAP, ...ROUTE]],
    ["is taken by a router that gets the rest of a list", ["let router = Router();", FILTER, "[...router] = build();", ...GAP, ...ROUTE]],
    ["is taken by a router that a function around it replaces", ["function build() {", "if (on) {", "var router = Router();", FILTER, "const again = () => {", "router = Router();", "};", "again();", ...ROUTE, "}", "}"]],
    ["is taken by a router that is replaced as another type", ["let router = Router();", FILTER, "(router as any) = Router();", ...GAP, ...ROUTE]],
    ["is taken by a router that is made again with a type", ["var router: Router = Router();", FILTER, "var router: Router = Router();", ...GAP, ...ROUTE]],
    ["is taken by the router of another route on the line", [...HEAD, FILTER, ...GAP, "router.get('/all', list); admin.get('/:id', async (req, res) => {", "  res.json({});", "});"]],
    ["is taken by the router of another route above it", [...HEAD, FILTER, ...GAP, "router.get('/all', list)", "admin.get('/:id', async (req, res) => {", "  res.json({})", "})"], { startMark: "'/all'" }],
    ["is taken by the app that a setting may be read from", ["app.use(requireUser);", ...GAP, "app.get('shop')?.get('/:id', (req, res) => {", "  res.json({});", "});"]],
    ["is taken by a router that may be there below another statement", [...HEAD, FILTER, ...GAP, "router.set('/:id', 1)", "admin?.get('/:id', (req, res) => {", "  res.json({})", "})"], { startMark: "router.set('/:id'" }],
    ["is taken by the app that a setting with two parts is read from", ["app.use(requireUser);", ...GAP, "app.get(name('a', 'b')).get('/:id', (req, res) => {", "  res.json({});", "});"]],
    ["is taken by a router whose method is chosen, below another statement", [...HEAD, FILTER, ...GAP, "router.get('/:id', 1)", "admin['get']('/:id', (req, res) => {", "  res.json({})", "})"], { startMark: "router.get('/:id'" }],
    ["is taken by the app that starts a server", ["app.use(requireUser);", ...GAP, "app.listen(3000, () => admin.get('/:id', show));"]],
    ["is taken by a route in a comment", [...HEAD, FILTER, ...GAP, "/*", "router.get('/:id', show);", "*/", "router.post('/x', show);"]],
    ["is taken by the app that a setting is read from", ["app.use(requireUser);", ...GAP, "app.get('shop').get('/:id', (req, res) => {", "  res.json({});", "});"]],
    ["is taken by a router that is replaced with a type mark", ["let router: Router | undefined = Router();", FILTER, "router! = Router();", ...GAP, ...ROUTE]],
    ["is taken by a router that is replaced from a list", ["let router = Router();", FILTER, "[router] = [Router()];", ...GAP, ...ROUTE]],
    ["is taken by an app that is replaced in a class", ["class S {", "  start() {", "    this.app.use(requireUser);", "    this.app = express();", ...GAP, "    this.app.get('/:id', (req, res) => {", "      res.json({});", "    });", "  }", "}"]],
    ["is taken by the app around the router", ["adminApp.use(requireUser);", ...GAP, "adminApp.shop.get('/:id', (req, res) => {", "  res.json({});", "});"]],
    ["is taken by what a call gives a part of", ["server.use(requireUser);", ...GAP, "server.area('/admin').get('/:id', (req, res) => {", "  res.json({});", "});"]],
    ["stands in a comment", [...HEAD, "/*", FILTER, "*/", ...GAP, ...ROUTE]],
    ["stands at the end of a comment, with a statement behind it", [...HEAD, "/*", "router.use(requireUser); */ router.get('/all', list);", ...GAP, ...ROUTE]],
    ["stands in a template string", [...HEAD, "const text = `", FILTER, "`;", ...GAP, ...ROUTE]],
    ["stands in a template string with a value on its line", [...HEAD, "const text = `", "router.use(requireUser); ${router}", "`;", ...GAP, ...ROUTE]],
    ["stands below the route", [...HEAD, ...ROUTE, ...GAP, FILTER]],
  ])("is out of place when it %s", async (_, lines, claim) => {
    expect(await own(lines, claim)).toBe(MISPLACED);
  });

  it("is missing when it stands in a comment above another filter", async () => {
    // That one is in place, so its text is searched.
    expect(await own([...HEAD, "/*", FILTER, "*/", "router.use(audit);", ...GAP, ...ROUTE])).toBe("string_missing");
  });

  it("is out of place in a file that is not read for sure", async () => {
    expect(await own([...HEAD, FILTER, ...GAP, ...ROUTE])).toBe(OK);
    expect(await own([...HEAD, FILTER, ...GAP, ...ROUTE, "const a = 'open;"])).toBe(MISPLACED);
    expect(await own([...HEAD, FILTER, ...GAP, ...ROUTE, "}"])).toBe(MISPLACED);
    // Not JS or TS.
    const path = "src/routes/orders.coffee";
    expect(await judge({ [path]: [FILTER, ...GAP, ...ROUTE] }, { file: path, start: path })).toBe(MISPLACED);
  });

  it.each<[string, string[]]>([
    ["right above the route", [...HEAD, FILTER, ...ROUTE]],
    ["other functions with their own router between", [...HEAD, FILTER, "function other() {", "  const router = Router();", "  return router;", "}", ...ROUTE]],
    ["a line with less indentation between", ["export function build(router) {", `  ${FILTER}`, "const text = `", "at the edge`;", "", ...DEEP, "}"]],
    ["a condition that ends above", [...HEAD, "if (debug) { log(); }", FILTER, "while (wait()) { tick(); }", ...GAP, ...ROUTE]],
    ["no semicolons", ["const router = Router()", "router.use(requireUser)", "log('a')", "log('b')", "log('c')", "router.get('/:id', (req, res) => {", "  res.json({})", "})"]],
    ["a path in front of the route path", [...HEAD, "router.use('/:id', requireUser);", ...GAP, ...ROUTE]],
    ["other filters in a list", [...HEAD, "router.use([audit, requireUser]);", ...GAP, ...ROUTE]],
    ["the app of a class", ["class S {", "  start() {", "    this.app.use(requireUser);", ...GAP, "    this.app.get('/:id', (req, res) => {", "      res.json({});", "    });", "  }", "}"]],
    ["an app of another name or of another object that is replaced in a class", ["class S {", "  start() {", "    this.app.use(requireUser);", "    app = express();", "    other.app = express();", ...GAP, "    this.app.get('/:id', (req, res) => {", "      res.json({});", "    });", "  }", "}"]],
    ["a member of the same name that is replaced", ["export function Build(router) {", `  ${FILTER}`, "  this.router = Router();", ...GAP, ...DEEP, "}"]],
    ["a router that gets its value above", ["let router;", "router = Router();", FILTER, ...GAP, ...ROUTE]],
    ["a router that is replaced below", ["let router = Router();", FILTER, ...GAP, ...ROUTE, "router = Router();"]],
    ["the routes of one path", [...HEAD, FILTER, ...GAP, "router.route('/:id').get((req, res) => {", "  res.json({});", "});"]],
    ["a route with a type", [...HEAD, FILTER, ...GAP, "router.get<{ id: string }>('/:id', (req, res) => {", "  res.json({});", "});"]],
  ])("is confirmed with %s", async (_, lines) => {
    const mark = lines.find((l) => l.includes("requireUser"))!;
    expect(await own(lines, { mark, startMark: lines.some((l) => l.includes("get((req")) ? ".get((" : lines.some((l) => l.includes("get<")) ? ".get<" : ".get('/:id'" })).toBe(OK);
  });

  it.each<[string, string]>([
    ["a member with the name of a keyword", "const helmet = require('helmet').default"],
    ["a pattern", "const ID = /^[a-z]+$/i"],
    ["a value that is never null", "const db = getDb()!"],
    ["a count", "count++"],
    ["a type", "let cache: Map<string, Order>"],
    ["a loop", "do { log() } while (on)"],
    ["a count that goes down", "i--"],
    ["an element", "const page = <a>b</a>"],
    ["what is waited for", "await (ready)"],
    ["an empty element", "const page = <App />"],
    ["an element that holds another one", "const page = <a><b /></a>"],
    ["a return", "if (!on) return"],
  ])("is confirmed without semicolons below %s", async (_, line) => {
    expect(await own(["function build(router) {", line, "router.use(requireUser)", "log('a')", "log('b')", "log('c')", line, "", "router.get('/:id', (req, res) => {", "  res.json({})", "})", "}"])).toBe(OK);
  });

  it.each(["use('/a', log)", "on('GET', '/a', show)", "once('/a', show)", "param('id', load)", "route('/a')", "all('/a', log)", "get('/a', show)", "post('/a', save)", "put('/a', save)", "patch('/a', save)", "delete('/a', drop)", "head('/a', show)", "options('/a', show)"])(
    "is confirmed for a route behind `router.%s`",
    async (call) => {
      expect(await own([...HEAD, FILTER, ...GAP, `router.${call}.get('/:id', (req, res) => {`, "  res.json({});", "});"])).toBe(OK);
    },
  );

  it("is confirmed for a route that a method of the app's own registers", async () => {
    expect(await own([...HEAD, FILTER, ...GAP, "router.addRoute('GET', '/:id', (req, res) => {", "  res.json(cache.get('a'), log.write('b', 1), post('/c', 1), stats.all);", "});"], { startMark: "router.addRoute(" })).toBe(OK);
  });

  it("is confirmed for a route in front of a member on its line", async () => {
    expect(await own([...HEAD, FILTER, ...GAP, "router.get('/:id', show); stats.count"])).toBe(OK);
  });

  it("is out of place when a word or a sign above it decides whether it runs", async () => {
    for (const line of ["if (on) !", "on && !", "if (on)", "on ?? ", "while (on)", "with (a)", "if (on) log(); else", "a = await", "a = void", "a = typeof", "a instanceof", "if (on) a >", "if (on) <any>", "const a = b >>", "if (on) a < b && c >", "a = yield", "if (on) throw", "do", "a = new", "a = b in", "on &&+", "if (on) delete", "for await (const a of b)", "on && +"]) expect([line, await own([...HEAD, line, FILTER, ...GAP, ...ROUTE])]).toEqual([line, MISPLACED]);
  });

  it.each<[string, string[]]>([
    ["a function has its own", ["exports.open = function () {", "var router = Router();", "return router;", "};"]],
    ["a function gets its own", ["function open(router = Router()) {", "return router;", "}"]],
    ["a function gives its own a value", ["function open(router) {", "router = router || Router();", "return router;", "}"]],
    ["it is the key of a list", ["names[router] = 'orders';", "names['a'][router] = 1;"]],
  ])("is confirmed when below it %s", async (_, lines) => {
    expect(await own([...HEAD, FILTER, ...lines, ...GAP, ...ROUTE])).toBe(OK);
    expect(await judge({ [APP]: ["import orders from './routes/orders';", "app.use(requireUser);", "app.use('/orders', orders);"], [ORDERS]: [...HEAD, ...lines.filter((l) => !l.startsWith("var ")), ...ROUTE, "export default router;"] })).toBe(OK);
  });

  it("is confirmed for an event of a socket that listens to more of them on the line", async () => {
    const path = "src/socket.ts";
    const claim: Claim = { file: path, start: path, startMark: "'order.updated'", kind: "socket_event", locator: "socket:order.updated" };
    expect(await judge({ [path]: ["socket.use(requireUser);", ...GAP, "socket.on('order.updated', () => log()).on('order.closed', () => log());"] }, claim)).toBe(OK);
  });

  it("is confirmed when the range of a route on one line is too wide", async () => {
    const claim = { startMark: "'/:id', showOrder" };
    expect(await own([...HEAD, "router.use(requireUser)", ...GAP, "router.get('/:id', showOrder)", "", "export default router"], claim)).toBe(OK);
    expect(await own([...HEAD, FILTER, ...GAP, "router.get('/:id', showOrder); // detail", "", "function showOrder(req, res) {", "}"], claim)).toBe(OK);
  });

  it.each<[string, string[]]>([
    ["of a part of the app", ["adminApp.shop.get('/:id', requireUser, (req, res) => {", "  res.json({});", "});"]],
    ["in a condition", ["if (open) {", "  router.get('/:id', requireUser, (req, res) => {", "    res.json({});", "  });", "}"]],
    ["in a file that is not read for sure", ["router.get('/:id', requireUser, (req, res) => {", "  res.json({});", "});", "const a = 'open;"]],
  ])("stays confirmed in the registration statement %s", async (_, lines) => {
    expect(await own(lines, { mark: "requireUser" })).toBe(OK);
  });

  it("the events that a socket tells itself do not pass its filters", async () => {
    const path = "src/socket.ts";
    const socket = (event: string, ...lines: string[]): Promise<string> =>
      judge({ [path]: [...lines, ...GAP, `socket.on('${event}', () => {`, "  log();", "});"] }, { file: path, mark: "requireUser", start: path, startMark: `.on('${event}'`, kind: "socket_event", locator: `socket:${event}` });
    for (const event of ["disconnect", "disconnecting", "error"]) expect([event, await socket(event, "socket.use(requireUser);")]).toEqual([event, MISPLACED]);
    expect(await socket("order.updated", "socket.use(requireUser);")).toBe(OK);
  });

  it("a filter of the server does not run for a part of it", async () => {
    const path = "src/socket.ts";
    const claim: Claim = { file: path, mark: "requireUser", start: path, startMark: ".on('order.updated'", kind: "socket_event", locator: "socket:order.updated" };
    expect(await judge({ [path]: ["io.use(requireUser);", ...GAP, "io.of('/admin').on('order.updated', (socket) => {", "  socket.emit('x');", "});"] }, claim)).toBe(MISPLACED);
    const connection: Claim = { ...claim, startMark: "io.on('connection'", locator: "socket:connection" };
    expect(await judge({ [path]: ["const io = new Server(http);", "io.use(requireUser);", ...GAP, "io.on('connection', (socket) => {", "  socket.emit('x');", "});"] }, connection)).toBe(OK);
    expect(await judge({ [path]: ["app.set('io', io);", "app.use(requireUser);", ...GAP, "app.get('io').on('connection', (socket) => {", "  socket.emit('x');", "});"] }, { ...connection, startMark: ".on('connection'" })).toBe(MISPLACED);
  });

  it.each<[string, string[]]>([
    ["that is made in the file", ["const io = new Server(http);", "io.use(requireUser);"]],
    ["that is given with its type", ["export function listen(io: Server) {", "io.use(requireUser);"]],
    ["that takes connections", ["io.use(requireUser);", "io.on('connection', (socket) => join(socket));"]],
  ])("an event that another server sends does not pass the filters of a server %s", async (_, above) => {
    const path = "src/socket.ts";
    const lines = [...above, ...GAP, "io.on('order.updated', (id) => {", "  cache.delete(id);", "});", ...(above[0]!.endsWith("{") ? ["}"] : [])];
    const claim: Claim = { file: path, start: path, startMark: ".on('order.updated'", kind: "socket_event", locator: "socket:order.updated" };
    expect(await judge({ [path]: lines }, claim)).toBe(MISPLACED);
    const unnamed = lines.map((l) => l.replace("requireUser", "(socket, next) => next()"));
    expect(await judge({ [path]: unnamed }, { ...claim, mark: "next()", filter: `${path}#io.use#1` })).toBe(MISPLACED);
  });
});

const ordersFile = (...above: string[]): string[] => [...HEAD, ...above, ...ROUTE, "export default router;"];
const IMPORT = "import orders from './routes/orders';";
const USE = "app.use(requireUser);";
const MOUNT = "app.use('/orders', orders);";

describe("a filter with a name above the mount of the router (R341, R343)", () => {
  const mounted = (app: string[], orders = ordersFile(), claim: Claim = {}): Promise<string> => judge({ [APP]: app, [ORDERS]: orders }, claim);

  it.each<[string, string[]]>([
    ["with the mount in another function without indentation", ["function a(app) {", USE, "}", "function b(app) {", MOUNT, "}"]],
    ["in a condition without brackets or indentation", ["if (process.env.DEBUG)", USE, MOUNT]],
    ["in a condition without indentation", ["if (process.env.DEBUG) {", USE, "}", MOUNT]],
    ["in another branch of a switch", ["switch (mode) {", "case 'a':", USE, "break;", "default:", MOUNT, "}"]],
    ["when a function has its own router of the imported name", ["export function build(app) {", "const orders = Router();", USE, MOUNT, "}"]],
    ["when a function gets a router of the imported name", ["export function build(app, orders) {", USE, MOUNT, "}"]],
    ["when a function takes the imported name out of its argument", ["export function build(app, { routes: [orders] }: Parts): void {", USE, MOUNT, "}"]],
    ["when a loop gives the imported name", ["for (const orders of versions) {", USE, MOUNT, "}"]],
    ["when a function above declares the imported name", ["function build(app) {", "const { orders = null } = parts;", "if (orders) {", USE, MOUNT, "}", "}"]],
    ["when an arrow function gets the imported name", ["parts.forEach(orders => {", USE, MOUNT, "});"]],
    ["when the app is replaced below it", ["let app = express();", USE, "admin.listen(app);", "app = express();", MOUNT]],
    ["when an operator replaces the app below it", ["let app = express();", USE, "admin.listen(app);", "app &&= express();", MOUNT]],
    ["with one of two mounts on a new app", ["let app = express();", USE, MOUNT, "app = express();", "app.use('/v1/orders', orders);"]],
    ["in a template string", ["const text = `", USE, "`;", MOUNT]],
    ["with the mount in a template string", [USE, "const text = `", MOUNT, "`;"]],
    ["with a mount above it that seems to stand in a comment", ["const banner = `", "/* shop", "`;", "app.use('/public', orders);", "const end = `", "*/", "`;", USE, MOUNT]],
    ["with a mount above it behind what seems to be a comment", ["const name = text.replace(/'/g, 'a //b'); app.use('/public', orders);", USE, MOUNT]],
    ["with a mount above it behind a line that has the same words", ["app.use(shop.orders.replace(/'/g, 'a //b')); app.use('/public', orders);", USE, MOUNT]],
    ["with a mount above it behind a text that has the same words", ["app.get('/app/use/orders', text.replace(/'/g, 'a //b')); app.use('/public', orders);", USE, MOUNT]],
    ["in a file that is not read for sure", [USE, MOUNT, "const a = 'open;"]],
  ])("is out of place %s", async (_, body) => {
    expect(await mounted([IMPORT, ...body])).toBe(MISPLACED);
  });

  it.each<[string, string[]]>([
    ["as usual", ["const app = express();", USE, MOUNT]],
    ["two mounts below", [USE, MOUNT, "app.use('/v1/orders', orders);"]],
    ["a line with less indentation between", ["export function build(app) {", `  ${USE}`, "const text = `", "at the edge`;", `  ${MOUNT}`, "}"]],
    ["a mount with less indentation", ["export function build(app) {", `    ${USE}`, `  ${MOUNT}`, "}"]],
    ["the app of a class", ["class S {", "  start() {", "    this.app.use(requireUser);", "    this.app.use('/orders', orders);", "  }", "}"]],
    ["comments around it", ["/**", " * app.use('/public', orders);", " */", "/* first */ const app = express(); // app.use(orders)", `${USE} // the user`, "// app.use('/public', orders);", MOUNT]],
    ["the mount inside a loop and a condition below the import", ["if (on) {", "for (const path of paths) {", USE, MOUNT, "}", "}"]],
    ["a text over several lines that looks like a comment", ["const help = `", "// how to use it", "see the // docs", "`;", USE, MOUNT]],
  ])("is confirmed with %s", async (_, body) => {
    expect(await mounted([IMPORT, ...body])).toBe(OK);
  });

  it("is missing in a template string above another filter", async () => {
    expect(await mounted([IMPORT, "const text = `", USE, "`", "app.use(log);", MOUNT])).toBe("string_missing");
  });

  it("needs the route on the router itself, also when the filter stands in the mount", async () => {
    const inside = ["import { Router } from 'express';", "const router = Router();", "router.internal.get('/:id', async (req, res) => {", "  res.json({});", "});", "export default router;"];
    for (const app of [[IMPORT, USE, MOUNT], [IMPORT, "app.use('/orders', requireUser, orders);"]]) {
      expect(await mounted(app, ordersFile(), { mark: "requireUser" })).toBe(OK);
      expect(await mounted(app, inside, { mark: "requireUser" })).toBe(MISPLACED);
    }
  });

  it("a filter in the mount counts only in real code that is read whole", async () => {
    const mount = "app.use('/orders', requireUser, orders);";
    const inMount = (...lines: string[]): Promise<string> => mounted([IMPORT, ...lines], ordersFile(), { mark: "requireUser" });
    expect(await inMount("if (shop) {", `  ${mount}`, "}")).toBe(OK);
    expect(await inMount("const text = `", mount, "`;")).toBe(MISPLACED);
    expect(await inMount("const banner = `", "/* shop", "`;", "app.use('/public', orders);", "const end = `", "*/", "`;", mount)).toBe(MISPLACED);
  });
});

/** The filters whose way to the endpoint goes through other files: with a name and without one. */
const FILTERS: [string, string, Claim][] = [
  ["with a name", USE, {}],
  ["without a name", "app.use((req, res, next) => next());", { mark: "next()", filter: `${APP}#app.use#1` }],
];

describe.each(FILTERS)("the routers between a filter %s and the endpoint (R344, R345)", (_, use, claim) => {
  const direct = (...orders: string[]): Promise<string> => judge({ [APP]: [IMPORT, use, MOUNT], [ORDERS]: orders }, claim);
  const through = (...api: string[]): Promise<string> => judge({ [APP]: ["import api from './routes';", use, "app.use('/api', api);"], [API]: api, [ORDERS]: ordersFile() }, claim);
  const EXPORT = "export default router;";

  it.each<[string, string[]]>([
    ["a function without indentation", [...HEAD, EXPORT, "export function open(router) {", ...ROUTE, "}"]],
    ["a function with its own router", [...HEAD, EXPORT, "export function open(router) {", ...DEEP, "}"]],
    ["a loop without indentation", [...HEAD, EXPORT, "for (const router of versions) {", ...ROUTE, "}"]],
    ["a function whose body is the route", [...HEAD, EXPORT, "export const open = (router) =>", ...ROUTE]],
    ["a condition without brackets", [...HEAD, EXPORT, "if (open)", ...ROUTE]],
    ["a function that gives the router another name on its first line", [...HEAD, EXPORT, "export function open(router) { const r = router;", ...ROUTE.map((l) => l.replace("router.", "r.")), "}"]],
    ["a function that gives the router another name", [...HEAD, EXPORT, "export function open(router) {", "const r = router;", ...ROUTE.map((l) => l.replace("router.", "r.")), "}"]],
  ])("the route is not on the exported router in %s", async (__, orders) => {
    expect(await direct(...orders)).toBe(MISPLACED);
  });

  it.each<[string, string[]]>([
    ["replaced below the route", ["let router = Router();", ...ROUTE, "admin.use(router);", "router = Router();", EXPORT]],
    ["replaced by an operator", ["let router = Router();", ...ROUTE, "admin.use(router);", "router &&= Router();", EXPORT]],
    ["replaced from a list", ["let router = Router();", ...ROUTE, "[router] = [Router()];", EXPORT]],
    ["replaced from an object", ["let router = Router();", ...ROUTE, "({ router } = build());", EXPORT]],
    ["replaced in a function", ["let router = Router();", ...ROUTE, "export function reset() {", "  router = Router();", "}", EXPORT]],
    ["given another name and replaced", ["let base = Router();", "const router = base;", ...ROUTE, "base = Router();", "export default base;"]],
    ["a variable without a value, before another one gets it", ["const main = Router();", "let router; last = main;", ...ROUTE, "export default main;"]],
    ["a variable without a value or a semicolon", ["const main = Router();", "let router", "last = main;", ...ROUTE, "export default main;"]],
    ["a variable without a value, before another name", ["const main = Router();", "let router; main;", ...ROUTE, "export default main;"]],
    ["made from the exported one on the next line", ["const main = Router();", "const router = main", "  .area('/shop');", ...ROUTE, "export default main;"]],
    ["made twice", ["var router = Router();", ...ROUTE, "admin.use(router);", "var router = Router();", EXPORT]],
  ])("the router of the endpoint is %s", async (__, orders) => {
    expect(await direct(...orders)).toBe(MISPLACED);
  });

  /** A function with a router of its own, in a file that exports another one of that name. */
  const OPEN = ["export function open() {", "  const router = Router();", ...DEEP, "  return router;", "}"];
  it.each<[string, string[]]>([
    ["a part of a value", ["const { router } = createApi();", ...OPEN, EXPORT]],
    ["an entry of a list", ["const [router] = createApi();", ...OPEN, EXPORT]],
    ["an import", ["import { router } from './base';", ...OPEN, EXPORT]],
    ["a function", ["function router(req, res) {}", ...OPEN, "module.exports = router;"]],
    ["one of many variables", ["let log, router;", "router = createApi();", ...OPEN, EXPORT]],
    ["one of many variables with a type", ["const log = 1, router: Router = createApi();", ...OPEN, EXPORT]],
    ["of another module, with a namespace", ["export * from './public';", "export namespace internal {", "export const router = Router();", ...ROUTE, "}"]],
    ["made by a call below", [...HEAD, ...ROUTE, "module.exports = router;", "module.exports = createPublic();"]],
    ["another module on a condition", [...HEAD, ...ROUTE, "module.exports = router;", "if (process.env.V2) module.exports = require('./v2');"]],
    ["made by a call, next to a text", [...HEAD, ...ROUTE, "const help = `", EXPORT, "`;", "export default createPublic();"]],
    ["the value of a call on the next line", [...HEAD, ...ROUTE, "module.exports = router", "  .area('/shop')"]],
  ])("the exported router is %s", async (__, orders) => {
    expect(await direct(...orders)).toBe(MISPLACED);
    const app = ["import { router as orders } from './routes/orders';", use, MOUNT];
    if (orders[0]!.startsWith("export *")) expect(await judge({ [APP]: app, [ORDERS]: orders }, claim)).toBe(MISPLACED);
  });

  const IN = "import orders from './orders';";
  it.each<[string, string[]]>([
    ["in a function that gets a router", [IN, ...HEAD, EXPORT, "export function open(router) {", "  router.use(orders);", "}"]],
    ["in a function without indentation", [IN, ...HEAD, EXPORT, "export function open(router) {", "router.use(orders);", "}"]],
    ["in a function that gives the router another name", [IN, ...HEAD, EXPORT, "export function open(router) {", "  const r = router;", "  r.use(orders);", "}"]],
    ["in a function whose body is the mount", [IN, ...HEAD, EXPORT, "export const open = (router) =>", "router.use(orders);"]],
    ["on a router that is replaced", [IN, "let router = Router();", "router.use(orders);", "admin.use(router);", "router = Router();", EXPORT]],
    ["under a name that gets another module", ["let orders = require('./orders');", "orders = require('./public');", ...HEAD, "router.use(orders);", EXPORT]],
    ["under a name that is made again", ["var orders = require('./orders');", "var orders = Router();", ...HEAD, "router.use(orders);", EXPORT]],
    ["under a name that a function binds to it", [...HEAD, "const orders = Router();", "router.use(orders);", EXPORT, "function admin(server) {", "const orders = require('./orders');", "server.use(orders);", "}"]],
    ["under a name that a text binds to it", ["const help = `", IN, "`;", ...HEAD, "const orders = Router();", "router.use(orders);", EXPORT]],
    ["under a name that a text requires", ["const help = `", "const orders = require('./orders');", "`;", ...HEAD, "const orders = Router();", "router.use(orders);", EXPORT]],
    ["on a router that a function declares", [IN, "const { router } = createApi();", EXPORT, "export function open() {", "const router = Router();", "router.use(orders);", "}"]],
    ["in a comment behind a template string", [IN, ...HEAD, "const a = `", "/*`;", "/*", "router.use(orders);", "*/", EXPORT]],
    ["in a template string", [IN, ...HEAD, "const text = `", "router.use(orders);", "`;", EXPORT]],
    ["in a template string with a value on its line", [IN, ...HEAD, "const text = `", "router.use(orders); // ${router.name}", "`;", EXPORT]],
    ["in a file that is not read for sure", [IN, ...HEAD, "router.use(orders);", EXPORT, "const a = 'open;"]],
  ])("a parent router does not mount the endpoint's router %s", async (__, api) => {
    expect(await through(...api)).toBe(MISPLACED);
  });

  it("follows routers that are declared once and used beside their declaration", async () => {
    expect(await direct(...ordersFile())).toBe(OK);
    expect(await direct("export const base = Router();", "const router = base;", ...ROUTE, "export default base;")).toBe(OK);
    expect(await direct("const router: Router = Router({ mergeParams: true });", "function log(router) {", "  print(router);", "}", ...ROUTE, "handlers.router = router;", EXPORT)).toBe(OK);
    expect(await direct("const router = Router()", "log('a')", ...ROUTE, EXPORT)).toBe(OK);
    expect(await direct("const base = Router();", "const router =", "  base;", ...ROUTE, "export default base;")).toBe(OK);
    for (const word of ["let", "var"]) expect([word, await direct(`${word} router = Router();`, ...ROUTE, EXPORT)]).toEqual([word, OK]);
    expect(await through(IN, ...HEAD, "if (debug) {", "  router.use(audit);", "}", "router.use('/orders', orders);", EXPORT)).toBe(OK);
    expect(await through(IN, "const base = Router();", "const router = base;", "router.use(orders);", "export { base as default };")).toBe(OK);
    expect(await through("const orders = require('./orders');", ...HEAD, "router.use(orders);", "exports = module.exports = router;", "module.exports.default = router;", "module.exports.path = '/api';")).toBe(OK);
    expect(await through("const orders = require('./orders');", ...HEAD, "router.use(orders);", "router.get('/all', async (req, res) => {", "const orders = await list();", "res.json(orders);", "});", EXPORT)).toBe(OK);
    const others = [
      "function count(orders) {", "return orders.length;", "}",
      "const print = (orders) => {", "for (const o of orders) console.log(o);", "};",
      "var total = function () { var orders = 1; let a, b; b = orders; return { orders: a, b }; };",
      "class Page {", "show({ orders }: Data): void {", "log(orders);", "}", "}",
    ];
    expect(await through(IN, ...HEAD, ...others, "router.use(orders);", EXPORT)).toBe(OK);
    expect(await through("let orders = require('./orders');", ...HEAD, "router.use(orders);", "function count() {", "let orders = 0;", "orders = 1;", "}", EXPORT)).toBe(OK);
    expect(await through("import {", "  orders,", "} from './orders';", ...HEAD, "router.use(require('./orders'));", "export = router")).toBe(OK);
    expect(await direct("(function () {", ...HEAD.slice(1), ...ROUTE, "module.exports = router;", "})();")).toBe(OK);
  });

  it("follows an exported name, and not a variable of that name", async () => {
    const app = ["import { orders } from './routes/orders';", use, MOUNT];
    const named = (...lines: string[]): Promise<string> => judge({ [APP]: app, [ORDERS]: [...HEAD, ...lines] }, claim);
    expect(await named("const orders = new Map();", ...ROUTE, "export { router as orders };")).toBe(OK);
    expect(await named("export const orders = Router();", ...ROUTE)).toBe(MISPLACED);
  });

  it("a long line is read in linear time", async () => {
    const names = Array.from({ length: 40_000 }, (__, i) => `name${i}`).join(", ");
    const start = performance.now();
    expect(await judge({ [APP]: [IMPORT, `const all = [${names}];`, use, MOUNT], [ORDERS]: ordersFile() }, claim)).toBe(OK);
    expect(performance.now() - start).toBeLessThan(1500);
  });

  it("many mounts below the filter are read in linear time", async () => {
    const mounts = Array.from({ length: 20_000 }, () => MOUNT);
    const start = performance.now();
    expect(await judge({ [APP]: [IMPORT, use, ...mounts], [ORDERS]: ordersFile() }, claim)).toBe(OK);
    expect(performance.now() - start).toBeLessThan(1500);
  });
});
