import { afterAll, describe, expect, it } from "vitest";
import { codeRepo } from "../../helpers/codeRepo";
import { scratch } from "../../helpers/scratch";

// R419 (R-1): a file whose path is the route handles a method where it says so, not where the name of the method only stands.

const s = scratch();
afterAll(() => s.cleanup());

const OK = "confirmed";
const NOT = "not_in_registration";
const HANDLER = "export default async function handler(req, res) {";

const step = (path: string, method: string, lines: string[]) => codeRepo(s, { [path]: lines }).step("endpoint", `${method} /api/orders`, `${path}:1-${lines.length}`);

describe("the methods of a file below pages/api (R419)", () => {
  it.each<[string, string[]]>([
    ["POST", [HANDLER, "  if (req.method !== 'GET') return res.status(405).end();", "  const r = await fetch('https://up.example.com/orders', { method: 'POST' });", "  res.json(await r.json());", "}"]],
    ["DELETE", [HANDLER, "  // DELETE is not supported", "  res.json(await list());", "}"]],
    ["DELETE", [HANDLER, "  log('DELETE is not supported');", "  res.json(await list());", "}"]],
    ["POST", [HANDLER, "  res.setHeader('Allow', 'GET, POST');", "  res.json(await list());", "}"]],
    ["POST", [HANDLER, "  res.setHeader('Allow', ['GET', 'POST']);", "  res.json(await list());", "}"]],
    ["POST", [HANDLER, "  await request('POST', UP, req.body);", "}"]],
    ["POST", [HANDLER, "  await send({ method: Method.POST, body: req.body });", "}"]],
    ["POST", [HANDLER, "  await db.post.create(req.body);", "}"]],
    ["POST", [HANDLER, "  const method = 'POST';", "  await send(method, req.body);", "}"]],
    ["POST", [HANDLER, "  res.json(await api.post('/search', req.query));", "}"]],
    ["POST", ["export default async function handler(req: Req, res: Res): Promise<void> {", "  res.json(await api.post('/search', req.query));", "}"]],
    ["POST", ["export default withAuth(async function handler(req, res): Promise<Map<string, { ok: boolean }>> {", "  return api.post('/search', req.query);", "});"]],
    ["DELETE", ["export default function handler(req, res): void {", "  try {", "    cache.delete('orders');", "  } finally {", "    res.end();", "  }", "}"]],
    ["POST", ["const search = {", "  async run(q: string): Promise<Order[]> {", "    return api.post('/search', q);", "  },", "};", "export default (req, res) => search.run(req.query.q);"]],
    ["POST", ["class Search {", "  first = api.post('/search');", "  get all(): Order[] { return api.post('/search'); }", "}", "export default (req, res) => new Search().all;"]],
    ["POST", ["const isOrder = (o: any): o is Order => api.post('/check', o);", "export default (req, res) => res.json(isOrder(req.query));"]],
    // R507: what stands in the types of a call is no argument.
    ["POST", ["const save = async (o) => unwrap<Order, ApiError>(await api.post('/audit', o));", "export default (req, res) => save(req.body);"]],
    ["POST", ["const save = async (o) => unwrap<Order, Map<string, ApiError>>(wrap<A, B>(await api.post('/audit', o)));", "export default nc().get(save);"]],
    // R508: outside of every function only what the file exports handles a request.
    ["DELETE", ["const seen = new Map();", "seen.delete('x');", "export default (req, res) => res.json([...seen]);"]],
    ["DELETE", ["global.cache?.delete('orders');", HANDLER, "  res.end();", "}"]],
    ["POST", ["const warm = api.post('/warmup');", HANDLER, "  await warm;", "}"]],
    ["POST", ["function warm(client = api.post('/warm')) {}", HANDLER, "  warm();", "}"]],
    ["POST", ["const warm = request('POST', UP);", HANDLER, "  await warm;", "}"]],
    ["POST", ["const warm = api.post('/warmup')", "export default async (req, res) => res.json(await warm)"]],
    ["POST", ["const warm = api.post('/warmup');", "export default withAuth(async function handler(req, res, api = warm) {", "  res.json(await warm);", "});"]],
    ["POST", ["const warm = api.post('/warmup');", "export default handlers({ GET: async (req, res) => res.json(await warm), async HEAD(req, res) { await warm; } });"]],
    ["POST", ["const warm = api.post('/warmup');", "export const other = warm;", "export default nc().get(list);"]],
    ["POST", ["const mock = nc().post(create);", "export default nc().get(list);"]],
    ["DELETE", ["const cache = new Map();", "cache.delete('orders');", "export default withCache(cache, handler);"]],
    ["DELETE", ["const cache = new Map();", "cache.delete(KEY);", "export default withCache(cache, handler);"]],
    ["DELETE", ["const cache = createCache();", "cache.delete('orders');", "export default withCache(cache, handler);"]],
    ["DELETE", ["const cache = createCache();", "cache.delete(KEY);", "export default handlers({ cache: options, GET: list });"]],
    ["POST", ["const orders = await api.post('/search', {});", "export default handlers({ orders });"]],
    ["POST", ["const orders = await api.post(SEARCH, body);", "export default handlers({ orders });"]],
    ["POST", ["const client = connect();", "client.post(WARMUP);", "export default class Orders { client = client; }"]],
    ["POST", ["const list = connect();", "list.post(WARMUP);", "export { list as default } from './list';"]],
    // What only a condition or a loop reaches is not known to be registered.
    ["POST", ["const handler = nc();", "if (enabled) handler.post(create);", "export default handler;"]],
    ["POST", ["const handler = nc();", "if (closed) handler.get(list);", "else handler.post(create);", "export default handler;"]],
    ["POST", ["const api = axios.create({ url });", "if (isWarm) api.post(WARMUP, body);", "export default withApi(api, handler);"]],
    ["DELETE", ["const cache = createCache();", "for (const key of KEYS) cache.delete(key);", "export default withCache(cache, handler);"]],
    ["DELETE", ["const cache = createCache();", "if (isTest) {", "  cache.delete(KEY);", "}", "export default withCache(cache, handler);"]],
    ["POST", ["const handler = nc().get(list);", "function warm() { const handler = client; }", "client.post(WARMUP);", "export default handler;"]],
  ])("does not handle %s in %j", async (method, lines) => {
    expect(await step("pages/api/orders.ts", method, lines)).toBe(NOT);
  });

  it.each<[string, string[]]>([
    ["GET", [HANDLER, "  res.json(await list());", "}"]],
    ["POST", [HANDLER, "  if (req.method === 'POST') await create(req.body);", "}"]],
    ["POST", [HANDLER, "  if (req.method !== 'POST') return res.status(405).end();", "}"]],
    ["POST", [HANDLER, "  if ('POST' === req.method) await create(req.body);", "}"]],
    ["POST", [HANDLER, "  if (req.method === Method.POST) await create(req.body);", "}"]],
    ["POST", [HANDLER, "  if (!['POST', 'PUT'].includes(req.method)) return res.status(405).end();", "}"]],
    ["POST", [HANDLER, "  switch (req.method) {", "    case 'GET': return list();", "    case 'POST': return create(req.body);", "  }", "}"]],
    ["POST", [HANDLER, "  switch (req.method) {", "    case Method.POST: return create(req.body);", "  }", "}"]],
    ["POST", [HANDLER, "  if (!allows(req, res, ['POST'])) return;", "}"]],
    ["POST", [HANDLER, "  assertMethod(req, 'POST');", "}"]],
    ["POST", ["export default allow('POST', create);"]],
    ["POST", ["const app = await build();", "app.post(create);", "export default app;"]],
    ["POST", ["export default withMethods(['GET', 'POST'], create);"]],
    ["POST", ["export default handlers({ GET: list, POST: create });"]],
    ["POST", ["export default handlers({ async POST(req, res) { await create(req.body); } });"]],
    ["POST", ["export default handlers({ 'POST': create });"]],
    ["POST", ["export default nc().get(list).post(create);"]],
    ["POST", ["const log = (o: Order): void => {}", "export default withSession(", "  nc()", "    .get(list)", "    .post(create)", ")"]],
    ["POST", ["export default isTest() ? mock() : { orders: nc().get(list).post(create) };"]],
    ["POST", ["export default nc({ onError(e: Error, req, res): void { res.end(); } }).get(list).post(create);"]],
    ["POST", ["export default nc<Req, Res>().post(create);"]],
    ["POST", ["export default nc<Req, Res>({ onError }).get<Q, B>(list).post<Q, B>(create);"]],
    ["POST", ["const handler = nc();", "handler.get(list);", "handler.post(create);", "export default handler;"]],
    ["POST", ["const router = nc().post(create);", "const wrapped = withSession(router);", "export default wrapped;"]],
    ["POST", ["const router: Router = nc().post(create)", "export { router as default }"]],
    ["POST", ["module.exports = nc().post(create);"]],
    ["POST", ["const router = nc().post(create);", "module.exports.default = router;"]],
    ["POST", ["const app = new Hono();", "app.post('/', create);", "export default handle(app);"]],
    ["POST", ["const app = new Hono().basePath('/api')", "app.route('/orders').post(create)", "export default handle(app)"]],
    ["POST", ["const router = createRouter();", "router.use(auth).post(create);", "export default router.handler({ onError: (e, req, res) => res.end() });"]],
    ["POST", ["const guard = allow(['POST'], create);", "export default guard as NextApiHandler;"]],
    ["POST", ["let handler;", "handler = nc().post(create);", "export default handler;"]],
  ])("handles %s in %j", async (method, lines) => {
    expect(await step("pages/api/orders.ts", method, lines)).toBe(OK);
  });
});

describe("the methods of a route file below app (R419)", () => {
  const PATH = "app/api/orders/route.ts";

  it.each<[string, string[]]>([
    ["POST", ["export async function GET() { return fetch(U, { method: 'POST' }); }"]],
    ["POST", ["export const GET = withLog(async (req) => forward(req, POST));"]],
    ["POST", ["export { POST as create };"]],
    ["POST", ["export const create = async (req) => save(req, 'POST');"]],
  ])("does not export %s in %j", async (method, lines) => {
    expect(await step(PATH, method, lines)).toBe(NOT);
  });

  it.each<[string, string[]]>([
    ["POST", ["export async function POST(req) {", "  return save(req);", "}"]],
    ["POST", ["export const POST = withLog(async (req) => save(req));"]],
    ["POST", ["export const POST: Handler = async (req) => save(req);"]],
    ["POST", ["export { create as POST };"]],
    ["POST", ["export { GET, POST };"]],
    ["POST", ["export const { GET, POST } = handlers;"]],
    ["POST", ["export const { get: GET, post: POST } = handlers;"]],
    ["POST", ["export const GET = list, POST = create;"]],
  ])("exports %s in %j", async (method, lines) => {
    expect(await step(PATH, method, lines)).toBe(OK);
  });
});
