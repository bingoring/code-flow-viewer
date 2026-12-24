import { afterAll, describe, expect, it } from "vitest";
import { codeRepo } from "../../helpers/codeRepo";
import { scratch } from "../../helpers/scratch";

// R359, R362, R363 (R-1): where a statement and a body end, what a call can lead to, and what a file of a screen is.

const s = scratch();
afterAll(() => s.cleanup());

const OK = "confirmed";
const OUTSIDE = "evidence_outside_from";
const NONE = "string_missing";
const SHOP = { "src/shop.ts": ["export function refund(id) {}", "export function charge(m) {}", "export function track() {}", "export function createOrder() {}"] };

describe("the line that defines a function (R359)", () => {
  it("is no call of it", async () => {
    const repo = codeRepo(s, {
      "src/Checkout.tsx": ["export function Checkout() {", "  const pay = async () => {", "    await api.pay();", "  };", "  const cancel = async () => {", "    await api.cancel();", "  };", "  return <button onClick={pay}>Pay</button>;", "}"],
      "src/a.ts": ["function build() {", "  function never() { return 1; }", "  const again = () => again();", "  return 2;", "}"],
    });
    const screen = await repo.node("screen", "screen:Checkout", "src/Checkout.tsx:1-9");
    const cancel = await repo.node("function", "src/Checkout.tsx#cancel", "src/Checkout.tsx:5-7");
    expect.soft(await repo.link("call", screen, cancel, "src/Checkout.tsx:5")).toBe(NONE);
    expect.soft(await repo.link("call", screen, await repo.node("function", "src/Checkout.tsx#pay", "src/Checkout.tsx:2-4"), "src/Checkout.tsx:8")).toBe(OK);
    const build = await repo.node("function", "src/a.ts#build", "src/a.ts:1-5");
    expect.soft(await repo.link("call", build, await repo.node("function", "src/a.ts#never", "src/a.ts:2"), "src/a.ts:2")).toBe(NONE);
    const again = await repo.node("function", "src/a.ts#again", "src/a.ts:3");
    expect.soft(await repo.link("call", again, again, "src/a.ts:3")).toBe(OK);
  });

  it("a call on that line is still one", async () => {
    const repo = codeRepo(s, { "src/a.ts": ["function build() {", "  const pay = make(() => 1), paid = pay();", "}"] });
    const build = await repo.node("function", "src/a.ts#build", "src/a.ts:1-3");
    expect.soft(await repo.link("call", build, await repo.node("function", "src/a.ts#pay", "src/a.ts:2"), "src/a.ts:2")).toBe(OK);
  });
});

describe("a call that leads to a start point (R362)", () => {
  it("is no link: a request, an event and an action go over a boundary", async () => {
    const repo = codeRepo(s, {
      "src/api.ts": ["export async function loadOrder(id) {", "  await axios.post(`/orders/${id}/pay`);", "  const hit = cache.get(id);", "  queue.send('paid');", "  socket.emit('order.updated');", "}"],
      "src/a.ts": ["router.post('/orders/:id/pay', pay);", "router.get('/orders/:id', show);", "worker.on('paid', onPaid);", "socket.on('order.updated', load);", "cron.schedule('expire', run);"],
      "src/Page.tsx": ["export function Page() {}"],
    });
    const from = await repo.node("function", "src/api.ts#loadOrder", "src/api.ts:1-6");
    const send = await repo.node("send", "send:http:POST /orders/:id/pay@src/api.ts#loadOrder", "src/api.ts:2");
    const pay = await repo.node("endpoint", "POST /orders/:id/pay", "src/a.ts:1");
    const show = await repo.node("endpoint", "GET /orders/:id", "src/a.ts:2");
    const MISMATCH = "link_kind_mismatch";
    expect.soft(await repo.link("call", send, pay, "src/api.ts:2")).toBe(MISMATCH);
    expect.soft(await repo.link("call", from, show, "src/api.ts:3")).toBe(MISMATCH);
    expect.soft(await repo.link("call", from, await repo.node("queue_action", "action:paid", "src/a.ts:3"), "src/api.ts:4")).toBe(MISMATCH);
    expect.soft(await repo.link("call", from, await repo.node("socket_event", "socket:order.updated", "src/a.ts:4"), "src/api.ts:5")).toBe(MISMATCH);
    expect.soft(await repo.link("boundary", send, pay, "src/api.ts:2", { type: "http", value: "POST /orders/:id/pay" })).toBe(OK);
  });
});

describe("a file (R363)", () => {
  it("is the same one under each of its spellings", async () => {
    const repo = codeRepo(s, { "src/api.ts": ["export async function pay(id) {", "  await axios.post(`/orders/${id}/pay`);", "}"] });
    const send = await repo.node("send", "send:http:POST /orders/:id/pay@src/api.ts#pay", "src/api.ts:2");
    for (const path of ["src/api.ts", "src//api.ts", "src/./api.ts", "./src/api.ts", "lib/../src/api.ts"]) {
      const to = await repo.node("endpoint", "POST /orders/:id/pay", `${path}:2`);
      expect([path, await repo.link("boundary", send, to, "src/api.ts:2", { type: "http", value: "POST /orders/:id/pay" })]).toEqual([path, "not_in_registration"]);
    }
  });

  it.each([
    ["app/models/order.rb", "screen:/models/order"],
    ["app/checkout.css", "screen:/checkout"],
    ["pages/checkout.json", "screen:/checkout"],
    ["pages/checkout.test.tsx", "screen:/checkout"],
    ["src/app/checkout/service.ts", "screen:/checkout/service"],
    ["src/app/checkout/helper.tsx", "screen:/checkout/helper"],
  ])("%s is no screen", async (path, locator) => {
    expect(await codeRepo(s, { [path]: ["export default 1;"] }).step("screen", locator, `${path}:1`)).toBe("not_in_registration");
  });

  it.each([
    ["app/checkout/page.tsx", "screen:/checkout"],
    ["src/app/(shop)/checkout/page.jsx", "screen:/checkout"],
    ["pages/checkout.tsx", "screen:/checkout"],
    ["pages/checkout/index.vue", "screen:/checkout"],
    ["pages/checkout.mdx", "screen:/checkout"],
  ])("%s is one", async (path, locator) => {
    expect(await codeRepo(s, { [path]: ["export default 1;"] }).step("screen", locator, `${path}:1`)).toBe(OK);
  });

  it("a screen of Expo Router is one", async () => {
    const repo = codeRepo(s, { "app/_layout.tsx": ["export default 1;"], "app/checkout.tsx": ["export default 1;"], "app/orders/[id].tsx": ["export default 1;"] });
    expect.soft(await repo.step("screen", "screen:/checkout", "app/checkout.tsx:1")).toBe(OK);
    expect.soft(await repo.step("screen", "screen:/orders/:id", "app/orders/[id].tsx:1")).toBe(OK);
  });
});

describe("a filter with four parameters (R367)", () => {
  const APP = ["app.use(onError);", "app.get('/orders/:id', async (req, res) => {", "  res.json({});", "});"];
  const judge = async (define: string[], app: string[] = APP): Promise<string> => {
    const repo = codeRepo(s, { "src/app.ts": app, "src/errors.ts": define });
    const start = app.findIndex((l) => l.includes("/orders/:id")) + 1;
    const from = await repo.node("endpoint", "GET /orders/:id", `src/app.ts:${start}-${app.length}`);
    const line = define.findIndex((l) => l.includes("onError")) + 1;
    return repo.link("register", from, await repo.node("filter", "src/errors.ts#onError", `src/errors.ts:${line}`), "src/app.ts:1");
  };

  it.each([
    ["an arrow", ["export const onError = (err, req, res, next) => next(err);"]],
    ["an arrow with a type", ["export const onError: ErrorRequestHandler = (err, req, res, next) => {", "  next(err);", "};"]],
    ["a function", ["export async function onError(err: Error, req: Request<A, B>, res: Response, next: NextFunction): Promise<void> {", "  next(err);", "}"]],
    ["a function over several lines", ["export function onError(", "  err,", "  req,", "  res,", "  next,", ") {", "  next(err);", "}"]],
    ["a method", ["export const errors = {", "  onError(err, req, res, next) {", "    next(err);", "  },", "};"]],
    ["a value of an object", ["export const errors = {", "  onError: (err, req, res, next) => next(err),", "};"]],
  ])("%s runs for errors only", async (_, define) => {
    expect(await judge(define)).toBe("registration_misplaced");
  });

  it("is none in the registration itself", async () => {
    expect(await judge(["export const onError = (err, req, res, next) => next(err);"], ["app.get('/orders/:id', onError, async (req, res) => {", "  res.json({});", "});"])).toBe("registration_misplaced");
  });

  it.each([
    ["three parameters", ["export const onError = (req, res, next) => next();"]],
    ["a function that it gives", ["export const onError = (a, b, c, d) => (req, res, next) => next();"]],
    ["a function that it returns", ["export function onError(a, b, c, d) {", "  return async function (req, res, next) {", "    next();", "  };", "}"]],
  ])("one with %s is a filter", async (_, define) => {
    expect(await judge(define)).toBe(OK);
  });
});
