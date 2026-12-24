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
    expect(await beside('admin.router.post("/orders/:id", save);')).toBe("ok");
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

  it("does not confirm when the path is registered in another way", async () => {
    for (const other of [
      "router.post('orders.create', '/orders', save);",
      "router.del('/orders', remove);",
      "router.route({ method: 'DELETE', url: '/orders', handler: remove });",
      "router.on('DELETE', '/orders', remove);",
      "router.register('/orders', ['delete'], remove);",
    ]) expect([other, await judged(["router.all('/orders', guard);", other], "/orders", "DELETE")]).toEqual([other, "not_in_registration"]);
    expect(await judged(["router.all('/orders', guard);", "router.use('/orders', log);"], "/orders", "DELETE")).toBe("ok");
  });

  it("needs a handler, and for a name alone a variable that is named like a router", async () => {
    for (const line of ["client.all('/orders', { perPage: 100 });", "router.all('/orders', { perPage: 100 });", "keys.all('/orders', userId);", "store.all('/orders', 'fresh');", "api.all('/orders', query);", "api.all('/orders', params).then(render);"]) {
      expect([line, await judged([line], "/orders")]).toEqual([line, "not_in_registration"]);
    }
    for (const line of ["orders.all('/orders', (c) => c.json(list));", "adminRouter.all('/orders', list);", "app.all('/orders', orders.list);", "app.all('/orders', wrap(list));", "app.all('/orders', [auth, list]);"]) {
      expect([line, await judged([line], "/orders")]).toEqual([line, "ok"]);
    }
  });

  it("reads a large file without following every `<` to its end", async () => {
    const start = performance.now();
    expect(await judged(["router.all('/orders', list)", ...Array<string>(20_000).fill("const q = a.x<b.y || c")], "/orders")).toBe("ok");
    expect(performance.now() - start).toBeLessThan(3000);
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
    expect(await sendOf(["  return axios.post<Note, { text: string }>(", "    `/orders/${id}/notes`,", "    { text },", "  );"])).toBe("ok");
    expect(await sendOf(["  return fetch(`/orders/${id}/notes`, {", "    method: 'post',", "    body: JSON.stringify({ text }),", "  });"])).toBe("ok");
    expect(await sendOf(["  return axios({", "    method: 'POST',", "    url: '/orders/' + id + '/notes',", "    data: { text },", "  });"])).toBe("ok");
    expect(await sendOf(["  $.ajax({", "    url: BASE + `/orders/${id}/notes`,", "    type: 'POST',", "  });"])).toBe("ok");
    expect(await sendOf(["  xhr.open(", "    'POST',", "    `/orders/${id}/notes`,", "  );"])).toBe("ok");
    expect(await sendOf(["  val call = http.request(", '    "/orders/42/notes",', '    "POST"', "  );"], "POST /orders/:id/notes", "src/Api.kt")).toBe("ok");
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
      "a method given twice, once as a variable": ["  await request(", path, "    \"POST\",", "    { method },", "  );"],
      "a method given twice, once at run time": ["  await request(", path, "    \"POST\",", "    { method: isNew ? 'POST' : 'PUT' },", "  );"],
      "two methods": ["  await request(", path, "    \"POST\",", "    { method: 'PUT' },", "  );"],
      "the callee's own method": ["  await axios.put(", path, "    { method: 'post' },", "  );"],
      "a string with more in it": ["  await request(", path, "    \"POST it\",", "  );"],
      "a call that does not end in the file": ["  await request(", path, "    \"POST\","],
    })) expect([why, await sendOf(call)]).toEqual([why, "not_in_registration"]);
  });

  it("does not take a path that is not what the call is sent to", async () => {
    for (const [why, call] of Object.entries({
      "body data": ["  await axios.post(", "    url,", "    { back: `/orders/${id}/notes` },", "  );"],
      "a later argument": ["  await axios.post(", "    url,", "    `/orders/${id}/notes`,", "  );"],
      "a third argument": ["  await request(", "    url,", "    \"POST\",", "    `/orders/${id}/notes`,", "  );"],
      "a comparison": ["  await request(", "    here === '/orders/1/notes',", "    \"POST\",", "  );"],
      "a longer path": ["  await request(", "    `/orders/${id}/notes/draft`,", "    \"POST\",", "  );"],
      "a method name in the path": ["  await request(", "    `/post/${id}/notes`,", "    text,", "  );"],
      "a default value": ["  function request(", "    url = '/orders/1/notes',", "    method = \"POST\",", "  ) {", "  }"],
      "a condition": ["  if (", "    is('/orders/1/notes'),", "    \"POST\"", "  ) go();"],
      "a list": ["  await request(", "    ['/orders/1/notes'],", "    \"POST\",", "  );"],
      "the data of a call by its method": ["  await api.post('/webhooks', {", "    url: '/orders/1/notes',", "  });"],
      "the data next to a method": ["  await fetch('/webhooks', {", "    method: 'POST',", "    url: '/orders/1/notes',", "  });"],
      "the data below a name": ["  await axios.post(id, {", "    uri: '/orders/1/notes',", "  });"],
      "the only data": ["  await hooks.post({", "    url: '/orders/1/notes',", "  });"],
      "an address behind another": ["  await notify('/webhooks',", "    '/orders/1/notes',", "    'POST',", "  );"],
      "a function that is defined": ["  async post(", "    url = '/orders/1/notes',", "  ) {", "  }"],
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

  const PATH = "    '/orders/1/notes',";

  it("needs a sign that the call sends: a registration is written the same way", async () => {
    for (const [why, call] of Object.entries({
      "handlers by name": ["  api.post(", PATH, "    requireUser,", "    createNote,", "  );"],
      "a handler in place": ["  notes.post(", PATH, "    validate,", "    async (c) => {", "      return c.json(await save(c));", "    },", "  );"],
      "a function": ["  notes.post(", PATH, "    function (req, res) {", "      res.end();", "    },", "  );"],
      "options and a handler": ["  api.post(", PATH, "    { preHandler: auth },", "    createNote,", "  );"],
      "a mock": ["  use(http.post(", PATH, "    () => ok(),", "  ));"],
      "a mock by name": ["  use(http.post(", PATH, "    resolver,", "  ));"],
      "a mock that is returned": ["  return http.post(", PATH, "    () => ok(),", "  );"],
      "a route that is kept": ["  const routes = api.post(", PATH, "    createNote,", "  );"],
      "a decorator": ["  class A {", "    @Post(", PATH, "    )", "    create() {}", "  }"],
      "a parameter": ["  group((api) => api.post(", PATH, "    createNote,", "  ));"],
      "a parameter taken apart": ["  group(({ api }) => api.post(", PATH, "    createNote,", "  ));"],
      "a parameter further out": ["  function add(api) {", "    return api.post(", PATH, "      createNote,", "    );", "  }"],
      "a method and a path": ["  api.on(", "    'POST',", PATH, "    createNote,", "  );"],
      "an assertion": ["  expect(send).toHaveBeenCalledWith(", PATH, "    { method: 'POST' },", "  );"],
      "an interception": ["  return cy.intercept(", "    'POST',", PATH, "    {},", "  );"],
      "a chain on a router": ["  return router.use(auth).post(", PATH, "    createNote,", "  );"],
      "a new router": ["  return express.Router().post(", PATH, "    createNote,", "  );"],
      "a router by another name": ["  return notes.post(", PATH, "    createNote,", "  );"],
      "a wrapped handler": ["  return api.post(", PATH, "    asyncHandler(async (req, res) => res.end()),", "  );"],
      "a mocked fetch": ["  return fetchMock.post(", PATH, "    { status: 200 },", "  );"],
      "a mocked host": ["  return nock(base).post(", PATH, "  ).reply(200);"],
      "a request that is only made": ["  return buildRequest({", "    url: '/orders/1/notes',", "    method: 'POST',", "  });"],
      "a request that is kept": ["  await outbox.save({", "    url: '/orders/1/notes',", "    method: 'POST',", "  });"],
      "a permission": ["  await acl.require(", PATH, "    'POST',", "  );"],
      "a permission of a request": ["  await requestPermission(", PATH, "    'POST',", "  );"],
      "a line in a log": ["  await logger.info(", PATH, "    { method: 'POST' },", "  );"],
      "an assertion that is returned": ["  return expect(send).toHaveBeenCalledWith({", "    url: '/orders/1/notes',", "    method: 'POST',", "  });"],
      "a cache": ["  await caches.post(", PATH, "    answer,", "  );"],
      "a store named client": ["  await cacheClient.post(", PATH, "    answer,", "  );"],
      "a decorator that is named like a call": ["  class A {", "    @request(", PATH, "      'POST',", "    )", "    create() {}", "  }"],
      "a pattern of a request": ["  await request(", "    '/orders/:id/notes',", "    'POST',", "  );"],
      "an object that is not the request": ["  await request(", "    app,", "    { url: '/orders/1/notes', ", "      method: 'POST' },", "  );"],
      "a path that is no address": ["  await callApi({", "    path: '/orders/1/notes',", "    method: 'POST',", "  });"],
      "a window": ["  window.open(", PATH, "    'POST',", "  );"],
      "a method that opens something": ["  request.dialog.open(", "    'POST',", PATH, "  );"],
      "routes for clients": ["  clientRoutes.post(", PATH, "    createNote,", "  );"],
      "routes that are awaited": ["  await apiRoutes.post(", PATH, "    createNote,", "  );"],
      "handlers of requests": ["  requestHandlers.post(", PATH, "    createNote,", "  );"],
      "a word that is not English": ["  가짜axios.post(", PATH, "    { status: 200 },", "  );"],
      "mocks": ["  fetchMocks.post(", PATH, "    { status: 200 },", "  );"],
      "a client of a mock": ["  mocks.axios.post(", PATH, "    { status: 200 },", "  );"],
      "a client of the domain": ["  this.orderClient.post(", PATH, "    text,", "  );"],
      "a log of requests": ["  log.request(", "    'POST',", PATH, "    201,", "  );"],
      "logs that are sent": ["  await sendLogs({", "    url: '/orders/1/notes',", "    method: 'POST',", "  });"],
      "handlers that are called": ["  await callHandlers(", "    'POST',", PATH, "    text,", "  );"],
      "an api that is returned": ["  return api.post(", PATH, "    createNote,", "  );"],
      "an api that a function gives back": ["  const add = () =>", "    api.post(", PATH, "      createNote,", "    );"],
      "an api whose answer is no answer": ["  api.post(", PATH, "    createNote,", "  ).name('add');"],
      "an object that is made": ["  await new request(", PATH, "    'POST',", "  );"],
      "a function of the class": ["  await this.post(", PATH, "    text,", "  );"],
      "an address behind a name": ["  await request(", "    app,", PATH, "    'POST',", "  );"],
      "a request behind an address": ["  await request('/webhooks', {", "    url: '/orders/1/notes',", "    method: 'POST',", "  });"],
      "a second object": ["  await request({ retries: 1 }, {", "    url: '/orders/1/notes',", "    method: 'POST',", "  });"],
      "a client that a call gives": ["  mocks().axios.post(", PATH, "    { status: 200 },", "  );"],
      "a client by its bare name": ["  await client.post(", PATH, "    text,", "  );"],
      "a client that may be set up as a mock": ["  when(apiClient.post(", PATH, "    text,", "  )).thenReturn(saved);"],
      "the data of a client": ["  await axios.post({", "    url: '/orders/1/notes',", "  });"],
    })) expect([why, await sendOf(call)]).toEqual([why, "not_in_registration"]);
    for (const [why, call] of Object.entries({
      "it waits": ["  const saved = await api.post(", PATH, "    text,", "  );"],
      "it waits for a member": ["  const saved = await this.http.post<Note>(", PATH, "    text,", "  );"],
      "a client gives it back": ["  const add = (text) =>", "    this.axios.post<Note>(", PATH, "      text,", "    );"],
      "it yields": ["  const saved = yield api.post(", PATH, "    text,", "  );"],
      "it goes on": ["  api.post(", PATH, "    text,", "  ).then(done);"],
      "a callback inside the options": ["  await api.post(", PATH, "    text,", "    { onUploadProgress: (e) => show(e) },", "  );"],
      "a library that only sends": ["  $.post(", PATH, "    { text },", "    function (saved) { show(saved); },", "  );"],
      "an instance": ["  axiosInstance.post(", PATH, "    text,", "  );"],
      "a client that is waited for": ["  await this.httpClient.post(", PATH, "    text,", "  );"],
      "a client of a plugin": ["  this.$http.post(", PATH, "    text,", "  );"],
      "a function of the project": ["  const saved = await requestJson<Note>(", PATH, "    'POST',", "  );"],
      "a fetch of the project": ["  await apiFetch(", PATH, "    { method: 'POST' },", "  );"],
      "a list in the data": ["  await api.post(", PATH, "    notes.map((n) => n.id),", "  );"],
      "a request in an object": ["  $.post({", "    url: '/orders/1/notes',", "  });"],
      "fetch": ["  fetch(", PATH, "    { method: 'POST' },", "  );"],
    })) expect([why, await sendOf(call)]).toEqual([why, "ok"]);
  });

  it("reads a range that begins in the middle of a chain", async () => {
    const at = async (file: string, lines: string[], start: number, end: number): Promise<string> => said(await repo({ [file]: lines }).node("send", `send:http:POST /orders@${file}#save`, file, start, end));
    // Neither file is read as a whole: a template, and a text of JSX with a sign that ends none.
    const vue = ["<script>", "export default { methods: { async save() {", "  await this.$http", "    .post(", "      '/orders', this.form);", "} } };", "</script>"];
    const jsx = ["const Hint = () => <p>Don't -> b</p>;", "async function save(form) {", "  await axios", "    .post(", "      '/orders', form);", "}"];
    expect([await at("src/A.vue", vue, 3, 5), await at("src/A.vue", vue, 4, 5)]).toEqual(["ok", "not_in_registration"]);
    expect([await at("src/a.tsx", jsx, 3, 5), await at("src/a.tsx", jsx, 4, 5)]).toEqual(["ok", "not_in_registration"]);
  });

  it("takes only a call that is inside the range", async () => {
    const lines = ["export async function add(text) {", "  await request(", "    '/orders',", "    'POST',", "  );", "}"];
    const at = async (start: number, end: number): Promise<string> => said(await repo({ [FILE]: lines }).node("send", `send:http:POST /orders@${FILE}#add`, FILE, start, end));
    expect([await at(2, 5), await at(2, 4), await at(3, 4), await at(2, 3)]).toEqual(["ok", "ok", "not_in_registration", "not_in_registration"]);
  });

  it("reads many calls and large tables in time in line with their length", async () => {
    const calls = Array.from({ length: 8000 }, (_, i) => `function a${i}(b) { return axios.post("/orders", b); }`);
    const table = ["register({", ...Array.from({ length: 16_000 }, (_, i) => `  k${i}: "/orders",`), "});"];
    for (const lines of [calls, table]) {
      const start = performance.now();
      await repo({ [FILE]: lines }).node("send", `send:http:PUT /orders@${FILE}#a`, FILE, 1, lines.length);
      expect(performance.now() - start).toBeLessThan(2000);
    }
  });

  it("does the same in Java and Kotlin", async () => {
    const PATH_2 = PATH.replaceAll("'", '"');
    const kotlin = (call: string[]): Promise<string> => sendOf(call, "POST /orders/:id/notes", "src/Api.kt");
    expect(await kotlin(["  api.post(", PATH_2, "    this::create", "  )"])).toBe("not_in_registration");
    expect(await kotlin(["  api.post(", PATH_2, "    { ctx -> create(ctx) }", "  )"])).toBe("not_in_registration");
    expect(await kotlin(["  return api.post(", PATH_2, "    { ctx -> create(ctx) }", "  )"])).toBe("not_in_registration");
    expect(await kotlin(["  api.post(", PATH_2, "    createNote", "  )"])).toBe("not_in_registration");
    expect(await kotlin(["  val routes = api.post(", PATH_2, "    createNote", "  )"])).toBe("not_in_registration");
    expect(await kotlin(["  val saved = client.post(", PATH_2, "    text", "  )"])).toBe("not_in_registration");
    expect(await kotlin(["  coEvery { apiClient.post(", PATH_2, "    any()", "  ) } returns saved"])).toBe("not_in_registration");
    expect(await kotlin(["  val saved = api.post(", PATH_2, "    text", "  ).execute()"])).toBe("ok");
    expect(await kotlin(["  val saved = clientRoutes.post(", PATH_2, "    text", "  )"])).toBe("not_in_registration");
    expect(await sendOf(["  Note saved = apiClient.post(", PATH_2, "    text", "  ).execute();"], "POST /orders/:id/notes", "src/Api.java")).toBe("ok");
    expect(await sendOf(["  return route().POST(", PATH_2, "    createHandler).build();"], "POST /orders/:id/notes", "src/Api.java")).toBe("not_in_registration");
    expect(await sendOf(["  MappingBuilder m = WireMock.post(", PATH_2, "  ).willReturn(ok());"], "POST /orders/:id/notes", "src/Api.java")).toBe("not_in_registration");
    expect(await sendOf(["  api.post(", PATH_2, "    ctx -> create(ctx)", "  );"], "POST /orders/:id/notes", "src/Api.java")).toBe("not_in_registration");
  });

  it("compares the whole end of the address", async () => {
    const to = (address: string, key: string): Promise<string> => sendOf(["  await request(", `    ${address},`, "    'POST',", "  );"], key);
    for (const [address, key] of [["BASE + '/orders'", "POST /orders"], ["'/orders/' + id", "POST /orders/:id"], ["`/orders/${id}?full=1`", "POST /orders/:id"], ["`${BASE}/orders/${id}/${kind}`", "POST /orders/:id/:kind"], ["'/orders/42'", "POST /orders/:id"]] as const) {
      expect([address, await to(address, key)]).toEqual([address, "ok"]);
    }
    for (const [address, key] of [["BASE + '/orders' + '/cancel'", "POST /orders"], ["'/orders/' + id + '/cancel'", "POST /orders/:id"], ["`/orders/${id}/cancel`", "POST /orders/:id"], ["'/orders'", "POST /orders/:id"], ["'/orders/latest'", "POST /orders/:id"], ["`/orders/${id}:cancel`", "POST /orders/:id"], ["`/orders/${id}-cancel`", "POST /orders/:id"], ["'/orders/' + id + '.pdf'", "POST /orders/:id"], ["'/orders/'.concat(id, '/cancel')", "POST /orders/:id"]] as const) {
      expect([address, await to(address, key)]).toEqual([address, "not_in_registration"]);
    }
    const kotlin = ['  val a = request(', '    "/orders/${ids["a"]}/cancel",', '    "POST",', "  )"];
    expect(await sendOf(kotlin, "POST /orders/:id", "src/Api.kt")).toBe("not_in_registration");
    expect(await sendOf(kotlin, "POST /orders/:id/cancel", "src/Api.kt")).toBe("ok");
  });

  it("does not take a call inside a comment, wherever the range starts", async () => {
    const call = ["  request(", "    '/orders',", "    'POST',", "  );"];
    const at = async (lines: string[], start: number, end: number, file = FILE): Promise<string> => said(await repo({ [file]: lines }).node("send", `send:http:POST /orders@${file}#add`, file, start, end));
    expect(await at(["/*", ...call, "*/"], 2, 5)).toBe("not_in_registration");
    expect(await at(["const s = `", ...call, "`;"], 2, 5)).toBe("not_in_registration");
    // The text in the markup makes the file unsure: only the lines of the range are read then.
    expect(await at(["const a = <p>Don't -> b</p>;", "/*", ...call, "*/"], 3, 6, "src/a.tsx")).toBe("not_in_registration");
    expect(await at(["const add = <p>Don't -> b</p>;", "/* b */", ...call], 3, 6, "src/a.tsx")).toBe("ok");
    const nested = ["/* old /* why */", ...call.map((l) => l.replaceAll("'", '"')), "*/"];
    expect(await at(nested, 1, 6, "src/Api.kt")).toBe("not_in_registration");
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
    const lines = ["export async function addNote(id, text) {", "  return axios.post(`/orders/${id}/notes`, {", "    text,", "  });", "}", 'router.post("/orders/:id/notes", addNote);'];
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
    for (const fn of [["  fun create(order: Order): Receipt {", "    return save(order)", "  }"], ["  fun create(order: Order) = save(order)"], ["  fun create(order: Order): Receipt", "  {", "    return save(order)", "  }"], ["  fun create(", "    order: Order", "  )", "    = save(order)"],
      ["  fun create(order: Order): ResponseEntity<", "    Receipt> {", "      return save(order)", "  }"],
      ["  fun create(order: Order): api.v1", "    .Receipt {", "      return save(order)", "  }"],
      ["  fun create(order: Order):", "    @Valid Receipt {", "      return save(order)", "  }"],
      ["  fun create(order: Order): Receipt", "    where Order : Any {", "      return save(order)", "  }"]]) {
      expect([fn[0], await contained(["class OrderClient {", '  @Post("/orders")', ...fn, "}"], 2, 3)]).toEqual([fn[0], "evidence_outside_from"]);
    }
  });

  it("does not take a Java method with a body, or one whose end is not certain", async () => {
    const java = (...fn: string[]): Promise<string> => contained(["class OrderClient {", '  @Post("/orders")', ...fn, "}"], 2, 3, { file: "src/OrderClient.java" });
    expect(await java("  Receipt create(Order order) throws A", "      , B {", "    return save(order);", "  }")).toBe("evidence_outside_from");
    expect(await java("  Receipt create(Order order) throws", "      A {", "    return save(order);", "  }")).toBe("evidence_outside_from");
    expect(await java("  Receipt create(Order order)")).toBe("evidence_outside_from");
    expect(await java("  Receipt create(Order order) throws A,", "      B;")).toBe("ok");
  });

  it("compares the whole path of the annotation", async () => {
    const at = (path: string, key: string): Promise<string> => contained(["interface OrderClient {", `  @DELETE("${path}")`, "  fun create(): Receipt", "}"], 2, 3, { key });
    expect(await at("/orders/{id}", "DELETE /orders/:id")).toBe("ok");
    expect(await at("/orders/{id}/lock", "DELETE /orders/:id")).toBe("evidence_outside_from");
  });

  it("finds the next declaration of a Kotlin interface", async () => {
    for (const next of ["  @GET(\"/carts\")", "  suspend fun carts(): Cart", "  val name: String", "  companion object {}"]) {
      expect([next, await contained(["interface OrderClient {", '  @POST("/orders")', "  fun create(): Map<String, Receipt?>?", next, "}"], 2, 3, { end: 3 })]).toEqual([next, "ok"]);
    }
  });

  it("does not take anything else between the two", async () => {
    expect(await contained(["interface OrderClient {", '  @POST("/orders")', "  fun other(): Receipt", "  fun create(): Receipt", "}"], 2, 4)).toBe("evidence_outside_from");
    expect(await contained(["interface OrderClient {", '  val path = "/orders"; val m = "post"', "  fun create(): Receipt", "}"], 2, 3)).toBe("evidence_outside_from");
    expect(await contained(["interface OrderClient {", '  // @POST("/orders")', "  fun create(): Receipt", "}"], 2, 3)).toBe("evidence_outside_from");
    expect(await contained(["interface OrderClient {", '  @Doc("post /orders")', "  fun create(): Receipt", "}"], 2, 3)).toBe("evidence_outside_from");
    expect(await contained(["interface OrderClient {", '  @POST("/carts")', '  @Doc("post /orders")', "  fun create(): Receipt", "}"], 2, 4)).toBe("evidence_outside_from");
  });

  it("is for a function, not for a start point", async () => {
    const lines = ["interface OrderApi {", '  @POST("/orders")', '  @Post("/orders") fun create(): Receipt', "}"];
    const r = repo({ [FILE]: lines });
    const from = await r.node("endpoint", "POST /orders", FILE, 3);
    const send = await r.node("send", `send:http:POST /orders@${FILE}#POST /orders`, FILE, 2, 3);
    expect([said(from), said(send)]).toEqual(["ok", "ok"]);
    expect(said(await r.judge("contain", from, send))).toBe("evidence_outside_from");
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

  it("reads an expression over several lines as one", async () => {
    expect(said((await called(vue('<b @click="', "  // save() moved to the dialog", "  close()", '"/>'), 4)).v)).toBe("string_missing");
    expect(said((await called(vue('<b :a="draft', "  .items.", "  save()", '"/>'), 5)).v)).toBe("string_missing");
    expect(said((await called(vue('<b @click="', "  close();", "  save()", '"/>'), 5)).v)).toBe("ok");
  });

  it("does not take what is shown as it is written", async () => {
    expect(said((await called(vue("<code v-pre>{{ save() }}</code>"), 3)).v)).toBe("evidence_outside_from");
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
      "<p>{{ total /* save() */ }}</p>",
      '<b @done="save => track(save)"/>',
      '<b @done="(a, save) => track(save)"/>',
      '<b @done="({ save }) => track(save)"/>',
      '<b @done="function (save) { track(save) }"/>',
      '<b @click="const save = 1; track(save)"/>',
      '<b @click="save = true"/>',
      '<b :on="{ save() { close() } }"/>',
      `<b :title="s.replace(/'/g, '') + t('save')"/>`,
      '<b @click="log(&quot;save&quot;)"/>',
    ]) expect([line, said((await called(vue(line), 3)).v)]).toEqual([line, "string_missing"]);
  });

  it("does not take a name that the template makes itself", async () => {
    expect(said((await called(vue('<b v-for="save in saves" @click="save"/>'), 3)).v)).toBe("string_missing");
    expect(said((await called(vue('<b v-for="(item, save) of list"/>', '<b @click="save"/>'), 4)).v)).toBe("string_missing");
    expect(said((await called(vue('<x v-slot="{ save }"><b @click="save"/></x>'), 3)).v)).toBe("string_missing");
    expect(said((await called(vue('<x><template #foot="{ save }"><b @click="save"/></template></x>'), 3)).v)).toBe("string_missing");
    expect(said((await called(vue('<b v-for="item in list" @click="save"/>'), 3)).v)).toBe("ok");
  });

  it("takes no file with a second template block", async () => {
    expect(said((await called([...vue('<b @click="save"/>'), "<template>", "</template>"], 3)).v)).toBe("evidence_outside_from");
  });

  it("asks for a name with any sign in it without an error", async () => {
    const r = repo({ [JS]: script.map((l) => l.replace("async save()", "'a(b[+'()")), [VUE]: vue('<b @click="save"/>') });
    const screen = await r.node("screen", "screen:OrderScreen", JS, 2, 11);
    expect(said(await r.judge("call", screen, await r.node("function", `${JS}#a(b[+`, JS, 7, 9), [VUE, 3]))).toBe("string_missing");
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
    // A function around it is no screen.
    const setup = ["export function setup() {", "  function save() {", "  }", "  return { save };", "}"];
    const s2 = repo({ [JS]: setup, [VUE]: vue('<b @click="save"/>') });
    const around = await s2.node("function", `${JS}#setup`, JS, 1, 5);
    expect(said(await s2.judge("call", around, await s2.node("function", `${JS}#save`, JS, 2, 3), [VUE, 3]))).toBe("evidence_outside_from");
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

  it("keeps the range of a start point whose first line is something else", async () => {
    const page = ['import { load } from "./load";', "const styles = { page: 'p' };", "export default function Orders() {", "  load();", "  return null;", "}"];
    const api = ['import { load } from "./load";', "export const config = { api: { bodyParser: false } };", "export default async function handler(req, res) {", "  if (req.method === 'POST') await load();", "}"];
    const r = repo({ "src/pages/orders.tsx": page, "src/pages/api/orders.ts": api, "src/load.ts": ["export function load() {", "}"] });
    const load = await r.node("function", "src/load.ts#load", "src/load.ts", 1, 2);
    for (const start of [1, 2, 3]) {
      const screen = await r.node("screen", "screen:/orders", "src/pages/orders.tsx", start, 6);
      expect([start, said(screen), said(await r.judge("call", screen, load, ["src/pages/orders.tsx", 4]))]).toEqual([start, "ok", "ok"]);
      const endpoint = await r.node("endpoint", "POST /api/orders", "src/pages/api/orders.ts", start, 5);
      expect([start, said(endpoint), said(await r.judge("call", endpoint, load, ["src/pages/api/orders.ts", 4]))]).toEqual([start, "ok", "ok"]);
    }
  });

  it("ends a start point only where its registration is the first line", async () => {
    const below = ["", "", "function other() {", "  load();", "}"];
    const at = async (kind: NodeKind, locator: string, lines: string[], file = "src/start.ts"): Promise<string[]> => {
      const r = repo({ [file]: [...lines, ...below], "src/load.ts": ["export function load() {", "}"] });
      const from = await r.node(kind, locator, file, 1, lines.length + 5);
      return [said(from), said(await r.judge("call", from, await r.node("function", "src/load.ts#load", "src/load.ts", 1, 2), [file, lines.length + 4]))];
    };
    const page = ["export default function View() {", "  return null;", "}"];
    for (const [verdict, kind, locator, lines] of [
      ["evidence_outside_from", "endpoint", "POST /orders", ["router.post('/orders', async (req, res) => {", "  res.end();", "});"]],
      ["evidence_outside_from", "endpoint", "POST /orders", ["router.all('/orders', async (req, res) => {", "  res.end();", "});"]],
      ["evidence_outside_from", "endpoint", "POST /orders", ["@Post('/orders')", "async create(order) {", "  return order;", "}"]],
      ["evidence_outside_from", "queue_action", "action:paid", ["on('paid', async (m) => {", "  await check(m);", "});"]],
      // The range begins above the code that runs.
      ["ok", "queue_action", "action:sendMail", ["const QUEUE = 'sendMail';", "consumer.subscribe(QUEUE, async (m) => {", "  await check(m);", "});"]],
      // R358 (R-1): a call that makes a queue is a whole statement.
      ["evidence_outside_from", "queue_action", "action:sendMail", ["const sendMail = new Queue('sendMail', {", "  retries: 3,", "});"]],
      ["evidence_outside_from", "queue_action", "action:paid", ["queue.define('paid', { retries: 3 })", "worker.on('paid', async (m) => {", "  await check(m);", "});"]],
      ["ok", "queue_action", "action:paid", ["if (m.action !== 'paid') {", "  return;", "}"]],
      ["ok", "socket_event", "socket:chat", ["const EVENT = 'chat';", "io.on(EVENT, async (m) => {", "  await check(m);", "});"]],
      ["ok", "cron", "cron:cleanup", ["export const name = 'cleanup';", "export const run = async () => {", "  await check();", "};"]],
      // A page has more functions than the one of its name.
      ["ok", "screen", "screen:Cart", ["type Cart = { id: string };", ...page]],
      ["ok", "screen", "screen:Cart", ['export const Cart = "Cart";', ...page]],
      ["ok", "screen", "screen:Cart", ["export default function Cart() {", "  return <CartList />;", "}"]],
      ["ok", "screen", "screen:Cart", ["export const Cart = observer(() => {", "  return null;", "});"]],
    ] as const) expect([lines[0], await at(kind, locator, [...lines])]).toEqual([lines[0], ["ok", verdict]]);
    expect(await at("endpoint", "POST /api/orders", ["setup({", "  limit: 3,", "});", "export default async function handler(req, res) {", "  if (req.method === 'POST') await check(req);", "}"], "src/pages/api/orders.ts")).toEqual(["ok", "ok"]);
    expect(await at("screen", "screen:Cart", ["@Composable fun Cart() {", "  CartList()", "}"], "src/Cart.kt")).toEqual(["ok", "ok"]);
  });

  it("leaves a query alone whose range starts at a statement", async () => {
    const r = repo({ [FILE]: ["export async function pay(id) {", "  const table = { name: 'refunds' };", "  return db.query(pay, 'select * from refunds');", "}"] });
    expect(said(await r.node("db_query", `${FILE}#pay@db:refunds`, FILE, 2, 3))).toBe("ok");
  });

  it("a query below the end is not of the function above", async () => {
    const r = repo({ [FILE]: lines });
    expect(said(await r.node("db_query", `${FILE}#pay@db:refunds`, FILE, 1, 12))).toBe("symbol_missing");
    expect(said(await r.node("db_query", `${FILE}#refund@db:refunds`, FILE, 8, 12))).toBe("ok");
  });
});
