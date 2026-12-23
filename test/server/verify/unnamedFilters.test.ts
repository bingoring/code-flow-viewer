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
  const route = all[ORDERS]!.findIndex((l) => l.includes(".get(")) + 1;
  const from = await w.node("endpoint", "GET /orders/:id", ORDERS, route, route + 2);
  expect(from.verdict).toEqual({ confirmed: true });
  const line = all[file]!.flatMap((l, i) => (/\.use\(.*next\)|audit: /.test(l) ? [i + 1] : []))[at]!;
  expect(line).toBeGreaterThan(0);
  const to = await w.node(claim.kind ?? "filter", `${file}#${symbol}`, file, line + startOff, line + startOff + 2, filterRepo);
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
  ])("is not confirmed %s", async (_, body, expected) => {
    expect(await both({ [INDEX]: index(...body) })).toBe(expected);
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

  it("the link of a socket event finds it in its own file only", async () => {
    const lines = ["io.use((socket, next) => {", "  next();", "});", "io.on('order.updated', (socket) => {", "  socket.emit('x');", "});"];
    const w = world({ "src/socket.ts": lines, "src/other.ts": lines });
    const from = await w.node("socket_event", "socket:order.updated", "src/socket.ts", 4, 6);
    const here = await w.node("filter", "src/socket.ts#io.use#1", "src/socket.ts", 1, 3);
    const there = await w.node("filter", "src/other.ts#io.use#1", "src/other.ts", 1, 3);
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
  ])("%s is no filter named after it", async (line, symbols) => {
    for (const symbol of symbols) expect(await own(line, symbol)).toBe("symbol_missing / string_missing");
  });

  it("names outside the function still count", async () => {
    expect(await own("router.use(function audit(req, res, next) {", "audit")).toBe(OK);
    expect(await own("router.use(requireUser, (req, res, next) => {", "requireUser")).toBe(OK);
    expect(await own("router.use(wrap((req, res, next) => {", "wrap")).toBe(OK);
  });

  it("only the line itself is searched, as before", async () => {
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
