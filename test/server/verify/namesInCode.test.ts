import { afterAll, describe, expect, it } from "vitest";
import type { NodeKind } from "../../../src/shared/analyzerSchema";
import { containsNeedle, maskImports, parseLocator, registrationStrings } from "../../../src/shared/locator";
import { codeRepo } from "../../helpers/codeRepo";
import { scratch } from "../../helpers/scratch";

// R357, R360, R361 (R-1): what of a line counts as a name, a method or a path, and which class a symbol belongs to.

const s = scratch();
afterAll(() => s.cleanup());

const OK = "confirmed";

/** Whether a line holds all that a locator is looked for by. */
const holds = (line: string, kind: NodeKind, locator: string, side: "receive" | "send" = "receive"): boolean => {
  const needles = registrationStrings(parseLocator(kind, locator)!, side);
  return needles.length > 0 && needles.every((n) => containsNeedle(line, n));
};

describe("the name of an event, an action or a job (R357)", () => {
  it.each([
    ["worker.on('order.paid.failed', onPaidFailed);", "order.paid"],
    ["worker.on('order.paid.failed', onPaidFailed);", "paid"],
    ["worker.on('order.paid.failed', onPaidFailed);", "paid.failed"],
    ["worker.on('order:paid:retry', retry);", "order:paid"],
    ["worker.on('refund-requested-v2', refund);", "refund-requested"],
    ["worker.on('orders/paid', refund);", "paid"],
    ["worker.on('paid/late', refund);", "paid"],
    ["worker.on(`order.paid.${id}`, refund);", "order.paid"],
    ["worker.on(`${shop}.paid`, refund);", "paid"],
    ["worker.on('@shop/paid', refund);", "paid"],
    ["worker.on(\"it's paid.late\", refund);", "paid"],
    ["worker.on(Events.order.paid.failed, refund);", "order.paid"],
    ["worker.on('결제취소', refund);", "결제"],
    ["worker.on('order paid', refund);", "paid"],
    ["worker.on('paid order', refund);", "paid"],
    ["worker.on('order  paid', refund);", "paid"],
    ["worker.on('order|paid', refund);", "paid"],
    ["worker.on('order+paid', refund);", "paid"],
    ["worker.on('order>paid', refund);", "paid"],
    ["worker.on('!paid', refund);", "paid"],
    ["worker.on('paid*', refund);", "paid"],
    ["worker.on('~paid', refund);", "paid"],
    ["worker.on('status=paid', refund);", "paid"],
    ["worker.on('App\\\\Events\\\\paid', refund);", "paid"],
    ["get('/api?action=paid&x=1');", "paid"],
    ["const NAMES = 'paid refunded';", "refunded"],
  ])("%s does not name %s", (line, name) => {
    expect(["action:", "socket:", "cron:"].map((p, i) => holds(line, (["queue_action", "socket_event", "cron"] as const)[i]!, p + name))).toEqual([false, false, false]);
  });

  it.each([
    ["worker.on('order.paid', onPaid);", "order.paid"],
    ["worker.on(`order.paid`, onPaid);", "order.paid"],
    ["  'order.paid': onPaid,", "order.paid"],
    ["  paid: onPaid,", "paid"],
    ["  case 'paid':", "paid"],
    ["  [Actions.paid]: onPaid,", "paid"],
    ["queues.paid.process(onPaid);", "paid"],
    ["if (action === \"paid\") return onPaid(m);", "paid"],
    ["worker.on(['paid', 'refunded'], onPaid);", "paid"],
    ["worker.on('paid, refunded', onPaid);", "refunded"],
    ["worker.on(' paid ,refunded', onPaid);", "paid"],
    ["send('{ \"type\": \"paid\" }');", "paid"],
    ["worker.on('결제', refund);", "결제"],
    ["// don't: worker.on('order.paid', onPaid);", "order.paid"],
  ])("%s names %s", (line, name) => {
    expect(holds(line, "queue_action", `action:${name}`)).toBe(true);
  });

  it("no name is found next to a letter of any language", () => {
    expect(containsNeedle("결제취소(o);", { text: "결제", kind: "name" })).toBe(false);
    expect(containsNeedle("재결제(o);", { text: "결제", kind: "name" })).toBe(false);
    expect(containsNeedle("결제(o);", { text: "결제", kind: "name" })).toBe(true);
    expect(containsNeedle("café(o);", { text: "caf", kind: "name" })).toBe(false);
  });

  it("the name of a function is none of the words of a text that a hyphen joins", () => {
    expect(containsNeedle("router.post('/pre-order', save);", { text: "order", kind: "name" })).toBe(false);
    expect(containsNeedle("router.post('/order-now', save);", { text: "order", kind: "name" })).toBe(false);
    expect(containsNeedle("Route.get('/x', 'OrderController.show')", { text: "show", kind: "name" })).toBe(true);
    expect(containsNeedle("const left = total-order;", { text: "order", kind: "name" })).toBe(true);
    expect(containsNeedle("db.query('select * from shop.orders')", { text: "orders", kind: "name" })).toBe(true);
  });
});

describe("an HTTP method (R357)", () => {
  it.each([
    ["router.post('/orders/bulk-delete', bulkDelete);", "DELETE /orders/bulk-delete"],
    ["router.post('/orders/:id/soft-delete', softDelete);", "DELETE /orders/:id/soft-delete"],
    ["router.get('/orders/last-post', last);", "POST /orders/last-post"],
    ["router.get('/orders/post.last', last);", "POST /orders/post.last"],
    ["router.get('/orders/get:all', last);".replace("get(", "post("), "GET /orders/get:all"],
  ])("%s is not %s", (line, locator) => {
    expect(holds(line, "endpoint", locator)).toBe(false);
    expect(holds(line.replace("router", "api"), "send", `send:http:${locator}@src/a.ts#f`, locator.startsWith("GET") ? "receive" : "send")).toBe(false);
  });

  it.each([
    ["router.delete('/orders/bulk-delete', bulkDelete);", "DELETE /orders/bulk-delete"],
    ["  'DELETE /orders': remove,", "DELETE /orders"],
    ["fetch('/orders', { method: 'DELETE' });", "DELETE /orders"],
    ["app.on('delete', '/orders', remove);", "DELETE /orders"],
    ["app.route('/orders', { methods: 'GET, DELETE' });", "DELETE /orders"],
    ["app.route('/orders', { methods: 'GET|DELETE' });", "DELETE /orders"],
    ["@DeleteMapping(\"/orders\")", "DELETE /orders"],
    ["@PostMapping(\"/orders\")", "POST /orders"],
    ["@PostMapping(value = \"/orders\", consumes = JSON)", "POST /orders"],
    ["@Post('/orders')", "POST /orders"],
  ])("%s is %s", (line, locator) => {
    expect(holds(line, "endpoint", locator)).toBe(true);
  });

  it("a Spring mapping registers a route, with a parameter at the end and at the root", async () => {
    const repo = codeRepo(s, { "src/O.java": ["@RequestMapping(\"/orders\")", "class O {", "  @GetMapping(\"/{id}\")", "  O show(String id) { return a(id); }", "  @GetMapping", "  O all() { return b(); }", "}"] });
    expect.soft(await repo.step("endpoint", "GET /orders/{id}", "src/O.java:3-4")).toBe(OK);
    expect.soft(await repo.step("endpoint", "GET /orders", "src/O.java:5-6")).toBe(OK);
    expect.soft(await repo.step("endpoint", "POST /orders", "src/O.java:5-6")).toBe("not_in_registration");
  });
});

describe("a piece of a path (R357)", () => {
  it.each([
    "'/orders.csv'", "'/orders:cancel'", "'/orders*'", "'/orders(.*)'", "'/orders@me'", "'/orders~old'", "'/orders+new'", "'/orders%20'", "'/orders!'", "'/orders/*'", "'/orders\\\\n'",
    "'https://orders.example.com/v1/charge'", "'//orders/v1'",
  ])("%s does not hold /orders", (text) => {
    expect(holds(`router.post(${text}, save);`, "endpoint", "POST /orders")).toBe(false);
    expect(holds(`return axios.post(${text}, o);`, "send", "send:http:POST /orders@src/a.ts#f", "send")).toBe(false);
  });

  it.each(["'/orders'", "'/orders/'", "'/api/orders'", "'/orders?'", "'/orders(/:id)?'", "'/orders{/:id}'", "/^\\/orders\\/?$/", "'/orders#top'", "'/orders?x=1'", "`/orders`", "{ path: '/orders' }", "'https://a.example.com/orders'"])("%s holds it", (text) => {
    expect(holds(`router.post(${text}, save);`, "endpoint", "POST /orders")).toBe(true);
  });

  it.each([
    "axios.post('/login?next=/orders', b);",
    "axios.post('/login#/orders', b);",
    "axios.post('/login?next=' + '/orders', b);",
    "axios.post('/login?next=' + encodeURIComponent('/orders'), b);",
    "axios.post(`/login?next=${id}&to=/orders`, b);",
    "axios.post('/login?a=' + a + '&next=/orders', b);",
  ])("%s does not send to /orders", (line) => {
    expect(holds(line, "send", "send:http:POST /orders@src/a.ts#f", "send")).toBe(false);
  });

  it.each(["axios.post(a ? '/orders' : '/carts', b);", "axios.post(`${a ? b : c}/orders`, b);", "axios.post('/orders?next=/carts', b);", "axios.post(base + '/orders', b);", "ask('really?'); axios.post('/orders', b);"])("%s does", (line) => {
    expect(holds(line, "send", "send:http:POST /orders@src/a.ts#f", "send")).toBe(true);
  });

  it("a route may have an optional piece in front", () => {
    expect(holds("router.post('/orders/:id?/pay', pay);", "endpoint", "POST /orders/:id/pay")).toBe(true);
  });

  it("the query of an address over several lines is none of its path", async () => {
    const repo = codeRepo(s, { "src/l.ts": ["function login(b) {", "  return axios.post(", "    '/login?next=/orders',", "    b,", "  );", "}", "function other(b) {", "  return axios.post(", "    '/login?next=' +", "      '/orders',", "    b,", "  );", "}"] });
    expect.soft(await repo.step("send", "send:http:POST /orders@src/l.ts#login", "src/l.ts:2-5")).toBe("not_in_registration");
    expect.soft(await repo.step("send", "send:http:POST /orders@src/l.ts#other", "src/l.ts:8-12")).toBe("not_in_registration");
  });
});

describe("a line that imports a name (R360)", () => {
  const left = (lines: string[]): string[] => maskImports(lines).filter((l) => l !== "");

  it.each([
    ["a list over several lines", ["const {", "  settle,", "} = require('./settle');", "settle();"]],
    ["a list with a type", ["const {", "  settle,", "}: Settle = await import('./settle');", "settle();"]],
    ["a list of a module that is waited for", ["const { hold } = await import('./hold');", "settle();"]],
    ["a module that is waited for", ["const hold = await import('./hold');", "settle();"]],
    ["Python", ["from app.payment import pay", "settle();"]],
    ["Python, indented and over several lines", ["  from app.payment import (", "    pay,", "    hold,", "  )", "settle();"]],
    ["Python with a line that goes on", ["from app.payment import pay, \\", "  hold", "settle();"]],
  ])("%s is masked", (_, lines) => {
    expect(left(lines)).toEqual(["settle();"]);
  });

  it.each([
    ["a list of something else", ["const {", "  settle,", "} = services;"]],
    ["a call of an import", ["const r = await import('./a').then((m) => m.settle());"]],
    ["a word at the start of a text", ["from the shop import nothing"]],
  ])("%s is not", (_, lines) => {
    expect(left(lines)).toEqual(lines);
  });

  it.each([
    ["import express = require(\"express\");"],
    ["import java.util.List;"],
    ["import a.b.C"],
    ["import os"],
    ["import a.b.*"],
    ["import type { A } from \"./a\";"],
  ])("%s masks no line below it", (line) => {
    const below = ["export function pay(o) {", "  const msg = \"stock moved from 'main'\";", "}"];
    expect(maskImports([line, ...below])).toEqual(["", ...below]);
  });

  it("an import over several lines is masked with its comments", () => {
    expect(left(["import {", "  a, // the first (of two)", "  /* and */ b as c,", "} from './a';", "b();"])).toEqual(["b();"]);
    expect(left(["import a,", "  { b }", "  from './a';", "b();"])).toEqual(["b();"]);
  });

  it("a name that is only imported is no function and no call", async () => {
    const repo = codeRepo(s, {
      "app/orders.py": ["from app.payment import pay", "", "def create(o):", "    from app.refund import refund", "    save(o)"],
      "app/refund.py": ["def refund(o):", "    save(o)"],
      "src/a.ts": ["export async function lazy() {", "  const {", "    settle,", "  } = require('./settle');", "  const { hold } = await import('./hold');", "  run();", "}"],
      "src/settle.ts": ["export function settle() {}"],
      "src/hold.ts": ["export function hold() {}"],
    });
    expect.soft(await repo.step("function", "app/orders.py#pay", "app/orders.py:1")).toBe("symbol_missing");
    const create = await repo.node("function", "app/orders.py#create", "app/orders.py:3-5");
    expect.soft(await repo.link("call", create, await repo.node("function", "app/refund.py#refund", "app/refund.py:1-2"), "app/orders.py:4")).toBe("string_missing");
    const lazy = await repo.node("function", "src/a.ts#lazy", "src/a.ts:1-7");
    expect.soft(await repo.link("call", lazy, await repo.node("function", "src/settle.ts#settle", "src/settle.ts:1"), "src/a.ts:3")).toBe("string_missing");
    expect.soft(await repo.link("call", lazy, await repo.node("function", "src/hold.ts#hold", "src/hold.ts:1"), "src/a.ts:5")).toBe("string_missing");
  });
});

describe("the class of a symbol (R361)", () => {
  const HANDLERS = ["export class PaidHandler {", "  async handle(msg) {", "    await charge(msg);", "  }", "}", "export class RefundHandler {", "  async handle(msg) {", "    await refund(msg);", "  }", "}"];

  it("a method belongs to the class around it", async () => {
    const repo = codeRepo(s, { "src/h.ts": HANDLERS });
    expect.soft(await repo.step("function", "src/h.ts#PaidHandler.handle", "src/h.ts:2-4")).toBe(OK);
    expect.soft(await repo.step("function", "src/h.ts#RefundHandler.handle", "src/h.ts:7-9")).toBe(OK);
    expect.soft(await repo.step("function", "src/h.ts#handle", "src/h.ts:7-9")).toBe(OK);
    expect.soft(await repo.step("function", "src/h.ts#RefundHandler.handle", "src/h.ts:2-4")).toBe("symbol_missing");
    expect.soft(await repo.step("function", "src/h.ts#NoSuchClass.handle", "src/h.ts:2-4")).toBe("symbol_missing");
    expect.soft(await repo.step("external_call", "src/h.ts#RefundHandler.handle@http:pay.example.com", "src/h.ts:2-4")).toBe("symbol_missing");
  });

  it.each<[string, Record<string, string[]>, string, string]>([
    ["an object", { "src/a.ts": ["export const orders = {", "  pay(id) {", "  },", "};"] }, "src/a.ts#orders.pay", "src/a.ts:2-3"],
    ["an object that is exported by default, by the name of the file", { "src/order.controller.ts": ["export default {", "  pay(id) {", "  },", "};"] }, "src/order.controller.ts#OrderController.pay", "src/order.controller.ts:2-3"],
    ["`exports`", { "src/a.js": ["exports.pay = (id) => id;"] }, "src/a.js#exports.pay", "src/a.js:1"],
    ["a function in a method", { "src/a.ts": ["class Orders {", "  pay(id) {", "    const retry = () => {", "    };", "  }", "}"] }, "src/a.ts#Orders.pay.retry", "src/a.ts:3-4"],
    ["a function in a component", { "src/A.tsx": ["export function Checkout() {", "  const pay = () => {", "  };", "}"] }, "src/A.tsx#Checkout.pay", "src/A.tsx:2-3"],
    ["a Kotlin class with an object in it", { "src/A.kt": ["class Orders(val db: Db) {", "  companion object {", "    fun pay(id: String) {", "    }", "  }", "}"] }, "src/A.kt#Orders.pay", "src/A.kt:3-4"],
    ["a class in a namespace", { "src/a.ts": ["namespace shop {", "  export class Orders<T extends { a: string }> extends Base<T> implements B {", "    pay(id) {", "    }", "  }", "}"] }, "src/a.ts#shop.Orders.pay", "src/a.ts:3-4"],
    ["a class of another language", { "src/a.py": ["class Orders:", "    def pay(self, id):", "        pass"] }, "src/a.py#Orders.pay", "src/a.py:2-3"],
    ["a class without a name", { "src/orders.ts": ["export default class extends Base {", "  pay(id) {", "  }", "}"] }, "src/orders.ts#Orders.pay", "src/orders.ts:2-3"],
    ["a class in a value", { "src/a.ts": ["export const Orders = class {", "  pay(id) {", "  }", "};"] }, "src/a.ts#Orders.pay", "src/a.ts:2-3"],
    ["a private member", { "src/a.ts": ["class Orders {", "  #pay(id) {", "  }", "}"] }, "src/a.ts#Orders.pay", "src/a.ts:2-3"],
    ["a file that is not read for sure", { "src/A.tsx": ["class Orders {", "  pay(id) {", "  }", "}", "const a = <p>Don't -> b</p>;"] }, "src/A.tsx#Orders.pay", "src/A.tsx:2-3"],
  ])("takes the name of %s", async (_, files, locator, at) => {
    expect(await codeRepo(s, files).step("function", locator, at)).toBe(OK);
  });

  it("the function of a send is in its file", async () => {
    const repo = codeRepo(s, { "src/s.ts": ["export function pay() {", "  queue.send('paid');", "}"], "src/Pay.vue": ["<script setup>", "queue.send('paid');", "</script>"] });
    expect.soft(await repo.step("send", "send:action:paid@src/s.ts#pay", "src/s.ts:2")).toBe(OK);
    expect.soft(await repo.step("send", "send:action:paid@src/s.ts#action:refund", "src/s.ts:2")).toBe(OK);
    expect.soft(await repo.step("send", "send:action:paid@src/Pay.vue#Pay", "src/Pay.vue:2")).toBe(OK);
    expect.soft(await repo.step("send", "send:action:paid@src/s.ts#noSuchFunction", "src/s.ts:2")).toBe("symbol_missing");
    expect.soft(await repo.step("send", "send:action:paid@src/s.ts#NoSuchClass.pay", "src/s.ts:2")).toBe("symbol_missing");
  });
});
