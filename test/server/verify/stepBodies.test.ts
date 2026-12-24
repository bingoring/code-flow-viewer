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
    expect.soft(await repo.link("call", paid, await repo.node("function", "src/shop.ts#refund", "src/shop.ts:1"), "src/a.ts:6")).toBe(OUTSIDE);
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

  it("the calls below a name that is only made ready are still its own", async () => {
    const run = ["worker.on('paid', async (m) => {", "  await charge(m);", "});"];
    for (const first of ["const paid = new Queue('paid', options);", "queue.define('paid', { retries: 3 });", "if (action !== 'paid') return;"]) {
      const repo = codeRepo(s, { "src/a.ts": [first.slice(0, -1), "", ...run], ...SHOP });
      const paid = await repo.node("queue_action", "action:paid", "src/a.ts:1-5");
      expect.soft([first, await repo.link("call", paid, await repo.node("function", "src/shop.ts#charge", "src/shop.ts:2"), "src/a.ts:4")]).toEqual([first, OK]);
    }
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
