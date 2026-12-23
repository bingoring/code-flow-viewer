import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { CodeReader } from "../../../src/server/verify/codeReader";
import { verifyLink, type LinkClaim, type LinkVerdict } from "../../../src/server/verify/links";
import { verifyNode } from "../../../src/server/verify/nodes";
import type { VerifiedNode } from "../../../src/server/verify/types";
import type { LinkKey, LinkKind, NodeKind } from "../../../src/shared/analyzerSchema";
import { nodeKey } from "../../../src/shared/locator";
import { scratch } from "../../helpers/scratch";

// 2-10, group A: code shapes that were right and stayed unconfirmed (R286-R295), and ranges that pass the end of a function (R296, R297).

const s = scratch();
afterAll(() => s.cleanup());

/** One scratch repo "w" with the given files, and the real node and link checks on it. */
function repo(files: Record<string, string[]>) {
  const dir = s.realDir("trial-");
  for (const [f, lines] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, f)), { recursive: true });
    writeFileSync(join(dir, f), `${lines.join("\n")}\n`);
  }
  const reader = new CodeReader(new Map([["w", dir]]));
  const node = async (kind: NodeKind, locator: string, path: string, lineStart: number, lineEnd = lineStart): Promise<VerifiedNode> => ({
    key: nodeKey("w", kind, locator),
    repoKey: "w",
    kind,
    locator,
    name: locator,
    path,
    lineStart,
    lineEnd,
    inputs: [],
    outputs: [],
    role: null,
    notes: [],
    ...(await verifyNode({ node: { repo: "w", kind, locator, path, lineStart, lineEnd } }, reader, new Set())),
  });
  const judge = (kind: LinkKind, from: VerifiedNode, to: VerifiedNode, evidence?: [string, number], linkKey?: LinkKey): Promise<LinkVerdict> => {
    const claim: LinkClaim = { kind, evidence: evidence ? [{ repo: "w", path: evidence[0], line: evidence[1] }] : [], ...(linkKey ? { linkKey } : {}) };
    return verifyLink(claim, from, to, reader, new Set());
  };
  return { reader, node, judge };
}

const said = (v: { verdict: { confirmed: boolean; reason?: string } }): string => (v.verdict.confirmed ? "ok" : v.verdict.reason!);

describe("R288, R289: a route that takes every method", () => {
  /** The verdict of `POST <path>` at the first line of `lines`. */
  const judged = async (lines: string[], path: string, method = "POST", file = "src/routes.ts"): Promise<string> => said(await repo({ [file]: lines }).node("endpoint", `${method} ${path}`, file, 1, lines.length));
  const body = ["  res.json(await find(req.params.id));", "});"];
  const route = (path: string): string[] => [`router.all("${path}", async (req, res) => {`, ...body];

  it("confirms any method by the whole path of the route", async () => {
    expect(await judged(route("/orders/:id$"), "/orders/:id")).toBe("ok");
    expect(await judged(route("/orders/:id"), "/orders/:orderId", "DELETE")).toBe("ok");
    expect(await judged(route("/orders$"), "/orders", "GET")).toBe("ok");
    // The router is mounted with the front of the path, as for a route with a method.
    expect(await judged(route("/items/:id$"), "/orders/:orderId/items/:id")).toBe("ok");
    expect(await judged(route("/orders/:id(\\\\d+)$"), "/orders/:id")).toBe("ok");
    expect(await judged(["  this.router.all('/orders', this.list);"], "/orders")).toBe("ok");
    expect(await judged(["app.all<Params>(", "  '/orders/:id$',", "  requireUser,", "  async (req, res) => {", "    res.end();", "  },", ");"], "/orders/:id")).toBe("ok");
  });

  it("keeps the end of the registration statement", async () => {
    const r = repo({ "src/routes.ts": route("/orders/:id$") });
    expect(await r.node("endpoint", "POST /orders/:id", "src/routes.ts", 1, 3)).toMatchObject({ verdict: { confirmed: true }, registrationEnd: 1 });
  });

  it("needs every piece of the route, and one that is no parameter", async () => {
    for (const [path, claimed] of [
      ["/orders/:id$", "/carts/:id"],
      ["/orders/:id$", "/orders/latest"],
      ["/orders/latest", "/orders/:id"],
      ["/orders/:id/items", "/items"],
      ["/orders$", "/orders/:id"],
      ["/orders", "/orders-old"],
      ["/", "/orders"],
      ["/:id$", "/orders/:id"],
      ["/:kind/:id", "/orders/:kind/:id"],
    ] as const) expect([path, claimed, await judged(route(path), claimed)]).toEqual([path, claimed, "not_in_registration"]);
  });

  it("does not take a path it cannot compare", async () => {
    for (const first of ['"*"', '"/orders*"', '"/orders?"', '"/(orders|carts)"', "/\\/orders/", "ORDERS", '["/orders", "/carts"]', '"/orders" + SUFFIX', "`/${name}/orders`", '"orders"']) {
      expect([first, await judged([`router.all(${first}, async (req, res) => {`, ...body], "/orders")]).toEqual([first, "not_in_registration"]);
    }
  });

  it("takes only a registration: a call on a variable, with a handler, at the start of the line", async () => {
    for (const line of [
      'Promise.all("/orders", list);',
      'await Promise.all(["/orders"].map(load));',
      'router.all("/orders");',
      'const all = router.use("/orders", list);',
      'cache.get(router.all("/orders", list));',
      '// router.all("/orders", list);',
      '@All("/orders") list() {}',
      'router.all.bind("/orders", list);',
    ]) expect([line, await judged([line], "/orders")]).toEqual([line, "not_in_registration"]);
    // Inside a comment over several lines.
    const r = repo({ "src/routes.ts": ["/*", 'router.all("/orders", list);', "*/"] });
    expect(said(await r.node("endpoint", "POST /orders", "src/routes.ts", 2))).toBe("not_in_registration");
  });

  it("does not confirm when the same router registers the path for a method of its own", async () => {
    const beside = async (...others: string[]): Promise<string> => judged([...route("/orders/:id$"), ...others], "/orders/:id");
    expect(await beside('router.post("/orders/:orderId", save);')).toBe("not_in_registration");
    expect(await beside('router.get("/orders/:id$", show);')).toBe("not_in_registration");
    expect(await beside("router.post(", "  '/orders/:id',", "  save,", ");")).toBe("not_in_registration");
    expect(await beside('router.route("/orders/:id").post(save);')).toBe("not_in_registration");
    expect(await beside('router.get("/carts", list).post("/orders/:id", save);')).toBe("not_in_registration");
    expect(await beside('router.post(["/carts/:id", "/orders/:id"], save);')).toBe("not_in_registration");
    // Another router, another path, a comment.
    expect(await beside('admin.post("/orders/:id", save);', 'router.post("/orders/:id/pay", pay);', '// router.post("/orders/:id", save);', "router.post(PATH, save);")).toBe("ok");
  });

  it("does not confirm when another route of the router fits more of the path", async () => {
    const lines = [...route("/find/:id$"), 'router.all("/v2/find/:id$", show);', 'admin.all("/v3/find/:id", show);'];
    expect(await judged(lines, "/v2/find/:id")).toBe("not_in_registration");
    expect(await judged(lines, "/find/:id")).toBe("ok");
    expect(await judged(lines, "/v3/find/:id")).toBe("ok");
    const r = repo({ "src/routes.ts": lines });
    expect(said(await r.node("endpoint", "POST /v2/find/:id", "src/routes.ts", 4))).toBe("ok");
  });

  it("leaves a file it cannot read for sure to the older rule", async () => {
    expect(await judged([...route("/orders"), "const broken = 'open;"], "/orders")).toBe("not_in_registration");
    expect(await judged(route("/orders"), "/orders", "POST", "src/routes.rb")).toBe("not_in_registration");
  });
});

describe("R290-R292: a send that is written over several lines", () => {
  const FILE = "src/api.ts";
  const KEY: LinkKey = { type: "http", value: "POST /orders/:id/notes" };
  /** `call` inside a function that starts on line 1; the send node covers the whole call. */
  const sendOf = async (call: string[], key = "POST /orders/:id/notes", file = FILE): Promise<string> => {
    const lines = ["export async function addNote(id, text) {", ...call, "}"];
    return said(await repo({ [file]: lines }).node("send", `send:http:${key}@${file}#addNote`, file, 2, lines.length - 1));
  };

  it("confirms the method where a call takes it", async () => {
    // The path holds a call of its own and the callee has a type argument.
    expect(await sendOf(["  const saved = await request<Note>(", "    `/api/orders/${encodeURIComponent(id)}/notes`,", '    "POST",', "    { text },", "  );"])).toBe("ok");
    expect(await sendOf(["  return client.post<Note, { text: string }>(", "    `/orders/${id}/notes`,", "    { text },", "  );"])).toBe("ok");
    expect(await sendOf(["  return fetch(`/orders/${id}/notes`, {", "    method: 'post',", "    body: JSON.stringify({ text }),", "  });"])).toBe("ok");
    expect(await sendOf(["  return axios({", "    method: 'POST',", "    url: '/orders/' + id + '/notes',", "    data: { text },", "  });"])).toBe("ok");
    expect(await sendOf(["  $.ajax({", "    url: BASE + `/orders/${id}/notes`,", "    type: 'POST',", "  });"])).toBe("ok");
    expect(await sendOf(["  xhr.open(", "    'POST',", "    `/orders/${id}/notes`,", "  );"])).toBe("ok");
    expect(await sendOf(["  client.newCall(", '    "/orders/42/notes",', '    "POST"', "  );"], "POST /orders/:id/notes", "src/Api.kt")).toBe("ok");
  });

  it("does not take a method from anywhere else", async () => {
    const path = "    `/orders/${id}/notes`,";
    for (const [why, call] of Object.entries({
      "another call": ["  await other('/carts', \"POST\");", "  await request(", path, "    text,", "  );"],
      "a call around it": ["  await run(", "    \"POST\",", "    request(", path, "    text),", "  );"],
      "a call inside it": ["  await request(", path, "    build(\"POST\"),", "  );"],
      "a comment": ["  await request(", path, "    // \"POST\"", "    text, /* POST */", "  );"],
      "body data": ["  await request(", path, "    { type: 'post', text },", "  );"],
      "nested body data": ["  await request(", path, "    { data: { method: 'POST' } },", "  );"],
      "a lower-case word": ["  await track(", path, "    'post',", "  );"],
      "a method chosen at run time": ["  await fetch(", path, "    { method: isNew ? 'POST' : 'PUT' },", "  );"],
      "a variable": ["  await fetch(", path, "    { method },", "  );"],
      "two methods": ["  await request(", path, "    \"POST\",", "    { method: 'PUT' },", "  );"],
      "the callee's own method": ["  await client.put(", path, "    { method: 'post' },", "  );"],
      "a string with more in it": ["  await request(", path, "    \"POST it\",", "  );"],
      "a call that does not end in the range": ["  await request(", path, "    \"POST\","],
    })) expect([why, await sendOf(call)]).toEqual([why, "not_in_registration"]);
  });

  it("does not take a path that is not what the call is sent to", async () => {
    for (const [why, call] of Object.entries({
      "body data": ["  await client.post(", "    url,", "    { back: `/orders/${id}/notes` },", "  );"],
      "a later argument": ["  await client.post(", "    url,", "    `/orders/${id}/notes`,", "  );"],
      "a third argument": ["  await request(", "    url,", "    \"POST\",", "    `/orders/${id}/notes`,", "  );"],
      "a comparison": ["  await request(", "    here === '/orders/1/notes',", "    \"POST\",", "  );"],
      "a longer path": ["  await request(", "    `/orders/${id}/notes/draft`,", "    \"POST\",", "  );"],
      "a method name in the path": ["  await request(", "    `/post/${id}/notes`,", "    text,", "  );"],
      "a default value": ["  function request(", "    url = '/orders/1/notes',", "    method = \"POST\",", "  ) {", "  }"],
      "a condition": ["  if (", "    is('/orders/1/notes'),", "    \"POST\"", "  ) go();"],
      "a list": ["  await request(", "    ['/orders/1/notes'],", "    \"POST\",", "  );"],
    })) expect([why, await sendOf(call)]).toEqual([why, "not_in_registration"]);
  });

  it("does not take a registration of a route", async () => {
    for (const [why, call] of Object.entries({
      "a router": ["  router.post(", "    '/orders/1/notes',", "    save,", "  );"],
      "a router of a class": ["  this.orderRouter.post(", "    '/orders/1/notes',", "    save,", "  );"],
      "a route object": ["  server.route({", "    method: 'POST',", "    url: '/orders/1/notes',", "  });"],
      "a handler": ["  add({", "    method: 'POST',", "    url: '/orders/1/notes',", "    handler: save,", "  });"],
      "a table of routes": ["  same(found, {", "    method: 'POST',", "    path: '/orders/1/notes',", "  });"],
      "a pattern": ["  contract(", "    '/orders/:id/notes',", "    \"POST\",", "  );"],
    })) expect([why, await sendOf(call)]).toEqual([why, "not_in_registration"]);
    expect(await sendOf(["  http.request({", "    method: 'POST',", "    path: '/orders/1/notes',", "  });"])).toBe("ok");
  });

  it("confirms the boundary on the lines of that call only", async () => {
    const lines = [
      "export async function addNote(id, text) {",
      "  const trimmed = text.trim();",
      "  if (!trimmed) return null;",
      "  const saved = await request<Note>(",
      "    `/orders/${id}/notes`,",
      '    "POST",',
      "    { text: trimmed },",
      "  );",
      "  audit(saved);",
      "  return saved;",
      "}",
      'router.post("/orders/:id/notes", addNote);',
    ];
    const r = repo({ [FILE]: lines });
    const from = await r.node("send", `send:http:POST /orders/:id/notes@${FILE}#addNote`, FILE, 1, 11);
    const to = await r.node("endpoint", "POST /orders/:id/notes", FILE, 12);
    const at = async (line: number) => {
      const v = await r.judge("boundary", from, to, [FILE, line], KEY);
      return v.verdict.confirmed ? v.evidence?.line : v.verdict.reason;
    };
    expect([await at(4), await at(5), await at(6)]).toEqual([4, 5, 6]);
    // Two lines around the claimed one are searched, the nearest first (R117).
    expect([await at(2), await at(3), await at(7), await at(8)]).toEqual([4, 4, 6, 6]);
    expect([await at(1), await at(9), await at(10)]).toEqual(["string_missing", "string_missing", "string_missing"]);
  });

  it("keeps the line the older rule finds", async () => {
    const lines = ["export async function addNote(id, text) {", "  return client.post(`/orders/${id}/notes`, {", "    text,", "  });", "}", 'router.post("/orders/:id/notes", addNote);'];
    const r = repo({ [FILE]: lines });
    const from = await r.node("send", `send:http:POST /orders/:id/notes@${FILE}#addNote`, FILE, 1, 5);
    const to = await r.node("endpoint", "POST /orders/:id/notes", FILE, 6);
    expect(await r.judge("boundary", from, to, [FILE, 3], KEY)).toMatchObject({ verdict: { confirmed: true }, evidence: { line: 2 }, claimedLine: 3 });
  });
});

describe("R293: a function that sends by its annotation", () => {
  const FILE = "src/OrderClient.kt";
  /** The contain link of `OrderClient.create`, whose send starts at `sendStart` and whose first line is `fnStart`. */
  const contained = async (lines: string[], sendStart: number, fnStart: number, { file = FILE, end = lines.length - 1, key = "POST /orders" } = {}): Promise<string> => {
    const r = repo({ [file]: lines });
    const from = await r.node("function", `${file}#OrderClient.create`, file, fnStart, end);
    expect(said(from)).toBe("ok");
    return said(await r.judge("contain", from, await r.node("send", `send:http:${key}@${file}#OrderClient.create`, file, sendStart, end)));
  };

  it("confirms the annotation right above a function without a body", async () => {
    expect(await contained(["interface OrderClient {", '  @POST("/orders")', "  @Headers(\"Accept: a/b\")", "  // Creates one.", "", "  suspend fun create(", '    @Body order: Order,', "  ): Receipt", "}"], 2, 6)).toBe("ok");
    expect(await contained(["public interface OrderClient {", '  @POST("/orders")', "  Call<Map<String, Receipt>> create(@Body Order order);", "}"], 2, 3, { file: "src/OrderClient.java" })).toBe("ok");
    expect(await contained(["interface OrderClient {", '  @GET("/orders")', "  fun create(): List<Order>", "", '  @GET("/carts")', "  fun carts(): List<Cart> { return none }", "}"], 2, 3, { end: 3, key: "GET /orders" })).toBe("ok");
  });

  it("does not take a function with a body: that annotation receives", async () => {
    for (const fn of [["  fun create(order: Order): Receipt {", "    return save(order)", "  }"], ["  fun create(order: Order) = save(order)"], ["  fun create(order: Order): Receipt", "  {", "    return save(order)", "  }"], ["  fun create(", "    order: Order", "  )", "    = save(order)"]]) {
      expect([fn[0], await contained(["class OrderClient {", '  @Post("/orders")', ...fn, "}"], 2, 3)]).toEqual([fn[0], "evidence_outside_from"]);
    }
  });

  it("does not take anything else between the two", async () => {
    expect(await contained(["interface OrderClient {", '  @POST("/orders")', "  fun other(): Receipt", "  fun create(): Receipt", "}"], 2, 4)).toBe("evidence_outside_from");
    expect(await contained(["interface OrderClient {", '  val path = "/orders"; val m = "post"', "  fun create(): Receipt", "}"], 2, 3)).toBe("evidence_outside_from");
    expect(await contained(["interface OrderClient {", '  // @POST("/orders")', "  fun create(): Receipt", "}"], 2, 3)).toBe("evidence_outside_from");
    expect(await contained(["interface OrderClient {", '  @Doc("post /orders")', "  fun create(): Receipt", "}"], 2, 3)).toBe("evidence_outside_from");
    expect(await contained(["interface OrderClient {", '  @POST("/carts")', '  @Doc("post /orders")', "  fun create(): Receipt", "}"], 2, 4)).toBe("evidence_outside_from");
  });

  it("is for Java and Kotlin only", async () => {
    expect(await contained(["class OrderClient {", "  @Post('/orders')", "  create(order);", "}"], 2, 3, { file: "src/orders.ts" })).toBe("evidence_outside_from");
  });
});

describe("R294, R295: a screen whose template and script are two files", () => {
  const JS = "views/order.js";
  const VUE = "views/order.vue";
  const script = ["export default {", "  name: 'OrderScreen',", "  data() {", "    return { saving: false };", "  },", "  methods: {", "    async save() {", "      await send(this.order);", "    },", "  },", "};", "", "function reset() {", "}"];
  const vue = (...inner: string[]): string[] => ["<template>", "  <div>", ...inner, "  </div>", "</template>", "", '<script src="./order.js"></script>', "<style>.save { color: red; }</style>"];
  /** The call from the screen to `save`, with its evidence on `line` of the template file. */
  const called = async (lines: string[], line: number, { files = {}, name = "save", at = [7, 9], from = [2, 11] }: { files?: Record<string, string[]>; name?: string; at?: number[]; from?: number[] } = {}) => {
    const r = repo({ [JS]: script, [VUE]: lines, ...files });
    const screen = await r.node("screen", "screen:OrderScreen", JS, from[0]!, from[1]);
    const to = await r.node("function", `${JS}#${name}`, JS, at[0]!, at[1]);
    expect([said(screen), said(to)]).toEqual(["ok", "ok"]);
    return { r, v: await r.judge("call", screen, to, [VUE, line]) };
  };

  it("confirms a handler or a value in the template", async () => {
    for (const line of ['<button @click="save">Save</button>', '<form v-on:submit.prevent="save()">', '<order-form :on-done="save" />', "<p>{{ save() }}</p>", "<b @click='ready && save(1)'/>", '<b :class="{ on: saving }" @click="save"/>', "<p>{{ saving || save() }}</p>"]) {
      const { v } = await called(vue(line), 3);
      expect([line, v]).toEqual([line, { verdict: { confirmed: true }, evidence: { repoKey: "w", path: VUE, line: 3 }, claimedLine: 3 }]);
    }
  });

  it("finds the line near the claimed one, also inside a value over several lines", async () => {
    const lines = vue("<button", '  class="btn"', '  @click="', "    saving = true;", "    save();", '  "', ">Save</button>");
    expect((await called(lines, 5)).v.evidence?.line).toBe(7);
    expect(said((await called(lines, 4)).v)).toBe("string_missing");
  });

  it("keeps the template among the files that were read", async () => {
    const { r } = await called(vue('<b @click="save"/>'), 3);
    expect(r.reader.fileStates().map((f) => f.path).sort()).toEqual([JS, VUE]);
  });

  it("does not take the name where it is no code, or another thing", async () => {
    for (const line of [
      "<p>save</p>",
      '<b class="save" id="save"/>',
      '<b title="save()"/>',
      '<!-- <b @click="save"/> -->',
      `<b @click="log('save')"/>`,
      '<b :class="{ save: saving }"/>',
      '<b @click="draft.save()"/>',
      '<b @click="save.later()"/>',
      '<b @click="saveAll"/>',
      '<b @save="close"/>',
      '<b :save="saving"/>',
      "<p>{{ saving | save }}</p>",
    ]) expect([line, said((await called(vue(line), 3)).v)]).toEqual([line, "string_missing"]);
  });

  it("does not take a name that the template makes itself", async () => {
    expect(said((await called(vue('<b v-for="save in saves" @click="save"/>'), 3)).v)).toBe("string_missing");
    expect(said((await called(vue('<b v-for="(item, save) of list"/>', '<b @click="save"/>'), 4)).v)).toBe("string_missing");
    expect(said((await called(vue('<x v-slot="{ save }"><b @click="save"/></x>'), 3)).v)).toBe("string_missing");
    expect(said((await called(vue('<x><template #foot="{ save }"><b @click="save"/></template></x>'), 3)).v)).toBe("string_missing");
    expect(said((await called(vue('<b v-for="item in list" @click="save"/>'), 3)).v)).toBe("ok");
  });

  it("takes only the template block", async () => {
    const lines = vue('    <template v-if="saving">', "      <i/>", "    </template>", '    <b @click="save"/>');
    expect(said((await called(lines, 6)).v)).toBe("ok");
    expect(said((await called(["<docs>", '<b @click="save"/>', "</docs>", "", "", ...vue("<i/>")], 2)).v)).toBe("evidence_outside_from");
    expect(said((await called([...vue("<i/>"), "", "", '<b @click="save"/>'], 11)).v)).toBe("evidence_outside_from");
  });

  it("needs a template file that names the script of the screen", async () => {
    const tag = (script: string): string[] => vue('<b @click="save"/>').map((l) => (l.startsWith("<script") ? script : l));
    for (const other of ['<script src="./cart.js"></script>', '<script src="order.js"></script>', '<script src="./order"></script>', '<script src="../order.js"></script>', "<script>export default {}</script>", '<!-- <script src="./order.js"></script> -->', '<script src="./order.js"></script><script src="./b.js"></script>']) {
      expect([other, said((await called(tag(other), 3)).v)]).toEqual([other, "evidence_outside_from"]);
    }
    expect(said((await called(tag('<script lang="ts" src="../views/order.js" />'), 3)).v)).toBe("ok");
    expect(said((await called(vue('<b @click="save"/>').map((l) => (l === "<template>" ? '<template lang="pug">' : l)), 3)).v)).toBe("evidence_outside_from");
  });

  it("needs a function of the screen itself", async () => {
    // `reset` is in the same file but outside the component: a template cannot call it.
    expect(said((await called(vue('<b @click="reset"/>'), 3, { name: "reset", at: [13, 14] })).v)).toBe("evidence_outside_from");
    const r = repo({ [JS]: script, [VUE]: vue('<b @click="save"/>'), "views/cart.js": script });
    const screen = await r.node("screen", "screen:OrderScreen", JS, 2, 11);
    expect(said(await r.judge("call", screen, await r.node("function", "views/cart.js#save", "views/cart.js", 7, 9), [VUE, 3]))).toBe("evidence_outside_from");
    const load = await r.node("function", `${JS}#data`, JS, 3, 9);
    expect(said(await r.judge("call", load, await r.node("function", `${JS}#save`, JS, 7, 9), [VUE, 3]))).toBe("evidence_outside_from");
  });

  it("says the same as before for a template file that is not there", async () => {
    const r = repo({ [JS]: script });
    const screen = await r.node("screen", "screen:OrderScreen", JS, 2, 11);
    expect(said(await r.judge("call", screen, await r.node("function", `${JS}#save`, JS, 7, 9), [VUE, 3]))).toBe("evidence_outside_from");
    expect(r.reader.fileStates().map((f) => f.path)).toEqual([JS]);
  });
});

describe("R297: lines after the end of a function are not its lines", () => {
  const FILE = "src/orders.ts";
  const lines = [
    "export async function pay(id: string): Promise<{", //1
    "  ok: boolean;",
    "}> {",
    "  const order = await find(id);",
    "  return { ok: order.open };",
    "}", // 6
    "",
    "export async function refund(id: string) {",
    "  await gateway.refund(id);",
    "  await queue.send({ action: 'refunded', id });",
    "  return db.query('select * from refunds');",
    "}", // 12
    "router.post('/orders/:id/pay', async (req, res) => {",
    "  res.json(await pay(req.params.id));",
    "});", // 15
    "router.post('/orders/:id/refund', async (req, res) => {",
    "  res.json(await refund(req.params.id));",
    "});",
  ];

  it("a call or a send below the end is not of the function above", async () => {
    const r = repo({ [FILE]: lines });
    const wide = await r.node("function", `${FILE}#pay`, FILE, 1, 12);
    const find = await r.node("function", `${FILE}#find`, FILE, 4);
    const gateway = await r.node("function", `${FILE}#gateway.refund`, FILE, 9);
    expect(said(await r.judge("call", wide, find, [FILE, 4]))).toBe("ok");
    expect(said(await r.judge("call", wide, gateway, [FILE, 9]))).toBe("evidence_outside_from");
    const send = await r.node("send", `send:action:refunded@${FILE}#pay`, FILE, 10);
    expect(said(await r.judge("contain", wide, send))).toBe("evidence_outside_from");
    // The function it is in.
    const refund = await r.node("function", `${FILE}#refund`, FILE, 8, 12);
    expect(said(await r.judge("call", refund, gateway, [FILE, 9]))).toBe("ok");
    expect(said(await r.judge("contain", refund, await r.node("send", `send:action:refunded@${FILE}#refund`, FILE, 10)))).toBe("ok");
  });

  it("a route ends with its registration", async () => {
    const r = repo({ [FILE]: lines });
    const wide = await r.node("endpoint", "POST /orders/:id/pay", FILE, 13, 18);
    expect(said(await r.judge("call", wide, await r.node("function", `${FILE}#pay`, FILE, 1, 6), [FILE, 14]))).toBe("ok");
    expect(said(await r.judge("call", wide, await r.node("function", `${FILE}#refund`, FILE, 8, 12), [FILE, 18]))).toBe("evidence_outside_from");
    // Line 15 is two lines away and still the route's own: the string is not there (R117).
    expect(said(await r.judge("call", wide, await r.node("function", `${FILE}#refund`, FILE, 8, 12), [FILE, 17]))).toBe("string_missing");
  });

  it("a query below the end is not of the function above", async () => {
    const r = repo({ [FILE]: lines });
    expect(said(await r.node("db_query", `${FILE}#pay@db:refunds`, FILE, 1, 12))).toBe("symbol_missing");
    expect(said(await r.node("db_query", `${FILE}#refund@db:refunds`, FILE, 8, 12))).toBe("ok");
  });
});
