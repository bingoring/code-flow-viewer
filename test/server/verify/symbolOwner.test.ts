import { afterAll, describe, expect, it } from "vitest";
import { codeRepo } from "../../helpers/codeRepo";
import { scratch } from "../../helpers/scratch";

// R361, R408 (R-1): the names in front of a symbol are those of what stands around the step, from the inside to the outside.

const s = scratch();
afterAll(() => s.cleanup());

/** The verdict of a function that is said to be in `file` with this symbol, on the line that has the mark `◆` at its end. */
async function judge(file: string, symbol: string, code: string[]): Promise<string> {
  const line = code.findIndex((l) => l.endsWith("◆")) + 1;
  const repo = codeRepo(s, { [file]: code.map((l) => l.replace(/\s*◆$/, "")) });
  return repo.step("function", `${file}#${symbol}`, `${file}:${line}`);
}

type Row = [what: string, file: string, symbol: string, code: string[]];

describe("the names around a step (R408)", () => {
  it.each<Row>([
    ["a class around a nested one", "src/O.java", "Order.Builder.build", ["class Order {", "  static class Builder {", "    Order build() { ◆", "      return new Order(this);", "    }", "  }", "}"]],
    ["the inner class alone", "src/O.java", "Builder.build", ["class Order {", "  static class Builder {", "    Order build() { ◆", "      return new Order(this);", "    }", "  }", "}"]],
    ["a class with annotations, types and a list", "src/O.java", "Order.pay", ["@Service(\"order\")", "public final class Order<T extends Item> extends Base<T> implements A, B {", "  private final Map<String, T> items = new HashMap<>();", "", "  @Transactional(readOnly = true)", "  public <R> List<R> pay(Map<String, R> by) throws IOException, SqlException { ◆", "    return null;", "  }", "}"]],
    ["a record", "src/O.java", "Order.pay", ["public record Order(String id, int price) implements Item {", "  void pay() { ◆", "  }", "}"]],
    ["a constant of an enum", "src/O.java", "PAID.pay", ["enum Order {", "  PAID {", "    void pay() { ◆", "    }", "  };", "  abstract void pay();", "}"]],
    ["what a field holds", "src/O.java", "Order.task.pay", ["class Order {", "  private final Task task = new Task() {", "    public void pay() { ◆", "    }", "  };", "}"]],
    ["a Kotlin object", "src/O.kt", "Orders.pay", ["object Orders : Base(), Payable {", "  override fun pay(id: String): Result<Order> { ◆", "  }", "}"]],
    ["a companion with a name", "src/O.kt", "Order.pay", ["class Order private constructor(val id: String) : Base<Order>(id) {", "  companion object Factory : Maker {", "    fun pay(id: String) = Order(id) ◆", "  }", "}"]],
    ["the receiver of an extension", "src/O.kt", "Order.pay", ["suspend fun Order.pay(id: String) { ◆", "}"]],
    ["a sealed class in a class", "src/O.kt", "Order.State.pay", ["class Order {", "  sealed class State {", "    fun pay() { ◆", "    }", "  }", "}"]],
    ["a value of `lazy`", "src/O.kt", "Order.handlers.pay", ["class Order {", "  val handlers by lazy {", "    fun pay() { ◆", "    }", "  }", "}"]],
    ["a call of a name that every object has", "src/a.js", "orders.pay", ["const orders = lib.constructor(Base, {", "  pay(id) { ◆", "  },", "});"]],
    ["a method that is set on the prototype", "src/a.js", "Orders.pay", ["function Orders() {}", "Orders.prototype.pay = function (id) { ◆", "};"]],
    ["an object that is set as the prototype", "src/a.js", "Orders.pay", ["function Orders() {}", "Orders.prototype = {", "  pay: function (id) { ◆", "  },", "};"]],
    ["a static method that is set", "src/a.js", "Orders.pay", ["class Orders {}", "Orders.pay = async (id) => { ◆", "};"]],
    ["`this` in a constructor", "src/a.ts", "Orders.pay", ["class Orders {", "  constructor(db) {", "    super(db);", "    this.pay = (id) => { ◆", "    };", "  }", "}"]],
    ["`this` in a function", "src/a.js", "Orders.pay", ["function Orders(db) {", "  if (db) {", "    this.pay = function (id) { ◆", "    };", "  }", "}"]],
    ["`this` in an arrow of a class", "src/a.ts", "Orders.pay", ["class Orders {", "  init = async () => {", "    this.pay = (id) => { ◆", "    };", "  };", "}"]],
    ["`this` in a static block", "src/a.ts", "Orders.pay", ["class Orders {", "  static {", "    this.pay = (id) => { ◆", "    };", "  }", "}"]],
    ["`self` in a function", "src/a.js", "Orders.pay", ["function Orders(db) {", "  var self = this;", "  self.pay = function (id) { ◆", "  };", "}"]],
    ["a field of a class", "src/a.ts", "Orders.pay", ["class Orders {", "  private db = connect()", "  pay = async (id: string): Promise<{ ok: boolean }> => { ◆", "  }", "}"]],
    ["a method with a decorator behind others", "src/a.ts", "Orders.pay", ["@Injectable()", "export class Orders extends mixin(Base, { a: 1 }) implements A, B {", "  static of(db): { a: Orders } { return { a: new Orders(db) }; }", "  @Get(':id')", "  async pay<T extends { a: string }>(id: T): Promise<{ ok: boolean }> { ◆", "  }", "}"]],
    ["a method in one line", "src/a.ts", "Orders.pay", ["export class Orders { list() { return 1; } pay() { return 2; } } ◆"]],
    ["an object in one line", "src/a.ts", "orders.pay", ["export const orders = { list: () => 1, pay: () => 2 }; ◆"]],
    ["a key of an object", "src/a.ts", "orders.admin.pay", ["export const orders = {", "  admin: {", "    async pay(id) { ◆", "    },", "  },", "};"]],
    ["the object around a function in a call", "src/a.ts", "orders.pay.retry", ["const orders = {", "  pay: wrap(async (id) => {", "    const retry = () => { ◆", "    };", "  }),", "};"]],
    ["what a function gives", "src/a.ts", "createOrders.pay", ["export function createOrders(db) {", "  const cache = new Map()", "  return {", "    pay(id) { ◆", "    },", "  };", "}"]],
    ["what an arrow gives", "src/a.ts", "createOrders.pay", ["export const createOrders = (db): Orders => ({", "  pay: async (id) => { ◆", "  },", "});"]],
    ["a store", "src/a.ts", "useOrders.pay", ["export const useOrders = defineStore('orders', {", "  state: () => ({ list: [] }),", "  actions: {", "    async pay(id) { ◆", "    },", "  },", "});"]],
    ["a store with the key of its part", "src/a.ts", "useOrders.actions.pay", ["export const useOrders = defineStore('orders', {", "  actions: {", "    async pay(id) { ◆", "    },", "  },", "});"]],
    ["the other part of a slice", "src/a.ts", "orders.pay", ["export const orders = createSlice({", "  name: 'orders',", "  extraReducers: {", "    pay(state) { ◆", "    },", "  },", "});"]],
    ["the endpoints of an api", "src/a.ts", "ordersApi.pay", ["export const ordersApi = createApi({", "  endpoints: (builder) => ({", "    pay: builder.mutation({ ◆", "    }),", "  }),", "});"]],
    ["a module that a function gives", "src/a.js", "Orders.pay", ["var Orders = (function () {", "  function pay() { ◆", "  }", "  return { pay: pay };", "}());"]],
    ["a class with its bracket on the next line", "src/a.ts", "Orders.pay", ["class Orders", "{", "  async *pay() ◆", "  {", "  }", "}"]],
    ["a Kotlin class with its parameters in lines", "src/O.kt", "Order.pay", ["@Service", "class Order @Inject constructor(", "  private val db: Db,", "  private val done: () -> Unit = { },", ") : Base() {", "  val state = flow {", "    emit(1)", "  }.stateIn(scope)", "", "  init {", "    scope.launch { load() }", "  }", "", "  fun pay() = scope.launch { ◆", "  }", "}"]],
    ["the methods of a component, by the name of the file", "src/OrderPage.js", "OrderPage.pay", ["export default defineComponent({", "  methods: {", "    pay(id) { ◆", "    },", "  },", "});"]],
    ["a component in a wrapper", "src/a.jsx", "Orders.pay", ["export const Orders = memo(forwardRef(function OrdersView(props, ref) {", "  const pay = () => { ◆", "  };", "}));"]],
    ["a hook in a component", "src/a.tsx", "Orders.pay", ["export default function Orders({ id }: { id: string }) {", "  const pay = useCallback(async () => { ◆", "  }, [id]);", "  return <button onClick={pay} />;", "}"]],
    ["a class that is exported", "src/a.js", "Orders.pay", ["module.exports = class Orders extends Base {", "  pay(id) { ◆", "  }", "};"]],
    ["a class in a member of `exports`", "src/a.js", "Orders.pay", ["exports.Orders = class extends Base {", "  pay(id) { ◆", "  }", "};"]],
    ["a class with two names", "src/a.js", "Orders.pay", ["const Orders = class OrdersImpl {", "  pay(id) { ◆", "  }", "};"]],
    ["a class behind another one", "src/a.ts", "Orders.pay", ["export class Gifts {", "  pay(id) {", "  }", "}", "", "export class Orders {", "  pay(id) { ◆", "  }", "}"]],
    ["the class that an `extend` makes", "src/a.js", "Orders.pay", ["const Orders = Base.extend({", "  pay(id) { ◆", "  },", "});"]],
    ["a function of a file, by the name of the file", "src/order.service.ts", "OrderService.pay", ["import { db } from './db';", "", "export async function pay(id) { ◆", "}"]],
    ["a function in a wrapper, by the name of the file", "src/orders.js", "orders.pay", ["(function () {", "  'use strict';", "  function pay(id) { ◆", "  }", "})();"]],
    ["a function in a condition, by the name of the file", "src/orders.js", "orders.pay", ["if (enabled) {", "  exports.pay = function (id) { ◆", "  };", "}"]],
    ["the class whose prototype gets an object", "src/a.js", "Orders.pay", ["function Orders() {}", "Object.assign(Orders.prototype, {", "  pay(id) { ◆", "  },", "});"]],
    ["the object that gets others", "src/a.js", "orders.pay", ["const orders = Object.assign(base, {", "  pay(id) { ◆", "  },", "});"]],
    ["the file that exports an object", "src/orders.js", "orders.pay", ["Object.assign(module.exports, {", "  pay(id) { ◆", "  },", "});"]],
    ["the file around a class", "src/orders.ts", "orders.Gifts.pay", ["export class Gifts {", "  pay(id) { ◆", "  }", "}"]],
  ])("takes %s", async (_, file, symbol, code) => {
    expect(await judge(file, symbol, code)).toBe("confirmed");
  });

  it.each<Row>([
    ["the file around the prototype of a class", "src/orders.ts", "Orders.pay", ["Object.assign(Carts.prototype, {", "  pay(id) { ◆", "  },", "});"]],
    ["the file around an object with a name", "src/orders.js", "orders.pay", ["Object.assign(carts, {", "  pay(id) { ◆", "  },", "});"]],
    ["the call around a class with a name", "src/a.ts", "register.pay", ["register(class Carts {", "  pay(id) { ◆", "  }", "});"]],
    ["the class around the method of an object that is given back", "src/a.ts", "OrderService.pay", ["export class OrderService {", "  helper() {", "    return {", "      pay(o) { return 1; }, ◆", "    };", "  }", "  pay(o) {", "  }", "}"]],
    ["the class around an object in a constant", "src/a.ts", "OrderService.pay", ["export class OrderService {", "  helper() {", "    const cb = {", "      pay(o) { return 1; }, ◆", "    };", "  }", "}"]],
    ["the class around an object in a field", "src/a.ts", "OrderService.pay", ["export class OrderService {", "  private handlers: Record<string, Handler> = {", "    pay: (o) => 1, ◆", "  };", "  pay(o) {}", "}"]],
    ["the class around a call in the constructor", "src/a.ts", "OrderService.pay", ["export class OrderService {", "  constructor(bus) {", "    bus.on({ pay: (o) => this.pay(o) }); ◆", "  }", "  pay(o) {}", "}"]],
    ["the class around a nested one (Java)", "src/O.java", "Order.build", ["class Order {", "  static class Builder {", "    Order build() { ◆", "      return new Order(this);", "    }", "  }", "  Order build() { return this; }", "}"]],
    ["the class around a nested one (Kotlin)", "src/O.kt", "Order.pay", ["class Order {", "  class Gift {", "    fun pay() { ◆", "    }", "  }", "}"]],
    ["the class around one without a name in a method (Java)", "src/O.java", "Order.pay", ["class Order {", "  void start() {", "    run(new Task() {", "      public void pay() { ◆", "      }", "    });", "  }", "  public void pay() {}", "}"]],
    ["the class around one without a name in its constructor (Java)", "src/O.java", "Order.pay", ["class Order {", "  Order() {", "    run(new Task() {", "      public void pay() { ◆", "      }", "    });", "  }", "}"]],
    ["the class around one without a name in a field (Java)", "src/O.java", "Order.pay", ["class Order {", "  private final Task task = new Task() {", "    public void pay() { ◆", "    }", "  };", "}"]],
    ["the class around an object without a name (Kotlin)", "src/O.kt", "Order.pay", ["class Order {", "  init {", "    run(object : Task {", "      override fun pay() { ◆", "      }", "    })", "  }", "}"]],
    ["a class of the file of which one without a name is made (Java)", "src/O.java", "Order.pay", ["class Orders {", "  Order gift() {", "    return new Order() {", "      public void pay() { ◆", "      }", "    };", "  }", "}", "class Order {", "  public void pay() {}", "}"]],
    ["the type that a method gives (Java)", "src/O.java", "Order.pay", ["class Orders {", "  public Order gift() {", "    class Gift {", "      void pay() { ◆", "      }", "    }", "  }", "}"]],
    ["the enum around a constant with a body (Java)", "src/O.java", "Order.pay", ["enum Order {", "  PAID(1) {", "    void pay() { ◆", "    }", "  };", "  void pay() {}", "}"]],
    ["the enum around a constant with a body (Kotlin)", "src/O.kt", "Order.pay", ["enum class Order(val price: Int) {", "  PAID(1) {", "    override fun pay() = 1 ◆", "  };", "  abstract fun pay(): Int", "}"]],
    ["an arrow of a class that sets a member of the class", "src/a.ts", "init.pay", ["class Orders {", "  init = async () => {", "    this.pay = (id) => { ◆", "    };", "  };", "}"]],
    ["a function in a method of the object that a file exports", "src/orders/index.ts", "Orders.pay", ["export default {", "  data() { return { a: 1 }; },", "  async created() {", "    const pay = () => 1; ◆", "  },", "};"]],
    ["the class that another one extends", "src/a.ts", "Order.pay", ["export class GiftOrder extends Order {", "  pay(o) { ◆", "  }", "}"]],
    ["an interface behind another one", "src/a.ts", "Order.pay", ["export class GiftOrder implements Base, Order {", "  pay(o) { ◆", "  }", "}"]],
    ["the type of a class", "src/a.ts", "Order.pay", ["export class Repo<Order> {", "  pay(o) { ◆", "  }", "}"]],
    ["the type of a constant", "src/a.ts", "Order.pay", ["export const gifts: Order = {", "  pay(o) { ◆", "  },", "};"]],
    ["the file around a class that is exported by default", "src/order.service.ts", "OrderService.pay", ["export default class PaymentService {", "  pay() { ◆", "    return 1;", "  }", "}"]],
    ["the file around a function that is exported by default", "src/order.service.ts", "OrderService.pay", ["export default function payments() {", "  const pay = () => { ◆", "  };", "}"]],
    ["the file around a class in `module.exports`", "src/order.js", "Order.pay", ["module.exports = class GiftOrder extends Order {", "  pay() { ◆", "  }", "};"]],
    ["the file around a class in a wrapper that is exported", "src/order.js", "Order.pay", ["module.exports = (() => {", "  class Order { pay() {} }", "  class GiftOrder extends Order {", "    pay() { ◆", "    }", "  }", "  return { Order, GiftOrder };", "})();"]],
    ["the file around a class that a wrapper gives", "src/order.js", "Order.pay", ["module.exports = (() => {", "  return class GiftOrder extends Base {", "    pay() { ◆", "    }", "  };", "})();"]],
    ["the class of a file at a function beside it", "src/order.ts", "Order.pay", ["import { Base } from './base';", "export class Order extends Base {", "  pay() {}", "}", "export function pay(o) { ◆", "}"]],
    ["the class of a file at the object that it exports", "src/order.ts", "Order.pay", ["class Order {", "  pay() {}", "}", "export default {", "  pay(o) { ◆", "  },", "};"]],
    ["an object around a key", "src/a.ts", "orders.pay", ["export const orders = {", "  admin: {", "    pay(id) { ◆", "    },", "  },", "  pay(id) {},", "};"]],
    ["an object of which a member is set", "src/a.js", "orders.pay", ["const orders = { pay() {} };", "orders.admin = {", "  pay(id) { ◆", "  },", "};"]],
    ["another object of which a member is set", "src/a.js", "Orders.pay", ["class Orders {", "  start(gifts) {", "    gifts.pay = (id) => { ◆", "    };", "  }", "  pay() {}", "}"]],
    ["the class around an object whose `this` it is not", "src/a.js", "Orders.pay", ["class Orders {", "  start() {", "    const gifts = {", "      init() {", "        this.pay = () => { ◆", "        };", "      },", "    };", "  }", "}"]],
    ["the class around a function in a method", "src/a.ts", "Orders.pay", ["class Orders {", "  start() {", "    const pay = () => { ◆", "    };", "  }", "  pay() {}", "}"]],
    ["the class around a function in the constructor", "src/a.ts", "Orders.pay", ["class Orders {", "  constructor() {", "    function pay() { ◆", "    }", "  }", "  pay() {}", "}"]],
    ["a line that calls it", "src/a.ts", "Orders.pay", ["class Orders { static pay() {} }", "export function main() {", "  Orders.pay(1); ◆", "}"]],
    ["what is made of a class with an object", "src/a.ts", "Orders.pay", ["class Orders {", "  pay() {}", "}", "const gifts = new Orders({", "  pay(id) { ◆", "  },", "});"]],
    ["names in the wrong order", "src/a.ts", "Gifts.Orders.pay", ["namespace Orders {", "  export class Gifts {", "    pay() { ◆", "    }", "  }", "}"]],
    ["a name that stands nowhere around", "src/a.ts", "Shop.Orders.pay", ["class Shop {}", "class Orders {", "  pay() { ◆", "  }", "}"]],
    ["a class whose body is over", "src/a.ts", "Orders.pay", ["class Orders {", "}", "const gifts = {", "  pay() { ◆", "  },", "};"]],
  ])("does not take %s", async (_, file, symbol, code) => {
    expect(await judge(file, symbol, code)).toBe("symbol_missing");
  });

  it("a query and a call to another server are judged like a function, from the line where their range begins", async () => {
    const code = ["class Orders {", "  @Transactional()", "  async pay(id) {", "    await db.orders.update(id);", "    await axios.post(`https://pay.example.com/charge`);", "  }", "}", "class Gifts {", "  pay(id) {", "    return db.orders.find(id);", "  }", "}"];
    const repo = codeRepo(s, { "src/a.ts": code });
    expect.soft(await repo.step("db_query", "src/a.ts#Orders.pay@db:orders", "src/a.ts:2-6")).toBe("confirmed");
    expect.soft(await repo.step("db_query", "src/a.ts#Orders.pay@db:orders", "src/a.ts:3-6")).toBe("confirmed");
    expect.soft(await repo.step("db_query", "src/a.ts#Orders.pay@db:orders", "src/a.ts:9-11")).toBe("symbol_missing");
    expect.soft(await repo.step("external_call", "src/a.ts#Orders.pay@http:pay.example.com", "src/a.ts:3-6")).toBe("confirmed");
    expect.soft(await repo.step("external_call", "src/a.ts#Gifts.pay@http:pay.example.com", "src/a.ts:3-6")).toBe("symbol_missing");
  });

  it("takes time that grows with the size of the file (R366)", async () => {
    const time = async (code: string[]): Promise<number> => {
      const start = performance.now();
      await judge("src/a.ts", "Orders.pay", code);
      return performance.now() - start;
    };
    const n = 20_000;
    expect.soft(await time([`const a = [${"pay, ".repeat(n)}]; ◆`])).toBeLessThan(1500);
    expect.soft(await time([`const a = ${"{ a: ".repeat(2000)}{ pay() {} }${" }".repeat(2000)}; ◆`])).toBeLessThan(1500);
    expect.soft(await time([...Array.from({ length: n }, (_, i) => `a${i}() {}`), "pay() {} ◆"])).toBeLessThan(1500);
    expect.soft(await time([`const a = ${"{ pay() { return ".repeat(2000)}1${" } }".repeat(2000)}; ◆`])).toBeLessThan(1500);
  });
});
