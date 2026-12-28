import { afterAll, describe, expect, it } from "vitest";
import { codeRepo } from "../../helpers/codeRepo";
import { scratch } from "../../helpers/scratch";

// R403 (R-1): a text that the code puts together with others is judged as the whole that it makes, like a template.
// R404 (R-1): every shape of a statement that gets a module and does nothing else.

const s = scratch();
afterAll(() => s.cleanup());

const OK = "confirmed";
const REASON = { send: "not_in_registration", endpoint: "not_in_registration", queue_action: "not_in_registration", socket_event: "not_in_registration" };

/** What the verifier says of a send in a function whose only line is `call`. */
const send = (path: string, key: string, ...calls: string[]): Promise<string> => {
  const repo = codeRepo(s, { [path]: ["function run(id) {", ...calls.map((c) => `  ${c}`), "}"] });
  return repo.step("send", `send:http:${key}@${path}#run`, `${path}:2-${calls.length + 1}`);
};

const start = (kind: "endpoint" | "queue_action" | "socket_event", locator: string, ...lines: string[]): Promise<string> => {
  const path = "src/a.ts";
  return codeRepo(s, { [path]: ["const first = 1;", ...lines] }).step(kind, locator, `${path}:2-${lines.length + 1}`);
};

describe("a path that goes on behind its text (R403)", () => {
  const LONGER = [
    "'/orders/' + id + '/cancel'",
    "'/orders/'+id+'/cancel'",
    "'/orders/' + id",
    "'/orders' + '/' + id",
    "'/orders' + `/${id}/cancel`",
    "`/orders` + suffix",
    "'/orders' + (id ? '/' + id : '')",
    "('/orders/') + id",
    "('/orders' + '/') + id",
    "(id ? '/orders/' : '/carts/') + id",
    "'/orders'.concat('/', id, '/cancel')",
    "'/orders'.concat('/cancel')",
    "'/orders'.plus('/cancel')",
    "BASE.concat('/orders', '/cancel')",
    "'/orders'.trim().concat('/', id)",
    "'/orders'.replace('s', '')",
    "['/orders', id, 'cancel'].join('/')",
    "['/orders', id].filter(Boolean).join('/')",
    "[BASE, 'orders', '/orders', 'cancel'].join('/')",
    "url('/orders', id, 'cancel')",
    "buildUrl('/orders', id, 'cancel')",
    "apiPath('/orders', '/cancel')",
    "path.join('/orders', id)",
    "urlJoin('/orders', id)",
    "'/api' + '/orders' + '/cancel'",
  ];
  it.each(LONGER)("is not sent to: %s", async (address) => {
    expect.soft(await send("src/c.js", "POST /orders", `await axios.post(${address});`)).toBe(REASON.send);
    expect.soft(await send("src/c.vue", "POST /orders", `await axios.post(${address});`)).toBe(REASON.send);
  });

  it.each(LONGER.filter((a) => !a.includes("concat(") && !a.includes("replace(")))("is not sent to over lines: %s", async (address) => {
    expect(await send("src/c.js", "POST /orders", "await axios.post(", `  ${address},`, "  body,", ");")).toBe(REASON.send);
  });

  it.each([
    "'/orders'",
    "BASE + '/orders'",
    "BASE + '/api' + '/orders'",
    "BASE.concat('/orders')",
    "[BASE, 'api', '/orders'].join('/')",
    "url('/api', '/orders')",
    "'/orders' + '?page=' + page",
    "'/orders' + '#top'",
    "'/orders'.trim()",
    "'/orders', '/cancel' + id",
    "new URL('/orders', 'https://shop.example.com')",
    "url('/orders')",
    "buildUrl('/orders', { page: 1 })",
    "'/or' + 'ders'",
  ])("is sent to: %s", async (address) => {
    expect(await send("src/c.js", "POST /orders", `await axios.post(${address});`)).toBe(OK);
  });

  it("the parameters at the end of a path may stand behind it", async () => {
    for (const address of ["'/orders/' + id", "'/orders' + '/' + id", "BASE + '/orders/' + id", "['/orders', id].join('/')", "'/orders/'.concat(id)", "path.join('/orders', id)"]) {
      expect.soft([address, await send("src/c.js", "DELETE /orders/:id", `await axios.delete(${address});`)]).toEqual([address, OK]);
    }
    expect(await send("src/c.js", "POST /orders/:id/cancel", "await axios.post('/orders/' + id + '/cancel');")).toBe(OK);
  });

  it.each<[string, string, string]>([
    ["src/c.py", "requests.post('/orders/' + id + '/cancel')", REASON.send],
    ["src/c.py", "requests.post('/'.join(['/orders', id, 'cancel']))", REASON.send],
    ["src/c.py", "requests.post(BASE + '/orders')", OK],
    ["src/c.php", "$http->post('/orders/' . $id . '/cancel');", REASON.send],
    ["src/c.php", "$http->post($base . '/orders');", OK],
    ["src/c.rb", "conn.post(\"/orders/#{id}/cancel\")", REASON.send],
    ["src/c.rb", "conn.post(\"#{base}/orders\")", OK],
    ["src/c.go", "http.Post(\"/orders/\" + id + \"/cancel\", body)", REASON.send],
    ["src/c.go", "http.Post(base + \"/orders\", body)", OK],
    ["src/C.java", "rest.post(\"/orders/\" + id + \"/cancel\");", REASON.send],
    ["src/C.java", "client.post(UriComponentsBuilder.fromPath(\"/orders\").pathSegment(id, \"cancel\"));", REASON.send],
    ["src/C.java", "client.post(new StringBuilder(\"/orders/\").append(id).append(\"/cancel\").toString());", REASON.send],
    ["src/C.java", "rest.post(String.join(\"/\", \"/orders\", id, \"cancel\"));", REASON.send],
    ["src/C.java", "rest.post(String.join(\"/\", List.of(\"/orders\", id, \"cancel\")));", REASON.send],
    ["src/C.java", "rest.post(String.join(\"/\", BASE, \"/orders\"));", OK],
    ["src/C.java", "rest.post(BASE + \"/orders\");", OK],
    ["src/C.kt", "client.post(\"/orders/\" + id + \"/cancel\")", REASON.send],
    ["src/C.kt", "client.post(listOf(\"/orders\", id, \"cancel\").joinToString(\"/\"))", REASON.send],
  ])("in %s: %s", async (path, call, expected) => {
    expect(await send(path, "POST /orders", call)).toBe(expected);
  });

  it("a text that goes on on the line below", async () => {
    expect.soft(await send("src/c.js", "POST /orders", "axios.post('/orders/'", "  + id + '/cancel');")).toBe(REASON.send);
    expect.soft(await send("src/c.go", "POST /orders", "http.Post(\"/orders/\" +", "  id + \"/cancel\", body)")).toBe(REASON.send);
  });

  it.each<[string, string, string]>([
    ["GET /orders", "router.get('/orders/' + ID, h);", REASON.endpoint],
    ["POST /orders", "router.post('/orders' + '/:id/cancel', h);", REASON.endpoint],
    ["POST /orders", "router.route('/orders' + '/:id').post(h);", REASON.endpoint],
    ["POST /orders", "app.on('POST', '/orders' + '/cancel', h);", REASON.endpoint],
    ["POST /orders", "app.route({ method: 'POST', url: '/orders' + '/cancel', handler: h });", REASON.endpoint],
    ["POST /orders", "router.post(BASE + '/orders', h);", OK],
    ["POST /orders/:id/cancel", "router.post('/orders' + '/:id/cancel', h);", OK],
    ["POST /orders/:id/cancel", "router.post('/orders/' + ID + '/cancel', h);", OK],
  ])("is registered as %s: %s", async (locator, line, expected) => {
    expect(await start("endpoint", locator, line)).toBe(expected);
  });

  it("the handler of a path that is put together", async () => {
    const line = "router.route('/orders' + '/cancel').post(refund).route('/orders').post(charge);";
    const repo = codeRepo(s, { "src/a.ts": [line], "src/shop.ts": ["export function refund() {}", "export function charge() {}"] });
    const from = await repo.node("endpoint", "POST /orders", "src/a.ts:1");
    expect.soft(await repo.link("register", from, await repo.node("function", "src/shop.ts#charge", "src/shop.ts:2"), "src/a.ts:1")).toBe(OK);
    expect.soft(await repo.link("register", from, await repo.node("function", "src/shop.ts#refund", "src/shop.ts:1"), "src/a.ts:1")).toBe("not_in_registration");
  });
});

describe("a name that is a part of a longer one (R403)", () => {
  it.each([
    "worker.on('paid' + '.late', h);",
    "worker.on('paid' + suffix, h);",
    "worker.on('order.' + 'paid', h);",
    "worker.on(PREFIX + 'paid', h);",
    "worker.on(`${PREFIX}paid`, h);",
    "worker.on(`paid${SUFFIX}`, h);",
    "worker.on(['order', 'paid'].join('.'), h);",
    "worker.on('order.'.concat('paid'), h);",
    "worker.on('paid'.toUpperCase(), h);",
    "worker.on('paid'.concat('.late'), h);",
    "switch (a) { case 'paid' + '.late': h(); }",
    "const handlers = { ['paid' + '.late']: h };",
  ])("no action: %s", async (line) => {
    expect.soft(await start("queue_action", "action:paid", line)).toBe(REASON.queue_action);
    expect.soft(await start("socket_event", "socket:paid", line)).toBe(REASON.socket_event);
  });

  it.each<[string, string]>([
    ["paid", "worker.on('paid', h);"],
    ["paid", "worker.on('pa' + 'id', h);"],
    ["order.paid", "worker.on('order.' + 'paid', h);"],
    ["order.paid", "worker.on(['order', 'paid'].join('.'), h);"],
    ["paid", "if ('paid'.localeCompare(a) === 0) { h(); }"],
    ["paid", "log('got ' + a); worker.on('paid', h);"],
    ["paid", "worker.on('paid', () => h('a' + b));"],
  ])("the action %s: %s", async (name, line) => {
    expect(await start("queue_action", `action:${name}`, line)).toBe(OK);
  });

  it("the text that asks for an action in Java and Kotlin", async () => {
    const java = codeRepo(s, { "src/A.java": ["if (\"paid\".equals(action)) {", "  run();", "}"] });
    expect(await java.step("queue_action", "action:paid", "src/A.java:1-3")).toBe(OK);
    const kotlin = codeRepo(s, { "src/A.kt": ["when (action) {", "  \"paid\" -> run()", "}"] });
    expect(await kotlin.step("queue_action", "action:paid", "src/A.kt:2")).toBe(OK);
  });
});

describe("a statement that gets a module (R404)", () => {
  /** `pay` is imported, then called or not; the evidence is the line with `// here`. */
  const called = async (...lines: string[]): Promise<string> => {
    const code = ["export async function run(o) {", ...lines.map((l) => `  ${l}`), "}"];
    const repo = codeRepo(s, { "src/a.ts": code, "src/fns.ts": ["export function pay(o) {}"] });
    const from = await repo.node("function", "src/a.ts#run", `src/a.ts:1-${code.length}`);
    return repo.link("call", from, await repo.node("function", "src/fns.ts#pay", "src/fns.ts:1"), `src/a.ts:${code.findIndex((l) => l.includes("pay")) + 1}`);
  };

  it.each<[string, string[]]>([
    ["over four lines", ["const {", "  pay: p,", "} = await import(", "  './fns'", ");"]],
    ["a list over lines", ["const {", "  pay,", "  refund,", "} = await import(", "  './fns'", ");"]],
    ["in brackets with a member", ["const pay = (await import('./fns')).pay;"]],
    ["in brackets with a member over lines", ["const pay = (", "  await import('./fns')", ").pay;"]],
    ["in brackets with two members", ["const run = (await import('./fns')).default.pay;"]],
    ["in brackets", ["const { pay } = (await import('./fns'));"]],
    ["with a comment", ["const { pay } = await import(/* webpackChunkName: 'fns' */ './fns');"]],
    ["with a type", ["const pay: Pay = (await import('./fns')).pay;"]],
    ["without a declaration", ["let pay;", "({ pay } = await import('./fns'));"].slice(1)],
    ["given to a variable", ["p = (await import('./fns')).pay;"]],
    ["`require` with a member", ["const p = require('./fns').pay;"]],
    ["`require` over lines", ["const {", "  pay: p,", "} = require(", "  './fns',", ");"]],
    ["`require` without a declaration", ["p = require('./fns').pay;"]],
    ["two of them in a statement", ["const p = require('./fns').pay, q = require('./other').pay;"]],
    ["two of them on a line", ["const p = require('./fns').pay; const q = require('./other').pay;"]],
  ])("is no call: %s", async (_, lines) => {
    expect(await called(...lines)).toBe("string_missing");
  });

  it.each<[string, string[]]>([
    ["what it gives is called", ["const total = (await import('./fns')).pay(o);"]],
    ["the next statement of the line calls", ["const { pay } = await import('./fns'); pay(o);"]],
    ["`then` calls", ["import('./fns').then((m) => m.pay(o));"]],
    ["the next statement calls what `require` gives", ["const { pay } = require('./fns'); pay(o);"]],
    ["what `require` gives is called", ["const total = require('./fns').pay(o);"]],
    ["what a list of `require` gives is called", ["const {", "  pay,", "} = require('./fns'); pay(o);"].slice(2).map((l) => `const { a ${l}`)],
    ["a statement in front of it calls", ["pay(o); const { pay: p } = require('./fns');"]],
    ["it is returned from a call", ["const total = await load(await import('./fns')).pay(o);"]],
  ])("a line that calls stays one: %s", async (_, lines) => {
    expect(await called(...lines)).toBe(OK);
  });
});

describe("a line with many places", () => {
  it.each<[string, string]>([
    ["queries", `f('${"?&".repeat(16_000)}', '/orders' + x, '/orders');`],
    ["paths", `f(${"'/orders/x', ".repeat(16_000)}'/a');`],
    ["texts put together", `f(${"'/orders' + ".repeat(16_000)}'/a');`],
    ["concats", `f('/orders'${".concat('/orders')".repeat(4_000)});`],
    ["brackets", `f(${"(".repeat(2_000)}'/orders'${" + 'a')".repeat(2_000)});`],
  ])("is read in time: %s", async (_, line) => {
    const begin = performance.now();
    await send("src/c.js", "POST /orders", line);
    expect(performance.now() - begin).toBeLessThan(1_000);
  });
});
