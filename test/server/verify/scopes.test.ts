import { describe, expect, it } from "vitest";
import { firstTokenAt, scanText, type Scan } from "../../../src/server/verify/codeScan";
import { exportsAs } from "../../../src/server/verify/exports";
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

  it.each(["router = Router();", "router ||= Router();", "(router) = Router();", "[router] = build();", "[...router] = build();", "({ a: [router] } = build());", "for (router of versions) log();", "if (on) [router] = build();", "if (on) log(); else [router] = build();", "var [router] = build();", "var { router } = build();", "function reset() { router = Router(); }"])("is replaced by %s", (line) => {
    expect(replaced(line)).toBe(true);
  });

  it.each([
    "names[router] = 1;", "names['a'][router] = 1;", "log(router);", "router.name = 'a';", "shop.router = router;", "for (const router of versions) log();", "for (let router of versions) log();",
    "function open(router = Router()) {}", "function open(router) { router = Router(); }", "exports.open = function () { var router = Router(); };", "if (router === other) log();", "const f = (router) => log();",
  ])("is not replaced by %s", (line) => {
    expect(replaced(line)).toBe(false);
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
    ["exports.router = router;", []],
    ["shop.exports = router;", []],
    ["shop.module.exports = router;", []],
    ["shop.exports.default = router;", []],
    ["const text = 'export default router;';", []],
    ["namespace a { export default router; }", []],
  ])("the main export of `%s`", (line, expected) => {
    expect(all("default", line)).toEqual(expected);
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

  it("a message to a socket does, what a socket tells itself does not", () => {
    expect(passes("socket:order.updated", "socket", "socket.on('order.updated', save);")).toBe(true);
    for (const own of ["disconnect", "disconnecting", "error"]) expect(passes(`socket:${own}`, "socket", "")).toBe(false);
    expect(passes("GET /orders", "io", "")).toBe(true);
  });

  it.each([
    "wss.on('connection', join);", "wss.on('connect', join);", "function listen(wss: Server) {}", "function listen(wss?: socketio.Server) {}", "let wss!: Namespace;", "const wss = new Server(http);", "const wss: Hub = new socketio.Server(http);",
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

  it.each(["wss.on('order.updated', save);", "function listen(wss: Socket) {}", "const wss = new Socket();", "const wss = require('./socket')(http);", "const wss: Socket = client;", "log(wss ? a : Server);"])("a socket is no server: %s", (line) => {
    expect(passes("socket:order.updated", "wss", line)).toBe(true);
  });

  it("nothing is said of a file that is not read for sure", () => {
    expect(passes("socket:order.updated", "socket", "const a = 'open;")).toBe(false);
  });
});
