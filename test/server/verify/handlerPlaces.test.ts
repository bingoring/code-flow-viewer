import { afterAll, describe, expect, it } from "vitest";
import type { NodeKind } from "../../../src/shared/analyzerSchema";
import { codeRepo } from "../../helpers/codeRepo";
import { scratch } from "../../helpers/scratch";

// R415 (R-1): the handler is what stands in its place. When that argument is not read, none of the others is the handler.

const s = scratch();
afterAll(() => s.cleanup());

const OK = "confirmed";
const NOT = "not_in_registration";
const FNS = ["auth", "guard", "list", "pay", "notify", "orderQuery", "onError"];

/** What a registration on the last of the lines says of a name: as a handler and as a filter. */
function claim(start: string, lines: string[], path = "src/a.ts") {
  const kind: NodeKind = start.startsWith("action:") ? "queue_action" : "endpoint";
  const repo = codeRepo(s, { [path]: lines, "src/fns.ts": FNS.map((n) => `export function ${n}() {}`) });
  const at = `${path}:${lines.length}`;
  const to = async (as: "function" | "filter", name: string): Promise<string> => {
    const from = await repo.node(kind, start, at);
    const node = { ...(await repo.node("function", "src/fns.ts#auth", "src/fns.ts:1")), kind: as, locator: `src/fns.ts#${name}` };
    return repo.link("register", from, node, as === "filter" ? at : undefined);
  };
  return { step: () => repo.step(kind, start, at), handler: (name: string) => to("function", name), filter: (name: string) => to("filter", name) };
}

describe("a handler whose name sounds like a setting", () => {
  it.each([
    ["getSettings", ["function getSettings(req, res) { res.end(); }"]],
    ["getSettings", ["const getSettings = async (req, res) => { res.end(); };"]],
    ["getSettings", ["import { getSettings } from './settings';"]],
    ["updateOptions", ["import { updateOptions } from './settings';"]],
    ["getConfig", ["const { getConfig } = require('./settings');"]],
    ["getSettings", ["const getSettings = asyncHandler(async (req, res) => { res.end(); });"]],
    ["getSchema", ["function getSchema(req, res) { res.end(); }"]],
    ["appConfig", ["function appConfig(req, res) { res.end(); }"]],
    ["options", ["function options(req, res) { res.end(); }"]],
    ["LIST", ["const LIST = (req, res) => { res.end(); };"]],
  ])("%s is the one of its route: %j", async (name, lines) => {
    const { handler, filter } = claim("GET /a", [...lines, `app.get('/a', auth, ${name});`]);
    expect([await handler(name), await handler("auth"), await filter("auth"), await filter(name)]).toEqual([OK, NOT, OK, "string_missing"]);
  });

  it("is one as a member and alone", async () => {
    const member = claim("GET /a", ["app.get('/a', auth, settings.getSettings);"]);
    expect([await member.handler("getSettings"), await member.handler("auth"), await member.filter("auth")]).toEqual([OK, NOT, OK]);
    expect(await claim("GET /a", ["app.get('/a', getSettings);"]).handler("getSettings")).toBe(OK);
  });

  it.each([
    ["listSchema", ["import { listSchema } from './schemas';"]],
    ["listSchema", ["const listSchema = z.object({ id: z.string() });"]],
    ["getSettings", ["const getSettings = { schema: listSchema };"]],
    ["getOptions", ["const getOptions = [auth];"]],
    ["routeOptions", ["import { routeOptions } from './options';"]],
    ["options", ["const options = { schema: listSchema };"]],
    ["LIMIT", ["const LIMIT = 5;"]],
  ])("%s is no handler: %j", async (name, lines) => {
    const { handler, filter } = claim("GET /a", [...lines, `app.get('/a', guard, list, ${name});`]);
    expect([await handler(name), await handler("guard")]).toEqual([NOT, NOT]);
    // What stands there is not known, so neither is what the ones in front of it are.
    expect([await handler("list"), await filter("guard"), await filter("list")]).toEqual([NOT, "string_missing", "string_missing"]);
  });
});

describe("the last argument of a route", () => {
  it.each(["((h) => (req, res) => h(req, res))(list)", "5", "LIMIT", "`list`", "routeOptions"])("is not read, and none in front of it is the handler: %s", async (last) => {
    const { step, handler, filter } = claim("GET /a", [`app.get('/a', auth, ${last});`]);
    expect([await step(), await handler("auth"), await filter("auth")]).toEqual([OK, NOT, "string_missing"]);
  });

  it.each(["{ schema: orderSchema }", "{ query: orderQuery }", "{ config: { rateLimit: 5 } }", "onError", "(err, req, res, next) => next(err)"])("may be more than the handler: %s", async (last) => {
    const { handler, filter } = claim("GET /a", [`app.get('/a', auth, list, ${last});`]);
    expect([await handler("list"), await handler("auth"), await filter("auth"), await handler("orderQuery")]).toEqual([OK, NOT, OK, NOT]);
  });

  it.each([
    ["{ handler: list }", OK],
    ["{ method: 'GET', url: '/a', query: orderQuery, handler: list }", OK],
  ])("holds the handler: %s", async (object, said) => {
    const { handler } = claim("GET /a", [object.includes("url") ? `app.route(${object});` : `app.get('/a', ${object});`]);
    expect([await handler("list"), await handler("orderQuery")]).toEqual([said, NOT]);
  });
});

describe("a call around a handler", () => {
  it.each(["withRetry(pay, notify)", "wrap(pay, notify)", "asyncHandler(pay, notify)", "withRetry(notify, pay, 5)"])("that takes two functions says neither: %s", async (call) => {
    const { step, handler } = claim("action:paid", [`queue.process('paid', ${call});`]);
    expect([await step(), await handler("pay"), await handler("notify")]).toEqual([OK, NOT, NOT]);
  });

  it.each(["withRetry(pay)", "withRetry(pay, 5)", "withRetry(pay, { times: 3 })", "withRetry(LIMIT, pay)", "withRetry(options, pay)", "catchAsync(pay, onError)", "withLog('paid', pay)"])("that takes one says it: %s", async (call) => {
    const { handler } = claim("action:paid", [`queue.process('paid', ${call});`]);
    expect([await handler("pay"), await handler("onError")]).toEqual([OK, NOT]);
  });

  it.each(["compose(auth, guard, list)", "chain(auth, guard, list)", "[auth, guard, list]"])("that puts functions together ends with it: %s", async (call) => {
    const { handler, filter } = claim("GET /a", [`app.get('/a', ${call});`]);
    expect([await handler("list"), await handler("guard"), await filter("guard"), await filter("auth")]).toEqual([OK, NOT, OK, OK]);
  });
});
