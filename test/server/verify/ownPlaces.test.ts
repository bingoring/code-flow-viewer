import { afterAll, describe, expect, it } from "vitest";
import type { NodeKind } from "../../../src/shared/analyzerSchema";
import { codeRepo } from "../../helpers/codeRepo";
import { scratch } from "../../helpers/scratch";

// R405 (R-1): the method and the path of an endpoint are those of one call, or of one entry of a table.
// R406 (R-1): what a name of an event, an action or a screen leads to is its own entry, branch or element only.
// R407 (R-1): a key of an option and the handler of a route are no filters.

const s = scratch();
afterAll(() => s.cleanup());

const OK = "confirmed";
const NOT = "not_in_registration";
const NAMES = ["auth", "guard", "limit", "listOrders", "showOrder", "createOrder", "createCart", "listCarts", "adminOnly", "adminList", "onPaid", "onRefunded", "onOther", "Checkout", "Orders", "Shop"];
const FNS = { "src/fns.ts": NAMES.map((n) => `export function ${n}() {}`) };

const kindOf = (start: string): NodeKind => (start.startsWith("socket:") ? "socket_event" : start.startsWith("action:") ? "queue_action" : start.startsWith("cron:") ? "cron" : start.startsWith("screen:") ? "screen" : "endpoint");

/** A statement in a file, claimed as a start point from its line `first` on. */
function claim(start: string, lines: string[], path = "src/a.ts", first = 1) {
  const repo = codeRepo(s, { [path]: ["const first = 1;", ...lines], ...FNS });
  const at = `${path}:${first + 1}-${lines.length + 1}`;
  const to = async (kind: "function" | "filter", name: string): Promise<string> => {
    const from = await repo.node(kindOf(start), start, at);
    if (!from.verdict.confirmed) return `the start: ${from.verdict.reason}`;
    const line = kind === "function" ? undefined : `${path}:${lines.findIndex((l) => l.includes(name)) + 2}`;
    return repo.link("register", from, await repo.node(kind, `src/fns.ts#${name}`, `src/fns.ts:${NAMES.indexOf(name) + 1}`), line);
  };
  return { step: () => repo.step(kindOf(start), start, at), handler: (name: string) => to("function", name), filter: (name: string) => to("filter", name) };
}

type Shape = [string, string[], string?];

describe("the place of an endpoint (R405)", () => {
  it.each([
    ["GET /orders", ["app.post('/orders', async (req, res) => res.json(await cache.get(req.id)));"]],
    ["GET /orders", ["app.post('/orders', validate((req) => req.get('x-key')), createOrder);"]],
    ["GET /orders", ["app.post('/orders', only('GET'), createOrder);"]],
    ["GET /orders", ["app.post('/orders', { method: 'GET' }, createOrder);"]],
    ["GET /orders", ["app.get('/health', (_, res) => res.json({ next: '/orders' }));"]],
    ["GET /orders", ["app.get('/health', next('/orders'), listOrders);"]],
    ["GET /orders", ["app.use('/orders', proxy({ method: 'GET' }));"]],
    ["GET /orders", ["app.use('/orders', (req, res, next) => cache.get(req.id, next));"]],
    ["GET /orders", ["app.use((req, res, next) => client.get('/orders', next));"]],
    ["GET /orders", ["app.post('/carts', (req, res) => client.get('/orders', res));"]],
    ["GET /orders", ["app.all('/carts', proxy('GET', '/orders'));"]],
    ["GET /orders", ["app.get('/orders/list', cachedAs('/orders'), listOrders);"]],
    ["GET /orders", ["app.get('/admin/orders', adminList);"]],
    ["GET /orders", ["app.get(`${BASE}/admin/orders`, adminList);"]],
    ["GET /orders", ["app.post('/orders', createOrder); // not GET"]],
    ["GET /orders", ["/* app.get('/orders', listOrders); */ app.post('/orders', createOrder);"]],
    ["GET /orders", ["app.get(`/${NAME}`, listOrders);"]],
    ["GET /orders/:id", ["app.get(`/${NAME}/:id`, app.get(CART, listCarts), app.get(ORDER, showOrder));"]],
    ["GET /orders", ["router.route('/carts').get(listCarts).post(notify('/orders'));"]],
    ["GET /orders", ["{ method: 'POST', path: '/orders', allow: 'GET', handler: createOrder },"]],
    ["GET /orders", ["{ method: 'GET', path: '/carts', next: '/orders', handler: listCarts },"]],
    ["GET /orders", ["'/carts': { GET: listCarts }, '/orders': { POST: createOrder },"]],
    ["GET /orders", ["GET: { '/carts': listCarts }, POST: { '/orders': createOrder },"]],
    ["GET /orders", ["['GET', '/carts', listCarts], ['POST', '/orders', createOrder],"]],
    ["GET /orders", ["  @Get('carts') carts() { return []; }", "  @Post('orders') create() { return 1; }"]],
    ["GET /orders", ["@GetMapping(\"/carts\") List<Cart> carts() { return all(); }", "@PostMapping(\"/orders\") Order create() { return one(); }"], "src/A.java"],
    ["GET /orders", ["@RequestMapping(value = \"/orders\", method = RequestMethod.POST) @Cached(\"GET\")", "public Order create() {", "}"], "src/A.java"],
    ["GET /orders", ["@POST @Path(\"/orders\") @Cached(\"GET\")", "public Order create() {", "}"], "src/A.java"],
    ["GET /orders", ["get(\"/carts\") { call.respond(carts()) }", "post(\"/orders\") { call.respond(create()) }"], "src/A.kt"],
    ["POST /orders", ["app.delete('/orders', (req, res) => audit.post(req.id));"]],
    ["POST /orders", ["  .get('/orders', listOrders)", "  .post('/carts', createCart);"]],
    ["POST /orders", ["{ method: 'GET', path: '/orders', handler: listOrders },", "{ method: 'POST', path: '/carts', handler: createCart },"]],
    ["POST /orders", ["router.get('/orders', listOrders); // all of them", "admin.post('/carts', createCart);"]],
    ["POST /orders", ["router.get('/orders', listOrders)", "  .post('/carts', createCart)"]],
    ["GET /orders/:id", ["app.get('/carts/:id', listCarts);"]],
    ["GET /orders/:id", ["app.get('/orders', listOrders);"]],
    ["GET /orders/:id", ["app.get(`${BASE}/carts/:id`, listCarts);"]],
    ["GET /orders/:id", ["  @Get('carts/:id') cart() { return 1; }"]],
    ["GET /orders/:id", ["@GetMapping(\"/carts/{id}\") Cart cart() { return one(); }"], "src/A.java"],
    ["GET /orders/:id", ["get(\"/carts/{id}\") { call.respond(cart()) }"], "src/A.kt"],
    ["GET /orders/:id", ["const order = cache.get(id);"]],
    ["GET /orders/:id", ["app.listen(80, () => { admin.get(PATH, showOrder); admin.get(OTHER, listCarts); });"]],
    ["GET /orders/:id", ["app.on('ready', () => { admin.get(PATH, showOrder); admin.get(OTHER, listCarts); });"]],
    ["GET /orders/:id", ["app.post('/orders/:id', (req, res) => cache.get(req.id, res));"]],
    ["DELETE /orders/:id", ["app.post('/orders/:id/close', (req, res) => { items.delete(req.id); });"]],
    // Its path is not known.
    ["GET /orders/:id", ["app.get(ORDER, showOrder);"]],
    ["GET /orders/:id", ["app.get(paths.order, (req, res) => showOrder(req, res));"]],
    ["GET /orders/:id", ["app.on('GET', ORDER, showOrder);"]],
    ["GET /orders/:id", ["  @Get(ORDER) show() { return 1; }"]],
    ["GET /orders/:id", ["@GetMapping(Paths.ORDER) Order show() { return one(); }"], "src/A.java"],
    ["GET /orders/:id", ["GET: showOrder,", "DELETE: createOrder,"]],
    ["GET /orders/:id", ["cache.get(key, showOrder);"]],
    ["GET /orders", ["app.get('/orders' + SUFFIX, listOrders);"]],
    ["GET /orders", ["app.get(`/orders${SUFFIX}`, listOrders);"]],
    ["GET /orders", ["app.get('/*', listOrders);"]],
    ["GET /orders/:id", ["app.get('*', showOrder);"]],
    ["GET /orders/:id", ["app.get('/orders/*', showOrder);"]],
    // The chain that it goes on with is of another path.
    ["DELETE /orders/:id", ["app.route('/carts/:id')", "  .delete(auth, createCart);"], "src/a.ts", 2],
    ["DELETE /orders/:id", ["app.route(CART)", "  .get(listCarts)", "  .delete(auth, createCart);"], "src/a.ts", 3],
    // No registration.
    ["GET /orders", ["_.get(order, '/orders', listOrders);"]],
    ["GET /orders", ["const run = handlers.get('/orders') ?? listOrders;"]],
    ["GET /orders", ["const orders = await client.get('/orders', options);"]],
    ["GET /orders", ["client.get('/orders', options).then(listOrders);"]],
    ["GET /orders", ["request(app).get('/orders').expect(200);"]],
    ["GET /orders", ["app.use('/api', proxy({ method: 'GET', path: '/orders' }), listOrders);"]],
    ["GET /orders", ["const link = { rel: 'list', target: { method: 'GET', path: '/orders' }, handler: listOrders };"]],
    ["GET /orders", ["log('GET /orders', listOrders);"]],
    ["GET /orders", ["server.route({ verb: 'POST', name: 'GET', path: '/orders', handler: listOrders });"]],
    ["GET /orders", ["res.view({ links: [{ method: 'GET', path: '/orders' }], run: listOrders });"]],
    ["GET /orders", ["export const cart = { links: [{ method: 'GET', path: '/orders' }], show: listOrders };"]],
    ["GET /orders", ["export const docs = { examples: ['GET', '/orders', listOrders] };"]],
    ["GET /orders", [`export const docs = { examples: ${"{ a: ".repeat(30)}['GET', '/orders', listOrders]${" }".repeat(30)} };`]],
    ["GET /orders", ["  @ApiLink({ method: 'GET', path: '/orders' }) @Post('carts') createCart() { return 1; }"]],
    ["GET /orders", ["  @ApiOperation({ summary: 'GET /orders' }) @Post('carts') createCart() { return 1; }"]],
    // Every other path.
    ["GET /orders", ["if (req.method === 'GET' && !req.url.startsWith('/orders')) return onOther(req);"]],
    ["GET /orders", ["if (req.method === 'GET' && !['/orders', '/carts'].includes(req.url)) return onOther(req);"]],
    ["GET /orders", ["if (req.method === 'GET' && req.url.startsWith('/orders') === false) return onOther(req);"]],
    ["GET /orders", ["return req.method === 'GET' && !req.url.startsWith('/orders') ? onOther(req) : listOrders(req);"]],
    ["GET /orders", ["if (\"GET\".equals(r.method()) && !\"/orders\".equals(r.path())) { onOther(r); }"], "src/A.java"],
  ] as [string, string[], string?, number?][])("is not %s: %j", async (start, lines, path, first) => {
    expect(await claim(start, lines, path, first).step()).toBe(NOT);
  });

  it.each([
    ["GET /orders", ["app.get('/orders', listOrders);"]],
    ["GET /api/orders", ["app.get('/orders', listOrders);"]],
    ["GET /orders", ["app.get('/', listOrders);"]],
    ["GET /orders", ["app.get('/orders/', listOrders);"]],
    ["GET /orders", ["app.get('/orders$', listOrders);"]],
    ["GET /orders", ["app.get(`${BASE}/orders`, listOrders);"]],
    ["GET /orders", ["app.get(BASE + '/orders', listOrders);"]],
    ["GET /orders", ["app.get(/^\\/orders$/, listOrders);"]],
    ["GET /orders", ["app.get(['/orders', '/o'], listOrders);"]],
    ["GET /orders", ["app['get']('/orders', listOrders);"]],
    ["GET /orders", ["app.on('GET', '/orders', listOrders);"]],
    ["GET /orders", ["app.on(['GET', 'POST'], '/orders', listOrders);"]],
    ["GET /orders", ["app.group('/api', (api) => api.get('/orders', listOrders));"]],
    ["GET /orders", ["app.use('/api', new Hono().get('/orders', listOrders));"]],
    ["GET /orders", ["app.route('/api', new Hono().get('/orders', listOrders));"]],
    ["GET /orders", ["app.listen(80, () => admin.get('/orders', listOrders));"]],
    ["GET /orders", ["router.path('/orders').get(listOrders);"]],
    ["GET /orders", ["mux.handle('GET /orders', listOrders);"]],
    ["GET /orders", ["server.route({ method: 'GET', path: '/orders', handler: listOrders });"]],
    ["GET /orders", ["server.route({ method: ['GET', 'HEAD'], url: '/orders', handler: listOrders });"]],
    ["GET /orders", ["{ method: RequestMethod.GET, path: '/orders', handler: listOrders },"]],
    ["GET /orders", ["server.route({ verb: 'GET', path: '/orders', handler: listOrders });"]],
    ["GET /orders", ["{ path: '/orders', methods: { get: listOrders } },"]],
    ["GET /orders", ["method: 'GET',", "path: '/orders',", "handler: listOrders,"]],
    ["GET /orders", ["'/orders': { GET: listOrders, POST: createOrder },"]],
    ["GET /orders", ["'/orders': { get: { handler: listOrders } },"]],
    ["GET /orders", ["'/orders': { GET(req) { return listOrders(req); } },"]],
    ["GET /orders", ["GET: { '/orders': listOrders },"]],
    ["GET /orders", ["'GET /orders': listOrders,"]],
    ["GET /orders", ["['GET', '/orders', listOrders],"]],
    ["GET /orders", ["export const api = { routes: [['GET', '/orders', listOrders]] };"]],
    ["GET /orders", ["export const api = { data: () => { const own = ['GET', '/orders', listOrders]; return [own]; } };"]],
    ["GET /orders", ["export const api = { data: [{ method: 'GET', path: '/orders', handler: listOrders }] };"]],
    ["GET /orders", ["case 'GET /orders': return listOrders(req);"]],
    ["GET /orders", ["if (req.method === 'GET' && req.url === '/orders') return listOrders(req);"]],
    ["GET /orders", ["if (req.method === 'GET' && req.url.startsWith('/orders')) {", "  return listOrders(req);", "}"]],
    ["GET /orders", ["  @Get('orders') list() { return []; }"]],
    ["GET /orders", ["  @Get(['orders', 'o']) list() { return []; }"]],
    ["GET /orders", ["  @Get({ path: 'orders' }) list() { return []; }"]],
    ["GET /orders", ["@GetMapping(\"/orders\")", "public List<Order> list() {", "}"], "src/A.java"],
    ["GET /orders", ["@GetMapping", "public List<Order> list() {", "}"], "src/A.java"],
    ["GET /orders", ["@GetMapping({\"/orders\", \"/o\"})", "public List<Order> list() {", "}"], "src/A.java"],
    ["GET /orders", ["@GetMapping(path = \"/orders\", produces = \"application/json\")", "public List<Order> list() {", "}"], "src/A.java"],
    ["GET /orders", ["@RequestMapping(value = \"/orders\", method = RequestMethod.GET)", "public List<Order> list() {", "}"], "src/A.java"],
    ["GET /orders", ["@GET @Path(\"/orders\")", "public List<Order> list() {", "}"], "src/A.java"],
    ["GET /orders", ["@Path(\"/orders\")", "@GET", "public List<Order> list() {", "}"], "src/A.java"],
    ["GET /orders", ["@GET", "public List<Order> list() {", "}"], "src/A.java"],
    ["GET /orders", ["get(\"/orders\") {", "  call.respond(list())", "}"], "src/A.kt"],
    ["GET /orders", ["@GetMapping(\"/orders\") fun list() = service.list()"], "src/A.kt"],
    ["GET /orders/:id", ["app.get('/orders/:id', showOrder);"]],
    ["GET /orders/:id", ["app.get('/:id', showOrder);"]],
    ["GET /orders/:id", ["app.get('/:orderId(\\\\d+)', showOrder);"]],
    ["GET /orders/:id", ["app.get(/^\\/orders\\/(\\d+)$/, showOrder);"]],
    ["GET /orders/:id", ["app.get(`${BASE}/orders/:id`, showOrder);"]],
    ["GET /orders/:id", ["app.get(`/orders/${ID}`, showOrder);"]],
    ["GET /orders", ["app.get('orders', '/orders', listOrders);"]],
    ["GET /orders", ["os.get('/orders').input(schema).handler(listOrders);"]],
    ["GET /orders", ["app.openapi(createRoute({ method: 'get', path: '/orders' }), listOrders);"]],
    ["GET /orders", ["  @Route({ method: 'GET', path: '/orders' }) listOrders() { return []; }"]],
    ["GET /orders", ["return route(GET(\"/orders\"), h::listOrders).andRoute(POST(\"/orders\"), h::createOrder);"], "src/A.java"],
    ["DELETE /orders/:id", ["app.route('/orders/:id')", "  .get(showOrder)", "  .delete(auth, createOrder);"], "src/a.ts", 3],
    ["GET /orders/:id", ["  @Get(':id') show() { return 1; }"]],
    ["GET /orders/:id", ["@GetMapping(\"/{id}\") Order show() { return one(); }"], "src/A.java"],
    ["GET /orders/:id", ["@GET @Path(\"{id}\") Order show() { return one(); }"], "src/A.java"],
    ["GET /files/*", ["app.get('/files/*', showOrder);"]],
    ["GET /orders", ["app.all('/orders', listOrders);"]],
    ["GET /api/orders", ["export const GET = withAuth(listOrders);"], "app/api/orders/route.ts"],
  ] as [string, string[], string?, number?][])("is %s: %j", async (start, lines, path, first) => {
    expect(await claim(start, lines, path, first).step()).toBe(OK);
  });

  it.each<[string, string[], string[], string[], string?]>([
    ["GET /orders", ["export const app = new Hono().get('/admin/orders', adminOnly, adminList).get('/orders', listOrders);"], ["listOrders"], ["adminList"]],
    ["GET /users/:id/orders", ["  .get('/users/:id/orders', adminList)", "  .get('/orders', listOrders);"], ["adminList"], ["listOrders"]],
    ["GET /users/:id/orders", ["  .get('/:id/orders', adminList)", "  .get('/orders', listOrders);"], [], ["adminList", "listOrders"]],
    ["GET /orders", ["'/orders': { GET: listOrders, POST: createOrder },"], ["listOrders"], ["createOrder"]],
    ["GET /orders", ["'/orders': { get: { handler: listOrders }, post: { handler: createOrder } },"], ["listOrders"], ["createOrder"]],
    ["GET /orders", ["'/orders': { GET(req) { return listOrders(req); }, POST(req) { return createOrder(req); } },"], ["listOrders"], ["createOrder"]],
    ["GET /orders", ["{ path: '/orders', methods: { get: listOrders, post: createOrder } },"], ["listOrders"], ["createOrder"]],
    ["GET /orders", ["GET: { '/orders': listOrders, '/carts': listCarts },"], ["listOrders"], ["listCarts"]],
    ["GET /orders", ["['GET', '/orders', listOrders], ['GET', '/carts', listCarts],"], ["listOrders"], ["listCarts"]],
    ["GET /orders", ["method: 'GET', path: '/orders', handler: listOrders }, { method: 'GET', path: '/carts', handler: listCarts }"], ["listOrders"], ["listCarts"]],
    ["GET /orders", ["{ method: RequestMethod.GET, path: '/orders', handler: listOrders }, { method: RequestMethod.POST, path: '/orders', handler: createOrder },"], ["listOrders"], ["createOrder"]],
    ["GET /orders", ["if (req.method === 'GET' && req.url === '/orders') return listOrders(req); else return onOther(req);"], ["listOrders"], ["onOther"]],
    ["GET /orders", ["if (req.method !== 'GET' && req.url === '/orders') return onOther(req);"], [], ["onOther"]],
    ["GET /orders", ["const run = req.method === 'GET' && req.url === '/orders' ? listOrders : onOther;"], ["listOrders"], ["onOther"]],
    ["GET /orders", ["case 'GET /orders': return listOrders(req); case 'GET /carts': return listCarts(req);"], ["listOrders"], ["listCarts"]],
    ["GET /orders/:id", ["app.get('/carts/:id', listCarts).get('/orders/:id', showOrder);"], ["showOrder"], ["listCarts"]],
    ["GET /orders/:id", ["app.get(CART, listCarts).get(ORDER, showOrder);"], [], ["listCarts", "showOrder"]],
    ["GET /orders", ["return route(GET(\"/orders\"), h::listOrders).andRoute(POST(\"/orders\"), h::createOrder);"], ["listOrders"], ["createOrder"], "src/A.java"],
    ["POST /orders", ["return route(GET(\"/orders\"), h::listOrders).andRoute(POST(\"/orders\"), h::createOrder);"], ["createOrder"], ["listOrders"], "src/A.java"],
    ["GET /api/orders", ["export const GET = withAuth(listOrders); export const POST = withAuth(createOrder);"], ["listOrders"], ["createOrder"], "app/api/orders/route.ts"],
    ["GET /orders", ["@GetMapping(\"/orders\") List<Order> listOrders() { return all(); }", "@PostMapping(\"/orders\") Order createOrder() { return one(); }"], ["listOrders"], ["createOrder"], "src/A.java"],
    ["GET /orders", ["match(req).with({ method: 'GET', path: '/orders' }, listOrders).with({ method: 'POST', path: '/orders' }, createOrder);"], ["listOrders"], ["createOrder"]],
    ["GET /orders", ["'/orders': { get: { auth: true, handler: listOrders } },"], ["listOrders"], ["auth"]],
    ["GET /orders", ["app.get('/orders', { auth: false }, listOrders);"], ["listOrders"], ["auth"]],
    ["GET /orders", ["app.get('/orders', (auth: Request, res) => listOrders(res));"], ["listOrders"], ["auth"]],
    ["GET /orders", ["@GET @Path(\"/orders\") List<Order> listOrders() { return all(); }", "@POST @Path(\"/orders\") Order createOrder() { return one(); }"], ["listOrders"], ["createOrder"], "src/A.java"],
    // What a file exports for several methods.
    ["GET /api/orders", ["export default createHandler({ GET: listOrders, POST: createOrder });"], ["listOrders"], ["createOrder"], "pages/api/orders.ts"],
    ["GET /api/orders", ["export default createHandler({ get: listOrders, post: createOrder });"], ["listOrders"], ["createOrder"], "pages/api/orders.ts"],
    ["GET /api/orders", ["export default allow({ GET: { handler: listOrders, role: limit }, POST: { handler: createOrder, role: adminOnly } });"], ["listOrders"], ["createOrder", "adminOnly", "limit"], "pages/api/orders.ts"],
    ["GET /api/orders", ["export default nc().use(auth).get(listOrders).post(createOrder);"], ["listOrders"], ["createOrder"], "pages/api/orders.ts"],
    ["GET /api/orders", ["export default (req, res) => (req.method === 'POST' ? createOrder(req, res) : listOrders(req, res));"], [], ["createOrder"], "pages/api/orders.ts"],
    ["GET /api/orders", ["export default (req, res) => (req.method === 'GET' ? listOrders(req, res) : createOrder(req, res));"], ["listOrders"], ["createOrder"], "pages/api/orders.ts"],
    ["GET /api/orders", ["export default withMethods(['GET', 'POST'], listOrders);"], ["listOrders"], [], "pages/api/orders.ts"],
    ["PUT /api/orders", ["export default createHandler({ GET: listOrders, POST: createOrder });"], [], ["listOrders", "createOrder"], "pages/api/orders.ts"],
    ["GET /api/orders", ["export const { GET, POST } = createRoute({ GET: listOrders, POST: createOrder });"], ["listOrders"], ["createOrder"], "app/api/orders/route.ts"],
    ["GET /api/orders", ["export const GET = router.get(listOrders).post(createOrder).handler();"], ["listOrders"], ["createOrder"], "app/api/orders/route.ts"],
    ["GET /api/orders", ["export { listOrders as GET, createOrder as POST };"], ["listOrders"], ["createOrder"], "app/api/orders/route.ts"],
    ["GET /api/orders", ["export default withAuth(listOrders);"], ["listOrders"], [], "pages/api/orders.ts"],
    ["GET /api/orders", ["module.exports = withAuth(listOrders);"], ["listOrders"], [], "pages/api/orders.js"],
    // What the handler is given is none.
    ["GET /orders", ["app.get('/orders', (req, res) => listOrders(req, res, limit));"], ["listOrders"], ["limit"]],
    ["GET /orders", ["app.get('/orders', auth, listOrders);"], ["listOrders"], ["auth"]],
    ["GET /orders", ["app.get('/orders', listOrders, { onError: onOther });"], ["listOrders"], ["onOther"]],
    ["GET /orders", ["app.get('/orders', { schema: createOrder, preHandler: auth }, listOrders);"], ["listOrders"], ["createOrder", "auth"]],
    ["GET /orders", ["server.route({ method: 'GET', path: '/orders', options: { pre: [auth], handler: listOrders } });"], ["listOrders"], ["auth"]],
    ["GET /orders", ["app.get('/orders', controller().listOrders);"], ["listOrders"], []],
    ["GET /orders", ["app.get('/orders', listOrders as RequestHandler);"], ["listOrders"], []],
    ["GET /orders", ["app.get('/orders', isNew ? listOrders : showOrder);"], ["listOrders", "showOrder"], []],
    ["GET /orders", ["app.get('/orders', handlers['listOrders']);"], ["listOrders"], []],
    // Behind the handler a function for errors may stand.
    ["GET /orders", ["app.get('/orders', auth, listOrders, onError);"], ["listOrders"], ["auth", "onError"]],
    ["GET /orders", ["app.get('/orders', auth, listOrders, errors.handleError());"], ["listOrders"], ["auth"]],
    ["GET /orders", ["app.get('/orders', auth, listOrders, (err, req, res, next) => next(err));"], ["listOrders"], ["auth"]],
    ["GET /orders", ["app.get('/orders', auth, listOrders, limit);", "", "function limit(err, req, res, next) {}"], ["listOrders"], ["auth", "limit"]],
    ["GET /orders", ["app.get('/orders', onError);"], ["onError"], []],
    ["GET /orders", ["app.get('/orders', 'Orders.listOrders');"], ["listOrders"], []],
    ["GET /orders", ["app.get('/orders', <Handler>listOrders);"], ["listOrders"], []],
    ["GET /orders", ["app.get('/orders', listOrders!);"], ["listOrders"], []],
    ["GET /orders", ["app.get('/orders', listOrders.bind(orders));"], ["listOrders"], ["Orders"]],
    ["GET /orders", ["@GetMapping(\"/orders\") List<Order> listOrders(@Valid Order showOrder) { return all(); }"], ["listOrders"], ["showOrder"], "src/A.java"],
  ])("leads only to its own handler: %s of %j", async (start, lines, yes, no, path) => {
    const { handler } = claim(start, lines, path);
    for (const name of yes) expect.soft([name, await handler(name)]).toEqual([name, OK]);
    for (const name of no) expect.soft([name, await handler(name)]).not.toEqual([name, OK]);
  });
});

describe("what a name leads to (R406)", () => {
  it.each<[string, string[], string[], string[], string?]>([
    // A condition for every other name.
    ["action:paid", ["if (action !== 'paid') return onOther(msg);"], [], ["onOther"]],
    ["action:paid", ["if (!(action === 'paid')) onOther(msg);"], [], ["onOther"]],
    ["action:paid", ["if ((((((action === 'paid')))))) onPaid(msg); else onOther(msg);"], ["onPaid"], ["onOther"]],
    ["action:paid", ["if (action !== 'paid') return onOther(msg); else return onPaid(msg);"], ["onPaid"], ["onOther"]],
    ["action:paid", ["if (action !== 'paid') { onOther(msg); } else { onPaid(msg); }"], ["onPaid"], ["onOther"]],
    ["action:paid", ["if (action !== 'paid') return; onPaid(msg);"], ["onPaid"], []],
    ["action:paid", ["if (action === 'paid') return onPaid(msg); return onOther(msg);"], ["onPaid"], ["onOther"]],
    ["action:paid", ["if (action === 'paid') onPaid(msg); else onOther(msg);"], ["onPaid"], ["onOther"]],
    ["action:paid", ["if (['paid', 'settled'].includes(action)) onPaid(msg); else onOther(msg);"], ["onPaid"], ["onOther"]],
    ["action:paid", ["if (!\"paid\".equals(action)) { onOther(m); }"], [], ["onOther"], "src/A.java"],
    ["action:paid", ["if (\"paid\".equals(action)) { onPaid(m); } else { onOther(m); }"], ["onPaid"], ["onOther"], "src/A.java"],
    ["action:paid", ["if (!~['paid'].indexOf(action)) return onOther(msg);"], [], ["onOther"]],
    ["action:paid", ["if (-1 === ['paid'].indexOf(action)) return onOther(msg);"], [], ["onOther"]],
    ["action:paid", ["if (['paid'].indexOf(action) <= -1) return onOther(msg);"], [], ["onOther"]],
    ["action:paid", ["if (0 > ['paid'].indexOf(action)) return onOther(msg);"], [], ["onOther"]],
    ["action:paid", ["if (-1 !== ['paid'].indexOf(action)) return onPaid(msg);"], ["onPaid"], []],
    ["action:paid", ["if (isNotAction(msg, 'paid')) return onOther(msg); onPaid(msg);"], ["onPaid"], ["onOther"]],
    ["action:paid", ["builder.addMatcher((a) => a.type !== 'paid', onOther);"], [], ["onOther"]],
    ["action:paid", ["builder.addMatcher((a) => a.type === 'paid', onPaid);"], ["onPaid"], []],
    ["action:paid", ["t != \"paid\" -> onOther(m)", "else -> onPaid(m)"], [], ["onOther"], "src/A.kt"],
    ["action:paid", ["!in listOf(\"paid\") -> onOther(m)", "else -> onPaid(m)"], [], ["onOther"], "src/A.kt"],
    ["action:paid", ["if (action !in listOf(\"paid\")) onOther(m) else onPaid(m)"], ["onPaid"], ["onOther"], "src/A.kt"],
    // The two sides of a choice.
    ["action:paid", ["return action === 'paid' ? onPaid(msg) : onOther(msg);"], ["onPaid"], ["onOther"]],
    ["action:paid", ["return action !== 'paid' ? onOther(msg) : onPaid(msg);"], ["onPaid"], ["onOther"]],
    ["action:paid", ["return !(action === 'paid') ? onOther(msg) : onPaid(msg);"], ["onPaid"], ["onOther"]],
    ["action:paid", ["return action === 'paid' && msg.ok ? onPaid(msg) : onOther(msg);"], ["onPaid"], ["onOther"]],
    ["action:paid", ["return (action === 'paid') ? onPaid(msg) : onOther(msg);"], ["onPaid"], ["onOther"]],
    ["action:paid", ["return action === 'paid' ? onPaid(msg) : action === 'refunded' ? onRefunded(msg) : onOther(msg);"], ["onPaid"], ["onRefunded", "onOther"]],
    ["action:refunded", ["return action === 'paid' ? onPaid(msg) : action === 'refunded' ? onRefunded(msg) : onOther(msg);"], ["onRefunded"], ["onPaid", "onOther"]],
    ["action:paid", ["return \"paid\".equals(action) ? onPaid(m) : onOther(m);"], ["onPaid"], ["onOther"], "src/A.java"],
    ["action:paid", ["action === 'paid' && onPaid(msg); action === 'refunded' && onRefunded(msg);"], ["onPaid"], ["onRefunded"]],
    ["action:paid", ["action !== 'paid' && onOther(msg);"], [], ["onOther"]],
    ["action:paid", ["action !== 'paid' || onPaid(msg);"], ["onPaid"], []],
    ["action:paid", ["action === 'paid' || onOther(msg);"], [], ["onOther"]],
    // What the handler is given, and what stands behind it.
    ["action:paid", ["worker.on('paid', onPaid, { onError: onOther });"], ["onPaid"], ["onOther"]],
    ["action:paid", ["worker.on('paid', (m) => onPaid(m, limit));"], ["onPaid"], ["limit"]],
    ["action:paid", ["on(paid, (s) => onPaid(s)), on(refunded, (s) => onRefunded(s)),"], ["onPaid"], ["onRefunded"]],
    ["action:paid", ["builder.addCase(actions.paid.done, onPaid).addCase(actions.refunded.done, onRefunded);"], ["onPaid"], ["onRefunded"]],
    ["action:onPaid", ["worker.on('onPaid', onPaid);"], ["onPaid"], []],
    ["action:paid", ["consumer.subscribe(\"paid\", this::onPaid);"], ["onPaid"], [], "src/A.java"],
    ["action:paid", ["consumer.subscribe(\"paid\", m -> onPaid(m, limit));"], ["onPaid"], ["limit"], "src/A.java"],
    // The next entry, on its own line or on the same.
    ["action:order.paid", ["handlers['order.paid'] = onPaid;", "handlers['order.refunded'] = onRefunded;"], ["onPaid"], ["onRefunded"]],
    ["action:paid", ["handlers.paid = onPaid;", "handlers.refunded = onRefunded;"], ["onPaid"], ["onRefunded"]],
    ["action:paid", ["handlers.paid = onPaid", "handlers.refunded = onRefunded"], ["onPaid"], ["onRefunded"]],
    ["action:paid", ["async paid(m) { await onPaid(m); },", "async refunded(m) { await onRefunded(m); },"], ["onPaid"], ["onRefunded"]],
    ["action:paid", ["const all = { paid(m) { return onPaid(m); }, refunded(m) { return onRefunded(m); } };"], ["onPaid"], ["onRefunded"]],
    ["action:order.paid", ["const all = { 'order.paid'(m) { return onPaid(m); }, 'order.refunded'(m) { return onRefunded(m); } };"], ["onPaid"], ["onRefunded"]],
    ["action:paid", ["const all = { [Actions.paid](m) { return onPaid(m); }, [Actions.refunded](m) { return onRefunded(m); } };"], ["onPaid"], ["onRefunded"]],
    ["action:onPaid", ["const all = { onPaid, onRefunded };"], ["onPaid"], ["onRefunded"]],
    ["action:onPaid", ["  onPaid,", "  onRefunded,"], ["onPaid"], ["onRefunded"]],
    ["action:paid", ["const paid = () => onPaid();", "const refunded = () => onRefunded();"], ["onPaid"], ["onRefunded"]],
    ["action:paid", ["queue('paid').process(onPaid);", "queue('refunded').process(onRefunded);"], ["onPaid"], ["onRefunded"]],
    ["action:paid", ["queues['paid'].process(onPaid); queues['refunded'].process(onRefunded);"], ["onPaid"], ["onRefunded"]],
    ["action:paid", ["name: 'paid', run: onPaid }, { name: 'refunded', run: onRefunded }"], ["onPaid"], ["onRefunded"]],
    ["action:paid", ["\"paid\" -> onPaid(m)", "\"refunded\" -> onRefunded(m)"], ["onPaid"], ["onRefunded"], "src/A.kt"],
    ["action:paid", ["\"paid\", \"settled\" -> onPaid(m)", "\"refunded\" -> onRefunded(m)"], ["onPaid"], ["onRefunded"], "src/A.kt"],
    ["action:paid", ["\"paid\" -> { onPaid(m) }", "\"refunded\" -> { onRefunded(m) }"], ["onPaid"], ["onRefunded"], "src/A.kt"],
    ["action:paid", ["case \"paid\" -> onPaid(m);", "case \"refunded\" -> onRefunded(m);"], ["onPaid"], ["onRefunded"], "src/A.java"],
    ["action:paid", ["case 'paid': return onPaid(m);", "case 'refunded': return onRefunded(m);"], ["onPaid"], ["onRefunded"]],
    ["action:paid", ["on(isNew ? 'paid' : 'old', onPaid); on('refunded', onRefunded);"], ["onPaid"], ["onRefunded"]],
    ["socket:paid", ["socket.on('paid', onPaid); socket.on('refunded', onRefunded);"], ["onPaid"], ["onRefunded"]],
    ["cron:paid", ["cron.schedule('0 0 * * *', onPaid, { name: 'paid' });", "cron.schedule('0 1 * * *', onRefunded, { name: 'refunded' });"], ["onPaid"], ["onRefunded"]],
    ["action:paid", ["@OnEvent('paid') onPaid(m) { return 1; }", "@OnEvent('refunded') onRefunded(m) { return 1; }"], ["onPaid"], ["onRefunded"]],
    ["action:paid", ["@OnEvent('paid')", "async onPaid(m) {", "  return 1;", "}"], ["onPaid"], []],
    ["cron:paid", ["@Cron('0 0 * * *', { name: 'paid' })", "onPaid() {", "}"], ["onPaid"], []],
    ["action:paid", ["@SqsListener(\"paid\") public void onPaid(M m) { run(m); }", "@SqsListener(\"refunded\") public void onRefunded(M m) { run(m); }"], ["onPaid"], ["onRefunded"], "src/A.java"],
    ["action:paid", ["@RabbitListener(queues = {\"paid\", \"settled\"})", "public void onPaid(M m) {", "}"], ["onPaid"], [], "src/A.java"],
    ["action:paid", ["@KafkaListener(topics = [\"paid\"])", "fun onPaid(m: M) {", "}"], ["onPaid"], [], "src/A.kt"],
    ["action:paid", ["name: 'paid', limit: 5, run: onPaid,"], ["onPaid"], ["limit"]],
    ["action:paid", ["return Map.of(\"paid\", this::onPaid, \"refunded\", this::onRefunded);"], ["onPaid"], ["onRefunded"], "src/A.java"],
    ["action:paid", ["return ImmutableMap.of(\"paid\", this::onPaid, \"refunded\", this::onRefunded);"], ["onPaid"], ["onRefunded"], "src/A.java"],
    ["action:paid", ["return ImmutableMap.<String, H>builder().put(\"paid\", this::onPaid).put(\"refunded\", this::onRefunded).build();"], ["onPaid"], ["onRefunded"], "src/A.java"],
    ["action:paid", ["const all = new Map().set('paid', onPaid).set('refunded', onRefunded);"], ["onPaid"], ["onRefunded"]],
    ["action:paid", ["handlers.set('paid', onPaid); handlers.set('refunded', onRefunded);"], ["onPaid"], ["onRefunded"]],
    ["action:paid", ["const steps = [{ name: 'created', next: 'paid', run: onOther }, { name: 'paid', run: onPaid }];"], ["onPaid"], ["onOther"]],
    ["action:paid", ["const steps = [{ name: 'paid', next: 'refunded', run: onPaid }];"], ["onPaid"], []],
    // The next screen.
    ["screen:/checkout", ["{ path: '/shop', component: Shop, redirect: '/checkout' }, { path: '/checkout', component: Checkout },"], ["Checkout"], ["Shop"]],
    ["screen:/checkout", ["{ path: '/shop', alias: '/checkout', component: Checkout },"], ["Checkout"], []],
    ["screen:/checkout", ["<Route path=\"/checkout\" element={<Checkout />} />", "<Route path=\"/orders\" element={<Orders />} />"], ["Checkout"], ["Orders"], "src/a.tsx"],
    ["action:paid", ["if (m.type === 'paid' || m.kind === 'paid') onPaid(m); else onOther(m);"], ["onPaid"], ["onOther"]],
    ["action:paid", ["const run = { shop: { orders: { paid: onPaid, refunded: onRefunded } } };"], ["onPaid"], ["onRefunded"]],
    ["action:paid", ["const run = m.type === 'refunded' ? onRefunded : m.type === 'paid' ? onPaid : onOther;"], ["onPaid"], ["onRefunded", "onOther"]],
    ["action:paid", ["val m = mapOf(\"paid\" to ::onPaid, \"refunded\" to ::onRefunded)"], ["onPaid"], ["onRefunded"], "src/A.kt"],
    ["screen:/shop/:id", ["const routes = [{ path: '/shop', component: Shop }, { path: '/shop/:id', component: Checkout }];"], ["Checkout"], ["Shop"]],
    ["screen:/checkout", ["<Route path=\"/checkout\"><Checkout /></Route>", "<Route path=\"/orders\"><Orders /></Route>"], ["Checkout"], ["Orders"], "src/a.tsx"],
    ["screen:/shop", ["<Route path=\"/shop\" element={<Shop />}><Route path=\"/checkout\" element={<Checkout />} /></Route>"], ["Shop"], ["Checkout"], "src/a.tsx"],
    ["screen:/checkout", ["{ path: '/checkout', element: <Checkout /> }, { path: '/orders', element: <Orders /> },"], ["Checkout"], ["Orders"], "src/a.tsx"],
    ["screen:/shop", ["{ path: '/shop', component: Shop, children: [{ path: '/checkout', component: Checkout }] },"], ["Shop"], ["Checkout"]],
    ["screen:/checkout", ["path: '/checkout', component: Checkout }, { path: '/orders', component: Orders },"], ["Checkout"], ["Orders"]],
    ["screen:/checkout", ["'/checkout': Checkout, '/orders': Orders,"], ["Checkout"], ["Orders"]],
    ["screen:/checkout", ["case '/checkout': return Checkout; case '/orders': return Orders;"], ["Checkout"], ["Orders"]],
    ["screen:/checkout", ["return path === '/checkout' ? <Checkout /> : <Orders />;"], ["Checkout"], ["Orders"], "src/a.tsx"],
    ["screen:/checkout", ["case '/checkout': return <Checkout />; case '/orders': return <Orders />;"], ["Checkout"], ["Orders"], "src/a.tsx"],
    ["screen:/checkout", ["<Route path=\"/checkout\" element={<Shop><Checkout /></Shop>} errorElement={<Orders />} />"], ["Shop", "Checkout"], ["Orders"], "src/a.tsx"],
  ])("is its own only: %s of %j", async (start, lines, yes, no, path) => {
    const { handler } = claim(start, lines, path);
    for (const name of yes) expect.soft([name, await handler(name)]).toEqual([name, OK]);
    for (const name of no) expect.soft([name, await handler(name)]).not.toEqual([name, OK]);
  });

  it.each<Shape>([
    ["socket:order.updated", ["socket.on('join', (room) => room.emit('order.updated'));"]],
    ["action:paid", ["worker.on('refunded', (m) => queue.add('paid', m));"]],
    ["socket:order.updated", ["app.post('/orders', (req, res) => { io.emit('order.updated', req.body); });"]],
  ])("is no start point in the body of another: %s of %j", async (start, lines) => {
    expect(await claim(start, lines).step()).toBe(NOT);
  });

  it.each<Shape>([
    // The value of a key that says something else.
    ["action:paid", ["{ name: 'created', next: 'paid', run: onOther },"]],
    ["action:paid", ["{ name: 'created', emits: ['paid'], run: onOther },"]],
    ["action:paid", ["worker.on('created', onOther, { deadLetter: 'paid' });"]],
    // R505: also in an annotation.
    ["action:paid", ["@SqsConsumer({ queue: 'orders', deadLetter: { queue: 'paid' } })", "async run(m) { await onOther(m); }"]],
    ["action:paid", ["@Processor({ name: 'orders', onSuccess: { queue: 'paid' } })", "async run(m) { await onOther(m); }"]],
    ["action:paid", ["@OnEvent('created', { emits: { event: 'paid' } })", "async run(m) { await onOther(m); }"]],
    ["action:paid", ["@SqsConsumer({ queue: 'orders', dlq: { queue: 'paid' } })", "async run(m) { await onOther(m); }"]],
    ["action:paid", ["@SqsConsumer({ queue: 'orders', retry: [{ queue: 'paid' }] })", "async run(m) { await onOther(m); }"]],
    ...["redrivePolicy", "errorQueue", "retryTopic", "'dead-letter'", "failure"].map((key): [string, string[]] => ["action:paid", [`@SqsConsumer({ queue: 'orders', ${key}: { queue: 'paid' } })`, "async run(m) { await onOther(m); }"]]),
    ...["dlq", "fallback", "retry", "replyTo", "output", "errorQueue"].map((key): [string, string[]] => ["action:paid", [`consumer.subscribe({ topic: 'orders', ${key}: { queue: 'paid' }, run: onOther });`]]),
    ["action:paid", ["{ name: 'created', onSuccess: { type: 'paid' }, run: onOther },"]],
    ["action:paid", ["const labels = { paid: 'Paid', refunded: 'Refunded' };"]],
    ["screen:/orders", ["{ path: '/checkout', component: Checkout, meta: { back: '/orders' } },"]],
    ["screen:/orders", ["{ path: '/checkout', component: Checkout, redirect: '/orders' },"]],
    ["screen:/orders", ["const menu = [{ to: '/orders', icon: Orders }];"]],
    ["screen:/orders", ["<Route path=\"/login\" element={<Checkout next=\"/orders\" />} />"], "src/a.tsx"],
    ["screen:/orders", ["<Link to=\"/orders\"><Orders /></Link>"], "src/a.tsx"],
    ["screen:/orders", ["navigate('/orders', { state: Orders });"]],
    ["screen:/shop/:id", ["const routes = [{ path: '/shop', component: Shop, children: [{ path: ':id', component: Checkout }] }];"]],
    // A comparison that is no condition for it.
    ["action:paid", ["switch (true) { case m.type !== 'paid': return onOther(m); }"]],
    ["action:paid", ["if (differs(m.type, 'paid')) return onOther(m);"]],
    ["action:paid", ["const isPaid = m.type === 'paid';"]],
    ["action:paid", ["t.takeUnless { it == \"paid\" }?.let { onOther(it) }"], "src/A.kt"],
    ["action:paid", ["t.takeIf { it != \"paid\" }?.let { onOther(it) }"], "src/A.kt"],
    ["action:paid", ["when (t) { !in listOf(\"paid\", \"settled\") -> onOther(t) }"], "src/A.kt"],
    ["action:paid", ["module.exports = paid;"], "src/actions/paid.ts"],
    // What is sent, left, logged or taken away.
    ["action:paid", ["bus.publish('paid', order, onPaid);"]],
    ["action:paid", ["bus.emit('paid', onPaid);"]],
    ["action:paid", ["store.dispatch({ type: 'paid', run: onPaid });"]],
    ["action:paid", ["queue.add('paid', job, onPaid);"]],
    ["action:paid", ["bus.removeListener('paid', onPaid);"]],
    ["action:paid", ["delete handlers.paid;"]],
    ["action:paid", ["log('paid', onPaid);"]],
    ["action:paid", [`emit(${"[".repeat(300)}{ paid: onPaid }${"]".repeat(300)});`]],
    ["action:paid", [`export const docs = { examples: ${"{ a: ".repeat(30)}{ paid: onPaid }${" }".repeat(30)} };`]],
    ["socket:paid", ["socket.off('paid', onPaid);"]],
    ["socket:paid", ["socket.emitWithAck('paid', onPaid);"]],
    // Annotations that send, or that name something else.
    ["action:paid", ["@SendTo(\"paid\") @KafkaListener(topics = \"created\") void onOther(M m) { }"], "src/A.java"],
    ["action:paid", ["@KafkaListener(topics = \"created\", groupId = \"paid\") void onOther(M m) { }"], "src/A.java"],
    ["action:paid", ["@KafkaListener(topics = \"created\", containerFactory = \"paid\") void onOther(M m) { }"], "src/A.java"],
    ["action:paid", ["  @Output('paid') @OnEvent('created') onOther(m) { return 1; }"]],
  ])("does not register it: %s of %j", async (start, lines, path) => {
    expect(await claim(start, lines, path).step()).toBe(NOT);
  });

  // R418: what is sent, made or only told of stands in the same calls and objects as what is registered.
  it.each<Shape>([
    ["action:paid", ["await jobQueue.add('paid', { id });"]],
    ["action:paid", ["await jobQueue.add('paid', build(order));"]],
    ["action:paid", ["export const again = (o) => jobQueue.add('paid', o);"]],
    ["action:paid", ["jobs.add('paid', { id });"]],
    ["action:paid", ["eventQueue.add('paid', { id }, { delay: 5 });"]],
    ["action:paid", ["const data = { id: 1 };", "jobQueue.add('paid', data);"]],
    ["action:paid", ["helpers.addJob('paid', { id });"]],
    ["action:paid", ["jobRow('paid', 'today', true);"]],
    ["action:paid", ["createJob('paid', null);"]],
    ["action:paid", ["queueAll('paid', undefined, 2);"]],
    ["action:paid", ["agenda.schedule('in 1 hour', 'paid', { id });"]],
    ["action:paid", ["createTask('paid', { id });"]],
    ["action:paid", ["queueJob('paid', { id });"]],
    ["action:paid", ["const e = createEvent('paid', { id });"]],
    ["action:paid", ["span.addEvent('paid', { id });"]],
    ["action:paid", ["const events = new QueueEvents('paid', { connection: 1 });"]],
    ["action:paid", ["BullModule.registerQueue({ name: 'paid' })"]],
    ["action:paid", ["await admin.createTopics({ topics: [{ topic: 'paid' }] });"]],
    ["action:paid", ["const asPaid = (o) => ({ type: 'paid', payload: o });"]],
    ["action:paid", ["const message = { type: 'paid', id };"]],
    ["action:paid", ["const options = [{ value: 'paid', label: 'Paid' }];"]],
    ["cron:cleanup", ["return { job: 'cleanup', ok: true };"]],
    ["action:paid", ["return { type: 'paid', run: true };"]],
    ["action:paid", ["type Paid = { type: 'paid'; id: string };"]],
    ["action:paid", ["val names = mapOf(\"paid\" to \"Paid\")"], "src/A.kt"],
    ["screen:/orders", ["const MENU = [", "  { path: '/orders', label: 'Orders' },", "];"]],
    ["screen:/orders", ["setCookie('x', 1, { path: '/orders' });"]],
    ["screen:/orders", ["<MenuItem path=\"/orders\" label=\"Orders\" />"], "src/a.tsx"],
    ["GET /orders", ["const LIMITS = [{ method: 'GET', path: '/orders', max: 10 }];"]],
    ["GET /orders", ["const docs = { '/orders': { get: { summary: 'List' } } };"]],
  ])("is not registered by what only tells of it: %s of %j", async (start, lines, path) => {
    expect(await claim(start, lines, path).step()).toBe(NOT);
  });

  it.each<Shape>([
    ["action:paid", ["jobHandlers.add('paid', onPaid);"]],
    ["action:paid", ["jobHandlers.add('paid', (m) => onPaid(m));"]],
    ["action:paid", ["scheduler.addJob('paid', () => onPaid(1));"]],
    ["action:paid", ["scheduler.createJob({ name: 'paid', run: onPaid });"]],
    ["action:paid", ["agenda.schedule('0 0 * * *', 'paid', onPaid);"]],
    ["action:paid", ["export const paid = task({ id: 'paid', run: (m) => onPaid(m) });"]],
    ["action:paid", ["export const paid = task({ id: 'paid' }, async (m) => onPaid(m));"]],
    ["action:paid", ["queue('paid').process(onPaid);"]],
    ["action:paid", ["const rules = [{ on: 'paid', do: onPaid }];"]],
    ["screen:/orders", ["const routes = [{ path: '/orders', lazy: () => import('./Orders') }, Orders];"]],
    ["screen:/orders", ["<PrivateRoute path=\"/orders\"><Orders /></PrivateRoute>"], "src/a.tsx"],
    ["GET /orders", ["const routes = [{ method: 'GET', path: '/orders', handler: listOrders }];"]],
    ["GET /orders", ["const routes = [['GET', '/orders', listOrders]];"]],
    ["GET /orders", ["const routes = { '/orders': { get: { handler: listOrders } } };"]],
    ["GET /orders", ["createRoute({ method: 'get', path: '/orders', responses: {} });"]],
  ])("is registered by what also says what runs for it: %s of %j", async (start, lines, path) => {
    expect(await claim(start, lines, path).step()).toBe(OK);
  });

  it.each<[string, string[], number, string]>([
    ["a method of the class", ["class Jobs {", "  start() { this.scheduler.addJob('paid', this.onPaid); }", "  onPaid(m) { return 1; }", "}"], 2, OK],
    ["a field of the class", ["class Jobs {", "  start() { this.scheduler.addJob('paid', this.order); }", "  order = { id: 1 };", "}"], 2, NOT],
    ["a bound method", ["class Jobs {", "  start() { this.scheduler.addJob('paid', this.onPaid.bind(this)); }", "}"], 2, OK],
    ["an imported function", ["import { onPaid } from './fns';", "jobHandlers.add('paid', onPaid);"], 2, OK],
    ["a function of the file", ["function run(m) { return 1; }", "jobHandlers.add('paid', run);"], 2, OK],
    ["an arrow function of the file", ["const run = (m) => 1;", "jobHandlers.add('paid', run);"], 2, OK],
    ["a parameter", ["export const again = (order) => {", "  jobQueue.add('paid', order);", "};"], 2, NOT],
    ["a part of a value", ["export const again = (o) => {", "  const { order } = o;", "  return jobQueue.add('paid', order);", "};"], 3, NOT],
    ["an awaited value", ["export const again = async (o) => {", "  const order = await find(o);", "  return jobQueue.add('paid', order);", "};"], 3, NOT],
  ])("knows what a call is given for the name: %s", async (_, lines, first, expected) => {
    expect(await claim("action:paid", lines, "src/a.ts", first).step()).toBe(expected);
  });

  it.each<Shape>([
    ["action:paid", ["const PAID = 'paid';", "worker.on(PAID, onPaid);"]],
    ["cron:paid", ["export const name = 'paid';"]],
    ["action:paid", ["class Paid extends Job { queue = 'paid'; }"]],
    ["action:paid", ["const paid = {"]],
    ["action:paid", ["epic$.pipe(ofType('paid'), map(onPaid));"]],
    // R505: the keys of an annotation that say more of what it registers.
    ...["from", "source", "input", "on", "options", "config"].map((key): Shape => ["action:paid", [`@SqsConsumer({ ${key}: { queue: 'paid' } })`, "async run(m) { await onPaid(m); }"]]),
  ])("registers it, though the handler may stand elsewhere: %s of %j", async (start, lines, path) => {
    expect(await claim(start, lines, path).step()).toBe(OK);
  });

  it.each<Shape>([
    ["socket:order.updated", ["io.on('connection', (socket) => socket.on('order.updated', onPaid));"]],
    ["action:paid", ["worker.once('ready', () => queue.process('paid', onPaid));"]],
    ["socket:order.updated", ["app.listen(80, () => io.on('order.updated', onPaid));"]],
    ["action:paid", ["export const paid = queue('paid', (m) => onPaid(m));"]],
  ])("is one in a callback that registers it: %s of %j", async (start, lines) => {
    const { step, handler } = claim(start, lines);
    expect([await step(), await handler("onPaid")]).toEqual([OK, OK]);
  });

  it("takes what an action file exports, and nothing below it", async () => {
    const { handler } = claim("action:paid", ["export default onPaid;", "export const undo = onRefunded;"], "src/actions/paid.ts");
    expect([await handler("onPaid"), await handler("onRefunded")]).not.toEqual([OK, OK]);
    expect(await handler("onRefunded")).not.toBe(OK);
  });
});

describe("what runs for a name below other entries of its object (R512)", () => {
  const META = ["  meta: {", "    title: 'x',", "    auth: true,", "    level: 1,", "    size: 2,", "  },"];
  const at = (start: string, lines: string[], first: number) => claim(start, lines, "src/a.ts", first).step();

  it.each<[string, string, string[], number]>([
    ["what a route shows", "screen:/orders", ["const routes = [{", "  path: '/orders',", ...META, "  component: Orders,", "}];"], 2],
    ["what a route shows, from its bracket on", "screen:/orders", ["const routes = [", "  { path: '/orders', meta: {", "    title: 'x',", "    auth: true,", "  }, component: Orders },", "];"], 2],
    ["what a route shows, in a call", "screen:/orders", ["const routes = [{", "  path: '/orders',", ...META, "  component: withAuth(Orders),", "}];"], 2],
    ["what a route shows, of some", "screen:/orders", ["const routes = [{", "  path: '/orders',", ...META, "  component: Views.Orders,", "}];"], 2],
    ["the routes below it", "screen:/orders", ["const routes = [{", "  path: '/orders',", ...META, "  children: [{ path: 'new', component: NewOrder }],", "}];"], 2],
    ["the routes below it, and below those", "screen:/orders", ["const routes = [{", "  path: '/orders',", ...META, "  children: [{ path: 'new', children: [{ path: 'a', lazy: () => import('./a') }] }],", "}];"], 2],
    ...["element: withAuth(<Orders />)", "component: import('./orders')", "component: lazy(async () => { return load('./orders'); })"].map((entry): [string, string, string[], number] => [`what a call gives, \`${entry}\``, "screen:/orders", ["const routes = [{", "  path: '/orders',", ...META, `  ${entry},`, "}];"], 2]),
    ["the elements themselves", "screen:/orders", ["const routes = [{", "  path: '/orders',", ...META, "  children: [<Order key=\"a\" />],", "}];"], 2],
    ["the element that is chosen", "screen:/orders", ["const routes = [{", "  path: '/orders',", ...META, "  element: isOpen ? <Orders /> : null,", "}];"], 2],
    ["the elements below it", "screen:/orders", ["const routes = [{", "  path: '/orders',", ...META, "  children: [{ index: true, element: <Orders /> }],", "}];"], 2],
    ["what a route shows in each place", "screen:/orders", ["const routes = [{", "  path: '/orders',", ...META, "  components: { default: Orders, side: () => import('./side') },", "}];"], 2],
    ["what a route shows, in two calls", "screen:/orders", ["const routes = [{", "  path: '/orders',", ...META, "  component: connect(mapState)(Loadable(lazy(() => import('./orders')))),", "}];"], 2],
    ["what a route shows, with a type that it is", "screen:/orders", ["const routes = [{", "  path: '/orders',", ...META, "  component: Orders satisfies FC,", "}];"], 2],
    ["what a route shows, with the type of a function", "screen:/orders", ["const routes = [{", "  path: '/orders',", ...META, "  component: Orders as () => Element,", "}];"], 2],
    ["what a route shows, with a cast", "screen:/orders", ["const routes = [{", "  path: '/orders',", ...META, "  component: (withAuth(Orders as FC) as FC),", "}];"], 2],
    ["what a route loads, in a function", "screen:/orders", ["const routes = [{", "  path: '/orders',", ...META, "  component: () => import('./orders'),", "}];"], 2],
    ["what a route loads", "screen:/orders", ["const routes = [{", "  path: '/orders',", ...META, "  component: lazy(() => import('./orders')),", "}];"], 2],
    ["what a job runs", "action:paid", ["job({", "  id: 'paid',", ...META, "  run: async (p) => { await onPaid(p); },", "});"], 2],
    ["the handler of a table", "action:paid", ["export const jobs = [{", "  name: 'paid',", ...META, "  handler(p) { return onPaid(p); },", "}];"], 2],
    ["what a route loads, by a member", "screen:/orders", ["const routes = [{", "  path: '/orders',", ...META, "  component: React.lazy(() => import('./orders')),", "}];"], 2],
    ["what a route loads, with its type", "screen:/orders", ["const routes = [{", "  path: '/orders',", ...META, "  component: lazy<any>(() => import('./orders')),", "}];"], 2],
    ["what a job runs, by a function with a name", "action:paid", ["job({", "  id: 'paid',", ...META, "  run: async function pay(p) { await onPaid(p); },", "});"], 2],
    ["what a route shows when it is open, with a cast", "screen:/orders", ["const routes = [{", "  path: '/orders',", ...META, "  component: isOpen ? Orders as FC : null,", "}];"], 2],
    ["what a route shows, with its type", "screen:/orders", ["const routes = [{", "  path: '/orders',", ...META, "  component: Orders as FC<Props>,", "}];"], 2],
    ["the element of a route", "screen:/orders", ["const routes = [{", "  path: '/orders',", ...META, "  element: <Orders />,", "}];"], 2],
    ["the element of a route, in a call", "screen:/orders", ["const routes = [{", "  path: '/orders',", ...META, "  element: withAuth(Orders),", "}];"], 2],
    ["the screen of a route, in a function", "screen:/orders", ["const routes = [{", "  path: '/orders',", ...META, "  screen: () => show(Orders),", "}];"], 2],
    ["what a tool runs, by a function", "action:paid", ["const tools = [{", "  name: 'paid',", ...META, "  resolve: (a) => ({ path: pathOf(a) }),", "}];"], 2],
    ["what a tool runs, by a method", "action:paid", ["const tools = [{", "  name: 'paid',", ...META, "  resolve(a) { return onPaid(a); },", "}];"], 2],
    ["the handler of a table, with `async`", "action:paid", ["export const jobs = [{", "  name: 'paid',", ...META, "  async handler(p) { return onPaid(p); },", "}];"], 2],
  ])("is read: %s", async (_, start, lines, first) => {
    expect(await at(start, lines, first)).toBe(OK);
  });

  it("is none: what a call gives, without a key", async () => {
    expect(await claim("action:paid", ["val card = Card(", "  kind = \"paid\",", "  meta = mapOf(", "    \"a\" to 1,", "    \"b\" to 2,", "    \"c\" to 3,", "    \"d\" to 4,", "  ),", "  run(o),", ")"], "src/A.kt", 2).step()).not.toBe(OK);
  });

  it.each<[string, string, string[], number]>([
    ["an imported name", "action:paid", ["import { onPaid } from './paid';", "job({", "  id: 'paid',", ...META, "  run: onPaid,", "});"], 3],
    ["an imported name in short", "action:paid", ["import run, { log } from './paid';", "job({", "  id: 'paid',", ...META, "  run,", "});"], 3],
    ["one imported name of some", "action:paid", ["import log, { onPaid } from './paid';", "job({", "  id: 'paid',", ...META, "  run: onPaid,", "});"], 3],
    ["all of a file by its name", "action:paid", ["import * as onPaid from './paid';", "job({", "  id: 'paid',", ...META, "  run: onPaid,", "});"], 3],
    ["the name of a function of the file", "action:paid", ["job({", "  id: 'paid',", ...META, "  run: onPaid,", "});", "async function onPaid(p) {}"], 2],
    ["the name of a screen", "screen:/orders", ["const routes = [{", "  path: '/orders',", ...META, "  screen: OrdersScreen,", "}];"], 2],
    ["the name of a method", "action:paid", ["class Jobs {", "  start() {", "    job({", "      id: 'paid',", ...META, "      run: this.onPaid,", "    });", "  }", "  onPaid(p) {}", "}"], 4],
    ["a function by the name of the key", "action:paid", ["const run = (p) => onPaid(p);", "job({", "  id: 'paid',", ...META, "  run,", "});"], 3],
    ["the name of a function beside it", "action:paid", ["export function start() {", "  const onPaid = (p) => log(p);", "  job({", "    id: 'paid',", ...META, "    run: onPaid,", "  });", "}"], 4],
    ["the name of a function around it", "action:paid", ["export function start(log) {", "  function onPaid(p) { log(p); }", "  return [1].map(() => {", "    job({", "      id: 'paid',", ...META, "      run: onPaid,", "    });", "  });", "}"], 5],
    ["a value that is imported", "action:paid", ["import { hours } from './time';", "add({", "  name: 'paid',", ...META, "  work: hours,", "});"], 3],
    ["a method of the class with what it is of", "action:paid", ["class Jobs {", "  start() {", "    job({", "      id: 'paid',", ...META, "      run: this.onPaid.bind(this),", "    });", "  }", "  onPaid(p) {}", "}"], 4],
    ["a name of a screen, `view: Compact`", "screen:/orders", ["request({", "  url: '/orders',", ...META, "  view: Compact,", "});"], 2],
    ["a name of a screen, `page: Paging`", "screen:/orders", ["request({", "  url: '/orders',", ...META, "  page: Paging,", "});"], 2],
    ["a name of a screen, `render: Compact`", "screen:/orders", ["request({", "  url: '/orders',", ...META, "  render: Compact,", "});"], 2],
    ["a name of a screen, `element: Element`", "screen:/orders", ["request({", "  url: '/orders',", ...META, "  element: Element,", "});"], 2],
    ["a name of a screen, `loader: Spinner`", "screen:/orders", ["request({", "  url: '/orders',", ...META, "  loader: Spinner,", "});"], 2],
    ["a name of a screen, `lazy: Orders`", "screen:/orders", ["request({", "  url: '/orders',", ...META, "  lazy: Orders,", "});"], 2],
    ["a name of a screen, `children: Orders`", "screen:/orders", ["request({", "  url: '/orders',", ...META, "  children: Orders,", "});"], 2],
    ...["element: el as Element", "loader: spinner as Spinner", "component: value as Component", "element: Element as ReactNode", "loader: Spinner!", "component: Kind.LIST satisfies Kinds"].map((entry): [string, string, string[], number] => [`a name with its type, \`${entry}\``, "screen:/orders", ["request({", "  url: '/orders',", ...META, `  ${entry},`, "});"], 2]),
    // Review 4 of R512: a list counts by what it shows, a name only for a `component`, and a type runs nothing.
    ["routes below it by their names", "screen:/orders", ["const routes = [{", "  path: '/orders',", ...META, "  children: [orders],", "}];"], 2],
    ...["children: []", "children: [{ path: '/orders/new', icon: NewIcon }]", "children: [{ path: '/a', children: [{ path: '/b', icon: <New /> }] }]", "children: [Tab.New, Tab.Old]", "components: []", "loader: [spinner]", "routes: [{ path: '/a', onClick: () => go() }]"].map((entry): [string, string, string[], number] => [`an entry of a menu, \`${entry}\``, "screen:/orders", ["const menu = [{", "  path: '/orders',", ...META, `  ${entry},`, "}];"], 2]),
    ...["element: (el as Element)", "element: [el as Element]", "element: Kind.List", "loader: Loaders.Bar", "redirect: isOn && Routes.Home", "loader: asyncTimeout(5)", "loader: lazy(cfg)", "component: (value as Component)", "component: getKind(value as Component)", "component: pick(() => { go(); })", "element: el instanceof Element", "component: el instanceof Element", "element: document.querySelector(Selector)", "components: Kind.List", "component: { a: Kind }"].map((entry): [string, string, string[], number] => [`none of a screen, \`${entry}\``, "screen:/orders", ["request({", "  url: '/orders',", ...META, `  ${entry},`, "});"], 2]),
    ...["component: NavLink", "loader: <Spinner />", "components: { Row: TableRow }", "components: { Row: () => cell() }"].map((entry): [string, string, string[], number] => [`what is shown beside it, \`${entry}\``, "screen:/orders", ["request({", "  url: '/orders',", ...META, `  ${entry},`, "});"], 2]),
    ...["view", "render", "page", "screen"].map((key): [string, string, string[], number] => [`the parts of a ${key}`, "screen:/orders", ["request({", "  url: '/orders',", ...META, `  ${key}: [{ component: Order }],`, "});"], 2]),
    ["what a route shows, by its name in short", "screen:/orders", ["import component from './orders';", "const routes = [{", "  path: '/orders',", ...META, "  component, Orders,", "}];"], 3],
    ["what only an entry of it shows", "screen:/orders", ["const routes = [{", "  path: '/orders',", "  meta: {", "    title: 'x',", "    component: Orders,", "  },", "}];"], 2],
    ["what the next one shows", "screen:/orders", ["const routes = [{", "  path: '/orders',", ...META, "}, {", "  path: '/checkout',", "  component: Checkout,", "}];"], 2],
    ["what is no more than a text", "action:paid", ["const jobs = [{", "  name: 'paid',", ...META, "  action: 'none',", "}];"], 2],
    ["what is sent", "action:paid", ["import { onPaid } from './paid';", "queue.add({", "  name: 'other',", "  payload: {", "    name: 'paid',", ...META, "    run: (p) => onPaid(p),", "  },", "});"], 5],
    ["what is told", "action:paid", ["socket.emit({", "  name: 'paid',", ...META, "  run: (p) => onPaid(p),", "});"], 2],
    ["what is told with its handler", "action:paid", ["import { onPaid } from './paid';", "socket.emit({", "  name: 'paid',", ...META, "  handler(p) { return onPaid(p); },", "});"], 3],
    ["what is loaded by the name", "action:paid", ["const load = () => import(onPaid);", "job({", "  id: 'paid',", ...META, "  run: onPaid,", "});"], 3],
    ["what is told in a function", "action:paid", ["import { onPaid } from './paid';", "const run = () => emitter.emit([{", "  name: 'paid',", ...META, "  handler: (p) => onPaid(p),", "}]);"], 3],
    ["what runs for the answer to a request", "action:paid", ["$.ajax({", "  type: 'paid',", ...META, "  success: function (res) { show(res); },", "});"], 2],
    ["what runs for the answer, by its name", "action:paid", ["$.ajax({", "  type: 'paid',", ...META, "  success: resolve,", "  error: callback,", "});"], 2],
    ["what runs for the answer, by one of two names", "action:paid", ["$.ajax({", "  type: 'paid',", ...META, "  success: isNew ? handler : new job(x),", "});"], 2],
    ["what a call gives", "action:paid", ["const cards = [{", "  kind: 'paid',", ...META, "  action: linkOf(card),", "}];"], 2],
    ["what a call gives, or none", "action:paid", ["const cards = [{", "  kind: 'paid',", ...META, "  action: card.link ? linkOf(card) : undefined,", "}];"], 2],
    ["what a member holds", "action:paid", ["const cards = [{", "  kind: 'paid',", ...META, "  action: card.action,", "}];"], 2],
    ["a constant", "action:paid", ["const cards = [{", "  kind: 'paid',", ...META, "  action: DEFAULT_ACTION,", "}];"], 2],
    ["some settings", "action:paid", ["const cards = [{", "  kind: 'paid',", ...META, "  action: options,", "}];"], 2],
    ["what a function gets", "action:paid", ["const cardOf = ({ action }) => ({", "  kind: 'paid',", ...META, "  action,", "});"], 2],
    ["what ends a promise", "action:paid", ["waiting.set(id, {", "  type: 'paid',", ...META, "  resolve,", "});"], 2],
    ["what ends a promise, by a function", "action:paid", ["waiting.set(id, {", "  type: 'paid',", ...META, "  resolve: (v) => done(v),", "  reject: (e) => fail(e),", "});"], 2],
    ["what is done beside it, or fails", "action:paid", ["wait({", "  type: 'paid',", ...META, "  effect: (v) => done(v),", "  reject: (e) => fail(e),", "});"], 2],
    ["what is done beside it, by its name", "action:paid", ["wait({", "  type: 'paid',", ...META, "  effect: 'fade',", "});"], 2],
    ["what runs when it is done", "action:paid", ["jobs({", "  name: 'paid',", ...META, "  callback: () => onQueued(),", "});"], 2],
    ["the type of a job", "action:paid", ["type Job = {", "  name: 'paid',", ...META, "  run(o: Order): void,", "};"], 2],
    ["what ends a promise, by an imported name", "action:paid", ["import { resolve } from './paths';", "waiting.set(id, {", "  type: 'paid',", ...META, "  resolve,", "});"], 3],
    ["one kind of what is shown", "screen:/orders", ["request({", "  url: '/orders',", ...META, "  component: Kind.LIST,", "});"], 2],
    ["what a call makes of a kind", "screen:/orders", ["request({", "  url: '/orders',", ...META, "  component: Number(kind),", "});"], 2],
    ["what a button does", "action:paid", ["toast.show({", "  type: 'paid',", ...META, "  action: () => open(),", "});"], 2],
    ["the number of a page", "screen:/orders", ["request({", "  url: '/orders',", ...META, "  page: query.page,", "});"], 2],
    ["the number of a page, by a call", "screen:/orders", ["request({", "  url: '/orders',", ...META, "  page: Number(query.page),", "});"], 2],
    ["one of a type", "screen:/orders", ["request({", "  url: '/orders',", ...META, "  page: query.page as PageNumber,", "});"], 2],
    ["one of some views", "screen:/orders", ["request({", "  url: '/orders',", ...META, "  view: ViewMode.Compact,", "});"], 2],
    ["one of some modes", "screen:/orders", ["request({", "  url: '/orders',", ...META, "  render: Mode.Compact,", "});"], 2],
    ["the numbers of pages", "screen:/orders", ["request({", "  url: '/orders',", ...META, "  page: [1, 2],", "});"], 2],
    ["the first page", "screen:/orders", ["request({", "  url: '/orders',", ...META, "  page: Page.First,", "});"], 2],
    ["what a call makes of a view", "screen:/orders", ["request({", "  url: '/orders',", ...META, "  view: viewOf(Order),", "});"], 2],
    ...["controller: abort", "controller", "listener: el", "work: hours", "worker: worker", "fn: load", "process: process"].map((entry): [string, string, string[], number] => [`a name that the file does not make, \`${entry}\``, "action:paid", ["add({", "  name: 'paid',", ...META, `  ${entry},`, "});"], 2]),
    ["a name that another function makes", "action:paid", ["function stop() { const abort = () => end(); }", "add({", "  name: 'paid',", ...META, "  controller: abort,", "});"], 3],
    ["a name that a type has a member with", "action:paid", ["type Shop = { hours: (day: Day) => void };", "add({", "  name: 'paid',", ...META, "  work: hours,", "});"], 3],
    ["a name that an object has a method with", "action:paid", ["const shop = { hours(day) { return day; } };", "add({", "  name: 'paid',", ...META, "  work: hours,", "});"], 3],
    ["a name of what the function gets", "action:paid", ["function hours() {}", "const cardOf = (hours) => ({", "  name: 'paid',", ...META, "  work: hours,", "});"], 3],
    ["a view by a name that sounds like one that loads", "screen:/orders", ["request({", "  url: '/orders',", ...META, "  view: lazyView,", "});"], 2],
    ["a page by a name that sounds like one that loads", "screen:/orders", ["request({", "  url: '/orders',", ...META, "  page: asyncPage,", "});"], 2],
    ["what stands beside an import", "action:paid", ["import { log } from './log';", "add({", "  name: 'paid',", ...META, "  controller: abort,", "});"], 3],
    ["one of some words", "screen:/orders", ["request({", "  url: '/orders',", ...META, "  view: View.LIST,", "});"], 2],
    ["none at all", "action:paid", ["const cards = [{", "  kind: 'paid',", ...META, "  action: undefined,", "}];"], 2],
    ["an object", "action:paid", ["const cards = [{", "  kind: 'paid',", ...META, "  action: { open: linkOf },", "}];"], 2],
    ["a value with the name of the key", "action:paid", ["const action = linkOf(card);", "const card = {", "  kind: 'paid',", ...META, "  action,", "};"], 3],
    ["what it takes over from a table of handlers", "action:paid", ["const jobs = [{", "  name: 'paid',", ...META, "  ...handlers,", "}];"], 2],
  ])("is none: %s", async (_, start, lines, first) => {
    expect(await at(start, lines, first)).toBe(NOT);
  });

  // Review 4 of R512: a menu on its line, or over some, is none of a screen.
  it.each<[string, string[]]>([
    ["on one line", ["const menu = [{ path: '/orders', title: 'Orders', children: [{ path: '/orders/new', icon: NewIcon }] }];"]],
    ["on one line, with many in one another", [`const menu = [{ path: '/orders', title: 'Orders', children: ${"[{ path: '/a', children: ".repeat(3_000)}[{ path: '/b', icon: NewIcon }]${" }]".repeat(3_000)} }];`]],
    ["on one line, without any below it", ["const menu = [{ path: '/orders', title: 'Orders', children: [] }];"]],
    ["on one line, with the paths below it", ["const menu = [{ path: '/orders', title: 'Orders', children: ['/orders/new', '/orders/old'] }];"]],
    ["on one line, with a path and an entry below it", ["const menu = [{ path: '/orders', title: 'Orders', children: ['/orders/new', { path: '/orders/old', icon: OldIcon }] }];"]],
    ["in an element", ["<Menu items={[{ path: '/orders', children: [{ path: '/orders/new', title: 'New' }] }]} />"]],
    ["over some lines", ["const menu = [", "  {", "    path: '/orders',", "    children: [", "      { path: '/orders/new', icon: NewIcon },", "    ],", "  },", "];"]],
    ["over some lines, without any below it", ["const menu = [", "  {", "    path: '/orders',", "    children: [", "    ],", "  },", "];"]],
  ])("is none of a menu %s", async (_, lines) => {
    expect(await claim("screen:/orders", lines, "src/a.tsx", lines.findIndex((l) => l.includes("'/orders'")) + 1).step()).toBe(NOT);
  });

  it.each<[string, string[]]>([
    ["on one line", ["const routes = [{ path: '/orders', title: 'Orders', children: [{ path: 'new', component: NewOrder }] }];"]],
    ["on one line, with some that are not read", ["const routes = [{ path: '/orders', title: 'Orders', children: [...more] }];"]],
    ["over some lines, with some that are not read", ["const routes = [", "  {", "    path: '/orders',", "    children: [", "      ...more,", "    ],", "  },", "];"]],
    ["over some lines", ["const routes = [", "  {", "    path: '/orders',", "    children: [", "      { path: 'new', component: NewOrder },", "    ],", "  },", "];"]],
  ])("is read of routes %s", async (_, lines) => {
    expect(await claim("screen:/orders", lines, "src/a.tsx", lines.findIndex((l) => l.includes("'/orders'")) + 1).step()).toBe(OK);
  });

  it("is read of a list of handlers, by whatever names them", async () => {
    expect(await claim("action:paid", ["const jobs = [{ name: 'paid', handlers: [{ target: onPaid }] }];"]).step()).toBe(OK);
  });

  const MEMBERS = ["  run: (o: Order) => void;", "  name: 'paid';"];
  it.each<[string, string[]]>([
    ["a type", ["type Job = {", ...MEMBERS, "};"]],
    ["a type on one line", ["type Job = { run: (o: Order) => void; name: 'paid' };"]],
    ["a type with commas", ["type Job = { name: 'paid', run: (o: Order) => void };"]],
    ["an interface", ["interface Job extends Base<Order> {", ...MEMBERS, "}"]],
    ["an interface over some lines", ["export interface Job", "  extends Base,", "    Other {", ...MEMBERS, "}"]],
    ["one of some types", ["type Job =", "  | { a: 1 }", "  | {", ...MEMBERS, "  };"]],
    ["one of two types", ["type Job = Base & {", ...MEMBERS, "};"]],
    ["a type in another one", ["type Jobs = {", "  a: {", ...MEMBERS, "  };", "};"]],
    ["a type in a list of them", ["type Jobs = [{", ...MEMBERS, "}];"]],
    ["what a member of a type gives", ["interface Jobs {", "  make: () => {", ...MEMBERS, "  };", "}"]],
    ["the type of a type", ["type Job = Extract<Jobs, {", ...MEMBERS, "}>;"]],
    ["what a type gives", ["type Make = () => {", ...MEMBERS, "};"]],
    ["the other side of a type", ["type Job<T> = T extends A ? never : {", ...MEMBERS, "};"]],
    ["the type of a parameter", ["const f = (job?: {", ...MEMBERS, "}) => job;"]],
    ["one of the types of a parameter", ["const f = (job: Name | {", ...MEMBERS, "}) => job;"]],
    ["both types of a parameter", ["const f = (job: Name & {", ...MEMBERS, "}) => job;"]],
    ["the type of a pattern", ["function f({ run }: {", ...MEMBERS, "}) {}"]],
    ["the type of what a function gives", ["function f(): {", ...MEMBERS, "} { return job; }"]],
    ["the type of a variable", ["let job: {", ...MEMBERS, "};"]],
    ["the type of a list", ["const jobs: {", ...MEMBERS, "}[] = [];"]],
    ["the type of a cast", ["const job = load() as {", ...MEMBERS, "};"]],
    ["the type that a value has to have", ["const job = load() satisfies {", ...MEMBERS, "};"]],
    ["the type of a variable of a function", ["function start() {", "  const job: {", ...MEMBERS, "  } = load();", "}"]],
    ["the type of a guard", ["function isJob(a: any): a is {", ...MEMBERS, "} { return true; }"]],
    ["the type of a call", ["defineProps<{", ...MEMBERS, "}>();"]],
    // Review 5 of R512
    ["a type with parameters over some lines", ["type Job<", "  T,", "  U extends A,", "> = {", ...MEMBERS, "};"]],
    ["a type with a type in a type over some lines", ["type Job<", "  T extends Map<string, List<Order>>,", "> = {", ...MEMBERS, "};"]],
    ["a type with that of a function over some lines", ["type Job<", "  T = (o: Order) => void,", "> = {", ...MEMBERS, "};"]],
    ["the keys of a cast", ["const key = name as keyof {", ...MEMBERS, "};"]],
    ["an interface of others over some lines", ["interface Job extends", "  Base<Order>,", "  Other {", ...MEMBERS, "}"]],
    ["a class of others over some lines", ["class Job implements", "  Base,", "  Other {", ...MEMBERS, "}"]],
    ["the type of what a method of an object gives", ["const a = {", "  get(): {", ...MEMBERS, "  } { return job; },", "};"]],
    ["the type of what a function of an object gives", ["const a = {", "  get: (): {", ...MEMBERS, "  } => job,", "};"]],
    ["the type of a second variable", ["let a = 1, job: {", ...MEMBERS, "};"]],
    ["a type of what stays as it is", ["const jobs: readonly {", ...MEMBERS, "}[] = [];"]],
    ["the keys of a type", ["type Keys = keyof {", ...MEMBERS, "};"]],
    ["a type with a long head", [`type Job<${Array.from({ length: 300 }, (_, i) => `A${i}`).join(", ")}> = {`, ...MEMBERS, "};"]],
    ["an interface of many others", [`interface Job extends ${Array.from({ length: 300 }, (_, i) => `A${i}`).join(", ")} {`, ...MEMBERS, "}"]],
    ["the fields of a class", ["class Job {", ...MEMBERS, "}"]],
    ["the type of a field", ["class Jobs {", "  private job?: {", ...MEMBERS, "  };", "}"]],
  ])("is none of %s", async (_, lines) => {
    expect(await claim("action:paid", lines, "src/a.ts", lines.findIndex((l) => l.includes("'paid'")) + 1).step()).toBe(NOT);
  });

  const JOB = ["  name: 'paid',", ...META, "  run: (o: Order) => onPaid(o),"];
  it.each<[string, string[]]>([
    ["with a type", ["const job: Job<Order> = {", ...JOB, "};"]],
    ["with a cast in front", ["const job = <Job>{", ...JOB, "};"]],
    ["with a cast behind", ["export default {", ...JOB, "} satisfies Job;"]],
    ["below a type", ["type Name = string", "job = {", ...JOB, "}"]],
    ...["", ";"].map((end): [string, string[]] => [`that is one of two, far below, where lines end with \`${end}\``, [...Array.from({ length: 600 }, (_, i) => `log(${i})${end}`), `n > 3 ? {`, ...JOB, "} : null"]]),
    ["behind a type on its line", ["type Name = string; job = {", ...JOB, "};"]],
    ["that a field of a class gives", ["class A {", "  jobOf = () => ({", ...JOB, "  });", "}"]],
    ["below an interface", ["interface A {", "  b: string", "}", "add({", ...JOB, "})"]],
    ["below a class", ["class A {}", "jobs = [{", ...JOB, "}]"]],
    ["in a variable that is named `type`", ["const type = {", ...JOB, "};"]],
    ["in a class", ["class A extends B<C> {", "  jobs: Job[] = [{", ...JOB, "  }];", "}"]],
    ["for what a class is made of", ["class Paid extends on({", ...JOB, "}) {}"]],
    ["in an entry of a class", ["class A {", "  jobs = {", "    a: {", ...JOB, "    },", "  };", "}"]],
    ["in a method", ["class A {", "  start(): void {", "    add({", ...JOB, "    });", "  }", "}"]],
    ["for a parameter", ["function f(job: Job = {", ...JOB, "}) {}"]],
    ["on the other side of a choice", ["const job = isOld ? old : {", ...JOB, "};"]],
    ["in the choice of a call", ["add(isOld ? old : {", ...JOB, "});"]],
    ["in a function that gives it", ["const jobOf = (type: Type): Job => ({", ...JOB, "});"]],
    ["below a type that ends with others", ["type A = B<string>", "add({", ...JOB, "})"]],
    ["behind the type of a list", ["const jobs: Array<Job> = [{", ...JOB, "}];"]],
    ["when something is greater", ["const job = n > 1 ? {", ...JOB, "} : null;"]],
    ["when something is in between", ["const job = n < 1 && m > 1 ? {", ...JOB, "} : null;"]],
    ["on the other side of a choice of calls", ["const job = isOld ? jobOf(a) : {", ...JOB, "};"]],
    ["at the end of a long chain", ["new Jobs()", ...Array.from({ length: 60 }, (_, i) => `  .add({ name: 'a${i}', run })`), "  .add({", ...JOB, "});"]],
    ...["function", "class", "interface", "return"].map((key): [string, string[]] => [`by the key \`${key}\``, ["const tools = [{", `  ${key}: {`, ...JOB, "  },", "}];"]]),
  ])("is read of an object %s", async (_, lines) => {
    expect(await claim("action:paid", lines, "src/a.ts", lines.findIndex((l) => l.includes("'paid'")) + 1).step()).toBe(OK);
  });

  it.each<[string, string[]]>([
    ["many names", ["const jobs = {", ...Array.from({ length: 3_000 }, () => "  name: 'paid', meta: {},"), "};"]],
    ["many functions that may end a promise", ["add({", "  name: 'paid',", ...META, ...Array.from({ length: 8_000 }, () => "  resolve: (a) => a,"), "  reject: 1,", "});"]],
  ])("is read in time in an object with %s", async (_, lines) => {
    const start = performance.now();
    expect(await at("action:paid", lines, 2)).toBe(NOT);
    expect(performance.now() - start).toBeLessThan(1_000);
  });
});

describe("the filters of a statement (R407)", () => {
  it.each<[string, string[], string]>([
    ["a key of an option", ["app.get('/orders', { auth: false }, listOrders);"], "auth"],
    ["a key of an option of hapi", ["server.route({ method: 'GET', path: '/orders', options: { auth: false }, handler: listOrders });"], "auth"],
    ["a key in a call", ["app.get('/orders', opts({ guard: false }), listOrders);"], "guard"],
    ["a key of a list of options", ["app.get('/orders', [opts({ limit: 1, guard: false })], listOrders);"], "guard"],
    ["a key in quotes", ["app.get('/orders', opts({ 'x': 1, guard: false }), listOrders);"], "guard"],
    ["what stands behind the handler", ["app.get('/orders', listOrders, auth);"], "auth"],
    ["the handler", ["app.get('/orders', auth);"], "auth"],
    ["the handler behind a filter", ["app.get('/orders', limit, auth);"], "auth"],
    ["the handler of a route", ["app.route('/orders').get(limit, auth);"], "auth"],
    ["the last of a list of handlers", ["app.get('/orders', [limit, auth]);"], "auth"],
    ["the handler of an object", ["server.route({ method: 'GET', path: '/orders', handler: auth });"], "auth"],
    ["the handler among the options", ["app.get('/orders', { preHandler: limit, handler: auth });"], "auth"],
    ["the last of a list behind a filter", ["app.get('/orders', limit, [guard, auth]);"], "auth"],
    ["the handler in a call", ["app.get('/orders', limit, wrap(auth));"], "auth"],
    ["the handler in calls", ["app.get('/orders', limit(wrap(guard, auth)));"], "auth"],
    ["what a branch calls", ["if (req.method === 'GET' && req.url === '/orders') return auth(req);"], "auth"],
    ["what a case calls", ["case 'GET /orders': return auth(req);"], "auth"],
    ["what a method calls", ["'/orders': { GET(req) { return auth(req); } },"], "auth"],
    ["a call that makes the handler", ["app.get('/orders', limit, auth(repo));"], "auth"],
    ["what the handler is made of", ["app.get('/orders', limit, makeList(auth));"], "auth"],
    ["the call around the handler", ["app.get('/orders', auth(listOrders));"], "auth"],
    ["what makes the object of the handler", ["app.get('/orders', limit, auth().list);"], "auth"],
    ["a handler with a type", ["app.get('/orders', limit, auth as RequestHandler);"], "auth"],
    ["a handler with another cast", ["app.get('/orders', limit, <RequestHandler>auth);"], "auth"],
    ["the handlers of a choice", ["app.get('/orders', limit, isNew ? guard : auth);"], "auth"],
    ["the handler of a table", ["app.get('/orders', limit, handlers['auth']);"], "auth"],
    ["a bound handler", ["app.get('/orders', limit, auth.bind(orders));"], "auth"],
    ["the schema of an option", ["app.get('/orders', { schema: auth, preHandler: limit }, listOrders);"], "auth"],
    ["the error handler of an option", ["app.get('/orders', { errorHandler: auth }, listOrders);"], "auth"],
    ["what a filter is made with", ["app.get('/orders', validate('query', auth), listOrders);"], "auth"],
    ["a text", ["app.get('/orders', only('auth'), listOrders);"], "auth"],
    ["an annotation that skips it", ["@SkipAuth(auth) @Get('orders') listOrders() { return []; }"], "auth"],
    ["a filter of another method of the file", ["app.route('/orders').get(listOrders).post(auth, createOrder);"], "auth"],
    ["a setting of the file", ["const cfg = { guard: false }; app.get('/orders', opts(cfg.guard), listOrders);"], "guard"],
  ])("does not take %s", async (_, lines, name) => {
    expect(await claim("GET /orders", lines).filter(name)).not.toBe(OK);
  });

  it.each<[string, string[], string]>([
    ["an argument", ["app.get('/orders', auth, listOrders);"], "auth"],
    ["a member", ["app.get('/orders', filters.auth, listOrders);"], "auth"],
    ["a member in a call", ["app.get('/orders', wrap(filters.auth), listOrders);"], "auth"],
    ["the value of an option", ["app.get('/orders', { preHandler: auth }, listOrders);"], "auth"],
    ["one of a list of an option", ["app.get('/orders', { preHandler: [limit, auth] }, listOrders);"], "auth"],
    ["the last of a list in front", ["app.get('/orders', [limit, auth], listOrders);"], "auth"],
    ["an option of hapi", ["server.route({ method: 'GET', path: '/orders', options: { pre: [auth] }, handler: listOrders });"], "auth"],
    ["one of a list behind another", ["app.get('/orders', limit, [auth, listOrders]);"], "auth"],
    ["one in a call around the handler", ["app.get('/orders', compose(auth, listOrders));"], "auth"],
    ["one in a call that chains them", ["app.get('/orders', chain([limit, auth, listOrders]));"], "auth"],
    ["one in front of a handler that is made", ["app.get('/orders', auth, makeList(repo));"], "auth"],
    ["one in front of a member of a call", ["app.get('/orders', auth, controller().list);"], "auth"],
    ["the argument of an annotation", ["@UseGuards(limit, auth) @Get('orders') listOrders() { return []; }"], "auth"],
    ["a call with options", ["app.get('/orders', auth({ guard: false }), listOrders);"], "auth"],
    ["one of a choice", ["app.get('/orders', isTest ? limit : auth, listOrders);"], "auth"],
    ["an argument in front of a function", ["app.get('/orders', auth, (req, res) => {", "  res.json([]);", "});"], "auth"],
    ["an argument of a route", ["app.route('/orders').get(auth, listOrders);"], "auth"],
    ["a list that is spread", ["app.get('/orders', ...auth, listOrders);"], "auth"],
    ["an option behind the handler", ["app.get('/orders', { handler: listOrders, preHandler: auth });"], "auth"],
    ["the annotation of a parameter", ["@Get('orders') listOrders(@Query(auth) q) { return q; }"], "auth"],
  ])("takes %s", async (_, lines, name) => {
    expect(await claim("GET /orders", lines).filter(name)).toBe(OK);
  });

  it.each<[string, string, string[], string[]]>([
    ["pages/api/orders.ts", "export default withAuth(listOrders);", ["withAuth"], ["listOrders"]],
    ["pages/api/orders.ts", "export default withAuth(listOrders)", ["withAuth"], ["listOrders"]],
    ["pages/api/orders.js", "module.exports = withAuth(listOrders);", ["withAuth"], ["listOrders"]],
    ["pages/api/orders.ts", "export default withMethods(['GET', 'POST'], listOrders);", [], ["listOrders"]],
    ["pages/api/orders.ts", "export default nc().use(withAuth).get(listOrders).post(limit, createOrder);", ["withAuth"], ["limit", "listOrders", "createOrder"]],
    ["app/api/orders/route.ts", "export const GET = withAuth(listOrders);", ["withAuth"], ["listOrders"]],
  ])("of the file %s: %s", async (path, line, yes, no) => {
    const names = [...yes, ...no];
    const repo = codeRepo(s, { [path]: [line], "src/fns.ts": names.map((n) => `export function ${n}() {}`) });
    const from = await repo.node("endpoint", "GET /api/orders", `${path}:1`);
    const filter = async (n: string): Promise<string> => repo.link("register", from, await repo.node("filter", `src/fns.ts#${n}`, `src/fns.ts:${names.indexOf(n) + 1}`), `${path}:1`);
    for (const n of yes) expect.soft([n, await filter(n)]).toEqual([n, OK]);
    for (const n of no) expect.soft([n, await filter(n)]).not.toEqual([n, OK]);
  });

  /** Whether `guard` is the filter of a `.use(` some lines above the route, and whether that line can be its step: in a file, and in one that is not read. */
  const above = async (use: string): Promise<string[]> => {
    const repo = codeRepo(s, { "src/a.ts": ["const first = 1;", use, "", "", "", "app.get('/orders', listOrders);"], "src/a.vue": ["<script>", use, "</script>", "<template><p>Don't</p></template>"], ...FNS });
    const link = await repo.link("register", await repo.node("endpoint", "GET /orders", "src/a.ts:6"), await repo.node("filter", "src/fns.ts#guard", `src/fns.ts:${NAMES.indexOf("guard") + 1}`), "src/a.ts:2");
    return [link, await repo.step("filter", "src/a.ts#guard", "src/a.ts:2"), await repo.step("filter", "src/a.vue#guard", "src/a.vue:2")];
  };

  it.each(["app.use(only({ name: 'guard' }));", "app.use(only('guard'));", "app.use(limit({ store: guard }));", "app.use(helmet({ guard: false }));", "app.use(opts({ limit: 1, guard: false }));", "app.use('/orders', opts({ guard: false }));", "app.use(opts({ a: { guard: false } }));"])("does not take a key of %s", async (use) => {
    expect(await above(use)).toEqual(["string_missing", "symbol_missing", "symbol_missing"]);
  });

  it.each(["app.use(guard);", "app.use(guard({ audit: true }));", "app.use(isTest ? limit : guard);", "app.use(wrap(guard));", "app.use({ handler: guard });", "app.use(filters.guard);"])("takes the filter of %s", async (use) => {
    expect(await above(use)).toEqual([OK, OK, OK]);
  });
});

describe("the time that a statement with many places takes (R366)", () => {
  const many = (n: number, text: string): string => Array.from({ length: n }, () => text).join("");

  it.each<[string, string, string]>([
    ["names in a list", "action:paid", `x([${many(20_000, "'paid', ")}'paid']);`],
    ["routes of a chain", "GET /orders", `app${many(16_000, ".get('/orders', a)")};`],
    ["methods in texts", "GET /orders", `f([${many(16_000, "'GET', ")}'/orders']);`],
    ["choices", "action:paid", `x(${many(16_000, "a === 'paid' ? b : ")}c);`],
    ["conditions", "action:paid", many(16_000, "if (a === 'paid') b(); ")],
    ["calls in calls", "GET /orders", `${many(10_000, "f(")}app.get('/orders', a)${many(10_000, ")")};`],
    ["lists in lists", "action:paid", `x(${many(5_000, "['paid', ")}b${many(5_000, "]")});`],
    ["brackets of a condition", "action:paid", `if (${many(5_000, "(")}a !== 'paid'${many(5_000, ")")}) b(); else c();`],
    ["the same function in many arguments", "POST /orders", `app.post('/orders', f(${many(10_000, "g(a, b), ")}run));`],
    ["screens", "screen:/checkout", many(8_000, "<Route path=\"/checkout\" element={<A />} />")],
  ])("grows with its size: %s", async (_, start, line) => {
    const begin = performance.now();
    await claim(start, [line], start.startsWith("screen:") ? "src/a.tsx" : "src/a.ts").handler("onPaid");
    expect(performance.now() - begin).toBeLessThan(4000);
  });
});
