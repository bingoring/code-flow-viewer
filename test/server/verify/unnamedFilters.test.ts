import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { CodeReader } from "../../../src/server/verify/codeReader";
import { verifyLink } from "../../../src/server/verify/links";
import { verifyNode } from "../../../src/server/verify/nodes";
import type { VerifiedNode } from "../../../src/server/verify/types";
import type { LinkKind, NodeKind } from "../../../src/shared/analyzerSchema";
import { nodeKey } from "../../../src/shared/locator";
import { scratch } from "../../helpers/scratch";

// R333-R338 (2-11): a filter without a name as a step and as the target of a register link. Every repo here is made up.

const s = scratch();
afterAll(() => s.cleanup());

type Files = Record<string, string[]>;
const INDEX = "src/routes/index.ts";
const ORDERS = "src/routes/orders.ts";

const ROUTE = ["router.get('/:id', async (req, res) => {", "  res.json({});", "});"];
const ordersFile = (...above: string[]): string[] => ["import { Router } from 'express';", "const router = Router();", ...above, ...ROUTE, "export default router;"];
const index = (...body: string[]): string[] => ["import { Router } from 'express';", "import orders from './orders';", "import { requireUser } from '../auth';", "const router = Router();", ...body, "export default router;"];
/** Three lines: a filter that turns some requests away. */
const GUARD = ["router.use((req, res, next) => {", "  if (!req.user) return res.sendStatus(403);", "  next();", "});"];
const PASS = ["router.use((req, res, next) => {", "  next();", "});"];
const MOUNT = "router.use('/orders', orders);";

interface Claim {
  file?: string;
  symbol?: string;
  /** Which of the `.use(` lines with a function is the first line of the step and the evidence, counted from 0. */
  at?: number;
  /** Moves the evidence line and the first line of the step. */
  evidenceOff?: number;
  startOff?: number;
  evidenceFile?: string;
  evidenceRepo?: string;
  filterRepo?: string;
  kind?: NodeKind;
}

interface World {
  node(kind: NodeKind, locator: string, path: string, lineStart: number, lineEnd: number, repo?: string): Promise<VerifiedNode>;
  link(kind: LinkKind, from: VerifiedNode, to: VerifiedNode, at?: { repo?: string; path: string; line: number }): Promise<{ result: string; line: number | undefined }>;
}

function world(files: Files): World {
  const dir = s.realDir("unnamed-");
  for (const [path, lines] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), `${lines.join("\n")}\n`);
  }
  const reader = new CodeReader(new Map([["api", dir], ["other", dir]]));
  return {
    node: async (kind, locator, path, lineStart, lineEnd, repo = "api") => ({
      key: nodeKey(repo, kind, locator), repoKey: repo, kind, locator, name: locator, path, lineStart, lineEnd, inputs: [], outputs: [], role: null, notes: [],
      ...(await verifyNode({ node: { repo, kind, locator, path, lineStart, lineEnd } }, reader, new Set())),
    }),
    link: async (kind, from, to, at) => {
      const v = await verifyLink({ kind, evidence: at === undefined ? [] : [{ repo: at.repo ?? "api", path: at.path, line: at.line }] }, from, to, reader, new Set());
      return { result: v.verdict.confirmed ? "confirmed" : v.verdict.reason, line: v.evidence?.line };
    },
  };
}

/** Judges a claimed filter of GET /orders/:id: the step and its register link. */
async function judge(files: Files, claim: Claim = {}) {
  const { file = INDEX, symbol = "router.use#1", at = 0, evidenceOff = 0, startOff = 0, evidenceFile = file, evidenceRepo = "api", filterRepo = "api" } = claim;
  const all: Files = { [ORDERS]: ordersFile(), "src/auth.ts": ["export const requireUser = (req, res, next) => next();"], ...files };
  const w = world(all);
  const route = all[ORDERS]!.findIndex((l) => /\.get[(<]/.test(l)) + 1;
  const from = await w.node("endpoint", "GET /orders/:id", ORDERS, route, Math.min(route + 2, all[ORDERS]!.length));
  expect(from.verdict).toEqual({ confirmed: true });
  const line = all[file]!.flatMap((l, i) => (/\.use\(.*next\)|audit: /.test(l) ? [i + 1] : []))[at]!;
  expect(line).toBeGreaterThan(0);
  const to = await w.node(claim.kind ?? "filter", `${file}#${symbol}`, file, line + startOff, Math.min(line + startOff + 2, all[file]!.length), filterRepo);
  const link = await w.link("register", from, to, { repo: evidenceRepo, path: evidenceFile, line: line + evidenceOff });
  return { node: to.verdict.confirmed ? "confirmed" : to.verdict.reason, link: link.result, used: link.line, line };
}
const both = async (...args: Parameters<typeof judge>): Promise<string> => {
  const { node, link } = await judge(...args);
  return `${node} / ${link}`;
};
const OK = "confirmed / confirmed";
/** The step stands, but no request to the endpoint passes it for sure. */
const MISPLACED = "confirmed / registration_misplaced";
const NONE = "symbol_missing / registration_misplaced";

describe("an unnamed filter of a parent router (R333, R334, R336)", () => {
  it("is a confirmed step with a confirmed link on its own line", async () => {
    const r = await judge({ [INDEX]: index(...GUARD, MOUNT) });
    expect(r).toMatchObject({ node: "confirmed", link: "confirmed" });
    expect(r.used).toBe(r.line);
  });

  it.each<[string, string[]]>([
    ["a long body", ["router.use((req, res, next) => {", ...Array.from({ length: 97 }, (_, i) => `  step(${i});`), "});", MOUNT]],
    ["a pattern with slashes in the body", ["router.use((req, res, next) => {", "  const area = req.path.replace(/^\\/v1\\//, '/').split('/')[1];", "  next();", "});", MOUNT]],
    ["a pattern with quotes and brackets", ["router.use((req, res, next) => {", "  if (/[\"'(]/.test(req.path)) return res.end();", "  next();", "});", MOUNT]],
    ["a function", ["router.use(async function (req, res, next) {", "  next();", "});", MOUNT]],
    ["other lines and named filters between", [...PASS, "router.use(requireUser);", "if (debug) {", "  router.use(logBody);", "}", MOUNT]],
    ["two mounts below", [...PASS, MOUNT, "router.use('/v1/orders', orders);"]],
    ["the mount with a named filter in it", [...PASS, "router.use('/orders', requireUser, orders);"]],
    ["comments that name the router", ["/* before the orders", "   router.use('/public', orders); */", ...PASS, "// the orders", `${MOUNT} // orders`]],
    ["another variable that takes something", [...PASS, "io.use((socket, next) => next());", MOUNT]],
  ])("is confirmed with %s", async (_, body) => {
    expect(await both({ [INDEX]: index(...body) })).toBe(OK);
  });

  it("tells three filters in a row apart by their number", async () => {
    const files: Files = { [INDEX]: index(...GUARD, ...PASS, ...GUARD, MOUNT) };
    for (const at of [0, 1, 2]) {
      for (const n of [1, 2, 3]) expect(await both(files, { at, symbol: `router.use#${n}` })).toBe(n === at + 1 ? OK : NONE);
      expect(await both(files, { at, symbol: `router.use#${at + 4}` })).toBe(NONE);
    }
  });

  it("R117: an evidence line up to two lines off still finds it, and never the one next to it", async () => {
    const one = "router.use((req, res, next) => next());";
    const files: Files = { [INDEX]: index(one, one, one, MOUNT) };
    for (const off of [-2, -1, 0, 1, 2]) {
      const r = await judge(files, { at: 1, symbol: "router.use#2", evidenceOff: off });
      expect(r).toMatchObject({ node: "confirmed", link: "confirmed", used: r.line });
    }
    for (const off of [-3, 3]) expect(await both(files, { at: 1, symbol: "router.use#2", evidenceOff: off })).toBe(MISPLACED);
  });

  it("the first line of the step has to be the `.use(` line itself", async () => {
    const files: Files = { [INDEX]: index("// a user is needed", ...GUARD, MOUNT) };
    for (const startOff of [-1, 1]) expect(await both(files, { startOff })).toBe(NONE);
  });

  it("counts the ones that are no filter, too", async () => {
    const files: Files = { [INDEX]: index("router.use((err, req, res, next) => {", "  res.end();", "});", ...GUARD, MOUNT) };
    expect(await both(files, { at: 1, symbol: "router.use#2" })).toBe(OK);
    expect(await both(files, { at: 1, symbol: "router.use#1" })).toBe(NONE);
    expect(await both(files, { at: 0, symbol: "router.use#1" })).toBe(NONE);
  });

  it.each<[string, string[], string]>([
    ["below the mount", [MOUNT, ...GUARD], MISPLACED],
    ["between two mounts", [MOUNT, ...GUARD, "router.use('/v1/orders', orders);"], MISPLACED],
    ["without a mount", GUARD, MISPLACED],
    ["with four parameters", ["router.use((err, req, res, next) => {", "  res.end();", "});", MOUNT], NONE],
    ["with a path", ["router.use('/admin', (req, res, next) => {", "  next();", "});", MOUNT], NONE],
    ["wrapped in a call", ["router.use(wrap((req, res, next) => {", "  next();", "}));", MOUNT], NONE],
    ["behind a name", ["router.use(audit, (req, res, next) => {", "  next();", "});", MOUNT], NONE],
    ["in a condition", ["if (debug) {", "  router.use((req, res, next) => {", "    next();", "  });", "}", MOUNT], MISPLACED],
    ["in a condition on its line", ["if (debug) router.use((req, res, next) => next());", MOUNT], NONE],
    ["in a condition above it", ["if (debug)", "  router.use((req, res, next) => next());", MOUNT], MISPLACED],
    ["behind an operator", ["debug &&", "  router.use((req, res, next) => next());", MOUNT], MISPLACED],
    ["in another function", ["function setup(router) {", "  router.use((req, res, next) => next());", "}", MOUNT], MISPLACED],
    ["with the mount in another function", ["function a(router) {", "  router.use((req, res, next) => next());", "}", "function b(router) {", "  router.use('/orders', orders);", "}"], MISPLACED],
    ["with the mount in a condition", [...PASS, "if (shop) {", "  router.use('/orders', orders);", "}"], MISPLACED],
    ["with the mount in its own body", ["router.use((req, res, next) => {", MOUNT, "  next();", "});"], MISPLACED],
    ["with the mount in its own statement", ["router.use((req, res, next) => next(), orders);", ""], MISPLACED],
    ["with the router used elsewhere", [...PASS, MOUNT, "server.route('/public', orders);"], MISPLACED],
    ["with the router used in its body", ["router.use((req, res, next) => {", "  if (req.fast) return orders(req, res, next);", "  next();", "});", MOUNT], MISPLACED],
    ["in a comment", ["/*", ...PASS, "*/", MOUNT], NONE],
    ["in a template string", ["const text = `", ...PASS, "`;", MOUNT], NONE],
    ["with a mount above it that seems to stand in a comment", ["const banner = `", "/* shop", "`;", "router.use('/public', orders);", "const end = `", "*/", "`;", ...PASS, MOUNT], MISPLACED],
    ["with a mount above it behind what seems to be a comment", ["const name = text.replace(/'/g, 'a //b'); router.use('/public', orders);", ...PASS, MOUNT], MISPLACED],
  ])("is not confirmed %s", async (_, body, expected) => {
    expect(await both({ [INDEX]: index(...body) })).toBe(expected);
  });

  it.each<[string, string[]]>([
    ["when the router is replaced below it", ["let app = express();", "app.use((req, res, next) => next());", "admin.listen(app);", "app = express();", "app.use('/orders', orders);"]],
    ["in a condition without brackets or indentation", ["if (process.env.DEBUG)", "app.use((req, res, next) => next());", "app.use('/orders', orders);"]],
    ["in a condition without indentation", ["if (process.env.DEBUG) {", "app.use((req, res, next) => next());", "}", "app.use('/orders', orders);"]],
    ["in another function without indentation", ["function a(app) {", "app.use((req, res, next) => next());", "}", "function b(app) {", "app.use('/orders', orders);", "}"]],
    ["in another branch of a switch", ["switch (mode) {", "  case 'a':", "    prepare();", "    app.use((req, res, next) => next());", "    break;", "  default:", "    prepare();", "    app.use('/orders', orders);", "}"]],
  ])("is not confirmed %s", async (_, body) => {
    expect(await both({ [INDEX]: ["import orders from './orders';", ...body] }, { symbol: "app.use#1" })).toBe(MISPLACED);
  });

  it("is confirmed with a body that has a line at the edge", async () => {
    const lines = ["import orders from './orders';", "export function build(app) {", "  app.use((req, res, next) => {", "    res.locals.text = `", "at the edge", "`;", "    next();", "  });", "  app.use('/orders', orders);", "}"];
    expect(await both({ [INDEX]: lines }, { symbol: "app.use#1" })).toBe(OK);
  });

  it("is not confirmed when the route belongs to a part of the router", async () => {
    const orders = ["import { Router } from 'express';", "const router = Router();", "router.internal.get('/:id', async (req, res) => {", "  res.json({});", "});", "export default router;"];
    expect(await both({ [INDEX]: index(...PASS, MOUNT), [ORDERS]: orders })).toBe(MISPLACED);
  });

  it("is not confirmed on another variable than the mount", async () => {
    const body = ["const other = Router();", "other.use((req, res, next) => next());", MOUNT];
    expect(await both({ [INDEX]: index(...body) }, { symbol: "other.use#1" })).toBe(MISPLACED);
    expect(await both({ [INDEX]: index(...body) }, { symbol: "router.use#1" })).toBe(NONE);
  });

  it("is not confirmed when the file is not read for sure", async () => {
    expect(await both({ [INDEX]: index(...PASS, MOUNT, "const a = 'open;") })).toBe(NONE);
  });

  it("needs the evidence in the file and the repo of the step", async () => {
    const files: Files = { [INDEX]: index(...PASS, MOUNT), "src/copy.ts": index(...PASS, MOUNT).map((l) => l.replace("'./orders'", "'./routes/orders'")) };
    expect(await both(files, { file: "src/copy.ts" })).toBe(OK);
    expect(await both(files, { file: "src/copy.ts", evidenceFile: INDEX })).toBe(MISPLACED);
    expect(await both(files, { filterRepo: "other" })).toBe(MISPLACED);
    expect(await both(files, { filterRepo: "other", evidenceRepo: "other" })).toBe(MISPLACED);
  });

  it("the app of a class", async () => {
    const files: Files = { "src/server.ts": ["import orders from './routes/orders';", "class Server {", "  start() {", "    this.app.use((req, res, next) => next());", "    this.app.use('/orders', orders);", "  }", "}"] };
    expect(await both(files, { file: "src/server.ts", symbol: "this.app.use#1" })).toBe(OK);
    expect(await both(files, { file: "src/server.ts", symbol: "app.use#1" })).toBe(NONE);
  });

  it("only a filter may have such a symbol", async () => {
    expect(await both({ [INDEX]: index(...PASS, MOUNT) }, { kind: "function" })).toBe("symbol_missing / not_in_registration");
  });
});

describe("an unnamed filter in the endpoint's own file (R335)", () => {
  const own = (above: string[], claim: Claim = {}): Promise<string> => both({ [ORDERS]: ordersFile(...above) }, { file: ORDERS, ...claim });

  it("is confirmed above the route, and each by its own number", async () => {
    expect(await own(GUARD)).toBe(OK);
    expect(await own([...PASS, ...GUARD], { at: 1, symbol: "router.use#2" })).toBe(OK);
    expect(await own([...PASS, ...GUARD], { at: 1, symbol: "router.use#1" })).toBe(NONE);
  });

  it.each<[string, string[], string]>([
    ["with four parameters", ["router.use((err, req, res, next) => {", "  res.end();", "});"], NONE],
    ["in a condition", ["if (debug) {", "  router.use((req, res, next) => next());", "}"], MISPLACED],
    ["in another function", ["function setup(router) {", "  router.use((req, res, next) => next());", "}"], MISPLACED],
    ["with a path", ["router.use('/:id', (req, res, next) => {", "  next();", "});"], NONE],
  ])("is not confirmed %s", async (_, above, expected) => {
    expect(await own(above)).toBe(expected);
  });

  it("is not confirmed below the route, around it, or on another variable", async () => {
    expect(await both({ [ORDERS]: [...ordersFile().slice(0, -1), ...PASS] }, { file: ORDERS })).toBe(MISPLACED);
    expect(await both({ [ORDERS]: ["const router = Router();", "router.use((req, res, next) => {", ...ROUTE, "  next();", "});"] }, { file: ORDERS })).toBe(MISPLACED);
    expect(await own(["other.use((req, res, next) => next());"], { symbol: "other.use#1" })).toBe(MISPLACED);
  });

  const HEAD = ["import { Router } from 'express';", "const router = Router();"];
  const DEEP = "  router.get('/:id', (req, res) => { res.json({}); });";
  const file = (...lines: string[]): Promise<string> => both({ [ORDERS]: lines }, { file: ORDERS, symbol: /^(?:\s*)((?:this\.)?\w+)\.use\(/.exec(lines.find((l) => /\.use\(.*next\)/.test(l))!)![1]! + ".use#1" });

  it.each<[string, string[]]>([
    ["another function with its own router", [...HEAD, ...GUARD, "export function publicOrders() {", "  const router = Router();", DEEP, "  return router;", "}"]],
    ["a function that gets a router", [...HEAD, ...GUARD, "export function mountPublic(router) {", DEEP, "}"]],
    ["a function handed to a call", [...HEAD, ...GUARD, "group('/public', (router) => {", DEEP, "});"]],
    ["a loop over routers", [...HEAD, ...GUARD, "for (const router of versions) {", DEEP, "}"]],
    ["a loop without brackets", [...HEAD, ...GUARD, "for (const router of versions)", DEEP]],
    ["a function that runs before the filter", [...HEAD, "registerPublic();", ...GUARD, "function registerPublic() {", DEEP, "}"]],
    ["a function whose body is the route", [...HEAD, ...GUARD, "export const mount = (router) =>", DEEP]],
    ["a condition", [...HEAD, ...GUARD, "if (open) {", DEEP, "}"]],
    ["another branch of a switch", ["switch (mode) {", "  case 'a':", "    prepare();", "    router.use((req, res, next) => next());", "    break;", "  default:", "    prepare();", `  ${DEEP}`, "}"]],
    ["another function, without indentation", ["function a(router) {", "router.use((req, res, next) => next());", "}", "function b(router) {", DEEP.trim(), "}"]],
  ])("is not confirmed when the route is in %s", async (_, lines) => {
    expect(await file(...lines)).toBe(MISPLACED);
  });

  it.each<[string, string[]]>([
    ["hangs on a condition without brackets or indentation", [...HEAD, "if (process.env.DEBUG)", "router.use((req, res, next) => next());", ...ROUTE]],
    ["stands in a condition without indentation", [...HEAD, "if (process.env.DEBUG) {", "router.use((req, res, next) => next());", "}", ...ROUTE]],
    ["hangs on an operator without indentation", [...HEAD, "process.env.DEBUG &&", "router.use((req, res, next) => next());", ...ROUTE]],
    ["hangs on an else", [...HEAD, "if (quiet) skip();", "else", "router.use((req, res, next) => next());", ...ROUTE]],
    ["hangs on a loop that waits", [...HEAD, "for await (const x of list)", "router.use((req, res, next) => next());", ...ROUTE]],
    ["is taken by a router that is replaced", ["let router = Router();", "router.use((req, res, next) => next());", "admin.listen(router);", "router = Router();", ...ROUTE]],
    ["is taken by a router that is replaced from a list", ["let router = Router();", "router.use((req, res, next) => next());", "[router] = [Router()];", ...ROUTE]],
    ["is taken by a router that is replaced from an object", ["let router = Router();", "router.use((req, res, next) => next());", "({ parts: [, router] } = build());", ...ROUTE]],
    ["is taken by a router that is replaced in a loop", ["let router = Router();", "router.use((req, res, next) => next());", "for (router of versions) { log(router); }", ...ROUTE]],
    ["is taken by an app that is replaced in a class", ["class S {", "  start() {", "    this.app.use((req, res, next) => next());", "    this.app = express();", "    this.app.get('/:id', (req, res) => {", "      res.json({});", "    });", "  }", "}"]],
    ["is taken by an app that is replaced in a loop of a class", ["class S {", "  start() {", "    this.app.use((req, res, next) => next());", "    for (this.app of apps) log();", "    this.app.get('/:id', (req, res) => {", "      res.json({});", "    });", "  }", "}"]],
    ["is taken by the server around the app", ["server.use((req, res, next) => next());", "server.app.get('/:id', (req, res) => {", "  res.json({});", "});"]],
    ["is taken by the app around the router", ["class S {", "  start() {", "    this.app.use((req, res, next) => next());", "    this.app.internal.get('/:id', (req, res) => {", "      res.json({});", "    });", "  }", "}"]],
    ["is taken by what a call gives a part of", ["server.use((req, res, next) => next());", "server.area('/admin').get('/:id', (req, res) => {", "  res.json({});", "});"]],
  ])("is not confirmed when it %s", async (_, lines) => {
    expect(await file(...lines)).toBe(MISPLACED);
  });

  it.each<[string, string[]]>([
    ["adminApp.locals.x = 1", ["adminApp.locals.x = 1"]],
    ["adminApp.x = adminApp.get('/a', b).x", ["adminApp.x = adminApp.get('/a', b).x"]],
    ["a comment", ["// the shop", "adminApp.locals.x = 1"]],
  ])("is not confirmed when the range of the route begins at a line of another app: %s", async (_, above) => {
    const lines = ["adminApp.use((req, res, next) => next());", ...above, "shopApp.get('/:id', (req, res) => {", "  res.json({});", "});"];
    const w = world({ [ORDERS]: lines });
    const from = await w.node("endpoint", "GET /orders/:id", ORDERS, 2, lines.length);
    const to = await w.node("filter", `${ORDERS}#adminApp.use#1`, ORDERS, 1, 1);
    expect([from.verdict, to.verdict]).toEqual([{ confirmed: true }, { confirmed: true }]);
    expect((await w.link("register", from, to, { path: ORDERS, line: 1 })).result).toBe("registration_misplaced");
  });

  it.each(["adminApp.enable('x')", "adminApp.enable('x');", "adminApp.get('/a', b).get('/c', d)"])("a route is not there when its range begins at a whole statement above it: %s", async (above) => {
    const w = world({ [ORDERS]: [above, "shopApp.get('/:id', (req, res) => {", "  res.json({});", "});"] });
    expect((await w.node("endpoint", "GET /orders/:id", ORDERS, 1, 4)).verdict).toEqual({ confirmed: false, reason: "not_in_registration" });
  });

  it.each<[string, string[]]>([
    ["a function of its own", ["export function build() {", "  const router = Router();", "  router.use((req, res, next) => next());", DEEP, "  return router;", "}"]],
    ["a body with a line at the edge", ["export function build(router) {", "  router.use((req, res, next) => {", "    res.locals.text = `", "at the edge", "`;", "    next();", "  });", DEEP, "}"]],
    ["other functions with their own router between", [...HEAD, ...PASS, "function other() {", "  const router = Router();", "  return router;", "}", "function third() {", "  let router = Router();", "  return router;", "}", ...ROUTE]],
    ["the router put into something between", [...HEAD, ...PASS, "exports.router = router;", "count = 1;", ...ROUTE]],
    ["new variables of that name between", [...HEAD, ...PASS, "{", "  const { router } = build();", "  let [a, router] = list();", "  for (const router of versions) log(router);", "  x = { router };", "}", ...ROUTE]],
    ["a list above it without a semicolon", [...HEAD, "const list = [1]", ...PASS, "const more = [2]", ...ROUTE]],
    ["no semicolons", ["const router = Router()", "'use strict'", "router.use((req, res, next) => next())", "router.get('/:id', (req, res) => {", "  res.json({})", "})"]],
    ["a condition that ends above", [...HEAD, "if (debug) { log(); }", ...PASS, "while (wait()) { tick(); }", ...ROUTE]],
    ["a route with a type", [...HEAD, ...PASS, "router.get<{ id: string; lang: string }>('/:id', (req, res) => {", "  res.json({});", "});"]],
    ["the routes of one path", [...HEAD, ...PASS, "router.route('/:id').get((req, res) => {", "  res.json({});", "});"]],
    ["a route with a name", [...HEAD, ...PASS, "router.get('/:id', (req, res) => res.json({})).name('order');"]],
    ["a server that is the class", ["class S extends Server {", "  start() {", "    this.use((req, res, next) => next());", "    this.get('/:id', (req, res) => {", "      res.json({});", "    });", "  }", "}"]],
  ])("is confirmed with %s", async (_, lines) => {
    expect(await file(...lines)).toBe(OK);
  });

  it("is confirmed with the routes of one path on several lines", async () => {
    const w = world({ [ORDERS]: [...PASS, "router.route('/:id')", "  .get((req, res) => {", "    res.json({});", "  });"] });
    const from = await w.node("endpoint", "GET /orders/:id", ORDERS, 4, 7);
    const to = await w.node("filter", `${ORDERS}#router.use#1`, ORDERS, 1, 3);
    expect(from).toMatchObject({ verdict: { confirmed: true }, registrationEnd: 5 });
    expect((await w.link("register", from, to, { path: ORDERS, line: 1 })).result).toBe("confirmed");
  });

  it("a pattern with a quote behind a condition does not turn a text into code", async () => {
    const lines = ["const app = express();", "if (a) /`/.test(b);", "const doc = `", "app.use((req, res, next) => next());", "`;", "if (a) /`/.test(b);", "app.get('/:id', (req, res) => res.json({}));"];
    expect(await both({ [ORDERS]: lines }, { file: ORDERS, symbol: "app.use#1" })).toBe(NONE);
  });

  it("a filter of the server does not run for a part of it", async () => {
    const lines = ["io.use((socket, next) => {", "  next();", "});", "io.of('/admin').on('order.updated', (socket) => {", "  socket.emit('x');", "});"];
    const w = world({ "src/socket.ts": lines });
    const from = await w.node("socket_event", "socket:order.updated", "src/socket.ts", 4, 6);
    const to = await w.node("filter", "src/socket.ts#io.use#1", "src/socket.ts", 1, 3);
    expect([from.verdict, to.verdict]).toEqual([{ confirmed: true }, { confirmed: true }]);
    expect((await w.link("register", from, to, { path: "src/socket.ts", line: 1 })).result).toBe("registration_misplaced");
  });

  it.each<[string, string]>([["order.updated", "confirmed"], ["disconnect", "registration_misplaced"], ["disconnecting", "registration_misplaced"], ["error", "registration_misplaced"]])(
    "a filter of the messages of a socket and the event %s: %s",
    async (event, expected) => {
      const lines = ["io.on('connection', (socket) => {", "  socket.use((packet, next) => {", "    next();", "  });", `  socket.on('${event}', () => {`, "    leave(socket);", "  });", "});"];
      const w = world({ "src/socket.ts": lines });
      const from = await w.node("socket_event", `socket:${event}`, "src/socket.ts", 5, 7);
      const to = await w.node("filter", "src/socket.ts#socket.use#1", "src/socket.ts", 2, 4);
      expect([from.verdict, to.verdict]).toEqual([{ confirmed: true }, { confirmed: true }]);
      expect((await w.link("register", from, to, { path: "src/socket.ts", line: 2 })).result).toBe(expected);
    },
  );

  it("the link of a socket event finds it in its own file only", async () => {
    const lines = ["socket.use((packet, next) => {", "  next();", "});", "socket.on('order.updated', (id) => {", "  socket.emit('x');", "});"];
    const w = world({ "src/socket.ts": lines, "src/other.ts": lines });
    const from = await w.node("socket_event", "socket:order.updated", "src/socket.ts", 4, 6);
    const here = await w.node("filter", "src/socket.ts#socket.use#1", "src/socket.ts", 1, 3);
    const there = await w.node("filter", "src/other.ts#socket.use#1", "src/other.ts", 1, 3);
    expect((await w.link("register", from, here, { path: "src/socket.ts", line: 1 })).result).toBe("confirmed");
    expect((await w.link("register", from, there, { path: "src/other.ts", line: 1 })).result).toBe("registration_misplaced");
    expect((await w.link("register", from, there, { path: "src/socket.ts", line: 1 })).result).toBe("registration_misplaced");
  });
});

describe("a name that stands only in a function written into `.use(` (R337)", () => {
  const own = (line: string, symbol: string): Promise<string> => both({ [ORDERS]: ordersFile(line, "  next();", line.includes("wrap(") ? "}));" : "});") }, { file: ORDERS, symbol });

  it.each<[string, string[]]>([
    ["router.use((req, res, next) => {", ["next", "req", "router.use", "use", "router"]],
    ["router.use((err, req, res, next) => {", ["next", "err", "router.use"]],
    ["router.use('/:id', (req, res, next) => {", ["next", "router.use"]],
    ["router.use(wrap((req, res, next) => {", ["next", "router.use"]],
    ["router.use(function audit(req, res, next) {", ["next", "router.use"]],
    ["router.use(requireUser, (req, res, next) => {", ["next", "router.use"]],
    ["router.use(wrap({ handle(req, res, next) { next(); }, async load(req): Promise<void> { req.next(); } }, () => {", ["next", "req", "handle"]],
  ])("%s is no filter named after it", async (line, symbols) => {
    for (const symbol of symbols) expect(await own(line, symbol)).toBe("symbol_missing / string_missing");
  });

  it.each<[string, string[]]>([
    ["the member of another value", ["server.app.use((req, res, next) => {", "  next(); });"]],
    ["the `.use(` below its variable", ["  .use((req, res, next) => {", "  next(); });"]],
    ["a function behind another `.use(`", ["export const chain = app.use(b(limit.use(a), (req, res, next) => {", "  next(); }));"]],
    ["the value that is given", ["export const chain = app.use((req, res, next) => {", "  next(); });"]],
  ])("the parameter of a function is no filter in any other `.use(` line: %s", async (_, lines) => {
    const w = world({ "src/a.ts": ["app", ...lines] });
    expect((await w.node("filter", "src/a.ts#next", "src/a.ts", 2, 3)).verdict).toEqual({ confirmed: false, reason: "symbol_missing" });
  });

  it("the name in front of a `.use(` that gives a filter still counts", async () => {
    const w = world({ "src/a.ts": ["export const requireUser = chain.use((req, res, next) => {", "  next(); }).use(audit);", "const both = chain.use((a, next) => next()).use(limit);"] });
    expect((await w.node("filter", "src/a.ts#requireUser", "src/a.ts", 1, 2)).verdict).toEqual({ confirmed: true });
    expect((await w.node("filter", "src/a.ts#limit", "src/a.ts", 3, 3)).verdict).toEqual({ confirmed: true });
    const c = world({ "src/a.ts": ["class Api {", "  requireUser(req, res, next) { return this.chain.use(req, next); }", "}", "const guard = (h) => audit.use(h);"] });
    expect((await c.node("filter", "src/a.ts#Api.requireUser", "src/a.ts", 2, 2)).verdict).toEqual({ confirmed: true });
    expect((await c.node("filter", "src/a.ts#audit", "src/a.ts", 4, 4)).verdict).toEqual({ confirmed: true });
  });

  it("names outside the function still count", async () => {
    expect(await own("router.use(function audit(req, res, next) {", "audit")).toBe(OK);
    expect(await own("router.use(requireUser, (req, res, next) => {", "requireUser")).toBe(OK);
    expect(await own("router.use(wrap((req, res, next) => {", "wrap")).toBe(OK);
  });

  it("a private name keeps its sign", async () => {
    const lines = ["class Api {", "  #guard = (req, res, next) => next();", "  start() {", "    this.router.use(this.#guard);", "    this.router.get('/:id', (req, res) => {", "      res.json({});", "    });", "  }", "}"];
    const w = world({ [ORDERS]: lines });
    const from = await w.node("endpoint", "GET /orders/:id", ORDERS, 5, 7);
    const to = await w.node("filter", `${ORDERS}#Api.#guard`, ORDERS, 2, 2);
    expect((await w.link("register", from, to, { path: ORDERS, line: 4 })).result).toBe("confirmed");
  });

  it("only the first `.use(` of a line is searched: the others may have a path or another variable", async () => {
    const guard = (name: string, line: string): Promise<string> => both({ [ORDERS]: ordersFile(line) }, { file: ORDERS, symbol: name, at: 0 });
    expect(await guard("requireAdmin", "router.use(cors((next) => 1)).use('/admin', requireAdmin);")).toBe("symbol_missing / string_missing");
    expect(await guard("requireAdmin", "router.use(cors((next) => 1)); admin.use(requireAdmin);")).toBe("symbol_missing / string_missing");
  });

  it("the key of an option on a line below is none", async () => {
    expect(await both({ [ORDERS]: ordersFile("router.use(guard({", "  audit: (req, res, next) => next(),", "}));") }, { file: ORDERS, symbol: "audit", startOff: -1, evidenceOff: -1 })).toBe("symbol_missing / string_missing");
  });

  it("the filter of another file is still found by its name", async () => {
    const w = world({ [ORDERS]: ordersFile("router.use(requireUser);"), "src/auth.ts": ["export const requireUser = (req, res, next) => next();"] });
    const from = await w.node("endpoint", "GET /orders/:id", ORDERS, 4, 6);
    const to = await w.node("filter", "src/auth.ts#requireUser", "src/auth.ts", 1, 1);
    expect(to.verdict).toEqual({ confirmed: true });
    expect(await w.link("register", from, to, { path: ORDERS, line: 3 })).toEqual({ result: "confirmed", line: 3 });
  });
});

describe("the links out of an unnamed filter (R338)", () => {
  const lines = index("router.use(async (req, res, next) => {", "  await load(req);", "  await fetch('/audit', { method: 'POST' });", "  next();", "});", "router.use((req, res, next) => {", "  more(req);", "  check(req);", "  next();", "});", MOUNT);
  const HELPERS = ["export function load(req) {", "  return req;", "}", "export function check(req) {", "  return req;", "}"];
  const first = lines.indexOf("router.use(async (req, res, next) => {") + 1;

  it("a call and a send in it belong to it, also when its range is too long, and those of the next one do not", async () => {
    const w = world({ [INDEX]: lines, "src/helpers.ts": HELPERS });
    const load = await w.node("function", "src/helpers.ts#load", "src/helpers.ts", 1, 3);
    const check = await w.node("function", "src/helpers.ts#check", "src/helpers.ts", 4, 6);
    const send = await w.node("send", `send:http:POST /audit@${INDEX}#router.use#1`, INDEX, first + 2, first + 2);
    const elsewhere = await w.node("send", `send:http:POST /audit@${INDEX}#router.use#2`, INDEX, first + 2, first + 2);
    for (const end of [first + 4, first + 9]) {
      const filter = await w.node("filter", `${INDEX}#router.use#1`, INDEX, first, end);
      expect(filter.verdict).toEqual({ confirmed: true });
      expect((await w.link("call", filter, load, { path: INDEX, line: first + 1 })).result).toBe("confirmed");
      expect((await w.link("contain", filter, send)).result).toBe("confirmed");
      // The flow prompt asks for `contain`: a send has no name that a call could be found by.
      expect((await w.link("call", filter, send, { path: INDEX, line: first + 2 })).result).toBe("string_missing");
      expect((await w.link("contain", filter, elsewhere)).result).toBe("evidence_outside_from");
      expect((await w.link("call", filter, check, { path: INDEX, line: first + 7 })).result).toBe("evidence_outside_from");
    }
  });

  it.each<[string, string[], number]>([
    ["the name behind it on the last line", ["router.use((req, res, next) => {", "  next();", "}, check);"], 3],
    ["the name behind it on its own line", ["router.use(", "  (req, res, next) => {", "    next();", "  },", "  check,", ");"], 5],
    ["the call in the next function", ["router.use((req, res, next) => {", "  next();", "}, (req, res, next) => {", "  check(req);", "  next();", "});"], 4],
    ["the call in the next function on the last line", ["router.use((req, res, next) => {", "  next(); }, (req, res, next) => check(req));"], 2],
    ["the call behind the statement on its last line", ["router.use((req, res, next) => {", "  next(); }); check(app);"], 2],
    ["a parameter", ["router.use((", "  req,", "  res,", "  check,", ") => {", "  next();", "});"], 4],
    ["a parameter on the first line", ["router.use((req, res, check) => {", "  next();", "});"], 1],
  ])("%s is no call of it", async (_, body, at) => {
    const file = index(...body, MOUNT);
    const w = world({ [INDEX]: file, "src/helpers.ts": HELPERS });
    const start = file.indexOf(body[0]!) + 1;
    const filter = await w.node("filter", `${INDEX}#router.use#1`, INDEX, start, start + body.length - 1);
    const check = await w.node("function", "src/helpers.ts#check", "src/helpers.ts", 4, 6);
    expect(filter.verdict).toEqual({ confirmed: true });
    expect((await w.link("call", filter, check, { path: INDEX, line: start + at - 1 })).result).not.toBe("confirmed");
  });

  it("a call in one line belongs to it, and the names of the statement around it do not", async () => {
    const file = index("router.use((req, res, next) => check(req, next));", MOUNT);
    const w = world({ [INDEX]: file, "src/helpers.ts": [...HELPERS, "export function use() {", "  return 1;", "}", "export function router() {", "  return 1;", "}"] });
    const at = file.indexOf("router.use((req, res, next) => check(req, next));") + 1;
    const filter = await w.node("filter", `${INDEX}#router.use#1`, INDEX, at, at);
    const calls = async (name: string, line: number): Promise<string> => (await w.link("call", filter, await w.node("function", `src/helpers.ts#${name}`, "src/helpers.ts", line, line + 2), { path: INDEX, line: at })).result;
    expect(await calls("check", 4)).toBe("confirmed");
    expect(await calls("use", 7)).toBe("string_missing");
    expect(await calls("router", 10)).toBe("string_missing");
  });

  it("a call below the range that is claimed does not belong to it", async () => {
    const file = index("router.use((req, res, next) => {", "  load(req);", "  check(req);", "});", MOUNT);
    const w = world({ [INDEX]: file, "src/helpers.ts": HELPERS });
    const at = file.indexOf("router.use((req, res, next) => {") + 1;
    const filter = await w.node("filter", `${INDEX}#router.use#1`, INDEX, at, at + 1);
    const check = await w.node("function", "src/helpers.ts#check", "src/helpers.ts", 4, 6);
    expect((await w.link("call", filter, check, { path: INDEX, line: at + 2 })).result).toBe("string_missing");
  });

  it("a send in the next function of the statement does not belong to it", async () => {
    const file = index("router.use((req, res, next) => {", "  next();", "}, async (req, res, next) => {", "  await fetch('/audit', { method: 'POST' });", "  next();", "});", MOUNT);
    const w = world({ [INDEX]: file });
    const at = file.indexOf("router.use((req, res, next) => {") + 1;
    const filter = await w.node("filter", `${INDEX}#router.use#1`, INDEX, at, at + 5);
    const send = await w.node("send", `send:http:POST /audit@${INDEX}#router.use#1`, INDEX, at + 3, at + 3);
    expect([filter.verdict, send.verdict.confirmed]).toEqual([{ confirmed: true }, true]);
    expect((await w.link("contain", filter, send)).result).toBe("evidence_outside_from");
  });

  it("the end of the statement counts even when the indentation says nothing", async () => {
    // The line below is deeper: the end of a named function would stay unknown here (R296).
    const odd = index("router.use((req, res, next) => {", "  next();", "});", "    more(app);", "    more(app);", "    check(app);", MOUNT);
    const w = world({ [INDEX]: odd, "src/helpers.ts": HELPERS });
    const at = odd.indexOf("router.use((req, res, next) => {") + 1;
    const filter = await w.node("filter", `${INDEX}#router.use#1`, INDEX, at, at + 5);
    const check = await w.node("function", "src/helpers.ts#check", "src/helpers.ts", 4, 6);
    expect(filter.verdict).toEqual({ confirmed: true });
    expect((await w.link("call", filter, check, { path: INDEX, line: at + 5 })).result).toBe("evidence_outside_from");
  });
});

describe("examples/shop (R340)", () => {
  const SHOP = join(__dirname, "..", "..", "..", "examples", "shop", "example-api");
  const code = (path: string): string[] => readFileSync(join(SHOP, path), "utf8").trimEnd().split("\n");
  const APP = "src/app.ts";
  const paths = [APP, "src/routes/orders.ts", "src/routes/subscriptions.ts", "src/routes/admin.ts", "src/routes/reports.ts"];
  const files: Files = Object.fromEntries(paths.map((p) => [p, code(p)]));

  it.each<[string, string, string, number, Record<string, string>]>([
    ["POST /orders/:id/pay", "src/routes/orders.ts", "router.post('/:id/pay'", 4, { [`${APP}#app.use#1`]: OK, [`${APP}#app.use#2`]: OK, [`${APP}#app.use#3`]: MISPLACED, [`${APP}#app.use#4`]: NONE, "src/routes/subscriptions.ts#router.use#1": MISPLACED }],
    ["POST /subscriptions/renew", "src/routes/subscriptions.ts", "router.post('/renew'", 4, { [`${APP}#app.use#1`]: OK, [`${APP}#app.use#2`]: OK, [`${APP}#app.use#3`]: MISPLACED, [`${APP}#app.use#4`]: NONE, "src/routes/subscriptions.ts#router.use#1": OK }],
    ["DELETE /orders/:id", "src/routes/orders.ts", "router.delete('/:id'", 4, { [`${APP}#app.use#1`]: OK, [`${APP}#app.use#2`]: OK, [`${APP}#app.use#3`]: MISPLACED, "src/routes/subscriptions.ts#router.use#1": MISPLACED }],
    ["GET /admin/stats", "src/routes/admin.ts", "router.get('/stats'", 3, { [`${APP}#app.use#1`]: OK, [`${APP}#app.use#2`]: OK, [`${APP}#app.use#3`]: MISPLACED, "src/routes/subscriptions.ts#router.use#1": MISPLACED }],
    ["GET /reports/daily/:day", "src/routes/reports.ts", "r.get(", 6, { [`${APP}#app.use#1`]: OK, [`${APP}#app.use#2`]: OK, [`${APP}#app.use#3`]: MISPLACED, "src/routes/subscriptions.ts#router.use#1": MISPLACED }],
    ["POST /reports/:id/export", "src/routes/reports.ts", "r.post<", 6, { [`${APP}#app.use#1`]: OK, [`${APP}#app.use#2`]: OK, [`${APP}#app.use#3`]: MISPLACED, "src/routes/subscriptions.ts#router.use#1": MISPLACED }],
  ])("%s passes the unnamed filters above it, and no other", async (locator, path, needle, length, expected) => {
    const w = world(files);
    const start = files[path]!.findIndex((l) => l.startsWith(needle)) + 1;
    const from = await w.node("endpoint", locator, path, start, start + length - 1);
    expect(from.verdict).toEqual({ confirmed: true });
    const got: Record<string, string> = {};
    for (const filter of Object.keys(expected)) {
      const [file, symbol] = [filter.slice(0, filter.indexOf("#")), filter.slice(filter.indexOf("#") + 1)];
      const n = Number(symbol.slice(symbol.lastIndexOf("#") + 1));
      const line = files[file]!.flatMap((l, i) => (/\.use\(\(/.test(l) ? [i + 1] : []))[n - 1]!;
      const to = await w.node("filter", filter, file, line, line + 2);
      got[filter] = `${to.verdict.confirmed ? "confirmed" : to.verdict.reason} / ${(await w.link("register", from, to, { path: file, line })).result}`;
    }
    expect(got).toEqual(expected);
  });
});
