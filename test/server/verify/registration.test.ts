import { afterAll, describe, expect, it } from "vitest";
import type { NodeKind } from "../../../src/shared/analyzerSchema";
import { codeRepo } from "../../helpers/codeRepo";
import { scratch } from "../../helpers/scratch";

// R356 (R-1): which call of a statement registers the start point. Its handler and its filters are arguments of that one.

const s = scratch();
afterAll(() => s.cleanup());

const OK = "confirmed";
const MISPLACED = "registration_misplaced";
const NAMES = ["auth", "showOrder", "removeOrder", "createCart", "listCarts", "onPaid", "onRefunded", "makeOrder"];
const FNS = { "src/fns.ts": NAMES.map((n) => `export function ${n}() {}`) };
const HEAD = ["import { Router } from 'express';", "const router = Router();", "log('a');"];
const GAP = ["log('a');", "log('b');", "log('c');", "log('d');"];

interface Claim {
  /** The start point: `GET /orders/:id`, `socket:connection`, `action:paid`. */
  start: string;
  /** Its lines as texts: the first line that has the one up to the first below it that has the other. */
  from: string;
  to?: string;
}

const kindOf = (locator: string): NodeKind => (locator.startsWith("socket:") ? "socket_event" : locator.startsWith("action:") ? "queue_action" : locator.startsWith("cron:") ? "cron" : "endpoint");

/** Files whose tokens are read for sure, and ones where a sign in a text of JSX or the parts around a script hide that. */
const FILES: [string, string[]][] = [["src/a.ts", []], ["src/a.tsx", ["export const note = <p>Don't</p>;"]], ["src/b.tsx", ["export const note = <p>Don't -> it</p>;"]], ["src/a.vue", ["</script>", "<template><p>Don't</p></template>"]]];

async function setUp(lines: string[], { start, from, to = from }: Claim, [path, tail]: [string, string[]] = FILES[0]!) {
  const repo = codeRepo(s, { [path]: [...lines, ...tail], ...FNS });
  const first = lines.findIndex((l, i) => i >= HEAD.length && l.includes(from)) + 1;
  const last = lines.findIndex((l, i) => i >= first - 1 && l.includes(to)) + 1;
  expect(first).toBeGreaterThan(0);
  const node = await repo.node(kindOf(start), start, `${path}:${first}-${last}`);
  expect(node.verdict).toEqual({ confirmed: true });
  const fn = (kind: "function" | "filter", name: string) => repo.node(kind, `src/fns.ts#${name}`, `src/fns.ts:${NAMES.indexOf(name) + 1}`);
  return {
    handler: async (name: string): Promise<string> => repo.link("register", node, await fn("function", name)),
    filter: async (name: string): Promise<string> => repo.link("register", node, await fn("filter", name), `${path}:${lines.findIndex((l) => l.includes(name) && !l.includes("import")) + 1}`),
  };
}

describe("the call of the start point among those of a statement", () => {
  it.each<[string, string[], Claim, { yes: string[]; no: string[] }]>([
    ["a route with methods on one line", ["router.route('/orders/:id').get(showOrder).delete(auth, removeOrder);"], { start: "GET /orders/:id", from: "route(" }, { yes: ["showOrder"], no: ["removeOrder", "auth"] }],
    ["the other method of that route", ["router.route('/orders/:id').get(showOrder).delete(auth, removeOrder);"], { start: "DELETE /orders/:id", from: "route(" }, { yes: ["removeOrder"], no: ["showOrder"] }],
    ["a route over several lines", ["router", "  .route('/carts')", "  .get(listCarts)", "  .post(auth, createCart);"], { start: "GET /carts", from: "router", to: "createCart" }, { yes: ["listCarts"], no: ["createCart"] }],
    ["the later method of that route", ["router", "  .route('/carts')", "  .get(listCarts)", "  .post(auth, createCart);"], { start: "POST /carts", from: "router", to: "createCart" }, { yes: ["createCart"], no: ["listCarts"] }],
    ["a chain of routes", ["router.get('/orders/:id', showOrder).delete('/carts', removeOrder);"], { start: "GET /orders/:id", from: "router.get" }, { yes: ["showOrder"], no: ["removeOrder"] }],
    ["a chain of routes with the same method", ["router.get('/carts', listCarts).get('/orders/:id', showOrder);"], { start: "GET /orders/:id", from: "router.get" }, { yes: ["showOrder"], no: ["listCarts"] }],
    ["two statements on a line", ["router.get('/orders/:id', showOrder); router.delete('/orders/:id', removeOrder);"], { start: "GET /orders/:id", from: "router.get" }, { yes: ["showOrder"], no: ["removeOrder"] }],
    ["another statement below, without a semicolon", ["router.get('/orders/:id', showOrder)", "admin.delete('/carts', removeOrder)"], { start: "GET /orders/:id", from: "router.get", to: "admin" }, { yes: ["showOrder"], no: ["removeOrder"] }],
    ["a chain of listeners", ["worker.on('paid', onPaid).on('refunded', onRefunded);"], { start: "action:paid", from: "worker" }, { yes: ["onPaid"], no: ["onRefunded"] }],
    ["a chain of socket events", ["socket.on('paid', onPaid).on('refunded', onRefunded);"], { start: "socket:refunded", from: "socket" }, { yes: ["onRefunded"], no: ["onPaid"] }],
    ["a list of objects", ["server.route([{ method: 'GET', path: '/carts', handler: listCarts }, { method: 'POST', path: '/carts', handler: createCart }]);"], { start: "GET /carts", from: "server" }, { yes: ["listCarts"], no: ["createCart"] }],
    ["the cases of a switch on a line", ["switch (action) {", "  case 'paid': return onPaid(m); case 'refunded': return onRefunded(m);", "}"], { start: "action:paid", from: "case" }, { yes: ["onPaid"], no: ["onRefunded"] }],
    ["every method", ["router.route('/carts').all(auth).get(listCarts).post(createCart);"], { start: "GET /carts", from: "route(" }, { yes: ["listCarts"], no: ["createCart"] }],
  ])("finds the handler of %s", async (_, lines, claim, { yes, no }) => {
    for (const file of FILES) {
      const { handler } = await setUp([...HEAD, ...lines], claim, file);
      for (const name of yes) expect.soft([file[0], name, await handler(name)]).toEqual([file[0], name, OK]);
      for (const name of no) expect.soft([file[0], name, await handler(name)]).toEqual([file[0], name, "not_in_registration"]);
    }
  });

  it.each<[string, string[], Claim]>([
    ["a wrapped handler", ["router.get('/orders/:id', wrap(showOrder));"], { start: "GET /orders/:id", from: "router.get" }],
    ["a function that calls it", ["router.get('/orders/:id', (req, res) => showOrder(req, res));"], { start: "GET /orders/:id", from: "router.get" }],
    ["a path in a constant", ["router.get(ORDER, showOrder);"], { start: "GET /orders/:id", from: "router.get" }],
    ["a path of the mounted router", ["router.get('/', showOrder);"], { start: "GET /orders", from: "router.get" }],
    ["a list of paths", ["router.get(['/orders/:id', '/o/:id'], auth, showOrder);"], { start: "GET /orders/:id", from: "router.get" }],
    ["a pattern", ["router.get(/^\\/orders\\/(\\d+)$/, showOrder);"], { start: "GET /orders/:id", from: "router.get" }],
    ["an object", ["fastify.route({ method: 'GET', url: '/orders/:id', handler: showOrder });"], { start: "GET /orders/:id", from: "fastify" }],
    ["a method in a text", ["app.on('GET', '/orders/:id', showOrder);"], { start: "GET /orders/:id", from: "app.on" }],
    ["a named route", ["router.get('order', '/orders/:id', showOrder);"], { start: "GET /orders/:id", from: "router.get" }],
    ["an app that is made there", ["export default new Hono().get('/orders/:id', showOrder);"], { start: "GET /orders/:id", from: "Hono" }],
    ["an app in a list", ["  .get('/orders/:id', showOrder)"], { start: "GET /orders/:id", from: ".get(" }],
    ["a decorator", ["class A {", "  @Get('orders/:id')", "  @UseGuards(auth)", "  showOrder() {", "  }", "}"], { start: "GET /orders/:id", from: "@Get", to: "showOrder" }],
    ["a table", ["const table = {", "  'GET /orders/:id': showOrder,", "};"], { start: "GET /orders/:id", from: "GET /orders" }],
    ["every method", ["router.all('/orders/:id', showOrder);"], { start: "GET /orders/:id", from: "router.all" }],
    ["types", ["router.get<Params, Body>('/orders/:id', showOrder);"], { start: "GET /orders/:id", from: "router.get" }],
  ])("still finds the handler behind %s", async (_, lines, claim) => {
    // `.all(` is only judged in a file that is read for sure (R306).
    for (const file of lines.join().includes(".all(") ? FILES.slice(0, 1) : FILES) expect.soft([file[0], await (await setUp([...HEAD, ...lines], claim, file)).handler("showOrder")]).toEqual([file[0], OK]);
  });

  it("does not find a handler that only a text of JSX names", async () => {
    const lines = ["router.get('/orders/:id', (req, res) => res.send(<p>showOrder(a) auth</p>));"];
    for (const file of FILES.filter(([path]) => path.endsWith(".tsx"))) {
      const { handler, filter } = await setUp([...HEAD, ...lines], { start: "GET /orders/:id", from: "router.get" }, file);
      expect.soft([file[0], await handler("showOrder"), await filter("auth")]).toEqual([file[0], "not_in_registration", "string_missing"]);
    }
  });

  it.each<[string, string[], Claim]>([
    ["another method of the route", ["router.route('/orders/:id')", "  .get(showOrder)", "  .delete(auth, removeOrder);"], { start: "GET /orders/:id", from: "router.route", to: "removeOrder" }],
    ["another method on the line", ["router.route('/orders/:id').get(showOrder).delete(auth, removeOrder);"], { start: "GET /orders/:id", from: "router.route" }],
    ["a method in front", ["router.route('/orders/:id').post(auth, makeOrder).get(showOrder);"], { start: "GET /orders/:id", from: "router.route" }],
    ["another route of the chain", ["router.get('/orders/:id', showOrder).post('/closed', auth, makeOrder);"], { start: "GET /orders/:id", from: "router.get" }],
    ["a filter behind the route", ["router.get('/orders/:id', showOrder).use(auth);"], { start: "GET /orders/:id", from: "router.get" }],
    ["every method, behind the route", ["router.route('/orders/:id').get(showOrder).all(auth);"], { start: "GET /orders/:id", from: "router.route" }],
    ["another statement on the line", ["router.get('/orders/:id', showOrder); router.delete('/orders/:id', auth, removeOrder);"], { start: "GET /orders/:id", from: "router.get" }],
    ["the body of the handler", ["io.on('connection', (socket) => { socket.use(auth); join(socket); });"], { start: "socket:connection", from: "io.on" }],
    ["a filter of a path in front", ["router.use('/admin', auth).get('/orders/:id', showOrder);"], { start: "GET /orders/:id", from: "router.use" }],
    ["a statement below, without a semicolon", ["router.get('/orders/:id', showOrder)", "admin.use(auth)"], { start: "GET /orders/:id", from: "router.get", to: "admin" }],
  ])("takes no filter of %s", async (_, lines, claim) => {
    for (const file of FILES) expect.soft([file[0], await (await setUp([...HEAD, ...lines], claim, file)).filter("auth")]).not.toEqual([file[0], OK]);
  });

  it.each<[string, string[], Claim]>([
    ["an argument", ["router.get('/orders/:id', auth, showOrder);"], { start: "GET /orders/:id", from: "router.get" }],
    ["an argument of the later method", ["router.route('/orders/:id').get(showOrder).delete(auth, removeOrder);"], { start: "DELETE /orders/:id", from: "router.route" }],
    ["every method in front", ["router.route('/orders/:id')", "  .all(auth)", "  .get(showOrder);"], { start: "GET /orders/:id", from: "router.route", to: "showOrder" }],
    ["a `.use(` in front", ["router.use(auth).get('/orders/:id', showOrder);"], { start: "GET /orders/:id", from: "router.use" }],
    ["a `.use(` of the path in front", ["router.use('/orders', auth).get('/orders/:id', showOrder);"], { start: "GET /orders/:id", from: "router.use" }],
    ["a list", ["router.get('/orders/:id', [auth, log], showOrder);"], { start: "GET /orders/:id", from: "router.get" }],
    ["a call that makes it", ["router.get('/orders/:id', auth({ role: 'admin' }), (req, res) => {", "  res.json({});", "});"], { start: "GET /orders/:id", from: "router.get", to: "});" }],
    ["an object", ["fastify.get('/orders/:id', { preHandler: [auth] }, showOrder);"], { start: "GET /orders/:id", from: "fastify" }],
    ["a decorator", ["class A {", "  @Get('orders/:id')", "  @UseGuards(auth)", "  showOrder() {", "  }", "}"], { start: "GET /orders/:id", from: "@Get", to: "showOrder" }],
  ])("takes the filter that is %s", async (_, lines, claim) => {
    for (const file of FILES) expect.soft([file[0], await (await setUp([...HEAD, ...lines], claim, file)).filter("auth")]).toEqual([file[0], OK]);
  });
});

describe("the variable and the path of the call that registers", () => {
  it.each<[string, string[], Claim]>([
    ["a namespace that a chain leads to", ["io.use(auth);", ...GAP, "io.on('connection', join).of('/admin').on('connection', (socket) => {", "  socket.emit('x');", "});"], { start: "socket:connection", from: "io.on", to: "});" }],
    ["a setting that a chain reads", ["app.use(auth);", ...GAP, "app.use(log).get('shop').get('/:id', (req, res) => {", "  res.json({});", "});"], { start: "GET /orders/:id", from: "app.use(log)", to: "});" }],
    ["an unknown method of a chain", ["app.use(auth);", ...GAP, "app.use(log).area('/admin').get('/:id', (req, res) => {", "  res.json({});", "});"], { start: "GET /orders/:id", from: "app.use(log)", to: "});" }],
    ["a callback behind a chain", ["app.use(auth);", ...GAP, "app.use(json()).listen(80, () => admin.get('/:id', showOrder));"], { start: "GET /orders/:id", from: "app.use(json" }],
    ["a callback of an event", ["app.use(auth);", ...GAP, "app.on('ready', () => admin.get('/:id', showOrder));"], { start: "GET /orders/:id", from: "app.on" }],
    ["a callback of a first event", ["app.use(auth);", ...GAP, "app.once('ready', () => { admin.get('/:id', showOrder); });"], { start: "GET /orders/:id", from: "app.once" }],
    ["a callback of a socket", ["socket.use(auth);", ...GAP, "socket.on('join', (room) => room.on('order.updated', onPaid));"], { start: "socket:order.updated", from: "socket.on" }],
    ["a route in a callback", ["app.use(auth);", ...GAP, "app.listen(80, () => admin.route('/orders').get(showOrder));"], { start: "GET /orders", from: "app.listen" }],
    ["a route in a group", ["app.use(auth);", ...GAP, "app.group((admin) => admin.route('/orders').get(showOrder));"], { start: "GET /orders", from: "app.group" }],
    ["a path in a constant in a callback", ["app.use(auth);", ...GAP, "app.listen(80, () => admin.get(PATH, showOrder));"], { start: "GET /orders/:id", from: "app.listen" }],
    ["one of two paths in constants in a callback", ["app.use(auth);", ...GAP, "app.listen(80, () => { admin.get(PATH, showOrder); admin.get(OTHER, listCarts); });"], { start: "GET /orders/:id", from: "app.listen" }],
    ["one of two paths in constants in a callback of an event", ["app.use(auth);", ...GAP, "app.on('ready', () => { admin.get(PATH, showOrder); admin.get(OTHER, listCarts); });"], { start: "GET /orders/:id", from: "app.on" }],
    ["the path of another route of the chain", ["router.use('/admin', auth);", ...GAP, "router.get('/admin/stats', listCarts)", "  .get('/orders/:id', showOrder);"], { start: "GET /orders/:id", from: "router.get", to: "showOrder" }],
    ["the path of another route on the line", ["router.use('/admin', auth);", ...GAP, "router.get('/admin/stats', listCarts).get('/orders/:id', showOrder);"], { start: "GET /orders/:id", from: "router.get" }],
    ["an optional call below", ["router.use(auth);", ...GAP, "router.get('/:id', 1)", "admin.get?.('/:id', showOrder)"], { start: "GET /orders/:id", from: "router.get", to: "admin" }],
  ])("does not take %s for those of the filter", async (_, lines, claim) => {
    expect(await (await setUp([...HEAD, ...lines], claim)).filter("auth")).toBe(MISPLACED);
  });

  it.each<[string, string[], Claim]>([
    ["behind another filter", ["app.use(auth);", ...GAP, "app.use(log).get('/:id', (req, res) => {", "  res.json({});", "});"], { start: "GET /orders/:id", from: "app.use(log)", to: "});" }],
    ["a later route of a chain", ["router.use('/orders', auth);", ...GAP, "router.get('/admin/stats', listCarts)", "  .get('/orders/:id', showOrder);"], { start: "GET /orders/:id", from: "router.get", to: "showOrder" }],
    ["a server with listeners in its callback", ["io.use(auth);", ...GAP, "io.on('connection', (socket) => { socket.on('paid', onPaid); });"], { start: "socket:connection", from: "io.on" }],
    ["the path of a route", ["router.use('/orders', auth);", ...GAP, "router.route('/orders/:id').get(showOrder);"], { start: "GET /orders/:id", from: "router.route" }],
  ])("takes %s", async (_, lines, claim) => {
    expect(await (await setUp([...HEAD, ...lines], claim)).filter("auth")).toBe(OK);
  });
});
