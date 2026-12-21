import { describe, it, expect } from "vitest";
import { parseLocator, normalizeLocator, nodeKey, lastName, registrationStrings, containsNeedle, type Needle } from "../../src/shared/locator";

const ep = (loc: string) => parseLocator("endpoint", loc)!;

describe("R107: parseLocator", () => {
  it("R107: accepts the example of every kind", () => {
    expect(parseLocator("endpoint", "POST /orders/:id/pay")).toEqual({ kind: "endpoint", method: "POST", path: "/orders/:id/pay" });
    expect(parseLocator("socket_event", "socket:order.updated")).toEqual({ kind: "socket_event", event: "order.updated" });
    expect(parseLocator("queue_action", "action:paymentRequested")).toEqual({ kind: "queue_action", action: "paymentRequested" });
    expect(parseLocator("cron", "cron:expireCarts")).toEqual({ kind: "cron", job: "expireCarts" });
    expect(parseLocator("screen", "screen:/checkout")).toEqual({ kind: "screen", route: "/checkout", component: null });
    expect(parseLocator("screen", "screen:CheckoutPage")).toEqual({ kind: "screen", route: null, component: "CheckoutPage" });
    expect(parseLocator("function", "src/middleware/auth.ts#requireUser")).toEqual({ kind: "function", file: "src/middleware/auth.ts", symbol: "requireUser" });
    expect(parseLocator("filter", "src/middleware/auth.ts#requireUser")).toMatchObject({ kind: "filter" });
    expect(parseLocator("send", "send:action:paymentRequested@src/orders/service.ts#OrderService.pay")).toEqual({
      kind: "send",
      linkKey: { type: "action", value: "paymentRequested" },
      file: "src/orders/service.ts",
      symbol: "OrderService.pay",
    });
    expect(parseLocator("send", "send:http:POST /orders/:id/pay@src/pages/checkout.tsx#submitPayment")).toEqual({
      kind: "send",
      linkKey: { type: "http", value: "POST /orders/:id/pay" },
      file: "src/pages/checkout.tsx",
      symbol: "submitPayment",
    });
    expect(parseLocator("db_query", "src/a.ts#Repo.find@db:orders")).toEqual({ kind: "db_query", file: "src/a.ts", symbol: "Repo.find", target: "db:orders" });
    expect(parseLocator("external_call", "src/gateway.ts#PaymentGateway.charge@http:pay.example.com")).toEqual({
      kind: "external_call",
      file: "src/gateway.ts",
      symbol: "PaymentGateway.charge",
      target: "http:pay.example.com",
    });
  });

  it("R107: lowercase methods and surrounding whitespace are accepted and normalized", () => {
    expect(ep("  post   /x ")).toEqual({ kind: "endpoint", method: "POST", path: "/x" });
    expect(normalizeLocator("endpoint", " post  /x ")).toBe("POST /x");
    expect(nodeKey("shop", "endpoint", " post  /x ")).toBe(nodeKey("shop", "endpoint", "POST /x"));
    expect(nodeKey("shop", "endpoint", "POST /x")).toBe("shop\u0000endpoint\u0000POST /x");
  });

  it("R107: a link key containing @ is split at the last @ that leaves file#symbol", () => {
    const p = parseLocator("send", "send:http:GET /users/@me@src/a.ts#f");
    expect(p).toEqual({ kind: "send", linkKey: { type: "http", value: "GET /users/@me" }, file: "src/a.ts", symbol: "f" });
  });

  it("R107: send accepts a start-point locator (with a space) in the symbol position", () => {
    const p = parseLocator("send", "send:action:paymentRequested@src/routes/orders.ts#POST /orders/:id/pay");
    expect(p).toEqual({
      kind: "send",
      linkKey: { type: "action", value: "paymentRequested" },
      file: "src/routes/orders.ts",
      symbol: "POST /orders/:id/pay",
    });
    expect(normalizeLocator("send", "send:action:x@src/a.ts#post   /orders")).toBe("send:action:x@src/a.ts#POST /orders");
  });

  it("R107: rejects malformed locators", () => {
    expect(parseLocator("endpoint", "/orders")).toBeNull();
    expect(parseLocator("endpoint", "FETCH /orders")).toBeNull();
    expect(parseLocator("endpoint", "POST orders")).toBeNull();
    expect(parseLocator("endpoint", "POST /a b")).toBeNull();
    expect(parseLocator("socket_event", "order.updated")).toBeNull();
    expect(parseLocator("socket_event", "socket:")).toBeNull();
    expect(parseLocator("queue_action", "action:a b")).toBeNull();
    expect(parseLocator("cron", "action:x")).toBeNull();
    expect(parseLocator("screen", "screen:Checkout Page")).toBeNull();
    expect(parseLocator("screen", "/checkout")).toBeNull();
    expect(parseLocator("function", "src/a.ts")).toBeNull();
    expect(parseLocator("function", "src/a.ts#")).toBeNull();
    expect(parseLocator("function", "#f")).toBeNull();
    expect(parseLocator("function", "src/my file.ts#f")).toBeNull();
    expect(parseLocator("function", "/abs/a.ts#f")).toBeNull();
    expect(parseLocator("function", "../a.ts#f")).toBeNull();
    expect(parseLocator("function", "src/../a.ts#f")).toBeNull();
    expect(parseLocator("function", "src/a\0.ts#f")).toBeNull();
    expect(parseLocator("db_query", "src/a.ts#Repo.find@orders")).toBeNull();
    expect(parseLocator("db_query", "src/a.ts#Repo.find@ftp:orders")).toBeNull();
    expect(parseLocator("db_query", "src/a.ts#Repo.find")).toBeNull();
    expect(parseLocator("external_call", "/abs/a.ts#f@http:x.example.com")).toBeNull();
    expect(parseLocator("send", "action:x@src/a.ts#f")).toBeNull();
    expect(parseLocator("send", "send:action:x@/abs/a.ts#f")).toBeNull();
    expect(parseLocator("send", "send:action:x@../a.ts#f")).toBeNull();
    expect(parseLocator("send", "send:action:x@src/a.ts")).toBeNull();
    expect(parseLocator("send", "send:queue:x@src/a.ts#f")).toBeNull();
    expect(parseLocator("send", "send:http:/x@src/a.ts#f")).toBeNull();
  });

  it("R107: a failed parse normalizes to the trimmed original", () => {
    expect(normalizeLocator("function", "  not a locator ")).toBe("not a locator");
    expect(nodeKey("shop", "function", "  not a locator ")).toBe("shop\u0000function\u0000not a locator");
  });

  it("R107: normalization is idempotent for every kind", () => {
    const cases: [Parameters<typeof normalizeLocator>[0], string][] = [
      ["endpoint", "get /a"],
      ["socket_event", "socket:a.b"],
      ["screen", "screen:/a"],
      ["function", "a.ts#b"],
      ["db_query", "a.ts#b@db:t"],
      ["send", "send:http:get /a@a.ts#b"],
    ];
    for (const [k, l] of cases) {
      const once = normalizeLocator(k, l);
      expect(normalizeLocator(k, once)).toBe(once);
    }
  });

  it("R107: lastName takes the last dotted part", () => {
    expect(lastName("OrderService.pay")).toBe("pay");
    expect(lastName("requireUser")).toBe("requireUser");
  });
});

const texts = (s: { text: string }[]) => s.map((n) => n.text);

describe("R114: registrationStrings", () => {
  it("R114: endpoint with a parameter gives the method and the static tail", () => {
    expect(registrationStrings(ep("POST /orders/:id/pay"), "receive")).toEqual([
      { text: "post", kind: "method" },
      { text: "/pay", kind: "path" },
    ]);
    expect(texts(registrationStrings(ep("DELETE /orders/:id"), "receive"))).toEqual(["delete"]);
    expect(texts(registrationStrings(ep("GET /health"), "receive"))).toEqual(["get", "/health"]);
    expect(texts(registrationStrings(ep("GET /users/[id]/posts"), "receive"))).toEqual(["get", "/posts"]);
    expect(texts(registrationStrings(ep("GET /a/{id}/b"), "receive"))).toEqual(["get", "/b"]);
    expect(texts(registrationStrings(ep("GET /a/${id}/b"), "receive"))).toEqual(["get", "/b"]);
    expect(texts(registrationStrings(ep("POST /orders/:id/items/details"), "receive"))).toEqual(["post", "/items/details"]);
  });

  it("R114: name kinds give one name", () => {
    expect(registrationStrings(parseLocator("queue_action", "action:paymentRequested")!, "receive")).toEqual([{ text: "paymentRequested", kind: "name" }]);
    expect(registrationStrings(parseLocator("socket_event", "socket:order.updated")!, "receive")).toEqual([{ text: "order.updated", kind: "name" }]);
    expect(registrationStrings(parseLocator("cron", "cron:expireCarts")!, "receive")).toEqual([{ text: "expireCarts", kind: "name" }]);
    expect(registrationStrings(parseLocator("screen", "screen:CheckoutPage")!, "receive")).toEqual([{ text: "CheckoutPage", kind: "name" }]);
    expect(texts(registrationStrings(parseLocator("screen", "screen:/orders/:id/edit")!, "receive"))).toEqual(["/edit"]);
    expect(texts(registrationStrings(parseLocator("screen", "screen:/checkout")!, "receive"))).toEqual(["/checkout"]);
  });

  it("R114: link keys use the same rules", () => {
    expect(registrationStrings({ type: "action", value: "x" }, "send")).toEqual([{ text: "x", kind: "name" }]);
    expect(texts(registrationStrings({ type: "http", value: "POST /orders/:id/pay" }, "receive"))).toEqual(["post", "/pay"]);
    expect(texts(registrationStrings({ type: "socket", value: "order.updated" }, "send"))).toEqual(["order.updated"]);
  });

  it("R114: on the send side GET drops the method and an empty path falls back to the prefix", () => {
    expect(texts(registrationStrings(ep("GET /health"), "send"))).toEqual(["/health"]);
    expect(texts(registrationStrings(ep("POST /orders/:id/pay"), "send"))).toEqual(["post", "/pay"]);
    expect(texts(registrationStrings(ep("GET /orders/:id"), "send"))).toEqual(["/orders"]);
    expect(registrationStrings(ep("GET /:id"), "send")).toEqual([]);
    expect(texts(registrationStrings(ep("GET /:id"), "receive"))).toEqual(["get"]);
  });

  it("R114: on the send side a path that ends in a parameter uses the last static segment, for every method", () => {
    const piece = (text: string): Needle => ({ text, kind: "path", beforeParam: true });
    expect(registrationStrings(ep("DELETE /orders/:id"), "send")).toEqual([{ text: "delete", kind: "method" }, piece("/orders")]);
    expect(registrationStrings(ep("PATCH /api/carts/{cartId}"), "send")).toEqual([{ text: "patch", kind: "method" }, piece("/carts")]);
    expect(registrationStrings(ep("GET /api/orders/:id"), "send")).toEqual([piece("/orders")]);
    // Code often keeps the front part in a base address: only the last static segment is looked for.
    expect(registrationStrings(ep("DELETE /api/v1/orders/:id/:line"), "send")).toEqual([{ text: "delete", kind: "method" }, piece("/orders")]);
    expect(registrationStrings(ep("PUT /shops/:shopId/items/:id"), "send")).toEqual([{ text: "put", kind: "method" }, piece("/items")]);
    // No static segment: the method alone, and nothing for GET.
    expect(registrationStrings(ep("DELETE /:id"), "send")).toEqual([{ text: "delete", kind: "method" }]);
    expect(registrationStrings(ep("GET /:id"), "send")).toEqual([]);
    // A static tail does not change, on either side.
    for (const side of ["send", "receive"] as const) {
      expect(registrationStrings(ep("POST /orders/:id/items/details"), side)).toEqual([{ text: "post", kind: "method" }, { text: "/items/details", kind: "path" }]);
    }
    // The receiving side still looks for the method only.
    expect(registrationStrings(ep("DELETE /api/orders/:id"), "receive")).toEqual([{ text: "delete", kind: "method" }]);
  });

  it("R114: a send locator uses its link key", () => {
    const p = parseLocator("send", "send:http:GET /orders/:id@src/a.ts#f")!;
    expect(texts(registrationStrings(p, "send"))).toEqual(["/orders"]);
  });
});

describe("R113: containsNeedle", () => {
  it("R113: names match only at identifier boundaries", () => {
    const n = { text: "pay", kind: "name" as const };
    expect(containsNeedle("function payment() {}", n)).toBe(false);
    expect(containsNeedle("function repay() {}", n)).toBe(false);
    expect(containsNeedle("svc.pay(order)", n)).toBe(true);
    expect(containsNeedle("pay", n)).toBe(true);
    expect(containsNeedle("a$pay", n)).toBe(false);
    expect(containsNeedle("repay pay", n)).toBe(true);
  });

  it("R113: methods are boundary matched and case-insensitive", () => {
    const n = { text: "get", kind: "method" as const };
    expect(containsNeedle("app.use('/budget')", n)).toBe(false);
    expect(containsNeedle("const target = 1", n)).toBe(false);
    expect(containsNeedle("router.get('/x')", n)).toBe(true);
    expect(containsNeedle("method: 'GET'", n)).toBe(true);
  });

  it("R113: a name or method right after a slash is a path piece, not a match", () => {
    const pay = { text: "pay", kind: "name" as const };
    expect(containsNeedle("router.post('/:id/pay', create)", pay)).toBe(false);
    expect(containsNeedle("gateway.pay(id)", pay)).toBe(true);
    expect(containsNeedle("router.post('/:id/pay', pay)", pay)).toBe(true);
    const del = { text: "delete", kind: "method" as const };
    expect(containsNeedle("router.post('/:id/delete', remove)", del)).toBe(false);
    expect(containsNeedle("router.post('/:id/DELETE', remove)", del)).toBe(false);
    expect(containsNeedle("router.delete('/:id', remove)", del)).toBe(true);
  });

  it("R113: paths need a non-identifier, non-dash character after", () => {
    const n = { text: "/pay", kind: "path" as const };
    expect(containsNeedle("router.post('/payment')", n)).toBe(false);
    expect(containsNeedle("router.post('/pay-later')", n)).toBe(false);
    expect(containsNeedle("router.post('/:id/pay')", n)).toBe(true);
    expect(containsNeedle("/pay", n)).toBe(true);
    expect(containsNeedle("'/pay-later' '/pay'", n)).toBe(true);
  });

  it("R113 (2-7): a $ right before a quote or the end of the text closes a path piece", () => {
    const pay = { text: "/pay", kind: "path" as const };
    for (const text of ["router.post('/:id/pay$', h)", 'router.post("/:id/pay$", h)', "router.post(`/:id/pay$`, h)", "/pay$"]) {
      expect([text, containsNeedle(text, pay)]).toEqual([text, true]);
    }
    // A template slot, another character after the $, or a longer piece still does not match.
    for (const text of ["fetch(`/pay${suffix}`)", "router.post('/pay$x', h)", "router.post('/pay$$', h)", "router.post('/payment$', h)"]) {
      expect([text, containsNeedle(text, pay)]).toEqual([text, false]);
    }
    // Names keep their boundary: a $ is still part of an identifier.
    expect(containsNeedle("pay$", { text: "pay", kind: "name" })).toBe(false);
  });

  it("R113: a path piece does not match when a slash and another piece follow", () => {
    const pay = { text: "/pay", kind: "path" as const };
    for (const after of ["cancel", ":step", "{step}", "[step]", "${step}", "*", "-x", "(.*)", "/cancel"]) {
      expect([after, containsNeedle(`router.post('/:id/pay/${after}', h)`, pay)]).toEqual([after, false]);
    }
    expect(containsNeedle("router.get('/orders/:id', show)", { text: "/orders", kind: "path" })).toBe(false);
    // One slash at the end of the path is fine.
    for (const text of ["'/:id/pay/'", '"/pay/"', "`/pay/`", "/pay/", "'/pay/?x=1'", "'/pay/#top'", "'/pay'/x"]) expect([text, containsNeedle(text, pay)]).toEqual([text, true]);
    // A later whole piece still counts.
    expect(containsNeedle("['/pay/cancel', '/pay']", pay)).toBe(true);
  });

  it("R113: a piece that stands before a parameter in the locator may be followed by a slash", () => {
    const [orders] = registrationStrings(ep("GET /orders/:id"), "send");
    expect(containsNeedle("fetch(`/orders/${id}`)", orders!)).toBe(true);
    expect(containsNeedle("fetch('/orders/' + id)", orders!)).toBe(true);
    expect(containsNeedle("fetch(`/orders-archive/${id}`)", orders!)).toBe(false);
    const screen = (route: string) => registrationStrings(parseLocator("screen", `screen:${route}`)!, "receive")[0]!;
    expect(containsNeedle("{ path: '/orders/:id', element: <Order /> }", screen("/orders/:id"))).toBe(true);
    expect(containsNeedle("{ path: '/orders/:id', element: <Order /> }", screen("/orders"))).toBe(false);
    expect(containsNeedle("{ path: '/orders/:id/edit/:tab' }", screen("/orders/:id/edit"))).toBe(false);
    expect(containsNeedle("{ path: '/orders/:id/edit/:tab' }", screen("/orders/:id/edit/:tab"))).toBe(true);
  });
});
