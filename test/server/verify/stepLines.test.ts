import { afterAll, describe, expect, it } from "vitest";
import { codeRepo } from "../../helpers/codeRepo";
import { scratch } from "../../helpers/scratch";

// R400-R402 (R-1): the lines that are a step's own, whichever line its range begins at, and what on them is a call.

const s = scratch();
afterAll(() => s.cleanup());

const OK = "confirmed";
const SHOP = { "src/shop.ts": ["export function refund(id) {}", "export function charge(m) {}", "export function pay(o) {}", "export function createOrder() {}"] };
const REFUND = ["function", "src/shop.ts#refund", "src/shop.ts:1"] as const;
const CHARGE = ["function", "src/shop.ts#charge", "src/shop.ts:2"] as const;
const PAY = ["function", "src/shop.ts#pay", "src/shop.ts:3"] as const;
/** A `.tsx` or a `.vue` file with this line is not read for sure. */
const UNSURE = "const Hint = () => <p>Don't -> b</p>;";

describe("a range that begins above the registration (R400)", () => {
  /** The first line of each is the first of the range; `charge(1)` is its own call, `refund(id)` that of what stands below. */
  it.each<[string, string, string, string, string[]]>([
    ["another decorator", "src/a.ts", "endpoint", "GET /orders", ["  @UseGuards(JwtGuard)", "  @Get('/orders')", "  async list() {", "    return charge(1);", "  }", "", "  @Post('/orders')", "  create(dto) {", "    return refund(id);", "  }"]],
    ["two decorators", "src/a.ts", "endpoint", "GET /orders", ["  @UseGuards(JwtGuard)", "  @HttpCode(200)", "  @Get('/orders')", "  async list() {", "    return charge(1);", "  }", "  other(dto) {", "    return refund(id);", "  }"]],
    ["a decorator with an object", "src/a.ts", "endpoint", "GET /orders", ["  @ApiResponse({ status: 200 })", "  @Get('/orders')", "  async list() {", "    return charge(1);", "  }", "  other(dto) {", "    return refund(id);", "  }"]],
    ["an annotation", "src/A.java", "endpoint", "GET /orders", ["  @Operation(summary = \"list\")", "  @GetMapping(\"/orders\")", "  public List<Order> list() {", "    return svc.charge(1);", "  }", "", "  @PostMapping(\"/orders\")", "  public Order save(@RequestBody Order o) {", "    return svc.refund(id);", "  }"]],
    ["an annotation in Kotlin", "src/A.kt", "endpoint", "GET /orders", ["  @Operation(summary = \"list\")", "  @GetMapping(\"/orders\")", "  fun list(): List<Order> {", "    return svc.charge(1)", "  }", "", "  fun save(o: Order): Order {", "    return svc.refund(id)", "  }"]],
    ["a comment", "src/a.ts", "endpoint", "GET /orders", ["  // the orders", "  router.get('/orders', async (req, res) => {", "    await charge(1);", "  });", "  async function other() {", "    await refund(id);", "  }"]],
    ["a comment of three lines", "src/a.ts", "endpoint", "GET /orders", ["  /**", "   * the orders", "   */", "  router.get('/orders', async (req, res) => {", "    await charge(1);", "  });", "  async function other() {", "    await refund(id);", "  }"]],
    ["a comment and a decorator", "src/a.ts", "queue_action", "action:paid", ["  /** Paid. */", "  @Priority(1)", "  @OnEvent('paid')", "  async run(m) {", "    await charge(1);", "  }", "  async other(m) {", "    await refund(id);", "  }"]],
    ["an empty line", "src/a.ts", "queue_action", "action:paid", ["", "  worker.on('paid', async (m) => {", "    await charge(1);", "  });", "  worker.on('late', async (m) => {", "    await refund(id);", "  });"]],
    ["a decorator in a file that is not read", "src/a.vue", "queue_action", "action:paid", ["  @Priority(1)", "  @OnEvent('paid')", "  async run(m) {", "    await charge(1);", "  }", "  async other(m) {", "    await refund(id);", "  }"]],
    ["a comment in a file that is not read", "src/a.vue", "endpoint", "GET /orders", ["  // the orders", "  router.get('/orders', async (req, res) => {", "    await charge(1);", "  });", "  async function other() {", "    await refund(id);", "  }"]],
    ["a comment in Python", "src/a.py", "endpoint", "GET /orders", ["# the orders", "@app.get('/orders')", "def orders():", "    log(1)", "    log(2)", "    log(3)", "    return charge(1)", "", "def other():", "    return refund(id)"]],
  ])("%s", async (_, path, kind, locator, lines) => {
    const inClass = lines.some((l) => /^ {2}@/.test(l)) && !path.endsWith(".py");
    const code = inClass ? ["class Orders {", ...lines, "}"] : ["const first = 1", ...lines];
    const repo = codeRepo(s, { [path]: code, ...SHOP });
    const at = (text: string): string => `${path}:${code.findIndex((l) => l.includes(text)) + 1}`;
    const start = await repo.node(kind as "endpoint", locator, `${path}:2-${lines.length + 1}`);
    expect.soft(start.verdict).toEqual({ confirmed: true });
    expect.soft(await repo.link("call", start, await repo.node(...REFUND), at("refund(id)"))).not.toBe(OK);
    expect.soft(await repo.link("call", start, await repo.node(...CHARGE), at("charge(1)"))).toBe(OK);
  });

  it.each<[string, string, string[]]>([
    ["a comment", "src/a.ts", ["/** Finds one. */", "export async function findUser(id) {", "  return db.query('select * from users');", "}", "export async function findOrders() {", "  return db.query('select * from orders');", "}"]],
    ["a decorator", "src/a.ts", ["  @Cached()", "  async findUser(id) {", "    return db.query('select * from users');", "  }", "  async findOrders() {", "    return db.query('select * from orders');", "  }"]],
    ["the function above", "src/a.ts", ["export async function findOrders() {", "  return db.query('select * from orders');", "}", "export async function findUser(id) {", "  return db.query('select * from users');", "}"]],
    ["a comment in a file that is not read", "src/a.vue", ["// finds one", "async function findUser(id) {", "  return db.query('select * from users');", "}", "async function findOrders() {", "  return db.query('select * from orders');", "}"]],
    ["a comment in Python", "src/a.py", ["# finds one", "def findUser(id):", "    return db.query('select * from users')", "def findOrders():", "    return db.query('select * from orders')"]],
    ["the function above in Python", "src/a.py", ["def findOrders():", "    return db.query('select * from orders')", "def findUser(id):", "    return db.query('select * from users')"]],
  ])("the tables of a query are those of its function: %s", async (_, path, lines) => {
    const inClass = lines[0]!.startsWith("  ");
    const code = inClass ? ["class Users {", ...lines, "}"] : lines;
    const repo = codeRepo(s, { [path]: code });
    const at = `${path}:${inClass ? 2 : 1}-${code.length}`;
    const symbol = inClass ? "Users.findUser" : "findUser";
    expect.soft(await repo.step("db_query", `${path}#${symbol}@db:users`, at)).toBe(OK);
    expect.soft(await repo.step("db_query", `${path}#${symbol}@db:orders`, at)).toBe("symbol_missing");
  });

  it("the annotation of a query is its own", async () => {
    const lines = ["interface Orders {", "  @Query(\"select o from orders o\")", "  List<Order> findOpen();", "  @Query(\"select u from users u\")", "  List<User> findUsers();", "}"];
    const repo = codeRepo(s, { "src/A.java": lines });
    expect.soft(await repo.step("db_query", "src/A.java#Orders.findOpen@db:orders", "src/A.java:2-5")).toBe(OK);
    expect.soft(await repo.step("db_query", "src/A.java#Orders.findOpen@db:users", "src/A.java:2-5")).toBe("symbol_missing");
  });

  it("a query whose range is only a part of the function is judged by its range", async () => {
    const lines = ["export async function findUser(id) {", "  const a = 1;", "  // findUser reads the table", "  return db.query('select * from users');", "}"];
    const repo = codeRepo(s, { "src/a.ts": lines });
    expect(await repo.step("db_query", "src/a.ts#findUser@db:users", "src/a.ts:3-4")).toBe(OK);
  });
});

describe("the name of a function where it is no call (R401)", () => {
  const from = async (lines: string[], path = "src/a.ts") => {
    const repo = codeRepo(s, { [path]: ["export function checkout(order) {", ...lines, "}"], ...SHOP });
    const start = await repo.node("function", `${path}#checkout`, `${path}:1-${lines.length + 2}`);
    return async (line: number): Promise<string> => repo.link("call", start, await repo.node(...PAY), `${path}:${line + 1}`);
  };

  it.each([
    ["an arrow function", "  const pay = () => order.total;"],
    ["a function", "  function pay(x) { return x; }"],
    ["a function with types", "  function pay<T>(x: T): T { return x; }"],
    ["an old function", "  const pay = function (x) { return x; };"],
    ["a wrapped function", "  const pay = useCallback(() => order.total, [order]);"],
    ["a list that is taken apart", "  const [pay, setPay] = useState(null);"],
    ["an object that is taken apart", "  const { pay: payNow } = order;"],
    ["a name out of an object", "  const { total, pay } = order;"],
    ["a name with a default", "  const { pay = 1 } = order;"],
    ["a type", "  const t: { pay(): void } = order;"],
    ["a type of a function", "  const t: { pay: () => void } = order;"],
    ["a key", "  return { pay: null };"],
    ["a key in quotes", "  return { 'pay': null };"],
    ["a method", "  return { pay(x) { return x; } };"],
    ["a method with types", "  return { async pay<T>(x: T): Promise<T> { return x; } };"],
    ["a parameter", "  return (pay) => order.total;"],
    ["a parameter without brackets", "  return pay => order.total;"],
    ["a parameter among others", "  return items.map((item, pay: number) => item.total);"],
    ["a parameter of a function", "  return function (pay, b) { return b; };"],
    ["a variable", "  let pay;"],
    ["a class", "  class pay {}"],
    ["the type of a variable", "  let paid: pay;"],
    ["the type of a variable with a value", "  const paid: pay = order.paid;"],
    ["the type of a parameter", "  return (order: pay) => order.total;"],
    ["the type of an optional parameter", "  return (order?: pay) => order.total;"],
    ["the type that a function gives", "  return (order): pay => order.total;"],
    ["the type that a method gives", "  return { total(order): pay { return order; } };"],
    ["a type of a function that is asked for", "  let paid: ReturnType<typeof pay>;"],
    ["the type of a member that is asked for", "  let paid: Parameters<typeof shop.pay>[0];"],
    ["a type in a type", "  let paid: Promise<pay>;"],
    ["a type in a type among others", "  let paid: Promise<Map<string, pay>>;"],
    ["one of several types", "  let paid: string | null | pay;"],
    ["a list of a type", "  let paid: pay[];"],
    ["the type of an object that is taken apart", "  const { total }: pay = order;"],
    ["a type of a call", "  const [paid] = useState<pay>(null);"],
    ["a type behind as", "  return order.paid as pay;"],
    ["a type behind satisfies", "  return order.paid satisfies pay;"],
    ["what a class extends", "  class Paid extends pay {}"],
    ["a kind that is asked for", "  if (order instanceof pay) return 1;"],
    ["whether it is a function", "  if (typeof pay === 'function') return 1;"],
    ["an object that is taken apart into a variable", "  ({ total, pay } = order);"],
    ["an object in an object that is taken apart into a variable", "  ({ total, paid: { pay } } = order);"],
    ["a list that is taken apart into a variable", "  [pay, total] = order.items;"],
    ["a method of a type that may be missing", "  interface Paid { pay?(id: string): void }"],
    ["a constant of an enum", "  enum Paid { open, pay }"],
    ["the first constant of an enum", "  enum Paid { pay, open }"],
    ["a field of a class", "  class Paid { pay!: Handler; }"],
    ["a field of a class without a type", "  class Paid { pay; }"],
    ["a field behind an annotation", "  class Paid<T extends { a: Order } = Free> extends make({ a: 1 }) implements Kind { @Input() pay; }"],
    ["a static field of a class", "  class Paid { total = 1; static pay; }"],
    ["the label of a loop", "  for (;;) { break pay; }"],
    ["a type in a list of types", "  return new Map<[Order, pay], number>();"],
    ["a type in an object of types", "  return load<{ paid: pay }>(order);"],
    ["the last of many types", `  return new Map<${Array.from({ length: 60 }, (_, i) => `A${i}`).join(" | ")}, pay>();`],
    ["the last of very many types", `  return new Map<${Array.from({ length: 600 }, (_, i) => `A${i}`).join(" | ")}, pay>();`],
    ["the parameter of a function that a member takes", "  return order.items.map((pay) => pay + 1);"],
    ["the parameter without brackets of such a function", "  return order.items.map(pay => pay.id + 1);"],
    ["the parameter of such a function with a body", "  return order.items.map(function (pay) { return pay.id; });"],
    ["a part of the parameter of such a function", "  return order.items.map(({ id, pay }) => id + pay);"],
    ["the parameter of such a function with a type and a value", "  return order.items.reduce((sum, pay: Paid = none) => sum + pay.total, 0);"],
    ["the parameter of a function around another one", "  return order.items.map((pay) => pay.items.map((item) => item.id + pay.id));"],
    ["the parameter of a function behind another argument", "  return order.on('paid', (pay) => pay.id);"],
    ["the parameter of a function that a member with types takes", "  return order.items.map<Paid>((pay) => pay.id);"],
    ["the parameter of a function that a member with types in types takes", "  return order.items.map<Map<string, Paid>>((pay) => pay.id);"],
    ["the parameter of a function that a member takes where there is one", "  return order.each?.((pay) => pay.id);"],
    ["another name for a part of the parameter of such a function", "  return order.items.map(({ paid: pay }) => pay.id);"],
    ["the rest of the parameters of such a function", "  return order.items.map((item, ...pay) => pay.length);"],
    ["the rest of an object that is taken apart", "  const { total, ...pay } = order;"],
    ["a method that makes values", "  return new (class { async *pay() {} })();"],
    ["what a catch gets", "  try { total(1); } catch (pay) { total(2); }"],
    ["a parameter that may be missing", "  function total(pay?: boolean) { return 1; }"],
    ["a key of a type that may be missing", "  let paid: { pay?: boolean };"],
    ["a type of a parameter in a type", "  return (a: Promise<pay>, b: pay | null) => 1;"],
    ["a type that is chosen", "  let paid: Paid<order extends Order ? pay : never>;"],
  ])("%s", async (_, line) => {
    const link = await from([line]);
    expect.soft(await link(1)).toBe("string_missing");
  });

  it.each([
    ["the type of a variable in Java", "src/A.java", "    pay paid = order.paid();"],
    ["the type of a list in Java", "src/A.java", "    List<pay> paid = order.paid();"],
    ["a kind that is asked for in Java", "src/A.java", "    if (order instanceof pay) return;"],
    ["the type of a variable in Kotlin", "src/A.kt", "    val paid: pay = order.paid()"],
    ["a type behind as in Kotlin", "src/A.kt", "    val paid = order.paid() as pay"],
    ["a kind that is asked for in Kotlin", "src/A.kt", "    if (order is pay) return"],
    ["the label behind a return in Kotlin", "src/A.kt", "    if (order.paid) return@pay"],
    ["the parameter of a block in Kotlin", "src/A.kt", "    order.items.map { pay -> pay.id }"],
    ["the parameter of a function that a member takes in Java", "src/A.java", "    order.items().map(pay -> pay.id());"],
    ["the parameter with a type of such a function in Java", "src/A.java", "    order.items().map((Paid pay) -> pay.id());"],
    ["the parameter with a type in a type of such a function in Java", "src/A.java", "    order.items().map((List<Paid> pay) -> pay.size());"],
    ["the parameter with the type of an array of such a function in Java", "src/A.java", "    order.items().map((Paid[] pay) -> pay.length);"],
    ["the type that a type extends in Java", "src/A.java", "    Map<String, ? extends pay> paid = order.paid();"],
    ["the type that a type is above in Java", "src/A.java", "    List<? super pay> paid = order.paid();"],
    ["the type of a list that holds nothing at times in Kotlin", "src/A.kt", "    val paid: Map<String, List<pay?>> = order.paid()"],
    ["one of the parameters of a block in Kotlin", "src/A.kt", "    order.items.forEach { id, pay -> pay.id }"],
    ["the parameter with a type of a block in Kotlin", "src/A.kt", "    order.items.map { pay: Paid -> pay.id }"],
    ["a part of the parameter of a block in Kotlin", "src/A.kt", "    order.items.map { (id, pay) -> pay.id }"],
    ["a constant of an enum in Java", "src/A.java", "    enum Paid implements Kind { OPEN, pay }"],
    ["a constant of an enum in Kotlin", "src/A.kt", "    enum class Paid(val a: Int) : Kind { OPEN(1), pay(2) }"],
  ])("%s", async (_, path, line) => {
    const head = path.endsWith(".kt") ? "  fun checkout(order: Order) {" : "  void checkout(Order order) {";
    const repo = codeRepo(s, { [path]: ["class A {", head, line, "  }", "}"], ...SHOP });
    const start = await repo.node("function", `${path}#A.checkout`, `${path}:2-4`);
    expect.soft(start.verdict).toEqual({ confirmed: true });
    expect.soft(await repo.link("call", start, await repo.node(...PAY), `${path}:3`)).toBe("string_missing");
  });

  it.each([
    ["a call", "  pay(order);"],
    ["a call with types", "  pay<Order>(order);"],
    ["a member", "  shop.pay(order);"],
    ["a call for a key", "  return { pay: pay(order) };"],
    ["a call in a default", "  const { total = pay(order) } = order;"],
    ["a call in a type", "  const paid: Paid = await pay(order);"],
    ["a call in a choice", "  return order.open ? pay(order) : null;"],
    ["a call in the other choice", "  return order.open ? pay() : order;"],
    ["a function that is handed on", "  order.items.forEach(pay);"],
    ["a function in an object", "  return { pay, total };"],
    ["a call in a parameter", "  return (total = pay(order)) => total;"],
    ["a call with a block behind it", "  if (pay(order)) { return; }"],
    ["a call of the function that a hook gives", "  const { pay } = usePay(); pay(order);"],
    ["the member of the same name", "  const pay = () => shop.pay(order);"],
    ["the kind of what it gives", "  if (typeof pay(order) === 'object') return 1;"],
    ["the kind of what a member gives", "  if (typeof shop.pay(order) === 'object') return 1;"],
    ["a function that is given a type", "  return (pay as Handler)(order);"],
    ["a class that a call makes", "  class Paid extends pay(Base) {}"],
    ["a function in a choice", "  const run = order.open ? skip : pay;"],
    ["a function for a key", "  return { onPaid: pay };"],
    ["a function for a key among others", "  return { a: 1, onPaid: pay, b: 2 };"],
    ["a function that a function gives", "  return (order) => pay;"],
    ["a comparison in front of it", "  return order.total < pay(order);"],
    ["a call of a case", "  switch (order.kind) { case 1: pay(order); }"],
    ["a component", "  return <pay order={order} />;", "src/a.tsx"],
    ["a component with something in it", "  return <pay>{order.id}</pay>;", "src/a.tsx"],
    ["a component behind a condition", "  return order.open && <pay>{order.id}</pay>;", "src/a.tsx"],
    ["a component in another", "  return <div>Hello <pay>{order.id}</pay></div>;", "src/a.tsx"],
    ["a function that a component takes", "  return <Button<Order> onPaid={pay} order={order} />;", "src/a.tsx"],
    ["a function that a component behind a text takes", "  return <div>Hello <Button onPaid={pay}>Pay</Button></div>;", "src/a.tsx"],
    ["a function in a list that is given to a variable", "  [order.run] = [pay];"],
    ["a function that finds a place in a list", "  order.runs[pay] = 1;"],
    ["a function in a list that is walked through", "  [pay, order.run].forEach((run) => run(order));"],
    ["a function that gives another parameter", "  return order.items.map((item) => pay(item));"],
    ["a function behind one with such a parameter", "  return order.items.map((pay) => 1).concat(pay(order));"],
    ["a function for a key of such a parameter", "  return order.items.map(({ pay: paid }) => pay(paid));"],
    ["a function for the default of such a parameter", "  return order.items.map((run = pay) => run(order));"],
    ["a function in an object behind a class", "  class Paid {} const run = { pay, total };"],
    ["a function in an object behind an enum", "  enum Paid {} return { pay, total };"],
    ["a function in an object behind a class with types", "  class Paid<T = Order> extends Base<{ a: T }> {} run = { pay };"],
    ["the value of a constant", "  enum Paid { open = pay(1) }"],
    ["the value of a field", "  class Paid { run = pay; }"],
  ])("but %s is one", async (_, line, path = "src/a.ts") => {
    const link = await from([line], path);
    expect.soft(await link(1)).toBe(OK);
  });

  it("a method that a field of a class in Java gets is one", async () => {
    const repo = codeRepo(s, { "src/A.java": ["class A {", "  Handler paid = this::pay;", "  Handler undone = this::refund;", "}"], ...SHOP });
    const paid = await repo.node("function", "src/A.java#A.paid", "src/A.java:2-3");
    expect.soft(await repo.link("call", paid, await repo.node(...PAY), "src/A.java:2")).toBe(OK);
    expect.soft(await repo.link("call", paid, await repo.node(...REFUND), "src/A.java:3")).not.toBe(OK);
  });

  it("a function of the step hides the one of another file", async () => {
    for (const own of ["const pay = () => order.total;", "function pay() { return 1; }", "const pay = useCallback(() => 1, []);"]) {
      const link = await from([`  ${own}`, "  log(1);", "  log(2);", "  log(3);", "  return pay();"]);
      expect.soft([own, await link(5)]).toEqual([own, "string_missing"]);
    }
    for (const own of ["pay = () => order.total;", "pay = async function () { return 1; };"]) {
      const link = await from(["  let pay;", `  ${own}`, "  log(1);", "  log(2);", "  return pay();"]);
      expect.soft([own, await link(5)]).toEqual([own, "string_missing"]);
    }
    const kept = await from(["  shop.pay = () => order.total;", "  log(1);", "  log(2);", "  log(3);", "  return pay();"]);
    expect.soft(await kept(5)).toBe(OK);
    const member = await from(["  const pay = () => order.total;", "  log(1);", "  log(2);", "  log(3);", "  return shop.pay();"]);
    expect.soft(await member(5)).toBe(OK);
    const hook = await from(["  const { pay } = usePay();", "  log(1);", "  log(2);", "  log(3);", "  return pay();"]);
    expect.soft(await hook(5)).toBe(OK);
  });

  it("the method of an object hides nothing", async () => {
    const link = await from(["  const api = { pay(o) { return o; } };", "  log(1);", "  log(2);", "  log(3);", "  return pay(order);"]);
    expect(await link(5)).toBe(OK);
  });

  it("a method with types is defined, not called", async () => {
    const lines = ["export function createClient(base: string) {", "  return {", "    async get<T>(path: string): Promise<T> {", "      return fetch(base + path);", "    },", "    async post(path: string) {", "      return fetch(base + path);", "    },", "    list<T extends Order>(", "      path: string,", "    ): T[] {", "      return [];", "    },", "  };", "}"];
    const repo = codeRepo(s, { "src/a.ts": lines });
    const client = await repo.node("function", "src/a.ts#createClient", "src/a.ts:1-15");
    expect.soft(await repo.link("call", client, await repo.node("function", "src/a.ts#createClient.get", "src/a.ts:3-5"), "src/a.ts:3")).toBe("string_missing");
    expect.soft(await repo.link("call", client, await repo.node("function", "src/a.ts#createClient.post", "src/a.ts:6-8"), "src/a.ts:6")).toBe("string_missing");
    expect.soft(await repo.link("call", client, await repo.node("function", "src/a.ts#createClient.list", "src/a.ts:9-13"), "src/a.ts:9")).toBe("string_missing");
  });

  it("the step's own definition is no call, whichever line it stands on", async () => {
    const lines = ["class OrderService {", "  @Transactional()", "  async pay(order: Order) {", "    log(order);", "    log(order);", "    log(order);", "    return this.gateway.pay(order);", "  }", "}"];
    const repo = codeRepo(s, { "src/a.ts": lines, "src/gateway.ts": ["export class PaymentGateway {", "  pay(o) {}", "}"] });
    const from = await repo.node("external_call", "src/a.ts#OrderService.pay@http:pay.example.com", "src/a.ts:2-8");
    expect.soft(from.verdict).toEqual({ confirmed: true });
    const gateway = await repo.node("function", "src/gateway.ts#PaymentGateway.pay", "src/gateway.ts:2");
    expect.soft(await repo.link("call", from, gateway, "src/a.ts:3")).toBe("string_missing");
    expect.soft(await repo.link("call", from, gateway, "src/a.ts:7")).toBe(OK);
  });

  it("in a file that is not read for sure", async () => {
    for (const [line, want] of [["  const pay = () => order.total;", "string_missing"], ["  function pay(x) { return x; }", "string_missing"], ["  return { pay: null };", "string_missing"], ["  const [pay, setPay] = useState(null);", "string_missing"], ["  const { pay: now } = order;", "string_missing"], ["  return shop.pay(order);", OK], ["  return { pay: pay(order) };", OK], ["  const { pay } = usePay(); pay(1);", OK]] as const) {
      const repo = codeRepo(s, { "src/a.tsx": ["export function checkout(order) {", line, "}", UNSURE], ...SHOP });
      const start = await repo.node("function", "src/a.tsx#checkout", "src/a.tsx:1-3");
      expect.soft([line, await repo.link("call", start, await repo.node(...PAY), "src/a.tsx:2")]).toEqual([line, want]);
    }
  });
});

describe("a filter with four parameters, whichever line is its place (R402)", () => {
  const AFTER = ["", "router.get('/orders', createOrder);"];

  it.each<[string, string[], string, number]>([
    ["the line that uses it", ["function errorHandler(err, req, res, next) {}", "router.use(errorHandler);"], "errorHandler", 2],
    ["the line that uses an arrow", ["const errorHandler = (err, req, res, next) => {};", "router.use(errorHandler);"], "errorHandler", 2],
    ["one that is defined below", ["router.use(errorHandler);", "", "", "", "function errorHandler(err, req, res, next) {}"], "errorHandler", 1],
    ["a function that gives one", ["const makeHandler = () => (err, req, res, next) => {};", "router.use(makeHandler());"], "makeHandler", 1],
    ["a function that gives one in a body", ["function makeHandler(options) {", "  return function (err, req, res, next) {};", "}", "router.use(makeHandler());"], "makeHandler", 1],
    ["a method that gives one", ["const makeHandler = function (options) {", "  const a = 1;", "  return async (err, req, res, next) => {};", "};", "router.use(makeHandler());"], "makeHandler", 5],
    ["one in a call", ["const errorHandler = wrap((err, req, res, next) => {});", "router.use(errorHandler);"], "errorHandler", 2],
    ["one behind another value in a call", ["const errorHandler = wrap(options, async function (err, req, res, next) {});", "router.use(errorHandler);"], "errorHandler", 1],
    ["one in calls", ["export const errorHandler = lib.wrap(once((err, req, res, next) => {}));", "router.use(errorHandler);"], "errorHandler", 1],
    ["one in brackets", ["const errorHandler = ((err, req, res, next) => {}) satisfies ErrorRequestHandler;", "router.use(errorHandler);"], "errorHandler", 2],
    ["one behind a type", ["const errorHandler = <ErrorRequestHandler>((err, req, res, next) => {});", "router.use(errorHandler);"], "errorHandler", 2],
    ["the type of it", ["const errorHandler: ErrorRequestHandler = handle;", "router.use(errorHandler);"], "errorHandler", 2],
    ["the type of it from a module", ["const errorHandler: express.ErrorRequestHandler<Params> = handle;", "router.use(errorHandler);"], "errorHandler", 1],
    ["the type behind it", ["const errorHandler = handle as ErrorRequestHandler;", "router.use(errorHandler);"], "errorHandler", 1],
    ["the type that a function gives", ["function makeHandler(options: Options): ErrorRequestHandler {", "  return handlers[options.kind];", "}", "router.use(makeHandler(options));"], "makeHandler", 1],
  ])("%s", async (_, lines, name, line) => {
    const code = [...lines, ...AFTER];
    const repo = codeRepo(s, { "src/a.ts": code, ...SHOP });
    const start = await repo.node("endpoint", "GET /orders", `src/a.ts:${code.length}`);
    const filter = await repo.node("filter", `src/a.ts#${name}`, `src/a.ts:${line}`);
    expect.soft(filter.verdict).toEqual({ confirmed: true });
    expect.soft(await repo.link("register", start, filter, `src/a.ts:${code.findIndex((l) => l.startsWith("router.use")) + 1}`)).toBe("registration_misplaced");
  });

  it.each<[string, string[], string]>([
    ["three parameters", ["function audit(req, res, next) {}", "router.use(audit);"], "audit"],
    ["a function of four that gives one of three", ["const audit = (a, b, c, d) => (req, res, next) => {};", "router.use(audit(1, 2, 3, 4));"], "audit"],
    ["one that gives a function of three", ["const audit = () => (req, res, next) => {};", "router.use(audit());"], "audit"],
    ["one of another file", ["router.use(audit);"], "audit"],
    ["three parameters in a call", ["const audit = wrap((req, res, next) => {});", "router.use(audit);"], "audit"],
    ["another type", ["const audit: RequestHandler = handle;", "const onError: ErrorRequestHandler = handle;", "router.use(audit);"], "audit"],
    ["a function of four in its body", ["const audit = (req, res, next) => { run((a, b, c, d) => 1); next(); };", "router.use(audit);"], "audit"],
    ["a function of four behind it", ["const audit = make(), onError = (err, req, res, next) => {};", "router.use(audit);"], "audit"],
  ])("but one with %s is a filter", async (_, lines, name) => {
    const code = [...lines, ...AFTER];
    const repo = codeRepo(s, { "src/a.ts": code, ...SHOP });
    const start = await repo.node("endpoint", "GET /orders", `src/a.ts:${code.length}`);
    const at = code.findIndex((l) => l.startsWith("router.use")) + 1;
    expect.soft(await repo.link("register", start, await repo.node("filter", `src/a.ts#${name}`, `src/a.ts:${at}`), `src/a.ts:${at}`)).toBe(OK);
  });
});
