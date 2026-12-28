import { describe, expect, it } from "vitest";
import { afterReturnType, firstTokenAt, scanText, type Scan } from "../../../src/server/verify/codeScan";
import { exportsAs } from "../../../src/server/verify/exports";
import { madeIn } from "../../../src/server/verify/scopes";
import { passesUse } from "../../../src/server/verify/socketEvents";
import { isReplaced, means, variableOf } from "../../../src/server/verify/variables";

// R335, R344 (2-12): the pieces that tell which variable a name means, what a file exports, and what an event passes.

const scanOf = (lines: string[]): Scan => scanText(lines.join("\n"), "js");
/** The first token of the only line that holds the mark. */
const tokenOf = (lines: string[], mark: string): number => {
  const at = lines.flatMap((l, i) => (l.includes(mark) ? [i + 1] : []));
  expect(at).toHaveLength(1);
  return firstTokenAt(scanOf(lines).tokens, at[0]!);
};

describe("the names that make a variable (R346)", () => {
  const madeBy = (text: string): string[] => {
    const scan = scanOf([text]);
    return scan.tokens.flatMap((t, i) => (typeof madeIn(scan, i) === "number" ? [t.text] : []));
  };

  it.each<[string, string[]]>([
    ["const a = b\n(c), d = 1", ["a", "d"]],
    ["const a = b\n[c], d = 1", ["a", "d"]],
    ["const a = b\n+ c, d = 1", ["a", "d"]],
    ["const a = b +\nc, d = 1", ["a", "d"]],
    ["const a = b\nin c, d = 1", ["a", "d"]],
    ["const a = b\ninstanceof C, d = 1", ["a", "d"]],
    ["const a = b\nas C, d = 1", ["a", "d"]],
    ["const a = b\nsatisfies C, d = 1", ["a", "d"]],
    ["function a<const T>(b) {}", ["a", "b"]],
    ["const a = (b): C => {}", ["a", "b"]],
    ["const a = (b): C | D => {}", ["a", "b"]],
    ["const a = (b): c.D => {}", ["a", "b"]],
    ["const a = (b): b is D => {}", ["a", "b"]],
    ["const a = (b): typeof c => {}", ["a", "b"]],
    ["const a = (b): keyof C => {}", ["a", "b"]],
    ["const a = b ? (c) : d => {}", ["a", "d"]],
    ["const a = async b => {}", ["a", "b"]],
    ["const a = b\nlog(c), d", ["a"]],
    ["const a = 'b'\nlog(c), d", ["a"]],
    ["const a = b()\nlog(c), d", ["a"]],
    ["let a: Map<B, C>\nlog(c), d", ["a"]],
    ["let a: Map<B, C>, d", ["a", "d"]],
    ["let a; log(c), d", ["a"]],
    ["const a = [b] as const\nc = 1", ["a"]],
    ["function a() {}", ["a"]],
    ["log(); function a() {}", ["a"]],
    ["log()\nfunction a() {}", ["a"]],
    ["{ function a() {} }", ["a"]],
    ["let b: Map<C>\nfunction a() {}", ["b", "a"]],
    ["export default function a() {}", ["a"]],
    ["async function a() {}", ["a"]],
    ["function* a() {}", ["a"]],
    ["class A extends B {}", ["A"]],
    ["(function a() {})", []],
    ["[function a() {}]", []],
    ["b = function a() {}", []],
    ["return function a() {}", []],
    ["log\nfunction a() {}", ["a"]],
    ["b = async function a() {}", []],
    ["b = class A {}", []],
    ["b = class extends A {}", []],
    ["({ a: log(b) })", []],
    ["({ a: on ? log(b) : c })", []],
    ["promise.catch(a)", []],
    ["try { log() } catch (a) { log() }", ["a"]],
    ["try { log() } catch ({ message: a }) { log() }", ["a"]],
  ])("%s", (text, names) => {
    expect(madeBy(text)).toEqual(names);
  });

  it.each(["await", "case", "delete", "in", "instanceof", "new", "of", "return", "throw", "typeof", "void", "yield"])("a function behind `%s` is a value", (word) => {
    expect(madeBy(`${word} function a() {}`)).toEqual([]);
  });
});

describe("a return type (R346)", () => {
  const ends = (text: string, end: "{" | "=>" = "{"): boolean => {
    const { tokens, ...scan } = scanOf([`${text} ${end} END`]);
    return afterReturnType({ tokens, ...scan }, 0, end) === tokens.length - 2;
  };

  it.each([
    "", ": void", ": a is B", ": asserts a is B", ": keyof T", ": typeof a", ": readonly string[]", ": unique symbol", ": import('x').A", ": A | { b: c }", ": A & { b: c }", ": a is { b: c }",
    ": () => { a: b }", ": abstract new () => A", ": 'a' | 'b'", ": (A | B)[]", ": Promise<{ a: b }>", ": { a: b }",
  ])("goes up to the body: `%s`", (type) => {
    expect(ends(type)).toBe(true);
  });

  it.each([": void\nif (on)", ": 'x'\nif (on)", ": { a: b }\nlog", ": (A)\nlog", ": A, B", ": A; B", ": A ? B", ": log(b)", ": 'x'(b)", ": A < B"])("ends before: `%s`", (type) => {
    expect(ends(type)).toBe(false);
  });

  it("goes up to the arrow", () => {
    expect(ends(": A | { b: c }", "=>")).toBe(true);
    expect(ends("", "=>")).toBe(true);
    expect(ends(": x\nlog", "=>")).toBe(false);
  });
});

describe("the variable that a name means (R344)", () => {
  const REQUIRE = "const orders = require('./orders');";
  const USE = "router.use(orders);";
  const isMeant = (...lines: string[]): boolean => means(scanOf(lines), "orders", tokenOf(lines, "require("), tokenOf(lines, USE));

  it.each<[string, string[]]>([
    ["beside it", [REQUIRE, USE]],
    ["in a block below", [REQUIRE, "if (on) {", "for (const o of list) {", USE, "}", "}"]],
    ["in a function with other names", [REQUIRE, "function build(router, { orders: a }) {", USE, "}"]],
    ["in a function whose parameter begins as a member of that name", [REQUIRE, "function build(router, a = shop.orders) {", USE, "}"]],
    ["in a loop over it", [REQUIRE, "for (const o of orders) {", USE, "}"]],
    ["in a condition on it", [REQUIRE, "if (orders) {", USE, "}"]],
    ["in a condition that chooses it", [REQUIRE, "if (on ? log(orders) : other) {", USE, "}"]],
    ["below a statement that chooses it", [REQUIRE, "const all = on ? log(orders) : other;", "if (all) {", USE, "}"]],
    ["in a function that begins with it", [REQUIRE, "function build(router, list = [orders], { [orders.name]: a, b = orders }, c: typeof orders) {", USE, "}"]],
    ["in a loop over what it holds", [REQUIRE, "for await (const o of orders.list) {", USE, "}"]],
    ["in a branch that is chosen by it", [REQUIRE, "switch (a) {", "case is(orders): {", USE, "}", "}"]],
    ["in a condition below a function without a body", [REQUIRE, "declare function log(orders: Orders): void", "if (on) {", USE, "}"]],
    ["in a condition below a choice", [REQUIRE, "const name = on ? log(orders) : 'x'", "if (on) {", USE, "}"]],
    ["in a block below a call", [REQUIRE, "log(orders)", "{", USE, "}"]],
    ["when a function beside it has its own", [REQUIRE, "function count(orders) {", "orders = 1;", "}", USE]],
    ["when it may change and does not", ["let orders = require('./orders');", USE]],
    ["when another one of a function may change", ["var orders = require('./orders');", "function count() {", "let orders = 0;", "orders = 1;", "}", USE]],
  ])("is the import %s", (_, lines) => {
    expect(isMeant(...lines)).toBe(true);
  });

  it.each<[string, string[]]>([
    ["in a function that gets one", [REQUIRE, "function build(router, orders) {", USE, "}"]],
    ["in a function that gets one and tells its type", [REQUIRE, "function build(router, orders): void {", USE, "}"]],
    ["in a function that gets one and gives an object", [REQUIRE, "function build(router, orders): { a: string } {", USE, "}"]],
    ["in a function that gets one and gives a function", [REQUIRE, "function build(router, orders): (a: { b: string }) => void {", USE, "}"]],
    ["in an arrow function that gets one and tells its type", [REQUIRE, "const build = (router, orders): { a: string } | null => {", USE, "};"]],
    ["in an arrow function that gets one", [REQUIRE, "const build = (router, orders) => {", USE, "};"]],
    ["in an arrow function that gets only one", [REQUIRE, "list.map(orders => {", USE, "});"]],
    ["in a function that gets one and promises an object", [REQUIRE, "async function build(router, orders): Promise<{ ok: boolean }> {", USE, "}"]],
    ["in a method that gets one", [REQUIRE, "class S {", "name = 'a'", "build(orders) {", USE, "}", "}"]],
    ["in a method that gets one and tells its type", [REQUIRE, "class S {", "name = 'a'", "build(orders): void {", USE, "}", "}"]],
    ["in a method with types that gets one", [REQUIRE, "class S {", "public async build<T>(orders: T, a = 1): Promise<void> {", USE, "}", "}"]],
    ["in a constructor that keeps one", [REQUIRE, "class S {", "constructor(@Inject('a') private readonly orders: Router) {", USE, "}", "}"]],
    ["in a constructor that gets a marked one", [REQUIRE, "class S {", "constructor(@Routes orders: Router) {", USE, "}", "}"]],
    ["in a function with types that gets one", [REQUIRE, "export default function build<T>(orders: T) {", USE, "}"]],
    ["in a generator that gets one", [REQUIRE, "function* build(orders) {", USE, "}"]],
    ["in a setter that gets one", [REQUIRE, "const s = {", "'a b'(orders) {", USE, "},", "};"]],
    ["in a function that may get one", [REQUIRE, "function build(router, orders?: Router) {", USE, "}"]],
    ["in a function that takes one out of an object", [REQUIRE, "function build({ router, list: [orders] }) {", USE, "}"]],
    ["in a function that takes the rest as one", [REQUIRE, "function build(router, ...orders) {", USE, "}"]],
    ["in a block of a function that gets one", [REQUIRE, "function build(router, orders) {", "if (on) {", USE, "}", "}"]],
    ["in a loop that gives one", [REQUIRE, "for (const orders of versions) {", USE, "}"]],
    ["in a loop that takes one out of a list", [REQUIRE, "for (const [, orders] of versions) {", USE, "}"]],
    ["in a catch", [REQUIRE, "try {} catch (orders) {", USE, "}"]],
    ["in a block that declares one", [REQUIRE, "{", "const orders = Router();", USE, "}"]],
    ["in a block that takes one out of an object", [REQUIRE, "{", "const { list: { orders } } = parts;", USE, "}"]],
    ["in a function that declares one deeper", [REQUIRE, "function build(router) {", "if (on) {", "try {", "var orders = Router();", "} finally {}", "}", USE, "}"]],
    ["in a function that declares one of many", [REQUIRE, "function build(router) {", "let a, orders;", "if (on) {", "orders = Router();", "}", USE, "}"]],
    ["in a block with a function of the name", [REQUIRE, "{", "function orders() {}", USE, "}"]],
    ["in a block with a generator of the name", [REQUIRE, "{", "function* orders() {}", USE, "}"]],
    ["in a block with a class of the name", [REQUIRE, "{", "class orders {}", USE, "}"]],
    ["beside the function that imports it", ["function load() {", REQUIRE, "}", USE]],
    ["when it changes", ["let orders = require('./orders');", "orders = Router();", USE]],
    ["when a function changes it", ["let orders = require('./orders');", "function reset() {", "orders = Router();", "}", USE]],
    ["when it is made again", ["var orders = require('./orders');", "var orders = Router();", USE]],
  ])("is not the import %s", (_, lines) => {
    expect(isMeant(...lines)).toBe(false);
  });
});

describe("a variable that gets another value (R335, R344)", () => {
  const HEAD = ["let router = Router();", "router.use(guard);"];
  const replaced = (...lines: string[]): boolean => {
    const all = [...HEAD, ...lines, "router.get(route);"];
    return isReplaced(scanOf(all), "router", tokenOf(all, "router.use(guard)"), tokenOf(all, "router.get(route)"));
  };

  it.each(["router = Router();", "router ||= Router();", "(router) = Router();", "[router] = build();", "[...router] = build();", "({ a: [router] } = build());", "for (router of versions) log();", "if (on) [router] = build();", "if (on) log(); else [router] = build();", "var [router] = build();", "function* g() { yield [router] = build(); }", "switch (a) { case [router] = build(): }", "throw [router] = build();", "for (const a of [router] = build()) log();", "for (const a in [router] = build()) log();", "do [router] = build(); while (on)", "() => { return [router] = build(); }",
    "switch (a) { case 1: { if (router) { router = Router(); } } }", "on ? log?.(router) : x => { router = Router(); };", "on ? (router) : x => { router = Router(); };", "var { router } = build();", "this.a = router = Router();", "(<any>router) = Router();", "[a.b, router] = build();", "for ([router] of versions) log();",
    "if (on) { const { base = router } = opts; router = Router(); }", "if (on) { const [base = router] = opts; router = Router(); }", "if (on) { const { [router.name]: base } = opts; router = Router(); }",
    "versions.forEach((v, i, all, old = router) => { router = Router(); });", "versions.forEach((old: typeof router) => { router = Router(); });", "versions.forEach(({ a = { router } }) => { router = Router(); });",
    "for await (const p of router.plugins) { router = Router(); }", "switch (a) { case is(router): { router = Router(); } }", "function reset() { router = Router(); }"])("is replaced by %s", (line) => {
    expect(replaced(line)).toBe(true);
  });

  it.each([
    "names[router] = 1;", "names['a'][router] = 1;", "log(router);", "router.name = 'a';", "shop.router = router;", "for (const router of versions) log();", "for (let router of versions) log();",
    "function open(router = Router()) {}", "function open(router) { router = Router(); }", "exports.open = function () { var router = Router(); };", "if (router === other) log();", "const f = (router) => log();", "versions.forEach((router): void => { router = 1; });", "log({ a: { m(router) { router = 1; } } });", "log([{ m(router) { router = 1; } }]);", "() => { return { m(router) { router = 1; } }; };", "export default { m(router) { router = 1; } };", "log(on ? null : { m(router) { router = 1; } });", "log([on ? null : { m(router) { router = 1; } }]);", "versions.forEach(async (router): Promise<void> => { router = 1; });", "() => { return (router): void => { router = 1; }; };", "for (const router of versions) log();", "for (let router of versions) log();", "on ? (router) => { router = 1; } : log;", "this.#router = router;", "const f = ({ router: a } = {}) => a;", "({ a = router } = opts);", "const f = (router = Router()) => log(router);",
    "async function boot(router: Router): Promise<{ ok: boolean }> { router = wrap(router); }", "wrap(function (router) { var router = Router(); });", "class S { static { var router = Router(); } }", "namespace shop { var router = Router(); }",
  ])("is not replaced by %s", (line) => {
    expect(replaced(line)).toBe(false);
  });

  it.each([
    ["const name = on ? log(router) : 'x'", "if (on) {", "router = Router()", "}"],
    ["log(router)", "{", "router = Router()", "}"],
    ["function f(): Promise<A> {", "log(router)", "{", "router = Router()", "}", "}"],
    ["switch (a) { case 1: {", "log(router)", "{", "router = Router()", "}", "} }"],
    ["switch (a) { default: {", "log(router)", "{", "router = Router()", "}", "} }"],
    ["outer: {", "log(router)", "{", "router = Router()", "}", "}"],
    ["log(); {", "log(router)", "{", "router = Router()", "}", "}"],
    ["promise.catch(router)", "{", "router = Router()", "}"],
    ["list.map(a => {", "log(router)", "{", "router = Router()", "}", "});"],
    ["declare function log(router: Router): void", "if (on) {", "router = Router()", "}"],
  ])("is replaced in a block below `%s`", (...lines) => {
    expect(replaced(...lines)).toBe(true);
  });

  it("is seen in its whole function when it is a `var`", () => {
    const wrapped = (...lines: string[]): boolean => {
      const all = ["module.exports = wrap(function (router) {", "router.use(guard);", ...lines, "router.get(route);", "});"];
      return isReplaced(scanOf(all), "router", tokenOf(all, "router.use(guard)"), tokenOf(all, "router.get(route)"));
    };
    expect(wrapped("var router = Router();")).toBe(true);
    expect(wrapped("if (on) { for (var router of versions) log(); }")).toBe(true);
    expect(wrapped("deps.each(function () { var router = Router(); });")).toBe(false);
  });

  it("keeps the value of its only declaration", () => {
    const of = (...lines: string[]): unknown => variableOf(scanOf(lines), "router");
    expect(of("const base = Router();", "const router = base;")).toEqual({ block: -1, other: "base" });
    expect(of("const router: Router = express", "  .Router()")).toEqual({ block: -1, other: undefined });
    expect(of("var router = Router();")).toEqual({ block: -1, other: undefined });
    expect(of("var router = Router();", "var router = Router();")).toBeNull();
    expect(of("let router = Router();", "function reset() { router = Router(); }")).toBeNull();
    expect(of("function open(router) {}")).toBeNull();
  });
});

describe("what a file exports (R344)", () => {
  const all = (name: string, ...lines: string[]): (string | null)[] => exportsAs(scanOf(lines), name).map((e) => e.variable);

  it.each<[string, (string | null)[]]>([
    ["export default router;", ["router"]],
    ["export default router", ["router"]],
    ["export default router as Router;", ["router"]],
    ["export default createRouter();", [null]],
    ["export default router.area('/a');", [null]],
    ["export = router;", ["router"]],
    ["export { router as default };", ["router"]],
    ["export { a, router as default, b };", ["router"]],
    ["export { default } from './a';", [null]],
    ["module.exports = router;", ["router"]],
    ["exports = module.exports = router;", ["router"]],
    ["if (on) { module.exports = router }", ["router"]],
    ["module.exports = { router };", [null]],
    ["module.exports.default = router;", ["router"]],
    ["exports.default = router;", ["router"]],
    ["module.exports = router instanceof Hub ? a : b;", [null]],
    ["export default router in hubs ? a : b;", [null]],
    ["module.exports = router; module.exports.default = module.exports;", ["router"]],
    ["module.exports.default = module.exports.router;", [null]],
    ["module['exports'] = other;", ["other"]],
    ["module.exports &&= other;", [null]],
    ["(module.exports as any) = other;", [null]],
    ["(module).exports = other;", [null]],
    ["(module as any).exports = other;", [null]],
    ["module!.exports = other;", [null]],
    ["const m = module; m.exports = other;", [null]],
    ["log(m.exports);", []],
    ["[module.exports] = [other];", [null]],
    ["exports['default'] = other;", ["other"]],
    ["module.exports['default'] = other;", ["other"]],
    ["if (module.exports === router) log(module.exports);", []],
    ["module.exports.router = router;", []],
    ["module.exports = router satisfies Router;", ["router"]],
    ["exports['other'] = router;", []],
    ["module[name] = other;", []],
    ["stats.export = other;", []],
    ["export function log() {}", []],
    ["module.exports = router as express.Router<A>;", ["router"]],
    ["module.exports = router as any || other;", [null]],
    ["exports.router = router;", []],
    ["shop.exports = router;", [null]],
    ["shop.module.exports = router;", [null]],
    ["shop.exports.default = router;", []],
    ["const text = 'export default router;';", []],
    ["namespace a { export default router; }", []],
  ])("the main export of `%s`", (line, expected) => {
    expect(all("default", line)).toEqual(expected);
  });

  it.each<[string, (string | null)[]]>([
    ["export var orders = Router();", ["orders"]],
    ["export let orders = Router();", ["orders"]],
    ["export { router as orders }; exports.orders.limit = 1;", ["router"]],
    ["exports.orders = router;", [null]],
  ])("under a name: `%s`", (line, variables) => {
    expect(exportsAs(scanOf([line]), "orders").map((e) => e.variable)).toEqual(variables);
  });

  it("a name that is exported in two ways", () => {
    expect(exportsAs(scanOf(["export { router as orders };", "exports.orders = other;"]), "orders").map((e) => e.variable)).toEqual(["router", null]);
  });

  it("a named export", () => {
    expect(all("router", "export const router = Router();")).toEqual(["router"]);
    expect(all("orders", "export { router as orders };")).toEqual(["router"]);
    expect(all("orders", "export { router as orders } from './a';")).toEqual([null]);
    expect(all("router", "export { router as orders };", "export * from './a';", "namespace a { export const router = Router(); }")).toEqual([]);
  });

  it("all of them, below each other", () => {
    expect(all("default", "module.exports = a", "module.exports = b", "function c() {}")).toEqual(["a", "b"]);
  });
});

describe("the events that pass `.use(` (R335)", () => {
  const passes = (event: string, receiver: string, ...lines: string[]): boolean => passesUse("a.ts", lines, event, receiver);

  it.each(["disconnecting", "error", "newListener", "removeListener"])("what a socket tells itself does not: %s", (event) => {
    expect(passesUse("a.ts", ["socket.use(guard);"], `socket:${event}`, "socket")).toBe(false);
  });

  it("a message to a socket does, what a socket tells itself does not", () => {
    expect(passes("socket:order.updated", "socket", "socket.on('order.updated', save);")).toBe(true);
    for (const own of ["disconnect", "disconnecting", "error"]) expect(passes(`socket:${own}`, "socket", "")).toBe(false);
    expect(passes("GET /orders", "io", "")).toBe(true);
  });

  it.each([
    "wss.on('connection', join);", "wss.on('connect', join);", "function listen(wss: Server) {}", "function listen(wss?: socketio.Server) {}", "let wss!: Namespace;", "const wss = new Server(http);", "const wss: Hub = new socketio.Server(http);",
    "wss.once('connection', join);", "wss?.on<Hub>('connection', join);", "wss.use(log).on('connection', join);", "let wss: null | Server;", "const wss = app.get('io') as Server;", "const wss = getIo().of('/admin');",
    "import { Server as Hub } from 'socket.io'; const wss = new Hub(http);", "const { Server: Hub } = require('socket.io'); function listen(wss: Hub) {}", "const wss: Server<A, B> = make();", "const wss = hubs[0].of('/admin');", "const wss = new Server(http).of('/admin');", "wss.addListener('connection', join);", "const wss = new socketio.Server(http);", "const wss = <Server>app.get('io');", "const wss = await io.of('/admin');",
    `const wss = hub${".at".repeat(101)};`, `log(wss${".at".repeat(101)});`, `const wss: hub${".At".repeat(101)} = make();`,
    "const wss = io.of('/admin');", "const wss = socketio(http);", "const wss = require('socket.io')(http);",
  ])("only a connection to a server does: %s", (line) => {
    expect(passes("socket:order.updated", "wss", line)).toBe(false);
    expect(passes("socket:order.updated", "this.wss", line)).toBe(false);
    expect(passes("socket:connection", "wss", line)).toBe(true);
    expect(passes("socket:connect", "wss", line)).toBe(true);
  });

  it("the name `io` stands for a server", () => {
    expect(passes("socket:order.updated", "io", "io.on('order.updated', save);")).toBe(false);
    expect(passes("socket:order.updated", "this.io", "this.io.on('order.updated', save);")).toBe(false);
  });

  it.each(["wss.on('order.updated', save);", "function listen(wss: Socket) {}", "const wss = new Socket();", "const wss = require('./socket')(http);", "const wss: Socket = client;", "const wss = client as Socket;", "log(wss ? a : Server);", "function join(wss: Socket, io: Server) {}", "const wss = make(); const io = new Server();", "log(wss); const io = new Server();", "const wss = sockets.get(id)", "wss.emit('connection', a);", "wss.on(connection, join);"])("a socket is no server: %s", (line) => {
    expect(passes("socket:order.updated", "wss", line)).toBe(true);
  });

  it("nothing is said of a file that is not read for sure", () => {
    expect(passes("socket:order.updated", "socket", "const a = 'open;")).toBe(false);
  });
});
