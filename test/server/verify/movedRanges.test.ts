import { afterAll, describe, expect, it } from "vitest";
import type { NodeKind } from "../../../src/shared/analyzerSchema";
import { codeRepo } from "../../helpers/codeRepo";
import { scratch } from "../../helpers/scratch";

// R356, R358, R399, R405~R407 (R-1): wherever the range of a start point begins and ends, only what runs for it is confirmed.

const s = scratch();
afterAll(() => s.cleanup());

/** The functions that run for each start point of a file, and the filters in front of them. */
interface Shape {
  kind: NodeKind;
  path?: string;
  lines: string[];
  own: Record<string, { calls: string[]; filters?: string[] }>;
}

const NAMES = ["charge", "refund", "hold", "list", "create", "purge", "auth", "limit", "audit"];
const FNS = Object.fromEntries(NAMES.map((n) => [`src/${n}.ts`, [`export function ${n}(a, b) {}`]]));
const ACTIONS = { "action:paid": { calls: ["charge"] }, "action:cancel": { calls: ["refund"] }, "action:held": { calls: ["hold"] } };

const SHAPES: Record<string, Shape> = {
  "a switch with blocks": {
    kind: "queue_action",
    lines: ["export function run(o) {", "  switch (o.type) {", "    case 'paid': {", "      charge(o);", "      break;", "    }", "    case 'cancel': {", "      refund(o);", "      break;", "    }", "    case 'held':", "      hold(o);", "  }", "}"],
    own: ACTIONS,
  },
  "a chain of conditions": {
    kind: "queue_action",
    lines: ["export function run(o) {", "  if (o.type === 'paid') {", "    charge(o);", "  } else if (o.type === 'cancel') {", "    refund(o);", "  } else if (o.type === 'held') {", "    hold(o);", "  }", "}"],
    own: ACTIONS,
  },
  "conditions that leave": {
    kind: "queue_action",
    lines: ["export function paid(o) {", "  if (o.type !== 'paid') return;", "  charge(o);", "}", "export function cancel(o) {", "  if (o.type !== 'cancel') return;", "  refund(o);", "}", "export function held(o) {", "  if (o.type !== 'held') return;", "  hold(o);", "}"],
    own: ACTIONS,
  },
  "a table of functions": {
    kind: "queue_action",
    lines: ["export const handlers = {", "  paid: (o) =>", "    charge(o),", "  async cancel(o) {", "    await refund(o);", "  },", "  held: hold,", "};"],
    own: ACTIONS,
  },
  "calls that listen": {
    kind: "queue_action",
    lines: ["queue.on('paid', (o) => {", "  charge(o);", "});", "queue.on('cancel', refund);", "queue.on(", "  'held',", "  async (o) => {", "    await hold(o);", "  },", ");"],
    own: ACTIONS,
  },
  "methods with annotations": {
    kind: "queue_action",
    lines: ["export class Orders {", "  @OnEvent('paid')", "  async pay(o) {", "    await charge(o);", "  }", "", "  @OnEvent('cancel')", "  async cancel(o) {", "    await refund(o);", "  }", "", "  @OnEvent('held')", "  hold(o) {", "    return hold(o);", "  }", "}"],
    own: ACTIONS,
  },
  "routes with filters": {
    kind: "endpoint",
    lines: ["app.use('/orders', audit);", "app.get('/orders', auth, list);", "app.post('/orders', limit, (req, res) => {", "  create(req);", "});", "app.delete(", "  '/orders',", "  auth,", "  purge,", ");"],
    own: { "GET /orders": { calls: ["list"], filters: ["auth", "audit"] }, "POST /orders": { calls: ["create"], filters: ["limit", "audit"] }, "DELETE /orders": { calls: ["purge"], filters: ["auth", "audit"] } },
  },
  "routes over many lines": {
    kind: "endpoint",
    lines: ["app.get(", "  '/orders',", "  auth,", "  limit,", "  audit,", "  hold,", "  list,", ");", "app.post('/orders', [", "  auth,", "  create,", "]);", "app.delete('/orders', compose(", "  auth,", "  purge,", "));"],
    own: { "GET /orders": { calls: ["list"], filters: ["auth", "limit", "audit", "hold"] }, "POST /orders": { calls: ["create"], filters: ["auth"] }, "DELETE /orders": { calls: ["purge"], filters: ["auth"] } },
  },
  "values over lines": {
    kind: "queue_action",
    lines: ["queue.on('paid', compose(", "  audit,", "  charge,", "));", "const handlers = {", "  cancel: compose(", "    audit,", "    refund,", "  ),", "  held: [", "    audit,", "    hold,", "  ],", "};"],
    own: Object.fromEntries(Object.entries(ACTIONS).map(([locator, { calls }]) => [locator, { calls, filters: ["audit"] }])),
  },
  "a handler of several methods": {
    kind: "endpoint",
    path: "pages/api/orders.ts",
    lines: ["export default async function handler(req, res) {", "  if (req.method === 'GET') {", "    return list(req);", "  }", "  switch (req.method) {", "    case 'POST':", "      return create(req);", "    case 'DELETE':", "      return purge(req);", "  }", "}"],
    own: { "GET /api/orders": { calls: ["list"] }, "POST /api/orders": { calls: ["create"] }, "DELETE /api/orders": { calls: ["purge"] } },
  },
};

describe("a range that is moved (R356, R358, R399)", () => {
  it.each(Object.entries(SHAPES))("leads to nothing that runs for another start point: %s", async (_, { kind, path = "src/a.ts", lines, own }) => {
    const repo = codeRepo(s, { [path]: lines, ...FNS });
    const wrong: string[] = [];
    const found = new Set<string>();
    const [fns, filters] = await Promise.all((["function", "filter"] as const).map((k) => Promise.all(NAMES.map((n) => repo.node(k, `src/${n}.ts#${n}`, `src/${n}.ts:1`)))));
    for (const [locator, { calls, filters: passed = [] }] of Object.entries(own)) {
      for (let first = 1; first <= lines.length; first++) {
        for (let last = first; last <= lines.length; last++) {
          const start = await repo.node(kind, locator, `${path}:${first}-${last}`);
          if (!start.verdict.confirmed) continue;
          for (const [i, name] of NAMES.entries()) {
            const places = lines.flatMap((l, j) => (new RegExp(`\\b${name}\\b`).test(l) ? [`${path}:${j + 1}`] : []));
            if (places.length === 0) continue;
            const said = async (type: "register" | "call", to: typeof start): Promise<boolean> => (await Promise.all([undefined, ...places].map((at) => repo.link(type, start, to, at)))).includes("confirmed");
            const judge = (as: string, isRight: boolean): unknown => (isRight ? found.add(`${locator} ${name}`) : wrong.push(`${locator} ${first}-${last} ${name} as ${as}`));
            if (await said("register", fns![i]!)) judge("the handler", calls.includes(name));
            if (await said("call", fns![i]!)) judge("a call", calls.includes(name) || passed.includes(name));
            if (await said("register", filters![i]!)) judge("a filter", passed.includes(name));
          }
        }
      }
    }
    expect(wrong).toEqual([]);
    expect([...found].sort()).toEqual(Object.entries(own).flatMap(([l, o]) => [...o.calls, ...(o.filters ?? [])].map((n) => `${l} ${n}`)).sort());
  });
});
