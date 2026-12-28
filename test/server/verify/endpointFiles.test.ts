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
    ["POST", ["export default withMethods(['GET', 'POST'], create);"]],
    ["POST", ["export default handlers({ GET: list, POST: create });"]],
    ["POST", ["export default handlers({ async POST(req, res) { await create(req.body); } });"]],
    ["POST", ["export default handlers({ 'POST': create });"]],
    ["POST", ["export default nc().get(list).post(create);"]],
    ["POST", ["const log = (o: Order): void => {}", "export default withSession(", "  nc()", "    .get(list)", "    .post(create)", ")"]],
    ["POST", ["export default isTest() ? mock() : { orders: nc().get(list).post(create) };"]],
    ["POST", ["export default nc({ onError(e: Error, req, res): void { res.end(); } }).get(list).post(create);"]],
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
