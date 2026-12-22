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
    key: nodeKey(repoKey, k, loc), repoKey, kind: k, locator: loc, name: loc, path, lineStart, lineEnd, inputs: [], outputs: [],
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
    ["a mount inside a deeper block", { [APP]: app("app.use(requireUser);", "if (enabled) {", "  app.use('/orders', ordersRouter);", "}") }],
    ["a mount over several lines", { [APP]: app("app.use(requireUser);", "app.use(", "  '/orders',", "  ordersRouter,", ");") }],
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
    ["a filter in another function", { [APP]: app("function a(app) {", "  app.use(requireUser);", "}", "function b(app) {", "  app.use('/orders', ordersRouter);", "}") }],
    ["a filter for a path", { [APP]: app("app.use('/admin', requireUser);", "app.use('/orders', ordersRouter);") }],
    ["a filter for a list of paths", { [APP]: app("app.use(['/a', '/b'], requireUser);", "app.use('/orders', ordersRouter);") }],
    ["a filter for a pattern", { [APP]: app("app.use(/admin/, requireUser);", "app.use('/orders', ordersRouter);") }],
    ["no mount at all", { [APP]: app("app.use(requireUser);") }],
    ["a mount that is a comment", { [APP]: app("app.use(requireUser);", "// app.use('/orders', ordersRouter);") }],
    ["a router of another file", { [APP]: ["import ordersRouter from './routes/users';", "app.use(requireUser);", "app.use(ordersRouter);"], "src/routes/users.ts": ordersFile() }],
    ["a file that exports another router", { [APP]: GOOD, [ORDERS]: ordersFile("const publicRouter = Router();", "export default publicRouter;") }],
    ["a named import that is another router", { [APP]: ["import { publicRouter } from './routes/orders';", "app.use(requireUser);", "app.use(publicRouter);"], [ORDERS]: ordersFile("export const publicRouter = Router();", "export default router;") }],
    ["a file with a router of the same name in every function", { [APP]: GOOD, [ORDERS]: ["function make() {", "  const router = Router();", ...route("  router"), "}", "const router = Router();", "export default router;"] }],
    ["a file with two default exports", { [APP]: GOOD, [ORDERS]: ordersFile("const second = Router();", "module.exports = router;", "module.exports = second;") }],
    ["the result of a call", { [APP]: ["import make from './routes/orders';", "app.use(requireUser);", "app.use(make());"] }],
    ["a package", { [APP]: ["import ordersRouter from 'routes/orders';", "app.use(requireUser);", "app.use(ordersRouter);"] }],
    ["a path alias", { [APP]: ["import ordersRouter from '@/routes/orders';", "app.use(requireUser);", "app.use(ordersRouter);"] }],
    ["a path out of the repo", { [APP]: ["import ordersRouter from '../../src/routes/orders';", "app.use(requireUser);", "app.use(ordersRouter);"] }],
    ["a name without an import", { [APP]: ["app.use(requireUser);", "app.use(ordersRouter);"] }],
  ])("%s", async (_, files) => {
    expect(await result(files)).toBe("registration_misplaced");
  });

  it("a path in a variable hides what comes after it", async () => {
    expect(await result({ [APP]: app("app.use(ADMIN, requireUser);", "app.use('/orders', ordersRouter);") }, { mark: "ADMIN" })).toBe("string_missing");
  });

  it("a filter with another name", async () => {
    expect(await result({ [APP]: app("app.use(requireAdmin);", "app.use('/orders', ordersRouter);") }, { mark: "requireAdmin" })).toBe("string_missing");
  });

  it("a file that another file hides: `orders.ts` comes before `orders/index.ts`", async () => {
    const files: Files = { [APP]: GOOD, "src/routes/orders/index.ts": ordersFile() };
    expect(await result(files, { endpoint: "src/routes/orders/index.ts" })).toBe("registration_misplaced");
    expect(await result(files)).toBe("confirmed");
  });

  it("routers that mount each other end the search", async () => {
    const files: Files = {
      [APP]: ["import a from './a';", "app.use(requireUser);", "app.use(a);"],
      "src/a.ts": ["import b from './b';", "const router = Router();", "router.use(b);", "export default router;"],
      "src/b.ts": ["import a from './a';", "const router = Router();", "router.use(a);", "export default router;"],
    };
    expect(await result(files)).toBe("registration_misplaced");
  });

  it("a router more than four files away, and one behind too many files", async () => {
    const chain = (length: number): Files => {
      const files: Files = { [APP]: ["import r1 from './r1';", "app.use(requireUser);", "app.use(r1);"] };
      for (let i = 1; i <= length; i++) {
        const next = i === length ? "./routes/orders" : `./r${i + 1}`;
        files[`src/r${i}.ts`] = [`import next from '${next}';`, "const router = Router();", "router.use(next);", "export default router;"];
      }
      return files;
    };
    expect(await result(chain(3))).toBe("confirmed");
    expect(await result(chain(4))).toBe("registration_misplaced");

    const many: Files = { [APP]: ["import all from './all';", "app.use(requireUser);", "app.use(all);"] };
    const names = Array.from({ length: 320 }, (_, i) => `r${i}`);
    many["src/all.ts"] = [...names.map((n) => `import ${n} from './many/${n}';`), "const router = Router();", ...names.map((n) => `router.use(${n});`), "export default router;"];
    for (const n of names) many[`src/many/${n}.ts`] = ["const router = Router();", ...(n === "r319" ? ["router.use(require('../routes/orders'));"] : []), "export default router;"];
    expect(await result(many)).toBe("registration_misplaced");
  });

  it("evidence in another repo, in a missing file, or for a start point that is no endpoint", async () => {
    expect(await result({ [APP]: GOOD }, { evidenceRepo: "other" })).toBe("registration_misplaced");
    const handlers = ["const bus = createBus();", "bus.on('orderPaid', async (msg) => {", "  save(msg);", "});", "export default bus;"];
    expect(await result({ [APP]: app("app.use(requireUser);", "app.use(ordersRouter);"), [ORDERS]: handlers }, { kind: "queue_action", locator: "action:orderPaid" })).toBe("registration_misplaced");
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
