import { afterAll, describe, expect, it } from "vitest";
import { codeRepo } from "../../helpers/codeRepo";
import { scratch } from "../../helpers/scratch";

// R358, R359, R362, R363 (R-1): where a statement and a body end, what a call can lead to, and what a file of a screen is.

const s = scratch();
afterAll(() => s.cleanup());

const OK = "confirmed";
const OUTSIDE = "evidence_outside_from";
const NONE = "string_missing";
const SHOP = { "src/shop.ts": ["export function refund(id) {}", "export function charge(m) {}", "export function track() {}", "export function createOrder() {}"] };

describe("the end of a registration without a body (R358)", () => {
  const LOG = ["", "export async function logRefund(id) {", "  await refund(id)", "}"];

  it.each([
    ["no semicolon", ["router.post('/orders', createOrder)", ...LOG]],
    ["a comment behind it", ["router.post('/orders', createOrder); // v1", ...LOG]],
    ["a semicolon", ["router.post('/orders', createOrder);", ...LOG]],
    ["several lines without a semicolon", ["router.post(", "  '/orders',", "  createOrder,", ")", ...LOG]],
  ])("the calls below are not those of a registration with %s", async (_, lines) => {
    const repo = codeRepo(s, { "src/a.ts": lines, ...SHOP });
    const at = lines.findIndex((l) => l.includes("refund(id)")) + 1;
    const start = await repo.node("endpoint", "POST /orders", `src/a.ts:1-${lines.length}`);
    expect.soft(await repo.link("call", start, await repo.node("function", "src/shop.ts#refund", "src/shop.ts:1"), `src/a.ts:${at}`)).toBe(OUTSIDE);
    expect.soft(await repo.link("register", start, await repo.node("function", "src/a.ts#logRefund", `src/a.ts:${at - 1}-${at + 1}`))).toBe("not_in_registration");
    expect.soft(await repo.link("register", start, await repo.node("function", "src/shop.ts#createOrder", "src/shop.ts:4"))).toBe(OK);
  });

  it("the calls of an entry of a table are its own", async () => {
    const repo = codeRepo(s, { "src/a.ts": ["export const handlers = {", "  paid: (m) => charge(m),", "  refunded: (m) => refund(m),", "  held: async (m) => {", "    await charge(m);", "  },", "  late: (m) => refund(m),", "};"], ...SHOP });
    const refund = await repo.node("function", "src/shop.ts#refund", "src/shop.ts:1");
    const charge = await repo.node("function", "src/shop.ts#charge", "src/shop.ts:2");
    const paid = await repo.node("queue_action", "action:paid", "src/a.ts:2-3");
    expect.soft(await repo.link("call", paid, refund, "src/a.ts:3")).toBe(OUTSIDE);
    const held = await repo.node("queue_action", "action:held", "src/a.ts:4-7");
    expect.soft(await repo.link("call", held, refund, "src/a.ts:7")).toBe(NONE); // near its body, where no such call is
    expect.soft(await repo.link("call", held, charge, "src/a.ts:5")).toBe(OK);
  });

  it("the calls of a case are its own", async () => {
    const repo = codeRepo(s, { "src/a.ts": ["switch (action) {", "  case 'paid':", "    await charge(m);", "    break;", "  case 'refunded':", "    await refund(m);", "    break;", "}"], ...SHOP });
    const paid = await repo.node("queue_action", "action:paid", "src/a.ts:2-7");
    expect.soft(await repo.link("call", paid, await repo.node("function", "src/shop.ts#refund", "src/shop.ts:1"), "src/a.ts:6")).toBe(NONE); // near its branch, where no such call is
  });

  it.each<[string, string, string, string[]]>([
    ["the next call of a chain", "endpoint", "GET /orders", ["router.route('/orders').get(async (req, res) => {", "  await charge(1)", "}).post(async (req, res) => {", "  const id = 1", "  const b = 2", "  await refund(id)", "})"]],
    ["the next event of a chain", "queue_action", "action:paid", ["worker.on('paid', async (m) => {", "  await charge(1)", "}).on('refunded', async (m) => {", "  const id = 1", "  const b = 2", "  await refund(id)", "})"]],
    ["a call that begins with its dot", "queue_action", "action:paid", [".on('paid', async (m) => {", "  await charge(1)", "})", ".on('refunded', async (m) => {", "  const id = 1", "  await refund(id)", "})"]],
    ["the next `case`", "queue_action", "action:paid", ["case 'paid': {", "  await charge(1)", "  break;", "}", "case 'refunded': {", "  await refund(id)", "}"]],
    ["the next `if`", "queue_action", "action:paid", ["if (action === 'paid') {", "  await charge(1)", "  log();", "} else if (action === 'refunded') {", "  const id = 1", "  await refund(id)", "}"]],
    ["the next entry of a list", "queue_action", "action:paid", ["{ name: 'paid', run: async (m) => {", "  await charge(1)", "  log(m);", "} },", "{ name: 'refunded', run: async (m) => {", "  await refund(id)", "} },"]],
    ["what stands below a worker", "queue_action", "action:paid", ["const worker = new Worker('paid', async (m) => {", "  await charge(1)", "  log(m)", "})", "async function other(id) {", "  await refund(id)", "}"]],
    ["the next export of a route file", "endpoint", "GET /orders", ["export async function GET(req) { // '/orders'", "  await charge(1)", "  return ok()", "}", "export async function POST(req) {", "  await refund(id)", "}"]],
  ])("the calls of a start point are not those of %s", async (_, kind, locator, lines) => {
    // In a file that is read, and in one that is not.
    for (const more of [[], ["const Hint = () => <p>Don't -> b</p>;"]]) {
      const wrapped = /^(?:case|\{|\.)/.test(lines[0]!) ? [lines[0]!.startsWith("case") ? "switch (action) {" : lines[0]!.startsWith("{") ? "run([" : "worker", ...lines, ...(lines[0]!.startsWith(".") ? [] : [lines[0]!.startsWith("{") ? "])" : "}"])] : ["", ...lines];
      const repo = codeRepo(s, { "src/app/orders/route.tsx": [...wrapped, ...more], ...SHOP });
      const start = await repo.node(kind as "endpoint", locator, `src/app/orders/route.tsx:2-${lines.length + 1}`);
      const at = (text: string): string => `src/app/orders/route.tsx:${lines.findIndex((l) => l.includes(text)) + 2}`;
      expect.soft(start.verdict).toEqual({ confirmed: true });
      expect.soft(await repo.link("call", start, await repo.node("function", "src/shop.ts#refund", "src/shop.ts:1"), at("refund(id)"))).not.toBe(OK);
      expect.soft(await repo.link("call", start, await repo.node("function", "src/shop.ts#charge", "src/shop.ts:2"), at("charge(1)"))).toBe(OK);
    }
  });

  it.each<[string, string, string[]]>([
    [OK, "a condition for the others", ["if (action !== 'paid') return"]],
    [OUTSIDE, "a handler that calls nothing", ["const handlers = { paid: m => m.x }"]],
    [OUTSIDE, "a handler with the name", ["export const paid = m => m.x"]],
    [OUTSIDE, "a constant that a member gets", ["handlers.paid = pay"]],
    [OUTSIDE, "a queue that is made", ["const paid = new Queue('paid', options)"]],
    [OUTSIDE, "a queue that is made with a type", ["const paid = queue<Paid>('paid')"]],
    [OUTSIDE, "a queue that is made over several lines", ["const paid = new Queue('paid', {", "  retries: 3,", "})"]],
    [OUTSIDE, "a queue with its settings", ["queue.define('paid', { retries: 3 })"]],
    [OUTSIDE, "settings over several lines", ["queue.define('paid', {", "  retries: 3,", "})"]],
  ])("the calls below are %s for %s", async (result, _, first) => {
    for (const sign of ["", ";"]) {
      const lines = [...first.slice(0, -1), first.at(-1)! + sign, "", "function run(m) {", "  charge(m)", "}"];
      const repo = codeRepo(s, { "src/a.ts": lines, ...SHOP });
      const paid = await repo.node("queue_action", "action:paid", `src/a.ts:1-${lines.length}`);
      expect.soft(paid.verdict).toEqual({ confirmed: true });
      expect.soft([sign, await repo.link("call", paid, await repo.node("function", "src/shop.ts#charge", "src/shop.ts:2"), `src/a.ts:${lines.length - 1}`)]).toEqual([sign, result]);
    }
  });

  it("a body that begins on the line of the registration goes on below it", async () => {
    const repo = codeRepo(s, { "src/A.kt": ['worker.on("paid") { m -> log(m)', ...Array<string>(5).fill("  log(m)"), "  charge(m)", "}"], ...SHOP });
    const paid = await repo.node("queue_action", "action:paid", "src/A.kt:1-8");
    expect(await repo.link("call", paid, await repo.node("function", "src/shop.ts#charge", "src/shop.ts:2"), "src/A.kt:7")).toBe(OK);
  });

  it("a handler that is written there keeps its calls", async () => {
    const repo = codeRepo(s, { "src/a.ts": ["router.post('/orders', async (req, res) => {", "  await charge(req.body)", "  res.json({})", "})", "", "export const other = 1"], ...SHOP });
    const start = await repo.node("endpoint", "POST /orders", "src/a.ts:1-4");
    expect.soft(await repo.link("call", start, await repo.node("function", "src/shop.ts#charge", "src/shop.ts:2"), "src/a.ts:2")).toBe(OK);
  });
});

describe("the end of a function (R358)", () => {
  const TWO = ["const NOTE = 1;", "function openCart() {", "  track();", "}", "function closeCart() {", "  charge();", "}"];

  it.each<[string, string, string[]]>([
    ["a text with a quote in JSX", "src/a.tsx", [...TWO, "export function Note() {", "  return <p>Don't close</p>;", "}"]],
    ["a text that is not read for sure", "src/a.tsx", [...TWO, "export function Note() {", "  return <p>Don't -> close</p>;", "}"]],
    ["the script of a Vue file", "src/a.vue", ["<template><p>Don't</p></template><script setup>", ...TWO.slice(1), "</script>"]],
    ["Python", "src/a.py", ["NOTE = 1", "def openCart():", "    track()", "    # the end", "def closeCart():", "    charge()", ""]],
  ])("is found next to %s", async (_, path, lines) => {
    const repo = codeRepo(s, { [path]: lines, ...SHOP });
    const open = await repo.node("function", `${path}#openCart`, `${path}:2-7`);
    expect.soft(await repo.link("call", open, await repo.node("function", "src/shop.ts#charge", "src/shop.ts:2"), `${path}:6`)).toBe(NONE);
    expect.soft(await repo.link("call", open, await repo.node("function", "src/shop.ts#track", "src/shop.ts:3"), `${path}:3`)).toBe(OK);
  });

  it.each([
    ["a comparison without spaces", "export const isLow = (s) => s.left<LIMIT;", "export const isHigh = (s) => s.left>LIMIT;"],
    ["a value that is never null", "export const isLow = (k) => map.get(k)!", "export const isHigh = 1"],
    ["a pattern", "export const isLow = () => /x/", "export const isHigh = 1"],
    ["a count", "export const isLow = () => n++", "export const isHigh = 1"],
  ])("is found behind %s", async (_, first, last) => {
    const repo = codeRepo(s, { "src/a.ts": [first, "export async function refundAll(o) {", "  await refund(o)", "}", last], ...SHOP });
    const low = await repo.node("function", "src/a.ts#isLow", "src/a.ts:1-4");
    expect.soft(await repo.link("call", low, await repo.node("function", "src/shop.ts#refund", "src/shop.ts:1"), "src/a.ts:3")).toBe(NONE);
  });
});

describe("what stands right below a body (R398)", () => {
  const RUN = ["async () => {", "  await refund(id)", "})()"];
  const CLASS = (...lines: string[]): string[] => ["class A {", ...lines, "}"];

  it.each<[string, string, string[]]>([
    ["a call of a function", "src/a.js", ["function main() {", "  charge(1)", "}", "", `(${RUN[0]}`, ...RUN.slice(1)]],
    ["a call of a function on the next line", "src/a.js", ["function main() {", "  charge(1)", "}", `(${RUN[0]}`, ...RUN.slice(1)]],
    ["a call of an old function", "src/a.js", ["async function main() {", "  charge(1)", "}", "(function () {", "  refund(id)", "})()"]],
    ["a list", "src/a.ts", ["export function main() {", "  charge(1)", "}", "[1, 2].forEach(async (id) => {", "  await refund(id)", "})"]],
    ["a list behind an arrow", "src/a.ts", ["const main = () => {", "  charge(1)", "}", "[1, 2].forEach(async (id) => {", "  await refund(id)", "})"]],
    ["a call behind an arrow", "src/a.ts", ["export const main = async (a: A): Promise<void> => {", "  charge(1)", "}", `(${RUN[0]}`, ...RUN.slice(1)]],
    ["a block", "src/a.js", ["function main() {", "  charge(1)", "}", "{", "  const id = 1", "  refund(id)", "}"]],
    ["a sign", "src/a.js", ["function main() {", "  charge(1)", "}", "+function () {", "  refund(id)", "}()"]],
    ["a pattern", "src/a.js", ["function main() {", "  charge(1)", "}", "/a/.test(b) && [1].map(() => {", "  refund(id)", "})"]],
    ["a generator", "src/a.ts", CLASS("  main() {", "    charge(1)", "  }", "  *items() {", "    refund(id)", "  }")],
    ["a computed method", "src/a.ts", CLASS("  main() {", "    charge(1)", "  }", "  [Symbol.iterator]() {", "    return refund(id)", "  }")],
    ["a computed method behind an arrow", "src/a.ts", CLASS("  main = () => {", "    charge(1)", "  }", "  [Symbol.iterator]() {", "    return refund(id)", "  }")],
    ["methods named like branches", "src/a.ts", CLASS("  main() {", "    charge(1)", "  }", "  catch(f) {", "    refund(id)", "  }", "  else() {", "    track()", "  }")],
    ["a method with types", "src/A.java", CLASS("  public void main() {", "    charge(1);", "  }", "  <T> T save(Class<T> c) {", "    return refund(id);", "  }")],
    ["a block of a class", "src/A.java", CLASS("  public void main() {", "    charge(1);", "  }", "  {", "    refund(id);", "  }")],
    ["a call in Kotlin", "src/a.kt", ["fun main() {", "    charge(1)", "}", "(1..2).forEach { id ->", "    refund(id)", "}"]],
    ["the next function on its last line", "src/a.js", ["function main() {", "  charge(1)", "} function other() {", "  refund(id)", "}"]],
  ])("is none of it: %s", async (_, path, lines) => {
    const repo = codeRepo(s, { [path]: lines, ...SHOP });
    const at = (text: string): number => lines.findIndex((l) => l.includes(text)) + 1;
    const main = await repo.node("function", `${path}#main`, `${path}:${at("main")}-${lines.length}`);
    expect.soft(main.verdict).toEqual({ confirmed: true });
    expect.soft(await repo.link("call", main, await repo.node("function", "src/shop.ts#refund", "src/shop.ts:1"), `${path}:${at("refund(id)")}`)).not.toBe(OK);
    expect.soft(await repo.link("call", main, await repo.node("function", "src/shop.ts#charge", "src/shop.ts:2"), `${path}:${at("charge(1)")}`)).toBe(OK);
  });

  it("a block below a registration is none of its handler", async () => {
    const lines = ["fastify.get('/orders', (req, reply) => {", "  charge(1)", "})", "{", "  const id = 1", "  const res = refund(id)", "}"];
    const repo = codeRepo(s, { "src/a.ts": lines, ...SHOP });
    const start = await repo.node("endpoint", "GET /orders", "src/a.ts:1-7");
    expect.soft(await repo.link("call", start, await repo.node("function", "src/shop.ts#refund", "src/shop.ts:1"), "src/a.ts:6")).toBe(OUTSIDE);
    expect.soft(await repo.link("call", start, await repo.node("function", "src/shop.ts#charge", "src/shop.ts:2"), "src/a.ts:2")).toBe(OK);
  });

  it.each<[string, string, string[]]>([
    ["a function that is called at once", "src/a.js", ["const main = function () {", "  charge(1)", "}", "(refund(id))"]],
    ["a body below its head", "src/A.java", ["class A {", "  public void main()", "  {", "    refund(id);", "  }", "}"]],
    ["a body below the head of a function", "src/a.js", ["function main()", "{", "  refund(id)", "}"]],
    ["another branch", "src/a.kt", ["fun main() = if (a) {", "    charge(1)", "} else {", "    refund(id)", "}"]],
    ["the names of a function in front of its body", "src/a.ts", ["function main(a: string): void;", "function main(a: number): void;", "function main(a: unknown) {", "  refund(id)", "}"]],
  ])("is still its own: %s", async (_, path, lines) => {
    const repo = codeRepo(s, { [path]: lines, ...SHOP });
    const at = (text: string): number => lines.findIndex((l) => l.includes(text)) + 1;
    const main = await repo.node("function", `${path}#main`, `${path}:${at("main")}-${lines.length}`);
    expect(await repo.link("call", main, await repo.node("function", "src/shop.ts#refund", "src/shop.ts:1"), `${path}:${at("refund(id)")}`)).toBe(OK);
  });

  it("the function behind a declaration without a body is another one", async () => {
    const lines = ["abstract class A {", "  abstract main(): void", "  other() {", "    refund(id)", "  }", "}"];
    const repo = codeRepo(s, { "src/a.ts": lines, ...SHOP });
    const main = await repo.node("function", "src/a.ts#A.main", "src/a.ts:2-5");
    expect(await repo.link("call", main, await repo.node("function", "src/shop.ts#refund", "src/shop.ts:1"), "src/a.ts:4")).not.toBe(OK);
  });
});

describe("the calls behind a condition (R399)", () => {
  type Shape = [string, string, string[], boolean];
  /** `charge(1)` is what the action leads to, `refund(id)` what another one does. The last value says whether the first is known. */
  const SHAPES: Shape[] = [
    ["another thing that is not", "src/a.ts", ["if (action === 'paid' && !msg.isTest) {", "  log(msg)", "  charge(1)", "} else if (action === 'refunded') {", "  refund(id)", "}"], true],
    ["another thing that is not equal", "src/a.ts", ["if (msg.kind !== 'test' && action === 'paid') {", "  log(msg)", "  charge(1)", "} else {", "  refund(id)", "}"], true],
    ["the name that is not", "src/a.ts", ["if (action !== 'paid') {", "  log(msg)", "  await refund(id)", "  return", "}", "charge(1)"], true],
    ["the name first", "src/a.ts", ["if ('paid' !== action) {", "  log(msg)", "  await refund(id)", "  return", "}", "charge(1)"], true],
    ["a condition that is not", "src/a.ts", ["if (!(action === 'paid')) {", "  log(msg)", "  await refund(id)", "  return", "}", "charge(1)"], true],
    ["a list that has it not", "src/a.ts", ["if (!['paid', 'late'].includes(action)) {", "  log(msg)", "  await refund(id)", "  return", "}", "charge(1)"], true],
    ["a call that is not", "src/a.ts", ["if (!isAction(msg, 'paid')) {", "  log(msg)", "  await refund(id)", "  return", "}", "charge(1)"], true],
    ["a value that is false", "src/a.ts", ["if (isAction(msg, 'paid') === false) {", "  log(msg)", "  await refund(id)", "  return", "}", "charge(1)"], true],
    ["the name that is not, and its else", "src/a.ts", ["if (action !== 'paid') {", "  log(msg)", "  await refund(id)", "} else {", "  charge(1)", "}"], true],
    ["the name that is not, and what is around it", "src/a.ts", ["if (action !== 'paid') {", "  log(msg)", "  refund(1)", "}", "charge(1)", "})", "worker.on('late', () => {", "  refund(id)"], true],
    ["Java", "src/A.java", ["if (!\"paid\".equals(action)) {", "  log(m);", "  refund(id);", "  return;", "}", "charge(1);"], true],
    ["Kotlin", "src/a.kt", ["if (action !in listOf(\"paid\")) {", "  log(m)", "  refund(id)", "  return", "}", "charge(1)"], true],
    ["a file that is not read", "src/a.vue", ["if (action !== 'paid') {", "  log(msg)", "  await refund(id)", "  return", "}", "charge(1)"], false],
    ["Python", "src/a.py", ["if action != 'paid':", "  log(msg)", "  log(msg)", "  log(msg)", "  log(msg)", "  refund(id)", "  return", "charge(1)"], false],
    ["Python with a word", "src/a.py", ["if not action == 'paid':", "  log(msg)", "  log(msg)", "  log(msg)", "  log(msg)", "  refund(id)", "  return", "charge(1)"], false],
  ];

  it.each(SHAPES)("are those of the name: %s", async (_, path, lines, isKnown) => {
    const isBrace = !path.endsWith(".py");
    const code = isBrace ? ["on((msg) => {", ...lines, ...(lines.at(-1)!.startsWith("  ") ? ["})"] : ["})"])] : ["def on(msg):", ...lines];
    const repo = codeRepo(s, { [path]: code, ...SHOP });
    const at = (text: string): string => `${path}:${code.findIndex((l) => l.includes(text)) + 1}`;
    const paid = await repo.node("queue_action", "action:paid", `${path}:2-${lines.length + 1}`);
    expect.soft(paid.verdict).toEqual({ confirmed: true });
    expect.soft(await repo.link("call", paid, await repo.node("function", "src/shop.ts#refund", "src/shop.ts:1"), at("refund(id)"))).not.toBe(OK);
    if (isKnown) expect.soft(await repo.link("call", paid, await repo.node("function", "src/shop.ts#charge", "src/shop.ts:2"), at("charge(1)"))).toBe(OK);
  });
});

describe("the line that defines a function (R359)", () => {
  it("is no call of it", async () => {
    const repo = codeRepo(s, {
      "src/Checkout.tsx": ["export function Checkout() {", "  const pay = async () => {", "    await api.pay();", "  };", "  const cancel = async () => {", "    await api.cancel();", "  };", "  return <button onClick={pay}>Pay</button>;", "}"],
      "src/a.ts": ["function build() {", "  function never() { return 1; }", "  const again = () => again();", "  return 2;", "}"],
    });
    const screen = await repo.node("screen", "screen:Checkout", "src/Checkout.tsx:1-9");
    const cancel = await repo.node("function", "src/Checkout.tsx#cancel", "src/Checkout.tsx:5-7");
    expect.soft(await repo.link("call", screen, cancel, "src/Checkout.tsx:5")).toBe(NONE);
    expect.soft(await repo.link("call", screen, await repo.node("function", "src/Checkout.tsx#pay", "src/Checkout.tsx:2-4"), "src/Checkout.tsx:8")).toBe(OK);
    const build = await repo.node("function", "src/a.ts#build", "src/a.ts:1-5");
    expect.soft(await repo.link("call", build, await repo.node("function", "src/a.ts#never", "src/a.ts:2"), "src/a.ts:2")).toBe(NONE);
    const again = await repo.node("function", "src/a.ts#again", "src/a.ts:3");
    expect.soft(await repo.link("call", again, again, "src/a.ts:3")).toBe(OK);
  });

  it("a call on that line is still one", async () => {
    const repo = codeRepo(s, { "src/a.ts": ["function build() {", "  const pay = make(() => 1), paid = pay();", "}"] });
    const build = await repo.node("function", "src/a.ts#build", "src/a.ts:1-3");
    expect.soft(await repo.link("call", build, await repo.node("function", "src/a.ts#pay", "src/a.ts:2"), "src/a.ts:2")).toBe(OK);
  });
});

describe("a call that leads to a start point (R362)", () => {
  it("is no link: a request, an event and an action go over a boundary", async () => {
    const repo = codeRepo(s, {
      "src/api.ts": ["export async function loadOrder(id) {", "  await axios.post(`/orders/${id}/pay`);", "  const hit = cache.get(id);", "  queue.send('paid');", "  socket.emit('order.updated');", "}"],
      "src/a.ts": ["router.post('/orders/:id/pay', pay);", "router.get('/orders/:id', show);", "worker.on('paid', onPaid);", "socket.on('order.updated', load);", "cron.schedule('expire', run);"],
      "src/Page.tsx": ["export function Page() {}"],
    });
    const from = await repo.node("function", "src/api.ts#loadOrder", "src/api.ts:1-6");
    const send = await repo.node("send", "send:http:POST /orders/:id/pay@src/api.ts#loadOrder", "src/api.ts:2");
    const pay = await repo.node("endpoint", "POST /orders/:id/pay", "src/a.ts:1");
    const show = await repo.node("endpoint", "GET /orders/:id", "src/a.ts:2");
    const MISMATCH = "link_kind_mismatch";
    expect.soft(await repo.link("call", send, pay, "src/api.ts:2")).toBe(MISMATCH);
    expect.soft(await repo.link("call", from, show, "src/api.ts:3")).toBe(MISMATCH);
    expect.soft(await repo.link("call", from, await repo.node("queue_action", "action:paid", "src/a.ts:3"), "src/api.ts:4")).toBe(MISMATCH);
    expect.soft(await repo.link("call", from, await repo.node("socket_event", "socket:order.updated", "src/a.ts:4"), "src/api.ts:5")).toBe(MISMATCH);
    expect.soft(await repo.link("boundary", send, pay, "src/api.ts:2", { type: "http", value: "POST /orders/:id/pay" })).toBe(OK);
  });
});

describe("a file (R363)", () => {
  it("is the same one under each of its spellings", async () => {
    const repo = codeRepo(s, { "src/api.ts": ["export async function pay(id) {", "  await axios.post(`/orders/${id}/pay`);", "}"] });
    const send = await repo.node("send", "send:http:POST /orders/:id/pay@src/api.ts#pay", "src/api.ts:2");
    for (const path of ["src/api.ts", "src//api.ts", "src/./api.ts", "./src/api.ts", "lib/../src/api.ts"]) {
      const to = await repo.node("endpoint", "POST /orders/:id/pay", `${path}:2`);
      expect([path, await repo.link("boundary", send, to, "src/api.ts:2", { type: "http", value: "POST /orders/:id/pay" })]).toEqual([path, "not_in_registration"]);
    }
  });

  it.each([
    ["app/models/order.rb", "screen:/models/order"],
    ["app/checkout.css", "screen:/checkout"],
    ["pages/checkout.json", "screen:/checkout"],
    ["pages/checkout.test.tsx", "screen:/checkout"],
    ["src/app/checkout/service.ts", "screen:/checkout/service"],
    ["src/app/checkout/helper.tsx", "screen:/checkout/helper"],
  ])("%s is no screen", async (path, locator) => {
    expect(await codeRepo(s, { [path]: ["export default 1;"] }).step("screen", locator, `${path}:1`)).toBe("not_in_registration");
  });

  it.each([
    ["app/checkout/page.tsx", "screen:/checkout"],
    ["src/app/(shop)/checkout/page.jsx", "screen:/checkout"],
    ["pages/checkout.tsx", "screen:/checkout"],
    ["pages/checkout/index.vue", "screen:/checkout"],
    ["pages/checkout.mdx", "screen:/checkout"],
  ])("%s is one", async (path, locator) => {
    expect(await codeRepo(s, { [path]: ["export default 1;"] }).step("screen", locator, `${path}:1`)).toBe(OK);
  });

  it("a screen of Expo Router is one", async () => {
    const repo = codeRepo(s, { "app/_layout.tsx": ["export default 1;"], "app/checkout.tsx": ["export default 1;"], "app/orders/[id].tsx": ["export default 1;"] });
    expect.soft(await repo.step("screen", "screen:/checkout", "app/checkout.tsx:1")).toBe(OK);
    expect.soft(await repo.step("screen", "screen:/orders/:id", "app/orders/[id].tsx:1")).toBe(OK);
  });
});

describe("a filter with four parameters (R367)", () => {
  const APP = ["app.use(onError);", "app.get('/orders/:id', async (req, res) => {", "  res.json({});", "});"];
  const judge = async (define: string[], app: string[] = APP): Promise<string> => {
    const repo = codeRepo(s, { "src/app.ts": app, "src/errors.ts": define });
    const start = app.findIndex((l) => l.includes("/orders/:id")) + 1;
    const from = await repo.node("endpoint", "GET /orders/:id", `src/app.ts:${start}-${app.length}`);
    const line = define.findIndex((l) => l.includes("onError")) + 1;
    return repo.link("register", from, await repo.node("filter", "src/errors.ts#onError", `src/errors.ts:${line}`), "src/app.ts:1");
  };

  it.each([
    ["an arrow", ["export const onError = (err, req, res, next) => next(err);"]],
    ["an arrow with a type", ["export const onError: ErrorRequestHandler = (err, req, res, next) => {", "  next(err);", "};"]],
    ["a function", ["export async function onError(err: Error, req: Request<A, B>, res: Response, next: NextFunction): Promise<void> {", "  next(err);", "}"]],
    ["a function over several lines", ["export function onError(", "  err,", "  req,", "  res,", "  next,", ") {", "  next(err);", "}"]],
    ["a method", ["export const errors = {", "  onError(err, req, res, next) {", "    next(err);", "  },", "};"]],
    ["a value of an object", ["export const errors = {", "  onError: (err, req, res, next) => next(err),", "};"]],
  ])("%s runs for errors only", async (_, define) => {
    expect(await judge(define)).toBe("registration_misplaced");
  });

  it("is none in the registration itself", async () => {
    expect(await judge(["export const onError = (err, req, res, next) => next(err);"], ["app.get('/orders/:id', onError, async (req, res) => {", "  res.json({});", "});"])).toBe("registration_misplaced");
  });

  it.each([
    ["three parameters", ["export const onError = (req, res, next) => next();"]],
    ["a function that it gives", ["export const onError = (a, b, c, d) => (req, res, next) => next();"]],
    ["a function that it returns", ["export function onError(a, b, c, d) {", "  return async function (req, res, next) {", "    next();", "  };", "}"]],
  ])("one with %s is a filter", async (_, define) => {
    expect(await judge(define)).toBe(OK);
  });
});
