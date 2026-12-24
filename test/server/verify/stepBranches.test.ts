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
    ["`else if` calls what every object has with another name", ["if (x.action !== 'paid') {", "  ship(x);", "} else if (x.action.toString('cancel')) {", "  charge(x);", "}"], ["charge"]],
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
