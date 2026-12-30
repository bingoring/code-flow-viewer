import { afterAll, describe, expect, it } from "vitest";
import type { NodeKind } from "../../../src/shared/analyzerSchema";
import { codeRepo } from "../../helpers/codeRepo";
import { scratch } from "../../helpers/scratch";

// R358, R399 (R-1): which calls run for a start point, wherever its range begins and ends.

const s = scratch();
afterAll(() => s.cleanup());

const OK = "confirmed";
const FNS = ["charge", "ship", "refund", "audit", "list", "create", "purge"];
const SHOP = { "src/shop.ts": FNS.map((n) => `export function ${n}(o) {}`) };

/** The functions that a step from `first` to the last line leads to by a call on any line. */
async function calledFrom(kind: NodeKind, locator: string, path: string, lines: string[], first: number, last = lines.length): Promise<string[]> {
  const repo = codeRepo(s, { [path]: lines, ...SHOP });
  const start = await repo.node(kind, locator, `${path}:${first}-${last}`);
  expect.soft(start.verdict).toEqual({ confirmed: true });
  const out: string[] = [];
  for (const [i, name] of FNS.entries()) {
    const to = await repo.node("function", `src/shop.ts#${name}`, `src/shop.ts:${i + 1}`);
    const said = await Promise.all(lines.map((_, j) => repo.link("call", start, to, `${path}:${j + 1}`)));
    if (said.includes(OK)) out.push(name);
  }
  return out;
}

describe("a range that begins above the line with the name (R358)", () => {
  it.each<[string, string[], string, string[]]>([
    ["the first of two labels", ["switch (x.action) {", "  case 'held':", "  case 'paid': {", "    log(x);", "    charge(x);", "    break;", "  }", "  default:", "    refund(x);", "}"], "case 'held'", ["charge"]],
    ["the first of two labels, without `;`", ["switch (x.action) {", "  case 'held':", "  case 'paid':", "    if (x.ok) {", "      charge(x)", "    }", "    break", "  default:", "    refund(x)", "}"], "case 'held'", ["charge"]],
    ["the end of the branch above", ["switch (x.action) {", "  case 'held':", "    break;", "  case 'paid':", "    log(", "      x,", "    );", "    charge(x);", "    break;", "  default:", "    refund(x);", "}"], "break;", ["charge"]],
    ["the entry above", ["const handlers = {", "  shipped: (x) =>", "    ship(x),", "  paid: (x) =>", "    charge(x),", "  cancel: (x) => refund(x),", "};"], "    ship(x)", ["charge"]],
    ["the entry above, with a body", ["const handlers = {", "  shipped: ship,", "  async paid(x) {", "    await charge(x);", "  },", "  async cancel(x) {", "    await refund(x);", "  },", "};"], "shipped", ["charge"]],
    ["the class around the method", ["class Orders {", "  @OnEvent('paid')", "  async pay(x) {", "    await charge(x);", "  }", "  @OnEvent('cancel')", "  async cancel(x) {", "    await refund(x);", "  }", "}"], "@OnEvent('paid')", ["charge"]],
  ])("ends where the code of the name does: %s", async (_, lines, first, calls) => {
    expect(await calledFrom("queue_action", "action:paid", "src/a.ts", lines, lines.findIndex((l) => l.includes(first)) + 1)).toEqual(calls);
  });
});

describe("a condition for other names (R399)", () => {
  const ARROW = ["", "log(", "  x,", ");", "charge(x);"];

  it.each<[string, string[], string[]]>([
    ["the calls below a condition that leaves are those of the name, also behind `);`", ["if (x.action !== 'paid') return;", "log(x);", "charge(x);"], ["charge"]],
    ["a call over several lines right below it", ["if (x.action !== 'paid') return;", ...ARROW], ["charge"]],
    ["`else if` asks for another name", ["if (x.action !== 'paid') {", "  ship(x);", "} else if (!x.held && x.action === 'cancel') {", "  refund(x);", "} else {", "  charge(x);", "}"], ["charge"]],
    ["`else if` asks for another name, and nothing is left", ["if (x.action !== 'paid') {", "  ship(x);", "} else if (x.action === 'cancel') {", "  refund(x);", "}"], []],
    ["`else if` asks for the beginning of another name", ["if (x.action !== 'paid') {", "  ship(x);", "} else if (x.action.startsWith('order.')) {", "  refund(x);", "} else {", "  charge(x);", "}"], ["charge"]],
    ["`else if` asks for the beginning of the name", ["if (x.action !== 'paid') {", "  ship(x);", "} else if (x.action.startsWith('pa')) {", "  charge(x);", "} else {", "  refund(x);", "}"], ["charge"]],
    ["`else if` calls what every object has with the name", ["if (x.action !== 'paid') {", "  ship(x);", "} else if (x.action.hasOwnProperty('paid')) {", "  charge(x);", "}"], ["charge"]],
    ["`else if` calls what every object has with another name", ["if (x.action !== 'paid') {", "  ship(x);", "} else if (x.action.toString('cancel')) {", "  charge(x);", "}"], []],
    ["`else if` asks for something else", ["if (x.action !== 'paid') {", "  ship(x);", "} else if (x.held) {", "  charge(x);", "}"], ["charge"]],
    ["`else if` asks for the name again", ["if (x.action !== 'paid') {", "  ship(x);", "} else if (x.action === 'paid') {", "  charge(x);", "} else {", "  refund(x);", "}"], ["charge"]],
  ])("%s", async (_, lines, calls) => {
    expect(await calledFrom("queue_action", "action:paid", "src/a.ts", lines, 1)).toEqual(calls);
  });

  it.each<[string, string, string[]]>([
    ["a value that may be missing", "src/a.ts", ["if (x.action !== 'paid') {", "  ship(x);", "} else if (x?.action === 'cancel') {", "  refund(x);", "} else {", "  charge(x);", "}"]],
    ["a list in Kotlin", "src/a.kt", ["if (x.action !in listOf(\"paid\")) {", "  ship(x)", "} else if (x.action in listOf(\"held\", \"cancel\")) {", "  refund(x)", "} else {", "  charge(x)", "}"]],
    ["`equals` in Java", "src/A.java", ["if (!x.action().equals(\"paid\")) {", "  ship(x);", "} else if (x.action().equals(\"cancel\")) {", "  refund(x);", "} else {", "  charge(x);", "}"]],
    ["`equals` of the text in Java", "src/A.java", ["if (!\"paid\".equals(x.action())) {", "  ship(x);", "} else if (\"cancel\".equals(x.action())) {", "  refund(x);", "} else {", "  charge(x);", "}"]],
  ])("asks for the same value: %s", async (_, path, lines) => {
    expect(await calledFrom("queue_action", "action:paid", path, lines, 1)).toEqual(["charge"]);
  });

  it("asks for another name in many brackets", async () => {
    const lines = ["if (x.action !== 'paid') {", "  ship(x);", `} else if (${"(".repeat(40)}x.action === 'cancel'${")".repeat(40)}) {`, "  refund(x);", "} else {", "  charge(x);", "}"];
    expect(await calledFrom("queue_action", "action:paid", "src/a.ts", lines, 1)).toEqual(["charge"]);
  });

  it("a branch that another one in front of it takes is never reached", async () => {
    const lines = ["if (x.action !== 'cancel') {", "  ship(x);", "} else if (x.action === 'paid' || x.held) {", "  refund(x);", "}"];
    expect(await calledFrom("queue_action", "action:paid", "src/a.ts", lines, 3)).toEqual([]);
    const guard = ["if (x.role !== 'admin') {", "  ship(x);", "} else if (x.action === 'paid') {", "  charge(x);", "}"];
    expect(await calledFrom("queue_action", "action:paid", "src/a.ts", guard, 3)).toEqual(["charge"]);
  });
});

describe("a handler of several methods (R399)", () => {
  const HEAD = "export default async function handler(req, res) {";
  const inHandler = (...body: string[]): string[] => [HEAD, ...body.map((l) => `  ${l}`), "}"];

  it.each<[string, string[], string[]]>([
    ["`if` of another method that leaves", inHandler("if (req.method === 'POST') {", "  return create(req);", "}", "return list(req);"), ["list"]],
    ["`if` of another method", inHandler("audit(req);", "if (req.method === 'POST') {", "  create(req);", "} else {", "  list(req);", "}"), ["audit", "list"]],
    ["`if` of the method that leaves", inHandler("if (req.method === 'GET') {", "  return list(req);", "}", "return create(req);"), ["list"]],
    ["`if` of the method that does not leave", inHandler("if (req.method === 'GET') {", "  list(req);", "}", "audit(req);"), ["audit", "list"]],
    ["`if` of the method and something else", inHandler("if (req.method === 'GET' && req.query.id) {", "  return list(req);", "}", "return audit(req);"), ["audit", "list"]],
    ["`if` of the method and something else, in brackets", inHandler("if ((req.method === 'GET' && req.query.id)) {", "  return list(req);", "}", "return audit(req);"), ["audit", "list"]],
    ["`if` for all others", inHandler("if (req.method !== 'GET') {", "  return create(req);", "}", "return list(req);"), ["list"]],
    ["two other methods", inHandler("if (req.method === 'POST' || req.method === 'PUT') return create(req);", "return list(req);"), ["list"]],
    ["another method and one of two things", inHandler("if (req.method === 'POST' && (req.query.id || req.body)) return create(req);", "return list(req);"), ["list"]],
    ["another method and something else, each in brackets", inHandler("if ((req.method === 'POST') && (req.body)) return create(req);", "return list(req);"), ["list"]],
    ["not the method, in brackets", inHandler("if (!(req.method === 'GET')) return create(req);", "return list(req);"), ["list"]],
    ["not the method or another one, in brackets", inHandler("if (!(req.method === 'GET' || req.method === 'HEAD')) return create(req);", "return list(req);"), ["list"]],
    ["one line", inHandler("if (req.method === 'POST') return create(req);", "if (req.method === 'GET') return list(req);", "purge(req);"), ["list"]],
    ["a list of methods", inHandler("if (['POST', 'PUT'].includes(req.method)) return create(req);", "return list(req);"), ["list"]],
    ["a list of the others", inHandler("if (!['GET', 'HEAD'].includes(req.method)) return create(req);", "return list(req);"), ["list"]],
    ["a name for the method", inHandler("const { method } = req;", "if (method === 'POST') return create(req);", "return list(req);"), ["list"]],
    ["`switch`", inHandler("switch (req.method) {", "  case 'POST':", "    return create(req);", "  case 'GET':", "  case 'HEAD':", "    return list(req);", "  default:", "    return purge(req);", "}"), ["list"]],
    ["`switch` with the method in `default`", inHandler("switch (req.method) {", "  case 'POST':", "    return create(req);", "  default:", "    return list(req);", "}"), ["list"]],
    ["a choice", inHandler("return req.method === 'POST' ? create(req) : list(req);"), ["list"]],
    ["a choice, the other way round", inHandler("return req.method === 'GET' ? list(req) : create(req);"), ["list"]],
    ["`&&`", inHandler("req.method === 'POST' && create(req);", "req.method !== 'GET' && purge(req);", "list(req);"), ["list"]],
    ["a table", inHandler("const run = { GET: () => list(req), POST: () => create(req) }[req.method];", "return run();"), ["list"]],
    ["a table over several lines", inHandler("return {", "  GET: list,", "  POST: create,", "}[req.method](req);"), ["list"]],
    ["`if` for all others that throws", inHandler("if (req.method !== 'POST') throw new Error('405');", "return create(req);"), []],
    ["`if` for all others that leaves behind a call", inHandler("if (req.method !== 'POST') { audit(req); return; }", "create(req);"), ["audit"]],
    ["`if` for all others that leaves on its last line", inHandler("if (req.method !== 'POST') {", "  audit(req)", "  return", "}", "create(req)"), ["audit"]],
    ["`if` for all others that leaves behind another `if`", inHandler("if (req.method !== 'POST') {", "  if (req.ok) { audit(req) }", "  return", "}", "create(req)"), ["audit"]],
    ["`if` for all others that leaves for some", inHandler("if (req.method !== 'POST') {", "  if (req.ok)", "    return", "  else return", "  audit(req)", "}", "list(req)"), ["audit", "list"]],
    ["`if` for all others in which a function leaves", inHandler("if (req.method !== 'POST') {", "  req.on('end', () => { return audit(req); });", "}", "list(req);"), ["audit", "list"]],
    ["`if` in a block", inHandler("if (req.ok) {", "  if (req.method === 'GET') return list(req);", "  create(req);", "}", "audit(req);"), ["audit", "list"]],
    ["`else` that leaves", inHandler("if (req.method === 'POST') {", "  create(req);", "} else {", "  return list(req);", "}", "purge(req);"), ["list"]],
    ["`else` that does not leave", inHandler("if (req.method === 'POST') create(req);", "else list(req);", "audit(req);"), ["audit", "list"]],
    ["`else if` that leaves", inHandler("if (req.method === 'POST') create(req);", "else if (req.ok) return list(req);", "audit(req);"), ["audit", "list"]],
    ["`switch` with `?.`", inHandler("switch (req?.method) {", "  case 'POST':", "    return create(req);", "  case 'GET':", "    return list(req);", "}"), ["list"]],
    ["`switch` of something else", inHandler("switch (req.query.kind) {", "  case 'POST':", "    return audit(req);", "  case 'GET':", "    return list(req);", "}"), ["audit", "list"]],
    ["`switch` in a `case`", inHandler("switch (req.method) {", "  case 'POST': {", "    switch (req.query.kind) {", "      case 'GET':", "        return audit(req);", "      default:", "        return create(req);", "    }", "  }", "  case 'GET':", "    return list(req);", "}"), ["list"]],
    ["`switch` with a key `default`", inHandler("switch (req.method) {", "  case 'POST':", "    return create({ default: 1, x: audit(req) });", "  case 'GET':", "    return list(req);", "}"), ["list"]],
    ["a choice behind another line without `;`", inHandler("const id = req.id", "req.method === 'POST' && create(req)", "list(req)"), ["list"]],
    ["a choice behind a call", inHandler("return ok(req) && req.method === 'POST' ? create(req) : list(req);"), ["list"]],
    ["a choice in front of a call", inHandler("return req.method === 'POST' && ok(req, 1) ? create(req) : list(req);"), ["list"]],
    ["a choice in a choice", inHandler("return req.method === 'POST' ? req.ok ? create(req) : purge(req) : list(req);"), ["list"]],
    ["a choice in an argument", inHandler("res.json(req.method === 'POST' ? create(req) : list(req));"), ["list"]],
    ["a choice in brackets that is waited for", inHandler("const out = await (req.method === 'POST' ? create(req) : list(req));", "res.json(out);"), ["list"]],
    ["a choice whose condition is in brackets", inHandler("return (req.method === 'POST') ? create(req) : list(req);"), ["list"]],
    ["a choice by a list", inHandler("return ['POST', 'PUT'].includes(req.method) ? create(req) : list(req);"), ["list"]],
    ["`||`", inHandler("req.method === 'GET' || create(req);", "list(req);"), ["list"]],
    ["a table with the other method first", inHandler("return { POST: create, GET: list }[req.method](req);"), ["list"]],
    ["a table of methods with bodies", inHandler("return { async GET(r) { return list(r); }, async POST(r) { return create(r); } }[req.method](req);"), ["list"]],
    ["an argument with the name of a method", inHandler("log(POST, 1);", "return list(req, DELETE, audit(req));"), ["audit", "list"]],
    ["what a request that it sends is given", inHandler("res.json(await api.post(URL, audit(req)));", "return list(req);"), ["audit", "list"]],
    ["what a request in a function with a type is given", ["export default async function handler(req: Req, res: Res): Promise<void> {", "  res.json(await api.post(URL, audit(req)));", "  list(req);", "}"], ["audit", "list"]],
    ["the method of a request that it sends", inHandler("audit(req);", "return fetch(URL, { method: 'POST', body: list(req) });"), ["audit", "list"]],
    ["another value with the name of a method", inHandler("if (req.body.action === 'delete') {", "  return purge(req);", "}", "return list(req);"), ["list", "purge"]],
  ])("the calls for other methods are none of it: %s", async (_, lines, calls) => {
    expect(await calledFrom("endpoint", "GET /api/orders", "pages/api/orders.ts", lines, 1)).toEqual(calls);
  });

  it.each([
    ["a condition", (n: number) => [`if (${"(".repeat(n)}req.method === 'POST'${")".repeat(n)}) return create(req);`, "return list(req);"]],
    ["a choice", (n: number) => [`return ${"(".repeat(n)}req.method === 'POST'${")".repeat(n)} ? create(req) : list(req);`]],
  ])("the calls for other methods are none of it, however many brackets there are: %s", async (_, body) => {
    for (const n of [2, 9, 11, 25]) expect.soft(await calledFrom("endpoint", "GET /api/orders", "pages/api/orders.ts", inHandler(...body(n)), 1), `${n}`).not.toContain("create");
    expect(await calledFrom("endpoint", "GET /api/orders", "pages/api/orders.ts", inHandler(...body(5)), 1)).toEqual(["list"]);
  });

  it("the calls behind a condition with more brackets than are read are not known to run", async () => {
    const deep = (n: number): string => `return ${"(req.ok && ".repeat(n)}req.method === 'POST'${")".repeat(n)} ? create(req) : list(req);`;
    expect(await calledFrom("endpoint", "GET /api/orders", "pages/api/orders.ts", inHandler(deep(5)), 1)).toEqual(["list"]);
    expect(await calledFrom("endpoint", "GET /api/orders", "pages/api/orders.ts", inHandler(deep(25)), 1)).toEqual([]);
  });

  it("in the handler of a route that takes every method", async () => {
    const lines = ["app.all('/orders', async (req, res) => {", "  if (req.method === 'POST') {", "    return create(req);", "  }", "  return list(req);", "});"];
    expect(await calledFrom("endpoint", "GET /orders", "src/a.ts", lines, 1)).toEqual(["list"]);
    expect(await calledFrom("endpoint", "POST /orders", "src/a.ts", lines, 1)).toEqual(["create"]);
  });

  it.each<[string, string, string[]]>([
    ["`.all`", "src/a.ts", ["app.all('/api/orders', (req, res) => (req.method === 'POST' ? create(req) : list(req)));"]],
    ["a file", "pages/api/orders.ts", ["export default (req, res) => ({ GET: list, POST: create }[req.method](req, res));"]],
  ])("the handler for another method is none of its handlers: %s", async (_, path, lines) => {
    const repo = codeRepo(s, { [path]: lines, ...SHOP });
    for (const [method, own, other] of [["GET", "list", "create"], ["POST", "create", "list"]] as const) {
      const start = await repo.node("endpoint", `${method} /api/orders`, `${path}:1`);
      const said = async (name: string): Promise<string> => repo.link("register", start, await repo.node("function", `src/shop.ts#${name}`, `src/shop.ts:${FNS.indexOf(name) + 1}`));
      expect.soft([method, await said(own), await said(other)]).toEqual([method, OK, "not_in_registration"]);
    }
  });

  const inSwitch = (head: string, get: string, post: string): string[] =>
    inHandler(`switch (${head}) {`, `  case ${get}:`, "    return list(req);", `  case ${post}:`, "    return create(req);", "  default:", "    return purge(req);", "}");

  it.each(["request.raw.method", "c.req.raw.method", "(req as any).method", "event.requestContext.httpMethod", "httpReq.method", "request.raw?.method", "httpRequest.getMethod()"])(
    "R416: a `switch` over the method of a request under any name: %s",
    async (head) => {
      const run = (method: string, get: string, post: string): Promise<string[]> =>
        calledFrom("endpoint", `${method} /orders`, "src/a.ts", ["app.all('/orders', async (req, res) => {", ...inSwitch(head, get, post).slice(1, -1), "});"], 1);
      for (const [get, post] of [["'GET'", "'POST'"], ["HttpMethod.GET", "HttpMethod.POST"]] as const) {
        expect.soft([get, await run("GET", get, post)]).toEqual([get, ["list"]]);
        expect.soft([get, await run("POST", get, post)]).toEqual([get, ["create"]]);
        expect.soft([get, await run("DELETE", get, post)]).toEqual([get, ["purge"]]);
      }
      // Which method these labels are cannot be told, so nothing in the `switch` is known to run.
      for (const [get, post] of [["METHOD_GET", "METHOD_POST"], ["Http.Get", "Http.Post"]] as const) expect.soft([get, await run("GET", get, post)]).toEqual([get, []]);
    },
  );

  it("R416: a `switch` over the method of something else is none of the request", async () => {
    expect(await calledFrom("endpoint", "GET /api/orders", "pages/api/orders.ts", inSwitch("payment.method", "'card'", "'cash'"), 1)).toEqual(["list", "create", "purge"]);
  });

  it("a send for another method is none of it", async () => {
    const lines = inHandler("if (req.method === 'POST') {", "  await queue.add('paid', req.body);", "}", "return list(req);");
    const repo = codeRepo(s, { "pages/api/orders.ts": lines, ...SHOP });
    for (const [method, said] of [["GET", "evidence_outside_from"], ["POST", OK]] as const) {
      const start = await repo.node("endpoint", `${method} /api/orders`, `pages/api/orders.ts:1-${lines.length}`);
      const send = await repo.node("send", `send:action:paid@pages/api/orders.ts#${method} /api/orders`, "pages/api/orders.ts:3");
      expect.soft(send.verdict).toEqual({ confirmed: true });
      expect.soft([method, await repo.link("contain", start, send)]).toEqual([method, said]);
    }
  });
});

/** The calls of `GET` and those of `POST` in the handler of a route for all methods. */
async function calledByMethod(body: string[], above: string[] = []): Promise<{ GET: string[]; POST: string[] }> {
  const lines = [...above, "app.all('/orders', (request, reply) => {", ...body.map((l) => `  ${l}`), "});"];
  const called = (method: string): Promise<string[]> => calledFrom("endpoint", `${method} /orders`, "src/a.ts", lines, above.length + 1);
  return { GET: await called("GET"), POST: await called("POST") };
}

describe("a method that is changed or cast before it is asked for (R503)", () => {
  const inSwitch = (head: string, ...above: string[]): string[] => [...above, `switch (${head}) {`, "  case 'POST':", "    return create(request);", "  default:", "    return list(request);", "}"];
  const inIf = (value: string, ...above: string[]): string[] => [...above, `if (${value} === 'POST') return create(request);`, "list(request);"];

  it.each<[string, string[]]>([
    ["`switch` of upper case", inSwitch("request.raw.method.toUpperCase()")],
    ["`switch` of what may be missing", inSwitch("request.method?.toUpperCase()")],
    ["`switch` of a text", inSwitch("String(request.raw.method)")],
    ["`switch` of a cast", inSwitch("request.raw.method as string")],
    ["`switch` of a cast that is not", inSwitch("request.raw.method satisfies HttpMethod")],
    ["`switch` of a cast to a list of types", inSwitch("request.method as 'GET' | 'POST'")],
    ["`switch` of a cast to one of two types", inSwitch("request.raw.method as (T extends 'GET' ? T : Method)")],
    ["`switch` of all of them", inSwitch("String((request.raw.method as string).trim()).toUpperCase()")],
    ["`switch` of what is there", inSwitch("request.raw.method!")],
    ["`switch` of a variable", inSwitch("verb", "const verb = request.raw.method;")],
    ["`switch` of a variable that is changed", inSwitch("verb", "const verb: string = request.raw.method.toUpperCase();")],
    ["`switch` of a variable that is taken out", inSwitch("verb", "const { method: verb } = request.raw;")],
    ["`if` of upper case", inIf("request.method.toUpperCase()")],
    ["`if` of upper case of any owner", inIf("request.raw.method.toUpperCase()")],
    ["`if` of a cast", inIf("(request.method as string)")],
    ["`if` of a text", inIf("String(request.method)")],
    ["`if` of what is there", inIf("request.method!")],
    ["`switch` of what is waited for", inSwitch("await request.method")],
    ["`if` of what is waited for", inIf("(await request.raw.method)")],
    ["`if` of a variable", inIf("verb", "const verb = request.raw.method;")],
    ["`if` of a variable of a variable", inIf("kind", "const verb = request.raw.method;", "const kind = verb.toUpperCase();")],
    ["`if` with the sides turned round", ["if ('POST' === request.method.toUpperCase()) return create(request);", "list(request);"]],
    ["`if` in lower case", ["if (request.method.toLowerCase() === 'post') return create(request);", "list(request);"]],
    ["a list", ["if (['POST', 'PUT'].includes(request.method.toUpperCase())) return create(request);", "list(request);"]],
    ["a choice", ["return request.method.toUpperCase() === 'POST' ? create(request) : list(request);"]],
  ])("is read: %s", async (_, body) => {
    expect(await calledByMethod(body)).toEqual({ GET: ["list"], POST: ["create"] });
  });

  it.each<[string, string[]]>([
    ["the method of a payment", ["switch (payment.method) {", "  case 'card':", "    charge(request);", "    break;", "  default:", "    refund(request);", "}"]],
    ["the method of a payment that is changed", ["switch (payment.method.toLowerCase()) {", "  case 'card':", "    charge(request);", "    break;", "  default:", "    refund(request);", "}"]],
    ["the method of an item, by a list", ["if (['card', 'cash'].includes(item.method)) charge(request);", "else refund(request);"]],
    ["the method of a payment in a variable", ["const kind = payment.method;", "if (kind === 'card') charge(request);", "else refund(request);"]],
    ["whether a payment has a method", ["const kind = payment.method;", "if (!kind) charge(request);", "else refund(request);"]],
    ["a type with that name", ["switch (request.body.kind as Method) {", "  case 'card':", "    charge(request);", "    break;", "  default:", "    refund(request);", "}"]],
    ["a type with that name in a condition", ["if (isCard(request.body.kind as Payment.Method)) charge(request);", "else refund(request);"]],
  ])("is none: %s", async (_, body) => {
    expect(await calledByMethod(body)).toEqual({ GET: ["charge", "refund"], POST: ["charge", "refund"] });
  });

  it.each<[string, string[]]>([
    ["what is compared with it", ["const isPost = request.raw.method === 'POST';", "if (isPost) create(request);", "else list(request);"]],
    ["a constant with the name of one", ["if (request.raw.method === HttpMethod.POST) create(request);", "else list(request);"]],
    ["a constant beside a variable", ["const verb = request.raw.method;", "if (verb === METHOD_POST) create(request);", "else list(request);"]],
    ["one of two", ["const verb = request.raw.method;", "if (verb === (request.ok ? 'POST' : 'PUT')) create(request);", "else list(request);"]],
  ])("of any owner may say what is not read: %s", async (_, body) => {
    expect((await calledByMethod(body)).GET).toEqual([]);
  });

  it.each(["(request.method || 'GET').toUpperCase()", "request.raw.method ?? ''", "request.method ? request.method.toUpperCase() : 'GET'", "verbOf(request)", "request.raw.method.toString()", "String(request.raw.method ?? '')", "override || request.method"])("is not known to be another one where it is made of more: %s", async (value) => {
    const inName = [`const verb = ${value};`, "if (verb === 'POST') return create(request);", "list(request);"];
    expect(await calledByMethod(inName)).toEqual({ GET: [], POST: [] });
    expect(await calledByMethod([`const isPost = ${value.includes(" ") ? `(${value})` : value} === 'POST';`, "if (isPost) create(request);", "else list(request);"])).toEqual({ GET: [], POST: [] });
    expect(await calledByMethod([`switch (${value}) {`, "  case 'POST':", "    create(request);", "    break;", "  case 'GET':", "    list(request);", "}", "audit(request);"])).toEqual({ GET: ["audit"], POST: ["audit"] });
  });

  it.each(["input.method", "request.body.method", "payment.method"])("is what a `switch` over the methods of requests asks for: `%s`", async (head) => {
    expect(await calledByMethod([`switch (${head}) {`, "  case 'POST':", "    return create(request);", "  case 'GET':", "    return list(request);", "}"])).toEqual({ GET: ["list"], POST: ["create"] });
  });

  it.each(["(request.method + '').toUpperCase()", "(request.method || 'GET').toUpperCase()", "String(request.method ?? '').trim()", "(request.headers['x-method'] || request.method).toLowerCase()"])("is asked for by what is made of it, whatever asks: %s", async (value) => {
    for (const asks of ["WRITES.includes(verb)", "verb === METHOD_POST", "verb === 'post'", "isWrite(verb)"]) {
      expect.soft(await calledByMethod([`const verb = ${value};`, `if (${asks}) return create(request);`, "list(request);"], ["import { WRITES } from './methods';"])).toEqual({ GET: [], POST: [] });
    }
  });

  it.each(["await load(request.method)", "log(request.method, request.url)", "cache.get(request.method + request.url)", "(await load(request.method)).trim()"])("is not asked for by what is loaded with it: %s", async (value) => {
    expect(await calledByMethod([`const kept = ${value};`, "if (!kept) return reply.end();", "create(request);", "list(request);"])).toEqual({ GET: ["list", "create"], POST: ["list", "create"] });
  });

  it.each(["override ? override : request.method", "override ? request.method : override", "(override ? override : request.method) as string", "typeof override === 'string' ? override : request.method"])("may be the one that is chosen: %s", async (value) => {
    for (const asks of ["verb === 'POST'", "verb === 'post'", "WRITES.includes(verb)", "verb === METHOD_POST"]) {
      expect.soft(await calledByMethod([`const verb = ${value};`, `if (${asks}) return create(request);`, "list(request);"], ["const WRITES = ['POST'];"])).toEqual({ GET: [], POST: [] });
    }
  });

  it.each(["override ? form : request", "override ? request : form", "(form ?? request)"])("may be that of the one that is chosen: %s", async (value) => {
    for (const asks of ["verb === 'POST'", "verb === 'post'", "WRITES.includes(verb)"]) {
      expect.soft(await calledByMethod([`const { method: verb } = ${value};`, `if (${asks}) return create(request);`, "list(request);"], ["const WRITES = ['POST'];"])).toEqual({ GET: [], POST: [] });
    }
  });

  // Review 3 of R503: a variable by the name `method` is asked for whatever asks, as the member by itself is.
  it.each([
    "request.headers[OVERRIDE] ?? request.raw.method",
    "isForm ? 'POST' : request.raw.method",
    "isRaw ? request.method : isForm ? form.method : item.method",
    "request.query.m || (request as any).method",
    "request.raw.method",
    "authRequest.method",
    "input.method",
  ])("is asked for by a list, a constant or a call in a variable with its name: %s", async (value) => {
    for (const asks of ["WRITES.has(method)", "isWrite(method)", "method === CREATE"]) {
      expect.soft(await calledByMethod([`const method = ${value};`, `if (${asks}) return create(request);`, "list(request);"], ["import { WRITES } from './methods';"])).toEqual({ GET: [], POST: [] });
    }
  });

  it.each(["(override || request.raw.method).toUpperCase()", "String(override ?? request.raw.method)", "(isForm && 'POST') || request.raw.method", "isRaw ? request.method : isForm ? form.verb : 'GET'", "request.raw.method || override", "isForm ? form.method : 'GET'"])("may be any one of those that are chosen: %s", async (value) => {
    for (const asks of ["WRITES.has(verb)", "verb === CREATE"]) {
      expect.soft(await calledByMethod([`const verb = ${value};`, `if (${asks}) return create(request);`, "list(request);"], ["import { WRITES } from './methods';"])).toEqual({ GET: [], POST: [] });
    }
  });

  const CHOSEN = ["override || request.raw.method", "request.raw.method ?? order.method", "isForm ? request.raw.method : 'POST'", "(raw ?? order).method", "(override ?? request.raw.method) as Method", "String(override || request.raw.method)", "String(request.raw.method || 'GET')", "(request.raw.method) || override"];

  it.each([...CHOSEN, "override || verb"])("is asked for by a `switch` over those that are chosen: %s", async (value) => {
    for (const [a, b] of [["READ", "WRITE"], ["Http.Get", "Http.Post"], ["'get'", "'post'"], ["verbFor('read')", "WRITE"]]) {
      const body = ["const verb = request.raw.method;", `switch (${value}) {`, `  case ${a}:`, "    return list(request);", `  case ${b}:`, "    return create(request);", "}"];
      expect.soft(await calledByMethod(body)).toEqual({ GET: [], POST: [] });
    }
  });

  it.each([...CHOSEN, "override || verb"])("is asked for by a condition over those that are chosen: %s", async (value) => {
    for (const asks of [`(${value}) === READ`, `READS.has((${value}))`, `(${value}) === 'GET'`]) {
      expect.soft(await calledByMethod(["const verb = request.raw.method;", `if (${asks}) return list(request);`, "create(request);"], ["import { READS } from './methods';"])).toEqual({ GET: [], POST: [] });
    }
  });

  it("may be one of those in a bracket that is too long to be read", async () => {
    const long = `pick(${Array.from({ length: 120 }, (_, i) => `a${i}`).join(", ")})`;
    const calledFor = (value: string) => calledByMethod([`if (${value} === READ) return list(request);`, "create(request);"]);
    expect.soft(await calledFor(`((${long} || request.raw.method) as Method)`)).toEqual({ GET: [], POST: [] });
    expect.soft(await calledFor(`(${long} || request.raw.method)`)).toEqual({ GET: [], POST: [] });
    expect((await calledFor(`(${long} || order.method)`)).GET).toEqual(["list", "create"]);
  });

  it.each(["order.method ?? payment.method", "override || order.method"])("is not one of a payment that is chosen: %s", async (value) => {
    const body = [`switch (${value}) {`, "  case Kind.CARD:", "    charge(request);", "    break;", "  default:", "    refund(request);", "}", `if ((${value}) === Kind.CARD) audit(request);`];
    expect(await calledByMethod(body)).toEqual({ GET: ["charge", "refund", "audit"], POST: ["charge", "refund", "audit"] });
  });

  it.each(["order.method ?? payment.method", "override || order.method", "String(order.method ?? payment.method)"])("may be one of a payment where a label is a method: %s", async (value) => {
    expect(await calledByMethod([`switch (${value}) {`, "  case Http.Get:", "    return list(request);", "  case Http.Post:", "    return create(request);", "}"])).toEqual({ GET: [], POST: [] });
  });

  // Review 4 of R503: a cast in front of a sign that chooses is one of its sides, and what is chosen is asked for in each place.
  it.each(["request.headers['x-method'] as string || request.raw.method", "override satisfies string || request.raw.method", "request.raw.method as Method ?? override", "request.headers['x-method'] as string | undefined ?? request.raw.method"])("may be one of those behind a cast that stands by itself: %s", async (value) => {
    for (const body of [inSwitch(value), [`const verb = ${value};`, "if (verb === CREATE) return create(request);", "list(request);"], [`if ((${value}) === CREATE) return create(request);`, "list(request);"], [`if (String(${value}) === CREATE) return create(request);`, "list(request);"]]) {
      expect.soft(await calledByMethod(body)).toEqual({ GET: [], POST: [] });
    }
  });

  it("is not what is cast in front of the method of a payment", async () => {
    expect((await calledByMethod(["if ((request.kind as string || order.method) === 'card') charge(request);", "list(request);"])).GET).toEqual(["charge", "list"]);
  });

  it.each(["(override || request.raw.method) === CREATE", "WRITES.has(override ?? request.raw.method)", "request.raw.method === METHOD_POST", "request.raw.method === Http.Post", "(override || request.raw.method).toLowerCase() === 'post'", "(override || request.raw.method) === 'post'", "(request.raw ?? order).method === CREATE"])("is asked for by what is not an `if`: %s", async (asks) => {
    for (const body of [[`return ${asks} ? create(request) : list(request);`], [`${asks} && create(request);`], ...["isWrite", "write"].map((name) => [`const ${name} = ${asks};`, `if (${name}) return create(request);`, "list(request);"]), [`const isRead = !(${asks});`, "if (!isRead) return create(request);", "list(request);"]]) {
      expect.soft((await calledByMethod(body)).GET).not.toContain("create");
    }
  });

  it.each(["override || order.method", "request.raw.method", "override ?? request.method"])("is asked for in a variable with another name, by a constant with the name of a method: %s", async (value) => {
    expect((await calledByMethod([`const verb = ${value};`, "if (verb === METHOD_POST) return create(request);", "list(request);"])).GET).toEqual([]);
  });

  it.each(["request.body.method ?? 'card'", "payment.method", "isNew ? request.body.method : 'card'", "request.body.method || 'card'"])("is not that of a payment in a variable, with a text for none: %s", async (value) => {
    const both = { GET: ["charge", "refund", "audit"], POST: ["charge", "refund", "audit"] };
    for (const name of ["method", "kind"]) {
      expect.soft(await calledByMethod([`const ${name} = ${value};`, `if (${name} === 'card') {`, "  charge(request);", "} else {", "  refund(request);", "}", "audit(request);"])).toEqual(both);
    }
  });

  it("is asked for by a variable that says something of one that is chosen", async () => {
    expect(await calledByMethod(["const verb = override || request.raw.method;", "const write = verb === CREATE;", "if (write) return create(request);", "list(request);"])).toEqual({ GET: [], POST: [] });
    expect((await calledByMethod(["const kind = request.body.method ?? 'card';", "const paid = 'card' === kind;", "if (paid) charge(request);", "else refund(request);"])).GET).toEqual(["charge", "refund"]);
  });

  it("may be what a variable holds first, whatever it gets later", async () => {
    expect((await calledByMethod(["let verb = override || request.raw.method;", "if (isOrder) verb = order.method;", "if (verb === CREATE) return create(request);", "list(request);"])).GET).toEqual([]);
  });

  it("is what a variable waits for in brackets", async () => {
    expect(await calledByMethod(["const verb = await (request.method);", "if (verb === 'POST') return create(request);", "list(request);"])).toEqual({ GET: ["list"], POST: ["create"] });
  });

  it("is not what a payment holds in a variable with that name, whatever asks for it", async () => {
    for (const asks of ["method === Kind.CARD", "CARDS.has(method)"]) {
      expect.soft((await calledByMethod(["const method = payment.method;", `if (${asks}) charge(request);`, "else refund(request);"])).GET).toEqual(["charge", "refund"]);
    }
  });

  it("is asked for where one that is chosen is compared with what is no other method", async () => {
    for (const value of ["request.headers['x-method'] || request.raw.method", "request.query._method ?? request.raw.method"]) {
      for (const asks of ["verb === 'post'", "verb != 'get'", "verb === ''", "verb !== '*'"]) expect.soft((await calledByMethod([`const verb = ${value};`, `if (${asks}) return create(request);`, "list(request);"])).GET).toEqual([]);
    }
  });

  it("is in no list of the other case, also with a name", async () => {
    const by = (code: string[], asks: string, list: string) => calledByMethod([...code, `if (${asks}) return create(request);`, "list(request);"], [`const WRITES = ['${list}'];`]);
    const NONE = { GET: [], POST: [] };
    // One that may be in either case.
    for (const list of ["post", "POST"]) expect.soft(await by(["let verb = request.method;", "if (isOld) verb = verb.toLowerCase();"], "WRITES.includes(verb)", list)).toEqual(NONE);
    for (const code of [["const { method: verb } = request;"], ["const { method: verb = 'GET' } = request;"], ["const { method: verb } = request.raw;"]]) {
      expect.soft(await by(code, "WRITES.includes(verb)", "post")).toEqual(NONE);
      expect.soft(await by(code, "WRITES.includes(verb)", "POST")).toEqual({ GET: ["list"], POST: ["create"] });
      expect.soft(await by(code, "WRITES.includes(verb.toLowerCase())", "post")).toEqual({ GET: ["list"], POST: ["create"] });
    }
    for (const code of [["const verb = request.method.toLowerCase();"], ["const verb: string = request.method.toLowerCase();"], ["const own = request.method.toLowerCase();", "const verb = own;"]]) {
      expect.soft(await by(code, "WRITES.includes(verb)", "POST")).toEqual(NONE);
      expect.soft(await by(code, "WRITES.includes(verb)", "post")).toEqual({ GET: ["list"], POST: ["create"] });
    }
    for (const value of ["request.method", "request.method.trim()", "request.method.toLowerCase().toUpperCase()"]) {
      expect.soft(await by([`const verb = ${value};`], "WRITES.includes(verb)", "post")).toEqual(NONE);
      expect.soft(await by([`const verb = ${value};`], "WRITES.includes(verb)", "POST")).toEqual({ GET: ["list"], POST: ["create"] });
      expect.soft(await by([], `WRITES.includes(${value})`, "post")).toEqual(NONE);
    }
    expect.soft(await by(["let verb = request.method;", "verb = verb.toLowerCase();"], "WRITES.includes(verb)", "POST")).toEqual(NONE);
    // Names that are given each other, over and over
    const both = Array.from({ length: 30 }, () => ["a = b;", "b = a;"]).flat();
    expect.soft(await by(["let a = request.method;", "let b = a;", ...both], "WRITES.includes(a)", "POST")).toEqual({ GET: ["list"], POST: ["create"] });
    // The member of something else is another one.
    expect.soft(await by(["const verb = request.method;", "state.verb = request.url.toLowerCase();"], "WRITES.includes(verb)", "POST")).toEqual({ GET: ["list"], POST: ["create"] });
    // The one of another function has its own.
    expect.soft(await by(["const isOwn = () => { const verb = request.method.toLowerCase(); if (WRITES.includes(verb)) return true; return false; };", "const verb = request.method;"], "WRITES.includes(verb)", "POST")).toEqual({ GET: ["list"], POST: ["create"] });
    expect.soft(await calledByMethod(["const verb = request.method;", "if (WRITES.includes(verb)) return create(request);", "list(request);"], ["const WRITES = ['POST'];", "const lower = (o) => { const verb = o.kind.toLowerCase(); return verb; };"])).toEqual({ GET: ["list"], POST: ["create"] });
  });

  it("is not asked for by a variable that compares it with what is named like none", async () => {
    const both = { GET: ["charge", "audit"], POST: ["charge", "audit"] };
    expect(await calledByMethod(["const raw = request.payment;", "const isCard = allow && (raw.method === CARD);", "if (isCard) charge(request);", "audit(request);"])).toEqual(both);
    expect((await calledByMethod(["const raw = request.raw;", "const isPost = allow && (raw.method === METHOD_POST);", "if (isPost) create(request);", "audit(request);"])).GET).not.toContain("create");
  });

  it.each(["Boolean(request.method === 'POST')", "String(request.raw.method === 'POST')", "Boolean(override || request.raw.method === 'POST')"])("is asked for by a variable that a call makes of the answer: %s", async (asks) => {
    expect((await calledByMethod([`const write = ${asks};`, "if (write) return create(request);", "list(request);"])).GET).not.toContain("create");
  });

  it("is not one of what a call checks beside the method of a payment", async () => {
    expect((await calledByMethod(["if (!verify(signature || token, order.method)) return refund(request);", "charge(request);"])).GET).toEqual(["charge", "refund"]);
  });

  it.each(["kindOf(override || request)", "kind || override"])("is not what else is chosen: %s", async (value) => {
    expect((await calledByMethod([`switch (${value}) {`, "  case Kind.Delete:", "    purge(request);", "    break;", "  default:", "    refund(request);", "}"])).GET).toEqual(["refund", "purge"]);
  });

  it("is not what a payment holds in a variable with that name, with a text for none", async () => {
    expect((await calledByMethod(["const method = payment.method;", "if ((method || 'card') === 'card') charge(request);"])).GET).toEqual(["charge"]);
  });

  // A name that is given what is asked does not ask by itself, so what stands behind in its line runs for the method too.
  it.each(["request.raw.method === 'POST'", "(request.raw.method === 'POST')", "request.raw.method !== 'GET'"])("is asked for only once by what a name is given: %s", async (value) => {
    const body = [`const isMade = isOpen && ${value} && create(request);`, "list(request);"];
    expect(await calledByMethod(body)).toEqual({ GET: ["list"], POST: ["list", "create"] });
  });

  it.each(["request.raw.method === WRITE", "isOpen && (request.raw.method === WRITE)", "request.raw.method"])("may be asked for by a name that is `method` itself: %s", async (value) => {
    expect(await calledByMethod([`const method = ${value} && create(request);`, "list(request);"], ["const WRITE = 'POST';"])).toEqual({ GET: ["list"], POST: ["list"] });
  });

  it.each(["x.action === 'NAME'", "(x.action === 'NAME')", "(x.action === 'NAME' && x.isMine)"])("is asked for only once by what a name is given for an action: %s", async (value) => {
    const called = (name: string) => calledFrom("queue_action", "action:paid", "src/a.ts", ["if (x.action === 'paid' || x.action === 'cancel') {", `  const isMade = isOpen && ${value.replace("NAME", name)}`, "    && ship(x);", "  charge(x);", "}"], 1);
    expect(await called("paid")).toEqual(["charge", "ship"]);
    expect(await called("cancel")).toEqual(["charge"]);
  });

  it.each(["isOpen && request.raw.method", "isOpen && request.raw.method !== override", "isAdmin || (isOpen && READ === request.raw.method)", "isReady && (isOpen || isWrite(request.raw.method))"])("is not where only one side of a condition says it: %s", async (asks) => {
    expect((await calledByMethod([`if (${asks}) audit(request);`, "list(request);"])).GET).toEqual(["audit", "list"]);
  });

  it("is not what a payment holds in a variable with that name", async () => {
    expect(await calledByMethod(["const method = payment.method;", "if (method === 'card') charge(request);", "else refund(request);"])).toEqual({ GET: ["charge", "refund"], POST: ["charge", "refund"] });
  });

  it("is not what a payment holds in a variable that is chosen", async () => {
    expect(await calledByMethod(["const kind = payment.method || 'card';", "if (kind === 'card') charge(request);", "else refund(request);"])).toEqual({ GET: ["charge", "refund"], POST: ["charge", "refund"] });
  });

  it("is what a `switch` over the methods asks a variable for", async () => {
    const by = (value: string): Promise<{ GET: string[]; POST: string[] }> => calledByMethod([`const verb = ${value};`, "switch (verb) {", "  case 'get':", "    return list(request);", "  case 'delete':", "    return purge(request);", "}"]);
    expect(await by("request.body.method")).toEqual({ GET: ["list"], POST: [] });
    expect(await by("request.body._method")).toEqual({ GET: ["list"], POST: [] });
    expect((await by("request.method.toLowerCase()")).POST).toEqual([]);
  });

  it.each(["if (request.query.kind === 'DELETE') purge(request);", "request.body.op === 'PATCH' && purge(request);", "switch (request.query.kind) { case 'DELETE': purge(request); }"])("is not what a member says that is something else: %s", async (line) => {
    expect(await calledByMethod([line, "list(request);"])).toEqual({ GET: ["list", "purge"], POST: ["list", "purge"] });
  });

  it("is asked for in the many brackets of an `if`, of which nothing is known to run", async () => {
    const wraps = (n: number) => [`if (${"pick(".repeat(n)}request.raw.method === Http.Post ? create(request) : list(request)${")".repeat(n)}) audit(request);`, "ship(request);"];
    expect((await calledByMethod(wraps(5))).GET).toEqual(["ship"]);
    expect((await calledByMethod(wraps(15))).GET).toEqual(["ship"]);
  });

  it("is asked for in time in many calls that have a member of its name", async () => {
    const lines = ["app.all('/orders', async (request) => {", `  if (${"f(".repeat(1_500)}request.raw.method${").method".repeat(1_500)} === READ) return create(request);`, "});"];
    const repo = codeRepo(s, { "src/a.ts": lines, ...SHOP });
    const start = performance.now();
    const from = await repo.node("endpoint", "GET /orders", "src/a.ts:1-3");
    expect(await repo.link("call", from, await repo.node("function", "src/shop.ts#create", "src/shop.ts:6"), "src/a.ts:2")).not.toBe(OK);
    expect(performance.now() - start).toBeLessThan(1_500);
  });

  it("may be the end of a long chain that chooses", async () => {
    const args = Array.from({ length: 120 }, (_, i) => `a${i}`).join(", ");
    const calledFor = async (value: string) => (await calledByMethod([`if (${value} === 'card') charge(request);`, "list(request);"])).GET;
    expect.soft(await calledFor(`build(${args}).method`)).toEqual(["charge", "list"]);
    expect.soft(await calledFor(`(build(${args}) || request.raw).method`)).toEqual(["list"]);
    expect.soft(await calledFor(`(override || build(${args}).raw).method`)).toEqual(["list"]);
    expect.soft((await calledByMethod([`return (build(${args}) || request.raw).method === READ ? list(request) : create(request);`])).GET).toEqual([]);
  });

  it("is asked for in many brackets", async () => {
    const head = `${"(".repeat(300)}request.raw.method${")".repeat(300)}`;
    const start = performance.now();
    await calledByMethod(inSwitch(head));
    expect(performance.now() - start).toBeLessThan(2_000);
  });
});

describe("the labels of a `switch`", () => {
  const JAVA = ["class Orders {", "  @RequestMapping(value = \"/orders\", method = { RequestMethod.GET, RequestMethod.POST })", "  void orders(HttpServletRequest request) {"];
  /** The calls of the methods of a Java handler for both of them. */
  async function calledInJava(...body: string[]): Promise<string[][]> {
    const lines = [...JAVA, ...body.map((l) => `    ${l}`), "  }", "}"];
    const repo = codeRepo(s, { "src/Orders.java": lines, "src/Shop.java": ["class Shop {", ...FNS.map((n) => `  static void ${n}(Object o) {}`), "}"] });
    const out: string[][] = [];
    for (const method of ["GET", "POST"]) {
      const start = await repo.node("endpoint", `${method} /orders`, `src/Orders.java:2-${lines.length - 1}`);
      expect.soft(start.verdict).toEqual({ confirmed: true });
      const called: string[] = [];
      for (const [i, name] of FNS.entries()) {
        const to = await repo.node("function", `src/Shop.java#${name}`, `src/Shop.java:${i + 2}`);
        const said = await Promise.all(lines.map((_, j) => repo.link("call", start, to, `src/Orders.java:${j + 1}`)));
        if (said.includes(OK)) called.push(name);
      }
      out.push(called);
    }
    return out;
  }

  it("end at an arrow in Java (R504)", async () => {
    expect(await calledInJava("switch (request.getMethod()) {", "  case \"GET\" -> list(request);", "  case \"POST\" -> create(request);", "  default -> audit(request);", "}")).toEqual([["list"], ["create"]]);
    expect(await calledInJava("switch (request.getMethod()) {", "  case \"GET\", \"HEAD\" -> {", "    list(request);", "  }", "  case \"PUT\", \"PATCH\" -> create(request);", "  default -> audit(request);", "}")).toEqual([["list"], ["audit"]]);
    expect(await calledInJava("return switch (request.getMethod()) {", "  case \"POST\" -> create(request);", "  default -> throw new IllegalStateException(purge(request));", "};")).toEqual([["purge"], ["create"]]);
  });

  it("end at a colon in Java, also with an arrow below (R504)", async () => {
    expect(await calledInJava("switch (request.getMethod()) {", "  case \"GET\":", "    items.forEach(x -> list(x));", "    break;", "  case \"POST\":", "    create(request);", "    break;", "  default:", "    audit(request);", "}")).toEqual([["list"], ["create"]]);
  });

  /** The same in Kotlin. */
  async function calledInKotlin(...body: string[]): Promise<string[][]> {
    const lines = ["class Orders {", "  @RequestMapping(\"/orders\", method = [RequestMethod.GET, RequestMethod.POST])", "  fun orders(request: HttpServletRequest) {", ...body.map((l) => `    ${l}`), "  }", "}"];
    return Promise.all(["GET", "POST"].map((method) => calledFrom("endpoint", `${method} /orders`, "src/Orders.kt", lines, 2)));
  }

  it.each<[string, string[]]>([
    ["a member", ["if (request.method == \"POST\") try { create(request) } catch (e: Exception) { null }", "  .let { refund(request) }"]],
    ["one that may be null", ["if (request.method == \"POST\") try { create(request) } catch (e: Exception) { null }", "  ?.let { refund(request) }"]],
    ["an operator behind a call with the name of a block", ["if (request.method == \"POST\") create(request).finally { list(request) }", "  && refund(request)"]],
  ])("are not over below a block of Kotlin, with %s behind it (R506)", async (_, body) => {
    const [get] = await calledInKotlin(...body, "audit(request)");
    expect(get).toEqual(["audit"]);
  });

  it("are not read in a `when` of Kotlin, which leaves out all of them", async () => {
    expect(await calledInKotlin("when (request.method) {", "  \"GET\" -> list(request)", "  \"POST\", \"PUT\" -> create(request)", "  else -> purge(request)", "}", "audit(request)")).toEqual([["audit"], ["audit"]]);
    expect(await calledInKotlin("when {", "  request.method == \"GET\" -> list(request)", "  else -> create(request)", "}", "audit(request)")).toEqual([["audit"], ["audit"]]);
    expect(await calledInKotlin("when (verbOf(request)) {", "  \"GET\" -> list(request)", "  else -> create(request)", "}", "audit(request)")).toEqual([["audit"], ["audit"]]);
    expect(await calledInKotlin("when (request.method) {", "  READ -> list(request)", "  else -> create(request)", "}", "audit(request)")).toEqual([["audit"], ["audit"]]);
    expect(await calledInKotlin("when (override ?: request.raw.method) {", "  READ -> list(request)", "  else -> create(request)", "}", "audit(request)")).toEqual([["audit"], ["audit"]]);
    expect(await calledInKotlin("when (request.raw.method ?: DEFAULT) {", "  READ -> list(request)", "  else -> create(request)", "}", "audit(request)")).toEqual([["audit"], ["audit"]]);
    expect(await calledInKotlin("when (override ?: order.method) {", "  Method.GET -> charge(request)", "  else -> refund(request)", "}", "audit(request)")).toEqual([["audit"], ["audit"]]);
    // R511: a branch of a payment that names a method
    expect(await calledInKotlin("when (order.method) {", "  Method.GET -> charge(request)", "  else -> refund(request)", "}", "audit(request)")).toEqual([["audit"], ["audit"]]);
    for (const label of ["METHOD_GET", "GET"]) expect.soft(await calledInKotlin("when (order.method) {", `  ${label} -> list(request)`, "  else -> create(request)", "}")).toEqual([[], []]);
    expect(await calledInKotlin("when (stateOf(request)) {", "  Post.DRAFT -> charge(request)", "  else -> refund(request)", "}")).toEqual([["charge", "refund"], ["charge", "refund"]]);
    expect(await calledInKotlin("when (val verb = request.method) {", "  READ -> list(request)", "  else -> create(request)", "}", "audit(request)")).toEqual([["audit"], ["audit"]]);
    for (const value of ["order.method", "override ?: order.method", "order.method ?: CARD", "val kind = order.method"]) {
      expect.soft(await calledInKotlin(`when (${value}) {`, "  CARD -> charge(request)", "  else -> refund(request)", "}")).toEqual([["charge", "refund"], ["charge", "refund"]]);
    }
    expect(await calledInKotlin("when (request.kind) {", "  \"card\" -> charge(request)", "  else -> refund(request)", "}")).toEqual([["charge", "refund"], ["charge", "refund"]]);
  });

  it.each<[string, string[]]>([
    ["if", ["if ((request.raw.method ?: DEFAULT) == WRITE) return create(request)", "list(request)"]],
    ["if, in a list", ["if ((request.raw.method ?: DEFAULT) in WRITES) return create(request)", "list(request)"]],
    ["when, over a variable", ["val verb = request.raw.method ?: DEFAULT", "when (verb) {", "  READ -> list(request)", "  WRITE -> create(request)", "}"]],
    ["when, over a changed one", ["when ((request.raw.method ?: DEFAULT).uppercase()) {", "  READ -> list(request)", "  WRITE -> create(request)", "}"]],
  ])("may be chosen in front of a `?:` of Kotlin: %s (R503)", async (_, body) => {
    expect(await calledInKotlin(...body)).toEqual([[], []]);
  });

  it.each(["verbFor(Http.Put)", "PUT_LIKE[kind]", "VERBS['write']", "verbFor('write')", "Options.write", "VERBS[kind]"])("that say no method may be any of them: `case %s` (R509)", async (label) => {
    expect(await calledByMethod([`switch (request.method) {`, `  case ${label}:`, "    create(request);", "    break;", "  default:", "    list(request);", "}"])).toEqual({ GET: [], POST: [] });
  });

  it("end at an arrow for an action (R504)", async () => {
    const lines = ["class Orders {", "  void run(Message m) {", "    switch (m.action()) {", "      case \"paid\" -> {", "        charge(m);", "      }", "      case \"shipped\" -> {", "        ship(m);", "      }", "      default -> audit(m);", "    }", "  }", "}"];
    const repo = codeRepo(s, { "src/Orders.java": lines, "src/Shop.java": ["class Shop {", ...FNS.map((n) => `  static void ${n}(Object o) {}`), "}"] });
    const start = await repo.node("queue_action", "action:paid", "src/Orders.java:4-11");
    const called: boolean[] = [];
    for (const [name, line] of [["charge", 5], ["ship", 8], ["audit", 10]] as const) called.push((await repo.link("call", start, await repo.node("function", `src/Shop.java#${name}`, `src/Shop.java:${FNS.indexOf(name) + 2}`), `src/Orders.java:${line}`)) === OK);
    expect(called).toEqual([true, false, false]);
  });

  const withLabel = (label: string, head = "request.method", ...behind: string[]): string[] => [`switch (${head}) {`, "  case 'GET':", "    list(request);", "    break;", `  case ${label}:`, "    create(request);", "    return;", "  default:", "    audit(request);", "}", ...behind];

  it.each(["request.method", "request.method as HttpMethod", "request.raw.method"])("that are no method may be any of them: `switch (%s)` (R509)", async (head) => {
    expect(await calledByMethod(withLabel("CREATE_METHOD", head, "purge(request);"))).toEqual({ GET: ["list", "purge"], POST: [] });
  });

  it("that name a method are of no other one (R509)", async () => {
    expect(await calledByMethod(withLabel("'PUT' as Method"))).toEqual({ GET: ["list"], POST: ["audit"] });
    expect(await calledByMethod(withLabel("Http.Put", "request.method", "purge(request);"))).toEqual({ GET: ["list", "purge"], POST: ["audit", "purge"] });
    expect(await calledByMethod(withLabel("'PUT'"))).toEqual({ GET: ["list"], POST: ["audit"] });
    expect(await calledByMethod(withLabel("Method.POST"))).toEqual({ GET: ["list"], POST: ["create"] });
    // Whether `Http.Post` is the method is not known for sure.
    expect(await calledByMethod(withLabel("Http.Post"))).toEqual({ GET: ["list"], POST: [] });
  });

  it.each<[string, string[]]>([
    ["members", ["switch (payment.method) {", "  case PaymentMethod.CARD:", "    charge(request);", "    break;", "  default:", "    refund(request);", "}", "audit(request);"]],
    ["words", ["switch (order.payment.method) {", "  case CARD:", "    charge(request);", "    break;", "  case CASH:", "    refund(request);", "    break;", "}", "audit(request);"]],
  ])("of a payment part no methods: %s (R511)", async (_, body) => {
    expect(await calledByMethod(body)).toEqual({ GET: ["charge", "refund", "audit"], POST: ["charge", "refund", "audit"] });
  });

  // Review 3 of R511: only a name in front of the member says whose method it is.
  it.each([
    ...["(request as RequestWithAuth).method", "(request as unknown as Auth).method", "(request as Request & { auth: Auth }).method", "(request.raw as RawOrder).method"],
    ...["raw.method + order.method", "raw[order].method", "raw.at(order).method", "parse(request, auth).method", "getRequest(order).method", "httpOrder.method", "requestAuth.method", "order._method", "order.httpMethod"],
  ])("may part them for what is cast, made or named for a request: %s (R511)", async (head) => {
    expect(await calledByMethod([`switch (${head}) {`, "  case READ:", "    return list(request);", "  case WRITE:", "    return create(request);", "}"])).toEqual({ GET: [], POST: [] });
  });

  it.each(["payment.method", "order.payment.method", "order.getPayment().method", "this.payment.method"])("of what has a method of its own part none: %s (R511)", async (head) => {
    expect(await calledByMethod([`switch (${head}) {`, "  case READ:", "    list(request);", "    break;", "  case WRITE:", "    create(request);", "}"])).toEqual({ GET: ["list", "create"], POST: ["list", "create"] });
  });

  it("of a payment part no methods in Java (R511)", async () => {
    expect(await calledInJava("switch (payment.getMethod()) {", "  case CARD -> charge(request);", "  case CASH -> refund(request);", "}")).toEqual([["charge", "refund"], ["charge", "refund"]]);
  });

  it.each<[string, string[]]>([
    ["constants with the name of one", ["switch (request.raw.method) {", "  case METHOD_GET:", "    list(request);", "    break;", "  case METHOD_POST:", "    create(request);", "    break;", "}", "audit(request);"]],
    ["members with the name of one", ["switch (call.method) {", "  case HttpGet:", "    list(request);", "    break;", "  default:", "    create(request);", "}", "audit(request);"]],
    ["other constants, for a request", ["switch (request.raw.method) {", "  case READ:", "    list(request);", "    break;", "  default:", "    create(request);", "}", "audit(request);"]],
    ...["httpRequest.method", "(request.raw as any).method", "incoming.method", "apiRequest.httpMethod", "authRequest.method", "request.body._method", "request.body.method", "input.method", "data.httpMethod", "orderEvent.httpMethod", "authContext.method", "formContext.method"].map((head): [string, string[]] => [`those of a request with another name, \`${head}\``, [`switch (${head}) {`, "  case Verb.READ:", "    list(request);", "    break;", "  default:", "    create(request);", "}", "audit(request);"]]),
  ])("may part them: %s (R511)", async (_, body) => {
    expect(await calledByMethod(body)).toEqual({ GET: ["audit"], POST: ["audit"] });
  });
});

describe("a line below the block of a statement (R506)", () => {
  const BEHIND = "['POST', 'DELETE'].includes(request.method) && create(request)";

  it.each<[string, string[]]>([
    ["`if`", ["if (!['GET', 'POST'].includes(request.method)) {", "  return reply.end()", "}"]],
    ["`else`", ["if (request.ok) {", "  audit(request)", "} else {", "  audit(request)", "}"]],
    ["a loop", ["for (const id of request.ids) {", "  audit(id)", "}"]],
    ["`while`", ["while (request.next()) {", "  audit(request)", "}"]],
    ["`catch`", ["try {", "  audit(request)", "} catch {", "  reply.end()", "}"]],
    ["`catch` with an error", ["try {", "  audit(request)", "} catch (e) {", "  reply.end()", "}"]],
    ["`finally`", ["try {", "  audit(request)", "} finally {", "  reply.end()", "}"]],
    ["`switch`", ["switch (request.kind) {", "  case 'a':", "    audit(request)", "}"]],
    ["a function", ["audit(request)", "function end() {", "  reply.end()", "}"]],
    ["a function that waits", ["audit(request)", "async function end(a: string): Promise<void> {", "  reply.end()", "}"]],
    ["an arrow function", ["audit(request)", "const end = () => {", "  reply.end()", "}"]],
    ["a block by itself", ["audit(request);", "{", "  reply.end()", "}"]],
    ["a type", ["audit(request)", "type Kind = {", "  a: string", "}"]],
    ["an interface", ["audit(request)", "interface Kind extends Base<A> {", "  a: string", "}"]],
  ])("is another statement: %s", async (_, above) => {
    const { GET, POST } = await calledByMethod([...above, BEHIND, "list(request)"]);
    expect([GET.includes("create"), GET.includes("list"), POST.includes("create"), POST.includes("list")]).toEqual([false, true, true, true]);
  });

  it.each<[string, string[]]>([
    ["an object below a class", ["class Box {}", "const run = {", "  a: list", "}"]],
    ["an object below a member with the name `type`", ["const kind = request.type", "const run = {", "  a: list", "}"]],
  ])("is not where the block is %s", async (_, above) => {
    // `{ … }['POST', 'DELETE'].includes(…)` says nothing of the list.
    expect((await calledByMethod([...above, BEHIND, "list(request)"])).GET).toEqual(["list", "create"]);
  });

  it("goes on below the block of a branch", async () => {
    expect(await calledByMethod(["if (request.method === 'POST') {", "  create(request)", "}", "else {", "  list(request)", "}", "audit(request)"])).toEqual({ GET: ["audit", "list"], POST: ["audit", "create"] });
    // Both blocks are of the statement that the condition leads to.
    const inside = ["if (request.method === 'POST')", "  try {", "    create(request)", "  }", "  catch (e) {", "    refund(request)", "  }", "audit(request)"];
    expect(await calledByMethod(inside)).toEqual({ GET: ["audit"], POST: ["refund", "audit", "create"] });
  });

  it("is not where the block is one of a value", async () => {
    // `{ … }['a']` and `function () { … }(a)` are read on by JS.
    const { GET } = await calledByMethod(["const run = function () {", "  return list", "}", "(request.method === 'POST' ? create : list)(request)"]);
    expect(GET).toEqual(["list"]);
    const made = await calledByMethod(["const run = class {", "  a = 1", "}", "(request.method === 'POST' ? create : list)(request)"]);
    expect(made.GET).toEqual(["list"]);
  });

  it("goes on behind a chain of conditions", async () => {
    const chain = ["if (request.method === 'POST') create(request);", "else if (request.method === 'DELETE') purge(request);", "else if (request.method === 'GET') list(request);", "else audit(request);"];
    expect(await calledByMethod([...chain, "if (request.method === 'POST') charge(request);", "else refund(request);"])).toEqual({ GET: ["refund", "list"], POST: ["charge", "create"] });
    expect(await calledByMethod(["run(request.method === 'POST' ? create(request) : request.method === 'DELETE' ? purge(request) : request.method === 'GET' ? list(request) : audit(request), request.method === 'POST' ? charge(request) : refund(request));"])).toEqual({ GET: ["refund", "list"], POST: ["charge", "create"] });
  });

  it.each<[string, (n: number) => string[]]>([
    ["choices", (n) => [`  const x = ${Array.from({ length: n }, (_, i) => `k${i} === 'DELETE' ? a : `).join("")}b;`]],
    ["conditions", (n) => Array.from({ length: n }, (_, i) => `  ${i > 0 ? "else " : ""}if (kind === 'DELETE') run(${i});`)],
  ])("is read in time in a long chain of %s (R515)", async (_, body) => {
    const lines = ["app.all('/orders', (req, res) => {", ...body(16_000), "  list(req);", "});"];
    const repo = codeRepo(s, { "src/a.ts": lines, ...SHOP });
    const start = performance.now();
    const from = await repo.node("endpoint", "GET /orders", `src/a.ts:1-${lines.length}`);
    expect(await repo.link("call", from, await repo.node("function", "src/shop.ts#list", "src/shop.ts:5"), `src/a.ts:${lines.length - 1}`)).toBe(OK);
    expect(performance.now() - start).toBeLessThan(1_500);
  });

  it("asks of two things in two ways", async () => {
    expect((await calledByMethod(["if (['PUT'].includes(request.method) !== ('POST' !== request.method)) return create(request);", "audit(request);"])).GET).toEqual([]);
  });
});

describe("a list of methods that the file holds (R510)", () => {
  const under = (list: string, ...below: string[]): Promise<{ GET: string[]; POST: string[] }> => calledByMethod(["if (!WRITES.includes(request.method)) return list(request);", "create(request);"], [list, ...below]);

  it.each<[string, string]>([
    ["a list", "const WRITES = ['POST', 'PUT'];"],
    ["one without `;`", "const WRITES = ['POST', 'PUT']"],
    ["one with a type", "const WRITES: readonly Method[] = ['POST', 'PUT',];"],
    ["one that stays as it is", "const WRITES = ['POST', 'PUT'] as const;"],
    ["one of a type", "export const WRITES = ['POST', 'PUT'] as const satisfies Method[];"],
    ["one that is frozen", "const WRITES = Object.freeze(['POST', 'PUT']);"],
  ])("tells for which ones a step goes on: %s", async (_, list) => {
    expect(await under(list)).toEqual({ GET: ["list"], POST: ["create"] });
  });

  it.each<[string, string, string]>([
    ["a set", "const WRITES = new Set(['POST', 'PUT']);", "!WRITES.has(request.method)"],
    ["a set with a type", "const WRITES: ReadonlySet<string> = new Set<string>(['POST', 'PUT']);", "!WRITES.has(request.method)"],
    ["a frozen set", "const WRITES = Object.freeze(new Set(['POST', 'PUT'] as const));", "!WRITES.has(request.method)"],
    ["a cast list", "const WRITES = ['POST', 'PUT'] as const;", "!(WRITES as readonly string[]).includes(request.method)"],
    ["a cast method", "const WRITES = ['POST', 'PUT'] as const;", "!WRITES.includes(request.method as Method)"],
    ["a changed method", "const WRITES = ['POST', 'PUT'];", "!WRITES.includes(request.method.toUpperCase())"],
    ["what may be the method", "const WRITES = ['POST', 'PUT'];", "!WRITES.includes(request.raw.method)"],
    ["another condition beside it", "const WRITES = ['POST', 'PUT'];", "request.ok && !WRITES.includes(request.method)"],
    ["a list that a header holds", "const WRITES = ['POST', 'PUT']; reply.setHeader('Allow', WRITES);", "!WRITES.includes(request.method)"],
    ["a list whose length is asked for", "const WRITES = ['POST', 'PUT']; if (WRITES.length >= 1 || WRITES[0] <= '') log(WRITES.length === 2);", "!WRITES.includes(request.method)"],
    ["a list that another one is made of", "const WRITES = ['POST', 'PUT']; const all = new Set(WRITES); type Write = (typeof WRITES)[number]; export { WRITES };", "!WRITES.includes(request.method)"],
    ["a list with the name of another one", "const WRITES = ['POST', 'PUT']; LISTS.WRITES.push('GET');", "!WRITES.includes(request.method)"],
    ["a list that is told", "const WRITES = ['POST', 'PUT']; const no = (res) => res.status(405).set('Allow', WRITES).end(); class A { run() { this.logger.info(WRITES); } }", "!WRITES.includes(request.method)"],
    ["a list that others are made of", "const WRITES = ['POST', 'PUT']; const all = WRITES.map((w, i) => w + i); const n = WRITES.reduce((sum, w) => sum + w.length, 0); if (WRITES.length === 2 || WRITES[0] == all[0]) log(WRITES);", "!WRITES.includes(request.method)"],
    ["a list that is read elsewhere", "const WRITES = ['POST', 'PUT']; log(WRITES.join(', '), WRITES.length, WRITES[0], [...WRITES]);", "!WRITES.includes(request.method)"],
  ])("tells it for %s", async (_, list, condition) => {
    const called = await calledByMethod([`if (${condition}) return list(request);`, "create(request);"], [list]);
    expect([called.GET.includes("create") && !condition.includes("&&"), called.POST]).toEqual([false, ["create"]]);
  });

  it("tells it for a variable, and in a block", async () => {
    expect(await calledByMethod(["const verb = request.method;", "const WRITES = ['POST'];", "if (WRITES.includes(verb)) {", "  create(request);", "} else {", "  list(request);", "}"])).toEqual({ GET: ["list"], POST: ["create"] });
  });

  it("tells it for a changed method and a list of changed ones", async () => {
    expect(await calledByMethod(["if (!WRITES.includes(request.method.toLowerCase())) return list(request);", "create(request);"], ["const WRITES = ['post', 'put'];"])).toEqual({ GET: ["list"], POST: ["create"] });
  });

  it("tells nothing for a changed method that the list never holds", async () => {
    expect(await calledByMethod(["if (WRITES.includes(request.method.toLowerCase())) return create(request);", "list(request);"], ["const WRITES = ['POST'];"])).toEqual({ GET: [], POST: [] });
  });

  it("tells nothing for one that is changed to what the list never holds", async () => {
    for (const method of ["request.method", "request.raw.method"]) {
      expect.soft(await calledByMethod([`if (WRITES.includes(${method}.toUpperCase())) return create(request);`, "list(request);"], ["const WRITES = ['post'];"])).toEqual({ GET: [], POST: [] });
      expect.soft(await calledByMethod([`const verb = ${method};`, "if (WRITES.includes(verb.toLowerCase())) return create(request);", "list(request);"], ["const WRITES = ['POST'];"])).toEqual({ GET: [], POST: [] });
    }
  });

  it("is not one that loses its first one", async () => {
    expect(await calledByMethod(["delete WRITES[0];", "if (WRITES.includes(request.method)) return create(request);", "list(request);"], ["const WRITES = ['POST'];"])).toEqual({ GET: [], POST: [] });
  });

  it("tells nothing where it holds the methods of something else", async () => {
    expect(await calledByMethod(["if (!CARDS.includes(payment.method)) return refund(request);", "charge(request);"], ["const CARDS = ['card', 'cash'];"])).toEqual({ GET: ["charge", "refund"], POST: ["charge", "refund"] });
  });

  it("tells it for the default handler of a file", async () => {
    const lines = ["const ALLOWED = ['GET', 'POST'];", "export default async function handler(req, res) {", "  if (!ALLOWED.includes(req.method)) return res.status(405).end();", "  list(req);", "}"];
    expect(await calledFrom("endpoint", "GET /api/orders", "pages/api/orders.ts", lines, 2)).toEqual(["list"]);
  });

  it.each<[string, string, string[]]>([
    ["is made of another one", "const WRITES = [...OTHERS, 'POST'];", []],
    ["holds more than texts", "const WRITES = ['POST', PUT];", []],
    ["holds a text that is put together", "const WRITES = ['POST', `${'GET'}`];", []],
    ["gets another one", "const WRITES = ['POST'];", ["WRITES.push('GET');"]],
    ["loses all of them", "const WRITES = ['POST'];", ["WRITES.length = 0;"]],
    ["has another name in a call", "const WRITES = ['POST'];", ["log(all = WRITES);", "all.push('GET');"]],
    ["gets another one in front", "const WRITES = ['POST'];", ["function open() { WRITES.unshift('GET'); }"]],
    ["gets another first one", "const WRITES = ['POST'];", ["WRITES[0] = 'GET';"]],
    ["gets another one, by a key", "const WRITES = ['POST'];", ["WRITES['push']('GET');"]],
    ["loses one", "const WRITES = ['POST'];", ["WRITES.length--;"]],
    ["loses one of them", "const WRITES = ['POST'];", ["WRITES.length -= 1;"]],
    ["may get another value", "let WRITES = ['POST'];", []],
    ["is put together with another one", "const WRITES = ['POST'].concat(OTHERS);", []],
    ["is one of two", "const WRITES = ['POST'] || OTHERS;", []],
    ["is imported", "import { WRITES } from './methods';", []],
    ["gets another one through a cast", "const WRITES = ['POST'] as const;", ["(WRITES as string[]).push('GET');"]],
    ["gets another one in brackets", "const WRITES = ['POST'];", ["(WRITES).push('GET');"]],
    ["gets another one behind a `!`", "const WRITES = ['POST'];", ["WRITES!.push('GET');"]],
    ["has another name", "const WRITES = ['POST'];", ["const all = WRITES;", "all.push('GET');"]],
    ["is given to what may change it", "const WRITES = ['POST'];", ["Object.assign(WRITES, ['GET']);"]],
    ["holds texts that the method never is", "const WRITES = ['post', 'put'];", []],
    ["is held by an object", "const WRITES = ['POST'];", ["const all = { WRITES };", "all.WRITES.push('GET');"]],
    ["gets another first one by its number", "const WRITES = ['POST'];", ["WRITES[0] += 'X';"]],
    // Review 4 of R510
    ["loses one, in front", "const WRITES = ['POST'];", ["--WRITES.length;"]],
    ["loses all of them, by a sign", "const WRITES = ['POST'];", ["WRITES.length *= 0;"]],
    ["gets another first one when there is none", "const WRITES = ['POST'];", ["WRITES[0] ||= 'GET';"]],
    ...["&&=", "??=", ">>>="].map((sign): [string, string, string[]] => [`gets another first one by \`${sign}\``, "const WRITES = ['POST'];", [`WRITES[0] ${sign} 'GET';`]]),
    ["gets another first one from the keys of a loop", "const WRITES = ['POST'];", ["for (WRITES[0] in { GET: 1 }) log(1);"]],
    ["gets another one, by a key that may be none", "const WRITES = ['POST'];", ["WRITES['push']?.('GET');"]],
    ["gets another first one out of a list", "const WRITES = ['POST'];", ["[WRITES[0]] = ['GET'];"]],
    ["gets another first one out of an object", "const WRITES = ['POST'];", ["({ a: WRITES[0] } = { a: 'GET' });"]],
    ["gets another first one from a loop", "const WRITES = ['POST'];", ["for (WRITES[0] of ['GET']) log(1);"]],
    ["gets another first one from a loop, out of a list", "const WRITES = ['POST'];", ["for ([WRITES[0]] of [['GET']]) log(1);"]],
    ["gives itself to a function that it is given", "const WRITES = ['POST'];", ["WRITES.forEach((w, i, all) => all.push('GET'));"]],
    ["gives itself to a function that puts it together", "const WRITES = ['POST'];", ["WRITES.reduce((sum, w, i, all) => all.push('GET'), 0);"]],
    ["is given to a function of the file with the name of one that reads", "const WRITES = ['POST'];", ["function log(list) { list.push('GET'); }", "log(WRITES);"]],
    ["is given to one with the name of an object that reads as well", "const WRITES = ['POST'];", ["function log(list) { list.push('GET'); }", "log.info(WRITES);", "log(WRITES);"]],
    ["is given to a call that may add to it", "const WRITES = ['POST'];", ["append(WRITES);"]],
    // Review 5 of R510: what gives the list away in a way that is not read, and a call on something else than what only reads.
    ...["WRITES.forEach(add);", "WRITES.forEach?.((w, i, all) => all.push('GET'));", "WRITES.find<string>((w, i, all) => all.push('GET'));", "WRITES.map(((w, i, all) => all.push('GET')) as any);", "WRITES.forEach((...args) => args[2].push('GET'));", "WRITES.forEach(function () { arguments[2].push('GET'); });", "WRITES[0] >>>= 1;", "Reflect.set(WRITES, 0, 'GET');", "registry.set(WRITES);", "all.append(WRITES);", "queue().append(WRITES);", "this.log(WRITES);"].map((line): [string, string, string[]] => [`stands in \`${line}\``, "const WRITES = ['POST'];", [line]]),
    ["is given to an object of the file with the name of one that reads", "const WRITES = ['POST'];", ["const logger = { log(list) { list.push('GET'); } };", "logger.log(WRITES);"]],
  ])("is not read where it %s", async (_, list, below) => {
    expect(await under(list, ...below)).toEqual({ GET: [], POST: [] });
  });

  it("is the one that the name means there", async () => {
    const body = ["const { WRITES } = request.app;", "if (!WRITES.includes(request.method)) return list(request);", "create(request);"];
    expect(await calledByMethod(body, ["const WRITES = ['POST'];"])).toEqual({ GET: [], POST: [] });
    expect(await under("const WRITES = ['POST'];", "function run(WRITES) { WRITES.push('GET'); }")).toEqual({ GET: ["list"], POST: ["create"] });
    expect(await calledByMethod(["for (const WRITES of request.groups) if (WRITES.includes(request.method)) return create(request);", "list(request);"], ["const WRITES = ['POST'];"])).toEqual({ GET: [], POST: [] });
  });

  it.each(["!WRITES.includes(request.method, 1)", "!check(WRITES.includes(request.method))", "!LISTS.WRITES.includes(request.method)", "!WRITES.includes(request.method) !== request.ok", "!WRITES.every((w) => w !== request.method)", "WRITES.indexOf(request.method) === -1"])("is not read in %s", async (condition) => {
    expect(await calledByMethod([`if (${condition}) return list(request);`, "create(request);"], ["const WRITES = ['POST'];"])).toEqual({ GET: [], POST: [] });
  });
});

describe("a condition that is not read, in the handler of one method (R510)", () => {
  const BODY = ["  if (isWrite(req.method)) return create(req);", "  list(req);"];
  const of = (locator: string, lines: string[], path = "src/a.ts", first = 1): Promise<string[]> => calledFrom("endpoint", locator, path, lines, first);

  it.each<[string, string, string[], string?, number?]>([
    ["a call of a router", "GET /orders", ["app.get('/orders', (req, res) => {", ...BODY, "});"]],
    ["one in a block on its line", "GET /orders", ["for (const app of apps) { app.get('/orders', (req, res) => {", ...BODY, "}); }"]],
    ["one with filters", "GET /orders", ["app.get('/orders', auth, only((req) => req.user), async (req, res) => {", ...BODY, "});"]],
    ["one in a wrapper", "GET /orders", ["app.get('/orders', asyncHandler(async (req, res) => {", ...BODY, "}));"]],
    ["one below other statements of a function", "GET /orders", ["export default async (app, options) => {", "  const repo = options.repo;", "  app.get('/orders', async (req, res) => {", ...BODY, "  });", "};"], "src/a.ts", 3],
    ["one below others of a function, without marks", "GET /orders", ["function routes(app) {", "  let repo = make()", "  app.get('/orders', async (req, res) => {", ...BODY, "  })", "}"], "src/a.ts", 3],
    ["a method below a field", "GET /orders", ["class Orders {", "  private readonly logger = new Logger(Orders.name);", "  @Get('/orders')", "  async handle(@Req() req) {", ...BODY, "  }", "}"], "src/a.ts", 3],
    ["a method of Java below a field", "GET /orders", ["class Orders {", "  private static final Logger log = LoggerFactory.getLogger(Orders.class);", "  @GetMapping(\"/orders\")", "  public void handle(HttpServletRequest req) {", "    if (isWrite(req.getMethod())) return create(req);", "    list(req);", "  }", "}"], "src/A.java", 3],
    ["one for a template", "GET /orders", ["app.get(`/orders`, auth, (req, res) => {", ...BODY, "});"]],
    ["one of a file", "GET /api/orders", ["export default nc().get(async (req, res) => {", ...BODY, "});"], "pages/api/orders.ts"],
    ["one of a chain", "GET /orders", ["app.route('/orders').get(function (req, res) {", ...BODY, "}).post(create);"]],
    ["one of a router of a class that is kept", "GET /orders", ["const app = new OrdersApp().get('/orders', async (req) => {", ...BODY, "}).post('/orders', create);"]],
    ["one of a router that is kept", "GET /orders", ["const app = new Hono().get('/orders', async (req) => {", ...BODY, "}).post('/orders', create);"]],
    ["one below an `if`", "GET /orders", ["if (isOpen) app.get('/orders', async (req, res) => {", ...BODY, "});"]],
    ["one of a router that a call makes, and that is kept", "GET /orders", ["const app = createRouter().get('/orders', async (req) => {", ...BODY, "}).post('/orders', create);"]],
    ...["@ApiOperation({ summary: 'same as POST' })", "@ApiOperation({ summary: 'Get the orders' })", "@Validate({ options: true })"].map((line): [string, string, string[], string, number] => [`a method below \`${line}\``, "GET /orders", ["class Orders {", "  @Get('/orders')", `  ${line}`, "  async handle(@Req() req) {", ...BODY, "  }", "}"], "src/a.ts", 2]),
    ["a method below an annotation that asks for a right", "GET /orders", ["class Orders {", "  @Get('/orders')", "  @Roles('admin')", "  @ApiTags(Post)", "  async handle(@Req() req) {", ...BODY, "  }", "}"], "src/a.ts", 2],
    ["an object", "GET /orders", ["app.route({ method: 'GET', url: '/orders', handler: async (req, res) => {", ...BODY, "} });"]],
    ["an object that is waited for", "GET /orders", ["export default async (app) => {", "  await app.route({", "    method: 'GET',", "    url: '/orders',", "    handler: async (req, res) => {", ...BODY, "    },", "  });", "};"], "src/a.ts", 3],
    ["an object with a method", "GET /orders", ["app.route({ method: Method.GET, url: '/orders', async handler(req, res) {", ...BODY, "} });"]],
    ["an exported function", "GET /api/orders", ["export async function GET(req) {", ...BODY, "}"], "app/api/orders/route.ts"],
    ["an exported variable", "GET /api/orders", ["export const GET = withAuth(async (req) => {", ...BODY, "});"], "app/api/orders/route.ts"],
    ["a method of a class with an annotation that is given methods", "GET /orders", ["class Orders {", "  @Get('/orders')", "  @Audit(auditMethods)", "  async handle(@Req() req): Promise<void> {", ...BODY, "  }", "}"], "src/a.ts", 2],
    ["a method of a class", "GET /orders", ["class Orders {", "  @Get('/orders')", "  @UseGuards(Auth)", "  async handle(@Req() req): Promise<void> {", ...BODY, "  }", "}"], "src/a.ts", 2],
    ["a method of Java", "GET /orders", ["class Orders {", "  @GetMapping(\"/orders\")", "  public void handle(HttpServletRequest req) {", "    if (isWrite(req.getMethod())) return create(req);", "    list(req);", "  }", "}"], "src/A.java", 2],
  ])("goes on behind it: %s", async (_, locator, lines, path, first) => {
    expect(await of(locator, lines, path, first)).toEqual(["list"]);
  });

  it.each(["if (!(await authorize(req.user, req.method))) return deny();", "if (!csrf.verify(req.method, req.headers)) {\n    audit(req);\n    throw new Error();\n  }"])("goes on behind %s", async (condition) => {
    const lines = ["app.post('/orders', async (req, res) => {", ...`  ${condition}`.split("\n"), "  create(req);", "});"];
    expect(await of("POST /orders", lines)).toEqual(["create"]);
  });

  it.each<[string, string, string[], string?, number?]>([
    ["all methods", "GET /orders", ["app.all('/orders', (req, res) => {", ...BODY, "});"]],
    ["all methods, below a call with the name of one", "GET /orders", ["app.all('/orders', cache.get('list', (req, res) => {", ...BODY, "}));"]],
    ["all methods, below a route of one", "GET /orders", ["app.all('/orders', mock.get('/list', (req, res) => {", ...BODY, "}));"]],
    ["a list of methods", "GET /orders", ["app.on(['GET', 'POST'], '/orders', (req, res) => {", ...BODY, "});"]],
    ["a list of methods in an object", "GET /orders", ["app.route({ method: ['GET', 'POST'], url: '/orders', handler: async (req, res) => {", ...BODY, "} });"]],
    ["one method in a call of another one", "GET /orders", ["app.get('/orders', also.post('/orders', (req, res) => {", ...BODY, "}));"]],
    ["one of two methods in an object", "GET /orders", ["app.route({ method: isOpen ? 'GET' : OTHER, url: '/orders', handler: async (req, res) => {", ...BODY, "} });"]],
    ["another registration in the range", "GET /orders", ["app.get('/orders', auth);", "app.use('/orders', (req, res) => {", ...BODY, "});"]],
    ["one that has two names", "GET /api/orders", ["export async function GET(req) {", ...BODY, "}", "export { GET as POST };"], "app/api/orders/route.ts"],
    ["one that is another one, too", "GET /api/orders", ["export const GET = async (req) => {", ...BODY, "};", "export const POST = GET;"], "app/api/orders/route.ts"],
    ["the default handler of a file", "GET /api/orders", ["export default async function handler(req, res) {", ...BODY, "}"], "pages/api/orders.ts"],
    ["two annotations", "GET /orders", ["class Orders {", "  @Get('/orders')", "  @Post('/orders')", "  handle(@Req() req) {", ...BODY, "  }", "}"], "src/a.ts", 2],
    ["two annotations, from the second one on", "GET /orders", ["class Orders {", "  @Post('/orders')", "  @Get('/orders')", "  handle(@Req() req) {", ...BODY, "  }", "}"], "src/a.ts", 3],
    ["a method that another one calls", "GET /orders", ["class Orders {", "  @Get('/orders')", "  handle(@Req() req) {", ...BODY, "  }", "  @Post('/orders')", "  add(@Req() req) { return this.handle(req); }", "}"], "src/a.ts", 2],
    ["what a cache makes", "GET /api/orders", ["export default cache.get('orders', async (req, res) => {", ...BODY, "});"], "pages/api/orders.ts"],
    ["what a cache makes for a path", "GET /api/orders", ["export default cache.get('/orders', async (req, res) => {", ...BODY, "});"], "pages/api/orders.ts"],
    ...["cache", "this.store"].map((name): [string, string, string[]] => [`what \`${name}\` keeps for a route of all methods`, "GET /orders", [`register('/orders', ${name}.get('/orders', async (req) => {`, ...BODY, "}));"]]),
    ["what is kept for a name", "GET /api/orders", ["export default kv.get('orders', async (req, res) => {", ...BODY, "});"], "pages/api/orders.ts"],
    // Review 3 of R510: what is kept may be registered again for another method.
    ["what an object of a function holds", "GET /orders", ["export async function orders(app) {", "  const route = {", "    method: 'GET',", "    url: '/orders',", "    handler: async (req) => {", ...BODY, "    },", "  };", "  app.route({ ...route, method: 'POST' });", "}"], "src/a.ts", 3],
    ["what an object of a file holds", "GET /orders", ["const route = {", "  method: 'GET',", "  url: '/orders',", "  handler: async (req) => {", ...BODY, "  },", "};", "app.route({ ...route, method: 'POST' });"], "src/a.ts", 2],
    ["what an object of a class holds", "GET /orders", ["class Orders {", "  route = {", "    method: 'GET',", "    url: '/orders',", "    handler: async (req) => {", ...BODY, "    },", "  };", "}"], "src/a.ts", 3],
    ["what a list of a function holds", "GET /orders", ["export async function orders(app) {", "  const routes = [{", "    method: 'GET',", "    url: '/orders',", "    handler: async (req) => {", ...BODY, "    },", "  }];", "  app.route({ ...routes[0], method: 'POST' });", "}"], "src/a.ts", 3],
    ["what a call makes of an object, with a name", "GET /orders", ["export async function orders(app) {", "  const route = make({", "    method: 'GET',", "    url: '/orders',", "    handler: async (req) => {", ...BODY, "    },", "  });", "  app.route({ ...route, method: 'POST' });", "}"], "src/a.ts", 3],
    ["what a call gives, with a name", "GET /orders", ["export function orders(app) {", "  const run = checks.get('/orders', async (req) => {", ...BODY, "  });", "  app.post('/orders', run);", "}"], "src/a.ts", 2],
    ["another annotation that names a method", "GET /orders", ["class Orders {", "  @AlsoOn('POST')", "  @Get('/orders')", "  handle(@Req() req) {", ...BODY, "  }", "}"], "src/a.ts", 3],
    ["a method that another one calls by its key", "GET /orders", ["class Orders {", "  @Get('/orders')", "  handle(@Req() req) {", ...BODY, "  }", "  @Post('/orders')", "  add(@Req() req) { return this['handle'](req); }", "}"], "src/a.ts", 2],
    // Review 4 of R510: what is made of an object, or holds it, may be registered again as well.
    ...([["is made with `new`", "const route = new Route({", "});"], ["is waited for", "const route = await make({", "});"], ["is one of two", "const route = isOpen && make({", "});"], ["is chosen", "const route = isOpen ? make({", "}) : null;"], ["an object holds", "const routes = { list: make({", "}) };"], ["a list holds", "const routes = [make({", "})];"], ["a function gives", "return make({", "});"], ["a file gives", "export default make({", "});"], ["stands in brackets", "const route = (make({", "}));"], ["has a cast", "const route = <Route>make({", "});"], ["is put into a list", "routes.push({", "});"], ["is put into an object", "Object.assign(route, {", "});"], ...["unshift", "concat", "splice", "set", "append", "freeze"].map((name) => [`\`${name}\` is given`, `routes.${name}({`, "});"] as const)] as const).map(([name, open, close]): [string, string, string[], string, number] => [`an object that ${name}`, "GET /orders", ["function orders(app) {", `  ${open}`, "    method: 'GET',", "    url: '/orders',", "    handler: async (req) => {", ...BODY, "    },", `  ${close}`, "}"], "src/a.ts", 3]),
    ["what a call of a builder makes, with a name", "GET /orders", ["const route = builder().make({", "  method: 'GET',", "  url: '/orders',", "  handler: async (req) => {", ...BODY, "  },", "});", "app.route({ ...route, method: 'POST' });"], "src/a.ts", 2],
    ["what a call makes of a registration, with a name", "GET /orders", ["const run = wrap(app.get('/orders', async (req) => {", ...BODY, "}));", "app.post('/orders', run);"]],
    // Review 5 of R510: only what makes a router gives it back.
    ...["route('/orders')", "createRoute()", "withAuth()", "getApp()"].map((call): [string, string, string[]] => [`what \`${call}\` registers, with a name`, "GET /orders", [`const list = ${call}.get('/orders', async (req) => {`, ...BODY, "});", "app.post('/orders', list);"]]),
    ["what a router registers, with a name", "GET /orders", ["const list = router.get('/orders', async (req) => {", ...BODY, "});", "router.post('/orders', list);"]],
    ["what a route of a chain gives, with a name", "GET /orders", ["const list = app.route('/orders').get(async (req) => {", ...BODY, "});", "app.post('/orders', list);"]],
    ["what is registered when it is open", "GET /orders", ["const list = isOpen && app.get('/orders', async (req) => {", ...BODY, "});"]],
    ...["@AlsoOn('post')", "@AlsoOn(HttpMethod.Post)", "@AlsoOn(METHOD_POST)", "@Verbs('get', 'post')", "@AlsoOn({ method: 'post' })", "@AlsoOn('GET,POST')", "@AlsoOn('POST /orders')", "@AlsoOn({ post: true })", "@AlsoOn(httpPost('/orders'))", "@AlsoOn(PostMapping('/orders'))", "@AlsoOn(RoutePost('/orders'))", "@AlsoOn(WRITE_METHODS)", "@applyDecorators(Post('/orders'))"].map((line): [string, string, string[], string, number] => [`another annotation, \`${line}\``, "GET /orders", ["class Orders {", "  @Get('/orders')", `  ${line}`, "  handle(@Req() req) {", ...BODY, "  }", "}"], "src/a.ts", 2]),
    ["a method that a call gets by its key", "GET /orders", ["class Orders {", "  @Get('/orders')", "  handle(@Req() req) {", ...BODY, "  }", "  @Post('/orders')", "  add(@Req() req) { return call(this, 'handle', req); }", "}"], "src/a.ts", 2],
    ["a method whose key has a name", "GET /orders", ["class Orders {", "  static KEY = 'handle';", "  @Get('/orders')", "  handle(@Req() req) {", ...BODY, "  }", "  @Post('/orders')", "  add(@Req() req) { return this[Orders.KEY](req); }", "}"], "src/a.ts", 3],
    ["what a client is given", "GET /orders", ["const load = apiClient.get('/orders', (req, res) => {", ...BODY, "});"]],
    ["one that has a name as well, in a call", "GET /orders", ["app.get('/orders', (kept = (req, res) => {", ...BODY, "}));"]],
    ["what a cache makes for a constant", "GET /api/orders", ["export default cache.get(KEY, async (req, res) => {", ...BODY, "});"], "pages/api/orders.ts"],
    ["one that gets a name", "GET /orders", ["app.get('/orders', run = (req, res) => {", ...BODY, "});", "app.post('/orders', run);"]],
    ["an exported one that gets a name", "GET /api/orders", ["export const GET = (run = async (req) => {", ...BODY, "});", "export { run as POST };"], "app/api/orders/route.ts"],
    ["a method without an annotation", "GET /api/orders", ["class Orders {", "  run(req, res) {", ...BODY, "  }", "}", "export default dispatch(Orders);"], "pages/api/orders.ts", 2],
    ["a function that is not exported", "GET /api/orders", ["function GET(req, res) {", ...BODY, "}", "export default handle;"], "pages/api/orders.ts"],
    ["an annotation with another name", "GET /orders", ["class Orders {", "  @Get('/orders')", "  @HttpPost('/orders')", "  handle(@Req() req) {", ...BODY, "  }", "}"], "src/a.ts", 2],
    ["an annotation for all", "GET /orders", ["class Orders {", "  @RequestMapping(\"/orders\")", "  @GetMapping(\"/orders\")", "  public void handle(HttpServletRequest req) {", "    if (isWrite(req.getMethod())) return create(req);", "    list(req);", "  }", "}"], "src/A.java", 2],
  ])("stops at it: %s", async (_, locator, lines, path, first) => {
    expect(await of(locator, lines, path, first)).toEqual([]);
  });

  it("is read in time where many stand below each other", async () => {
    const ifs = Array.from({ length: 3_000 }, (_, i) => `  if (isWrite(req.method, ${i}) || WRITES.includes(req.method)) return create(req);`);
    const lines = ["const WRITES = ['POST'];", "app.get('/orders', (req, res) => {", ...ifs, "  list(req);", "});"];
    const repo = codeRepo(s, { "src/a.ts": lines, ...SHOP });
    const start = performance.now();
    const from = await repo.node("endpoint", "GET /orders", `src/a.ts:2-${lines.length}`);
    expect(await repo.link("call", from, await repo.node("function", "src/shop.ts#list", "src/shop.ts:5"), `src/a.ts:${lines.length - 1}`)).toBe(OK);
    expect(performance.now() - start).toBeLessThan(1_500);
  });

  it.each<[string, (n: number) => string[]]>([
    ["many blocks have a list of the same name", (n) => Array.from({ length: n }, () => "    { const W = ['POST']; if (W.includes(req.method)) return x(); }")],
    ["much stands in front of the function", (n) => Array.from({ length: n }, () => "    if (!check(req.method)) return null;")],
  ])("is read in time where %s (R515)", async (_, body) => {
    const n = 4_000;
    const lines = ["class Orders {", `  x = [${Array.from({ length: n }, (_, i) => i).join(", ")}]`, "  @Get('/orders')", "  handle(@Req() req) {", ...body(n), "    list(req);", "  }", "}"];
    const repo = codeRepo(s, { "src/a.ts": lines, ...SHOP });
    const start = performance.now();
    const from = await repo.node("endpoint", "GET /orders", `src/a.ts:3-${lines.length - 1}`);
    expect(await repo.link("call", from, await repo.node("function", "src/shop.ts#list", "src/shop.ts:5"), `src/a.ts:${lines.length - 2}`)).toBe(OK);
    expect(performance.now() - start).toBeLessThan(1_500);
  });

  it("is read in time where a list is given away many times", async () => {
    const lines = ["const WRITES = ['POST'];", "app.all('/orders', (req, res) => {", ...Array.from({ length: 30_000 }, () => "  res.json(WRITES);"), "  if (WRITES.includes(req.method)) return create(req);", "  list(req);", "});"];
    const repo = codeRepo(s, { "src/a.ts": lines, ...SHOP });
    const start = performance.now();
    const from = await repo.node("endpoint", "GET /orders", `src/a.ts:2-${lines.length}`);
    expect(await repo.link("call", from, await repo.node("function", "src/shop.ts#list", "src/shop.ts:5"), `src/a.ts:${lines.length - 1}`)).toBe(OK);
    expect(performance.now() - start).toBeLessThan(1_500);
  });

  it("leaves out what the condition decides", async () => {
    const lines = ["app.get('/orders', (req, res) => {", "  if (isWrite(req.method)) {", "    create(req);", "  } else {", "    charge(req);", "  }", "  isWrite(req.method) && ship(req);", "  if (req.method === 'POST') return purge(req);", "  list(req);", "});"];
    expect(await of("GET /orders", lines)).toEqual(["list"]);
  });
});

describe("a condition that is not read (R416)", () => {
  const inHandler = (...body: string[]): string[] => ["export default async function handler(req, res) {", ...body.map((l) => `  ${l}`), "}"];
  const inConsumer = (...body: string[]): string[] => ["function consume(msg) {", ...body.map((l) => `  ${l}`), "}"];

  it.each<[string, string[], string[]]>([
    ["what it changes first", inHandler("if (nameOf(req.method) === 'POST') {", "  create(req);", "}", "list(req);"), ["list"]],
    ["what it changes first, and leaves", inHandler("if (nameOf(req.method) === 'POST') return create(req);", "list(req);"), []],
    ["both branches", inHandler("if (nameOf(req.method) === 'post') {", "  create(req);", "} else {", "  list(req);", "}", "audit(req);"), ["audit"]],
    ["a constant", inHandler("audit(req);", "if (req.method === POST) return create(req);", "list(req);"), ["audit"]],
    ["a list with a name", inHandler("if (WRITES.has(req.method)) create(req);", "else list(req);"), []],
    ["a comparison with a name", inHandler("const isPost = req.method === 'POST';", "if (isPost) create(req);", "list(req);"), ["list"]],
    ["a comparison with a name, turned round", inHandler("const isPost = req.method === 'POST';", "if (!isPost) return list(req);", "create(req);"), []],
    ["a choice", inHandler("const isPost = req.method === 'POST';", "return isPost ? create(req) : list(req);"), []],
    ["a choice by a function", inHandler("audit(req);", "return isWrite(req.method) ? create(req) : list(req);"), ["audit"]],
    ["`&&` and `||`", inHandler("nameOf(req.method) === 'POST' && create(req);", "WRITES.has(req.method) || purge(req);", "list(req);"), ["list"]],
    ["`switch`", inHandler("switch (nameOf(req.method)) {", "  case 'POST':", "    create(req);", "    break;", "  default:", "    list(req);", "}", "audit(req);"), ["audit"]],
    ["`switch` with the conditions in it", inHandler("switch (true) {", "  case req.method === 'POST':", "    create(req);", "    break;", "  default:", "    list(req);", "}", "audit(req);"), ["audit"]],
    ["one of two things", inHandler("if (req.ok || nameOf(req.method) === 'POST') create(req);", "list(req);"), ["list"]],
  ])("of a method: %s", async (_, lines, calls) => {
    expect(await calledFrom("endpoint", "GET /api/orders", "pages/api/orders.ts", lines, 1)).toEqual(calls);
  });

  it.each<[string, string[], string[]]>([
    ["the method with another name", inHandler("const verb = req.method;", "if (verb === 'POST') return create(req);", "list(req);"), ["list"]],
    ["the method with a type", inHandler("const verb: string | undefined = req.method;", "if (verb === 'POST') return create(req);", "list(req);"), ["list"]],
    ["the method out of the request", inHandler("const { method: verb, body } = req;", "if (verb === 'POST') return create(body);", "list(req);"), ["list"]],
    ["a method that is missing", inHandler("if (!req.method) return audit(req);", "list(req);"), ["list"]],
    ["a method that is there", inHandler("if (req.method && req.ok) return audit(req);", "list(req);"), ["audit", "list"]],
    ["the kind of the value", inHandler("if (typeof req.method !== 'string') return audit(req);", "list(req);"), ["audit", "list"]],
    ["another value with that name", inHandler("if (order.payment.method === 'card') charge(req);", "else refund(req);", "list(req);"), ["charge", "refund", "list"]],
    ["another value with that name, by itself", inHandler("const { method } = req.body;", "if (method === 'card') charge(req);", "else refund(req);", "list(req);"), ["charge", "refund", "list"]],
    ["what a call for the method gives", inHandler("const order = await read(req.method, req.body);", "if (!order) return audit(req);", "list(req);"), ["audit", "list"]],
    ["a name of another function", ["function other(req) {", "  const kind = req.method === 'POST';", "}", ...inHandler("if (kind) audit(req);", "list(req);")], ["audit", "list"]],
  ])("is not what is read of the method: %s", async (_, lines, calls) => {
    expect(await calledFrom("endpoint", "GET /api/orders", "pages/api/orders.ts", lines, 1)).toEqual(calls);
  });

  it.each<[string, string[], string, string[]]>([
    ["behind one that leaves for the rest", inConsumer("if (msg.action !== 'paid' && msg.action !== 'shipped') return;", "audit(msg);", "if (msg.action === 'shipped') {", "  ship(msg);", "}"), "if (", ["audit"]],
    ["behind a list that leaves for the rest", inConsumer("if (!['paid', 'shipped'].includes(msg.action)) return;", "audit(msg);", "if (msg.action === 'shipped') ship(msg);", "else charge(msg);"), "if (", ["charge", "audit"]],
    ["in the branch of both", inConsumer("if (msg.action === 'paid' || msg.action === 'shipped') {", "  audit(msg);", "  if (msg.action === 'shipped') ship(msg);", "}"), "if (", ["audit"]],
    ["in the `case` of both", inConsumer("switch (msg.action) {", "  case 'paid':", "  case 'shipped':", "    audit(msg);", "    if (msg.action === 'shipped') ship(msg);", "    if (msg.action === 'paid') charge(msg);", "    break;", "}"), "case 'paid'", ["charge", "audit"]],
    ["in a choice", inConsumer("if (msg.action !== 'paid' && msg.action !== 'shipped') return;", "msg.action === 'shipped' ? ship(msg) : charge(msg);"), "if (", ["charge"]],
    ["below the line where it begins", inConsumer("const { action } = msg;", "if (action !== 'paid') {", "  ship(msg);", "} else {", "  charge(msg);", "}"), "const {", ["charge"]],
    ["below the line where it begins, without `;`", inConsumer("const { action } = msg", "if (action !== 'paid') {", "  ship(msg)", "}", "audit(msg)"), "const {", ["audit"]],
    ["two lines below", inConsumer("const action = msg.action;", "let total = 0;", "if (action !== 'paid') {", "  ship(msg);", "}", "charge(msg);"), "let total", ["charge"]],
    ["behind the branch of another name", inConsumer("if (msg.action === 'cancel') {", "  refund(msg);", "}", "else if (msg.action !== 'paid') {", "  ship(msg);", "}", "charge(msg);"), "}", ["charge"]],
    ["below the line where it begins, and nothing else", inConsumer("const { action } = msg;", "if (action !== 'paid') {", "  ship(msg);", "}"), "const {", []],
    ["a constant", inConsumer("if (msg.action !== 'paid' && msg.action !== SHIPPED) return;", "audit(msg);", "if (msg.action === SHIPPED) ship(msg);"), "if (", ["audit"]],
    ["a comparison with a name", inConsumer("if (msg.action !== 'paid' && msg.action !== 'shipped') return;", "const isShipped = msg.action === 'shipped';", "if (isShipped) return ship(msg);", "charge(msg);"), "if (", []],
    ["the same value with another name", inConsumer("if (msg.action !== 'paid' && msg.action !== 'shipped') return;", "const { action } = msg;", "if (action === 'shipped') ship(msg);", "charge(msg);"), "if (", ["charge"]],
  ])("of an action, %s", async (_, lines, first, calls) => {
    expect(await calledFrom("queue_action", "action:paid", "src/a.ts", lines, lines.findIndex((l) => l.trim().startsWith(first)) + 1)).toEqual(calls);
  });

  it.each<[string, string[], string, string[]]>([
    ["another value with that name", inConsumer("if (msg.action !== 'paid') return;", "if (order.action === 'shipped') ship(msg);", "charge(msg);"), "if (", ["charge", "ship"]],
    ["a value that is there", inConsumer("if (!msg.action) return audit(msg);", "if (msg.action !== 'paid') return;", "if (msg.action && msg.ok) charge(msg);"), "if (msg.action !==", ["charge"]],
    ["a constant with the name", inConsumer("if (msg.action === ACTIONS.paid) {", "  charge(msg);", "} else {", "  ship(msg);", "}"), "if (", ["charge"]],
    ["the text in a registration by a call", ["queue.process('paid', (msg) => {", "  if (msg.status === 'paid') return audit(msg);", "  charge(msg);", "});"], "queue.", ["charge", "audit"]],
  ])("is not what is read of the action: %s", async (_, lines, first, calls) => {
    expect(await calledFrom("queue_action", "action:paid", "src/a.ts", lines, lines.findIndex((l) => l.trim().startsWith(first)) + 1)).toEqual(calls);
  });

  it("a router that a file exports runs only the handler of the method", async () => {
    const lines = ["export default nc()", "  .get((req, res) => {", "    list(req);", "  })", "  .post((req, res) => {", "    create(req);", "  });"];
    expect(await calledFrom("endpoint", "GET /api/orders", "pages/api/orders.ts", lines, 1)).toEqual(["list"]);
  });

  it.each([
    ["a call", "export default withSession(", ");"],
    ["a call that a call gives", "export default compose(auth)(", ");"],
    ["brackets", "export default (", ");"],
    ["two calls, below another argument", "export default withLog('orders', withSession(", "));"],
    ["a name", "const handler = withAuth(", ");\nexport default handler;"],
    ["an object", "export default { config, handler:", "};"],
    ["more brackets than are read (R515)", `export default ${"wrap(".repeat(120)}`, `${")".repeat(120)};`],
    ["`module.exports`, below a function without `;`", "const noop = () => {}\nmodule.exports = wrap(", ")"],
  ])("so does one in %s", async (_, head, end) => {
    const own = [["get", "list"], ["post", "create"], ["delete", "purge"]].flatMap(([method, name]) => [`    .${method}(async (req, res) => {`, `      ${name}(req);`, "    })"]);
    const lines = [...head.split("\n"), "  nc()", ...own, ...end.split("\n")];
    const first = lines.indexOf("  nc()");
    for (const [method, name] of [["GET", "list"], ["POST", "create"], ["DELETE", "purge"]] as const) expect.soft([method, await calledFrom("endpoint", `${method} /api/orders`, "pages/api/orders.ts", lines, first)]).toEqual([method, [name]]);
  });

  it("a call named like another method in a method of Java is none of a router", async () => {
    const lines = ["class Orders {", "  @GetMapping(\"/orders\")", "  List<Order> orders(String q) throws IOException {", "    return client.post(URL, audit(q));", "  }", "}"];
    const repo = codeRepo(s, { "src/Orders.java": lines, "src/Audit.java": ["class Audit {", "  static String audit(String q) { return q; }", "}"] });
    const start = await repo.node("endpoint", "GET /orders", "src/Orders.java:2-5");
    expect(await repo.link("call", start, await repo.node("function", "src/Audit.java#audit", "src/Audit.java:2"), "src/Orders.java:4")).toBe(OK);
  });

  it("a call that the registration of the method is given is none of a router", async () => {
    const repo = codeRepo(s, { "src/a.ts": ["app.post('/orders', cache.delete(create));"], ...SHOP });
    const start = await repo.node("endpoint", "POST /orders", "src/a.ts:1");
    expect(await repo.link("register", start, await repo.node("function", "src/shop.ts#create", `src/shop.ts:${FNS.indexOf("create") + 1}`))).toBe(OK);
  });

  it("a send in a branch for another action is none of it", async () => {
    const lines = inConsumer("if (!['paid', 'shipped'].includes(msg.action)) return;", "if (msg.action === 'shipped') {", "  await queue.add('mail', msg);", "}");
    const repo = codeRepo(s, { "src/a.ts": lines, ...SHOP });
    for (const [action, said] of [["paid", "evidence_outside_from"], ["shipped", OK]] as const) {
      const start = await repo.node("queue_action", `action:${action}`, `src/a.ts:2-${lines.length}`);
      const send = await repo.node("send", `send:action:mail@src/a.ts#action:${action}`, "src/a.ts:4");
      expect.soft([action, start.verdict, send.verdict]).toEqual([action, { confirmed: true }, { confirmed: true }]);
      expect.soft([action, await repo.link("contain", start, send)]).toEqual([action, said]);
    }
  });
});

describe("the end of what begins on a line (R358)", () => {
  it.each<[string, string, string, string[], number, string[]]>([
    ["an entry that calls something", "src/a.ts", "api.pay", ["export const api = {", "  pay: wrap(ship),", "  undo: wrap(refund),", "};"], 2, ["ship"]],
    ["an entry that is a name", "src/a.ts", "api.pay", ["export const api = {", "  pay: ship,", "  undo: refund,", "};"], 2, ["ship"]],
    ["an entry in short", "src/a.ts", "api.pay", ["export const api = {", "  pay,", "  undo: wrap(refund),", "};"], 2, []],
    ["a field without a value", "src/a.ts", "A.pay", ["class A {", "  pay: Handler;", "  undo = refund;", "}"], 2, []],
    ["a value that is never null, in Kotlin", "src/a.kt", "pay", ["fun pay(t: String) = ship()!!", "fun undo() = refund()"], 1, ["ship"]],
    ["a cast to a type that may be null", "src/a.kt", "pay", ["fun pay(t: String) = ship() as Order?", "fun undo() = refund()"], 1, ["ship"]],
    ["a result that may be null, without a body", "src/a.kt", "A.pay", ["abstract class A {", "  abstract fun pay(): Order?", "  fun undo() = refund()", "}"], 2, []],
    ["a getter below its name", "src/a.kt", "A.pay", ["class A {", "  val pay: Int", "    get() = ship()", "  val undo: Int", "    get() = refund()", "}"], 2, ["ship"]],
    ["a getter with a body", "src/a.kt", "A.pay", ["class A {", "  var pay: Int = 1", "    get() {", "      return ship()", "    }", "    set(value) {", "      charge(value)", "    }", "  val undo = refund()", "}"], 2, ["charge", "ship"]],
  ])("%s", async (_, path, symbol, lines, first, calls) => {
    expect(await calledFrom("function", `${path}#${symbol}`, path, lines, first)).toEqual(calls);
  });
});
