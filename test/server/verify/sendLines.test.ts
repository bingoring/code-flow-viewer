import { afterAll, describe, expect, it } from "vitest";
import { codeRepo } from "../../helpers/codeRepo";
import { scratch } from "../../helpers/scratch";

// R114, R414 (R-1): a line that holds the strings of a send is one only where its code sends with them.

const s = scratch();
afterAll(() => s.cleanup());

const OK = "confirmed";
const NO = "not_in_registration";

async function send(key: string, lines: string[], path = "src/a.tsx"): Promise<string> {
  const repo = codeRepo(s, { [path]: ["export async function run(o, method) {", ...lines, "}"] });
  return repo.step("send", `send:${key}@${path}#run`, `${path}:2-${lines.length + 1}`);
}

describe("a line that sends an action (R414)", () => {
  it.each([
    ["a call", "  queue.send('paid', o);"],
    ["the key of a message", "  await queue.send({ type: 'paid', o });"],
    ["the key of a message in a text", "  sqs.send(JSON.stringify({ action: 'paid' }));"],
    ["a message that is given back", "  return { type: 'paid', payload: o };"],
    ["a message that is kept", "  const message = { action: 'paid', o };"],
    ["a call that is named like a method", "  await bus.put('paid', o);"],
    ["a call behind a condition", "  if (o.type === 'held') queue.send('paid', o);"],
    ["a call behind a condition of the same name", "  if (o.type === 'paid') queue.send('paid', o);"],
    ["a call and a line of a log", "  log('paid'); queue.send('paid', o);"],
    ["a choice", "  queue.send(o.total > 0 ? 'paid' : 'free', o);"],
    ["a choice by another name", "  queue.send(o.type === 'held' ? 'paid' : 'free', o);"],
    ["an event of a component", "  this.$emit('paid', o);"],
    ["an event of a page", "  window.dispatchEvent(new CustomEvent('paid', { detail: o }));"],
    ["an event that is kept", "  const event = new CustomEvent('paid');"],
    ["a call of the project that is named by what it does", "  await publishEvent('paid', o);"],
    ["a call of the project that does more", "  await safeEmit('paid', o);"],
    ["a call that takes the client first", "  await publishEvent(client, 'paid', o);"],
    ["a routing key", "  channel.publish('orders', 'paid', Buffer.from(o));"],
    ["a job", "  await mail.add('paid', o);"],
    ["a job without data", "  await mailQueue.add('paid');"],
    ["a mutation", "  store.commit('paid');"],
    ["the name in the entries of a call", "  await events.putEvents({ Entries: [{ DetailType: 'paid', Detail: o }] });"],
    ["the name as a member", "  bus.emit(Events.paid, o);"],
    ["the name as a member in a message", "  queue.send({ type: Actions.paid, o });"],
    ["what makes the message", "  dispatch(paid(o));"],
    ["what makes the message as a member", "  dispatch(actions.paid(o));"],
    ["the sender of the name", "  await queues.paid.add(o);"],
  ])("%s is one", async (_, line) => {
    expect(await send("action:paid", [line])).toBe(OK);
  });

  it.each([
    ["a condition", "  if (o.type === 'paid') return;"],
    ["a condition the other way round", "  if ('paid' !== o.type) return;"],
    ["a list that is asked", "  if (['held', 'paid'].includes(o.type)) return;"],
    ["a member that is asked", "  if (o.type.startsWith('paid')) return;"],
    ["a case", "  switch (o.type) { case 'paid': return; }"],
    ["a log", "  log('paid');"],
    ["the log of a member", "  console.info('paid', o);"],
    ["the log of a logger", "  this.logger.debug({ type: 'paid' });"],
    ["the log of a text that is made", "  console.log(JSON.stringify({ type: 'paid' }));"],
    ["a call that listens", "  queue.on('paid', o);"],
    ["a call that stops listening", "  queue.removeListener('paid', o);"],
    ["the condition of a choice", "  queue.send(o.type === 'paid' ? 'held' : 'free', o);"],
    ["a call that does not say that it sends", "  await tell('paid');"],
    ["a name that is kept", "  const name = 'paid';"],
    ["a state", "  o.status = 'paid';"],
    ["a state that is given back", "  return { status: 'paid' };"],
    ["a state in a choice", "  const status = o.at ? 'paid' : 'open';"],
    ["a state that is stored", "  await db.orders.update({ where: { id: o.id }, data: { status: 'paid' } });"],
    ["a state that is looked for", "  await db.orders.findMany({ where: { status: 'paid' } });"],
    ["a word that is translated", "  return t('paid');"],
    ["what a call is asked", "  return isStatus(o, 'paid');"],
    ["a counter", "  metrics.increment('paid');"],
    ["what is measured", "  analytics.track('paid', o);"],
    ["a class", "  row.classList.add('paid');"],
    ["the state in the data of another name", "  bus.emit('changed', { status: 'paid' });"],
    ["the data of another name", "  socket.emit('joined', 'paid');"],
    ["another key of a message", "  queue.send({ action: 'refund', previous: 'paid' });"],
    ["the options of another job", "  queue.add('refund', o, { jobId: 'paid' });"],
    ["a room", "  io.to('paid').emit('joined', o);"],
    ["a saga that listens", "  yield takeEvery('paid', saga);"],
    ["a worker", "  new Worker('paid', run);"],
    ["a call without an owner that listens", "  subscribe('paid', run);"],
    ["a call of the page that listens", "  addEventListener('paid', run);"],
    ["a hook that listens", "  useSocketEvent('paid', run);"],
    ["a call that waits", "  await waitForEvent('paid');"],
    ["a call that listens by another name", "  agenda.define('paid', run);"],
    ["a queue that is made", "  await ch.assertQueue('paid');"],
    ["a question to a queue", "  return emailQueue.getJobCounts('paid');"],
    ["a job that is removed", "  await emailQueue.removeRepeatable('paid');"],
    ["an error", "  throw new SendError('paid');"],
    ["a key of an object", "  const counts = { paid: 0 };"],
    ["a member that is set", "  o.paid = true;"],
    ["a member that is asked alone", "  if (o.paid) return;"],
    ["a member in the data", "  bus.emit('changed', o.paid);"],
    ["an attribute", "  return <Tab name=\"paid\" />;"],
    ["a text", "  return <b>paid</b>;"],
    ["a call that listens and passes on what it gets", "  socket.on('paid', (paid) => queue.send(paid));"],
    ["a call that listens and passes on what it gets in a block", "  consumer.subscribe('paid', (paid) => { queue.push(paid); });"],
    ["a condition of the same name in front of a call with the data", "  if (o.type === 'paid') queue.send(paid);"],
    ["a case in front of a call with the data", "  switch (o.type) { case 'paid': return publish(paid); }"],
    ["a log in front of a call with the data", "  logger.info('paid', paid); queue.send(paid);"],
  ])("%s is none", async (_, line) => {
    expect(await send("action:paid", [line])).toBe(NO);
  });

  it.each<[string, string[]]>([
    ["what a listener gets", ["  socket.on('paid', (paid) => {", "    queue.send(paid);", "  });"]],
    ["what a listener gets, with a type", ["  socket.on('paid', async (paid: Order): Promise<void> => {", "    await queue.send(paid);", "  });"]],
    ["what a listener of a member gets", ["  socket.on(Events.paid, (paid) => queue.send(paid));"]],
    ["what a listener of a member gets, without brackets", ["  socket.on(Events.paid, paid => queue.send(paid));"]],
    ["what a listener of a member gets, with a type", ["  socket.on(Events.paid, (paid: Order): Promise<void> => queue.send({ type: paid }));"]],
    ["what a function gets", ["  const run = function (id, paid) {", "    queue.send(paid);", "  };"]],
    ["what a method gets", ["  return { async run(paid) {", "    await queue.send(paid);", "  } };"]],
    ["what is taken out of what it gets", ["  onOrders(({ paid }) => {", "    queue.send(paid);", "  });"]],
    ["what is taken out of what it gets, below another name", ["  onOrders(({ data: { paid }, id }) => queue.send(paid));"]],
    ["what is taken out of what it gets by another name", ["  onOrders(({ order: paid }) => {", "    if (paid.ok) {", "      queue.send(paid);", "    }", "  });"]],
    ["a list that it gets", ["  collect((paid) => {", "    paid.push(o);", "  });"]],
    ["what it gets in one of its calls", ["  onOrders((paid) => {", "    o.items.forEach((x) => queue.send(paid));", "  });"]],
    ["what a loop gives", ["  for (const paid of o.orders) {", "    queue.send(paid);", "  }"]],
    ["what is loaded", ["  const paid = await load(o);", "  queue.send(paid);"]],
    ["what is loaded, with a type", ["  const id = 1, paid: Order = await load(o);", "  queue.send(paid);"]],
    ["what is loaded later", ["  let paid;", "  if (o.id) {", "    paid = await load(o);", "  }", "  queue.send(paid);"]],
    ["what is loaded by `var`", ["  if (o.id) {", "    var paid = load(o);", "  }", "  queue.send(paid);"]],
    ["what a call makes", ["  const paid = o.orders.filter((x) => x.paid);", "  queue.send(paid);"]],
    ["what is taken out of what is loaded", ["  const { paid } = await load(o);", "  queue.send(paid);"]],
    ["what is loaded by the name", ["  const paid = await orders.findByStatus('paid');", "  queue.send(paid);"]],
    ["what is loaded by the name, in an object", ["  const paid = await Order.find({ status: 'paid' });", "  queue.send(paid);"]],
    ["what is waited for, made of the name", ["  const paid = await orders('paid');", "  queue.send(paid);"]],
    ["what is waited for", ["  const paid = await pending;", "  queue.send(paid);"]],
    ["a value that is not read to its end", [`  const paid = load(${Array.from({ length: 900 }, (_, i) => `a${i}`).join(" + ")});`, "  queue.send(paid);"]],
    ["one of a class with the name", ["  const paid = new Paid(o);", "  queue.send(paid);"]],
    ["an event of a class with the name", ["  const paid = new PaidEvent(o);", "  bus.publish(paid);"]],
    ["one that is cast to a class with the name", ["  const paid = JSON.parse(o.body) as Paid;", "  queue.send(paid);"]],
    ["one that is cast to an event with the name", ["  const paid = o.body as PaidEvent;", "  queue.send(paid);"]],
    ["one that a class with the name is given for", ["  const paid = plainToInstance(Paid, o.body);", "  queue.send(paid);"]],
    ["one with the name for a type", ["  const paid = this.repo.create<Paid>(o);", "  queue.send(paid);"]],
    ["one that a schema with the name reads", ["  const paid = PaidType.parse(o.body);", "  queue.send(paid);"]],
    ["one of a method with the name", ["  const paid = shop.paid(o.id);", "  queue.send(paid);"]],
    ["what is waited for, of a method with the name", ["  const paid = await api.paid();", "  paid.push(o);"]],
    ["what is compared with a constant of the name", ["  const paid = o.orders.filter((x) => x.status === OrderStatus.PAID);", "  queue.send(paid);"]],
    ["what is loaded by a constant of the name", ["  const paid = repo.findByStatus(OrderStatus.PAID);", "  queue.send(paid);"]],
    ["what is loaded by a constant of the name, in an object", ["  const paid = await Order.find({ type: OrderType.PAID });", "  paid.push(o);"]],
    ["a member of an event", ["  const paid = event.paid;", "  queue.send(paid);"]],
    ["a member of a message, by its key", ["  const paid = message['paid'];", "  queue.send(paid);"]],
    ["a member of an object of a class", ["  const paid = Session.paid;", "  queue.send(paid);"]],
    ...["event", "message", "job", "transaction", "event.detail", "await getMessage(o)", "await parseEvent(o)", "JSON.parse(o.body) as Payload", "(await o.json()) as CreateOrder", "new OrderForm(o)", "await getEvents(o)"].map((from): [string, string[]] => [`what is taken out of \`${from}\``, [`  const { paid } = ${from};`, "  queue.send(paid);"]]),
    ["the first of the items", ["  const [paid] = (await db.query(o)).Items;", "  queue.send(paid);"]],
    ["what is taken out of a member of the queues", ["  const { data: { paid } } = queues;", "  queue.send(paid);"]],
    ["one that a class with the name makes", ["  const paid = Paid.create(o);", "  queue.send(paid);"]],
    ["one that a call makes", ["  const paid = createPaid(o);", "  queue.send(paid);"]],
    ["an event that a call makes", ["  const paid = createPaidEvent(o);", "  bus.publish(paid);"]],
    ["a member by its key", ["  const paid = o['paid'];", "  queue.send(paid);"]],
    ["one that is looked up by the name", ["  const paid = o.orders.get('paid');", "  queue.send(paid);"]],
    ["what is compared with the name", ["  const paid = o.orders.filter((x) => x.status === 'paid');", "  queue.send(paid);"]],
    ["a list that is filled", ["  const paid = [];", "  for (const x of o.orders) paid.push(x);"]],
    ["an object", ["  const paid = { id: o.id, total: 3 };", "  queue.send(paid);"]],
    ["an object with the name in a field", ["  const paid = { status: 'paid', id: o.id };", "  queue.send(paid);"]],
    ["a sum", ["  const paid = o.total - o.left;", "  queue.send(paid);"]],
    ["a member of what it gets", ["  const paid = o.paid;", "  queue.send(paid);"]],
    ["what is taken out of what it gets, below", ["  const { paid } = o.body;", "  queue.send(paid);"]],
    ["whether something is it", ["  const paid = o.type === Events.paid;", "  queue.send(paid);"]],
    ["another one of the names", ["  const paid = Events.failed;", "  bus.publish(paid);"]],
    ["what an event of the name is", ["  const paid = paidEvent;", "  queue.send(paid);"]],
    ["a member of an event", ["  const paid = event.Paid;", "  queue.send(paid);"]],
    ["a member of a class of events", ["  const paid = Event.paid;", "  queue.send(paid);"]],
    ["a state with the name", ["  const paid = OrderStatus.Paid;", "  queue.send(paid);"]],
    ["a member of the type of an event", ["  const paid = eventType.paid;", "  queue.send(paid);"]],
    ["an event that is looked for", ["  const paid = findEvent('paid');", "  queue.send(paid);"]],
    ["a job that is waited for", ["  const paid = await getJob('paid');", "  queue.send(paid);"]],
    ["the first one of the queues", ["  const [paid] = this.queues;", "  await paid.add(o);"]],
    // Review 3 of R502: each one that is chosen has to hold names.
    ["what is taken out of the queues or of what it gets", ["  const { paid } = o.isNew ? store.events : o.body;", "  queue.send(paid);"]],
    ["what is taken out of the events or of all of it", ["  const { paid } = o.events ?? o;", "  queue.send(paid);"]],
    ["what is taken out of the queues or of an object", ["  const { paid } = this.queues ?? { paid: o };", "  queue.send(paid);"]],
    ["what is taken out of nothing", ["  const { paid } = {};", "  queue.send(paid);"]],
    ["what is taken out of one of two lists", ["  const { paid } = (o.tasks || o.rows);", "  queue.send(paid);"]],
    // Review 4 of R502
    ["what is taken out of queues that are compared", ["  const { paid } = this.queues < o.limit;", "  queue.send(paid);"]],
    ["what is taken out of whether there are queues", ["  const { paid } = !this.queues;", "  queue.send(paid);"]],
    ["what is taken out of queues that are put together with something else", ["  const { paid } = o.body + this.queues;", "  queue.send(paid);"]],
    ["what is taken out of the events of a text", ["  const { paid } = tag`x`.events;", "  queue.send(paid);"]],
    ["what is taken out of what it gets, or of nothing", ["  const { paid } = o.body ?? null;", "  queue.send(paid);"]],
    ["what is taken out of what it gets, when there is any", ["  const { paid } = o && o.body;", "  queue.send(paid);"]],
    ["a function that may give the name", ["  const paid = (x) => x.kind ?? 'paid';", "  queue.send(paid);"]],
    ["what is made when there is a queue of the name", ["  const paid = queues.paid ? load(o) : null;", "  audit.send(paid);"]],
  ])("%s is none (R502)", async (_, lines) => {
    expect(await send("action:paid", lines)).toBe(NO);
  });

  it.each<[string, string[], string[]]>([
    ["a constant of the function", [], ["  const paid = 'paid';", "  queue.send(paid, o);"]],
    ["a member with another name", [], ["  const { paid } = Events;", "  bus.emit(paid, o);"]],
    ["what a call makes of the name", [], ["  const paid = createEvent('paid');", "  bus.emit(paid, o);"]],
    ["the queue of the name", [], ["  const paid = new Queue('paid');", "  await paid.add(o);"]],
    ["the queue of the name, by a key", [], ["  const paid = new Queue({ name: 'paid' });", "  await paid.add(o);"]],
    ["the queue of the name, out of all of them", [], ["  const paid = this.queues.get('paid');", "  await paid.add(o);"]],
    ["the queue of the name, by its key", [], ["  const paid = queues['paid'];", "  await paid.add(o);"]],
    ["the queue of the name, by a call", [], ["  const paid = await getQueue('paid');", "  await paid.add(o);"]],
    ["the queue of a constant", [], ["  const paid = getQueue(QUEUES.PAID);", "  await paid.add(o);"]],
    ["one of the queues, by a constant", [], ["  const paid = this.queues.get(Queues.Paid);", "  await paid.send(o);"]],
    ["one of the queues", [], ["  const { paid } = this.queues;", "  await paid.add(o);"]],
    ["one of the queues, as a member", [], ["  const paid = this.queues.paid;", "  await paid.add(o);"]],
    ["one of the queues, when there are any", [], ["  const { paid } = this.queues ?? {};", "  await paid.add(o);"]],
    ["one of the queues, when there is something that has them", [], ["  const { paid } = (this.config && this.config.queues) || {};", "  await paid.add(o);"]],
    ["one of the queues, or of nothing", [], ["  const { paid } = o.isNew ? this.queues : null;", "  await paid.add(o);"]],
    ["one of the queues, or of none", [], ["  const { paid } = this.queues ?? undefined;", "  await paid.add(o);"]],
    ["one of the queues of two", [], ["  const { paid } = o.isNew ? this.queues : other.queues;", "  await paid.add(o);"]],
    ["one of the actions", [], ["  const { paid } = useActions();", "  dispatch(paid);"]],
    // Review 5 of R502
    ...["useActions<Shop>()", "useQueues<Queues>(Context)", "this.config!.queues", "this.#queues", "new Queues<Redis>(redis)", "<Queues>this.queues", "(this.config as Config).queues", "(await import('./shop')).actions"].map((value): [string, string[], string[]] => [`one out of \`${value}\``, [], [`  const { paid } = ${value};`, "  await paid.add(o);"]]),
    ["one that is taken out of a file", [], ["  const { paid } = require('./shop');", "  dispatch(paid);"]],
    ["a constant with the name", [], ["  const paid = PAID;", "  bus.emit(paid, o);"]],
    ["one that gets the name later", [], ["  let paid;", "  paid = 'paid';", "  bus.emit(paid, o);"]],
    ["a queue that is there", [], ["  const paid = this.queues.get('paid')!;", "  await paid.add(o);"]],
    ["a constant with another name", [], ["  const paid = PAID_EVENT;", "  bus.emit(paid, o);"]],
    ["one of two names", [], ["  const paid = o.ok ? 'paid' : 'failed';", "  bus.emit(paid, o);"]],
    ["one of two names, the other one", [], ["  const paid = (topics.done ?? 'paid') as string;", "  bus.emit(paid, o);"]],
    ["a constant of an enum", [], ["  const paid = EventType.PAID;", "  bus.emit(paid, o);"]],
    ["a constant of those of the queues", [], ["  const paid = queueNames.paid;", "  bus.emit(paid, o);"]],
    ["one that a call for queues gives", [], ["  const paid = client.queue('paid');", "  paid.send(o);"]],
    ["an action with its type", [], ["  const paid = { type: 'paid', data: o };", "  dispatch(paid);"]],
    ["an imported name", ["import { paid } from './events';"], ["  bus.emit(paid, o);"]],
    ["a constant of the file", ["const paid = createEvent(EVENTS.done);"], ["  bus.emit(paid, o);"]],
    ["a constant of the file beside a function that has its own", ["import { paid } from './events';", "export const other = (paid) => log(paid)"], ["  bus.emit(paid, o);"]],
    ["the function that makes it, beside what a listener gets", [], ["  onOrders((paid) => {", "    dispatch(actions.paid(paid));", "  });"]],
    ["a member beside what a listener gets", [], ["  onOrders((paid) => {", "    bus.emit(Events.paid, paid);", "  });"]],
    ["a text beside what a listener gets", [], ["  onOrders((paid) => {", "    queue.send('paid', paid);", "  });"]],
  ])("%s is one (R502)", async (_, above, lines) => {
    const repo = codeRepo(s, { "src/a.ts": [...above, "export async function run(o) {", ...lines, "}"] });
    expect(await repo.step("send", "send:action:paid@src/a.ts#run", `src/a.ts:${above.length + 2}-${above.length + lines.length + 1}`)).toBe(OK);
  });

  it("leads to nothing that receives it", async () => {
    const repo = codeRepo(s, { "src/a.ts": ["export function run(o) {", "  if (o.type === 'paid') return;", "}"], "src/q.ts": ["queue.on('paid', pay);"] });
    const from = await repo.node("send", "send:action:paid@src/a.ts#run", "src/a.ts:2");
    expect(await repo.link("boundary", from, await repo.node("queue_action", "action:paid", "src/q.ts:1"), "src/a.ts:2")).not.toBe(OK);
  });

  it("is read in time where a line has the name many times", async () => {
    const line = `  q.x(${Array.from({ length: 8_000 }, () => "o.paid").join(", ")});`;
    const start = performance.now();
    expect(await send("action:paid", [line])).toBe(NO);
    expect(performance.now() - start).toBeLessThan(1_000);
  });

  it("is read in time where a function has a variable of the name many times (R502)", async () => {
    const lines = ["  let paid;", ...Array.from({ length: 4_000 }, () => "  paid = o.next;"), `  q.x(${Array.from({ length: 300 }, () => "paid").join(", ")});`];
    const start = performance.now();
    expect(await send("action:paid", lines)).toBe(NO);
    expect(performance.now() - start).toBeLessThan(1_000);
  });

  // R515 (review)
  it.each<[string, (n: number) => string]>([
    ["many blocks have a variable of the name", (n) => "{ const paid = load(o); queue.send(paid); } ".repeat(n)],
    ["a function gets much more", (n) => `each((${Array.from({ length: n }, (_, i) => `a${i}`).join(", ")}, x) => all(${"queue.send(paid), ".repeat(n)}));`],
    ["a condition is long", (n) => `if (${Array.from({ length: n }, (_, i) => `o.a${i}`).join(" || ")}) all(${"queue.send(paid), ".repeat(n)});`],
  ])("is read in time where %s", async (_, line) => {
    const start = performance.now();
    expect(await send("action:paid", ["  const paid = o.next;", `  ${line(8_000)}`])).toBe(NO);
    expect(performance.now() - start).toBeLessThan(1_500);
  });

  it("is judged by its text in other languages", async () => {
    const repo = codeRepo(s, { "src/a.py": ["def run(o):", "    queue.send('paid', o)"] });
    expect(await repo.step("send", "send:action:paid@src/a.py#run", "src/a.py:2")).toBe(OK);
  });
});

describe("a line that sends a request (R414)", () => {
  it.each([
    ["a call by its method", "  await api.post('/orders', o);"],
    ["a call by its method on any object", "  await this.orders.post(`${base}/orders`, o);"],
    ["an address that a call makes", "  await api.post(url('/orders'), o);"],
    ["an address in a list", "  await api.post(['', 'orders'].join('/') + '/orders', o);"],
    ["the method in the options", "  await fetch('/orders', { method: 'POST', body: o });"],
    ["the method in the options of an address that a call makes", "  await fetch(url('/orders'), { method: 'post' });"],
    ["the method in front of the address", "  await request('POST', '/orders', o);"],
    ["the method behind the address", "  await call('/orders', 'POST', o);"],
    ["a request in an object", "  await axios({ method: 'post', url: '/orders', data: o });"],
    ["a request that is kept", "  const request = { method: 'POST', url: '/orders' };"],
    ["the method as a member", "  await call(Method.POST, '/orders');"],
    ["the method of an old request", "  $.ajax({ type: 'POST', url: '/orders' });"],
    ["a method that is chosen", "  await fetch('/orders', { method: o.id ? 'PUT' : 'POST' });"],
    ["a call in another one", "  router.get('/', () => api.post('/orders', o));"],
    ["the method and the address in a text", "  await call('POST /orders', o);"],
    ["a method of the request that a call makes", "  await request(app).post('/orders').send(o);"],
    ["a method behind the address", "  await wretch('/orders').headers({ a: 1 }).post(o);"],
    ["a method that is given behind the address", "  await wretch('/orders').method('POST').send(o);"],
    ["a call by its method of a request", "  await api.post({ url: '/orders', body: o });"],
    ["a function named by its method", "  await post(client, '/orders', o);"],
    ["a call with a type of several members", "  const res = await api<{ id: number; tags: Record<number, string[]>; name: string }>('POST', '/orders', o);"],
    ["a method in brackets", "  await api['post']('/orders', o);"],
    ["a form", "  return <form method=\"post\" action=\"/orders\" />;"],
    ["another key of the options", "  await fetch('/orders', { headers: { 'X-Type': 'a' }, method: 'POST' });"],
    ["a request by its text", "  await octokit.request('POST /orders', o);"],
    ["a request in a member of the options", "  await send({ request: { method: 'POST', url: '/orders' } });"],
    ["the path in the options", "  await client.send({ method: 'POST', path: '/orders' });"],
  ])("%s is one", async (_, line) => {
    expect(await send("http:POST /orders", [line])).toBe(OK);
  });

  it.each([
    ["the address in the data", "  await api.post('/log', { path: '/orders' });"],
    ["the address in the data behind it", "  await api.post(url, '/orders');"],
    ["the address in the data alone", "  await api.post({ redirect: '/orders' });"],
    ["a type in the data", "  await track('/orders', { type: 'POST' });"],
    ["the method of a call with the answer", "  await fetch('/orders').then((res) => api.post(url, res));"],
    ["the method of the next element", "  return <p><a href=\"/orders\">Orders</a><form method=\"post\" action=\"/log\" /></p>;"],
    ["the method of the element in front", "  return <p><form method=\"post\" action=\"/log\" /><a href=\"/orders\">Orders</a></p>;"],
    ["another method", "  await api.put('/orders', { type: 'post' });"],
    ["another method in the options", "  await fetch('/orders', { method: 'PUT', headers: { 'X-HTTP-Method-Override': 'POST' } });"],
    ["the method in the headers", "  await fetch('/orders', { headers: { 'X-HTTP-Method-Override': 'POST' } });"],
    ["the method in the data", "  await axios({ method: 'put', url: '/orders', data: { method: 'post' } });"],
    ["the method of another call", "  await api.get('/orders').then(() => api.post('/log'));"],
    ["the method of the call around it", "  await api.post('/log', () => api.get('/orders'));"],
    ["a condition", "  if (o.method === 'POST' && o.path === '/orders') return;"],
    ["a log", "  console.log('POST', '/orders');"],
    ["a log of a text", "  log.info('POST /orders');"],
    ["another method behind the address", "  await wretch('/orders').put(o, 'post');"],
    ["a form that asks", "  return <form method=\"get\" action=\"/orders\" name=\"post\" />;"],
    ["a form with more attributes than are read", `  return <form method="get" ${Array.from({ length: 80 }, (_, i) => `d${i}="x"`).join(" ")} action="/orders" />;`],
    ["a method that is not known", "  await fetch('/orders', { method, body: { type: 'POST' } });"],
    ["an error", "  throw new Error('POST /orders failed');"],
    ["an error with the request alone", "  throw new Error('POST /orders');"],
    ["the name of a span", "  tracer.startSpan('POST /orders', run);"],
    ["the label of a counter", "  metrics.increment('http', { route: 'POST /orders' });"],
    ["a text that is kept", "  const label = 'POST /orders';"],
    ["another address in the body", "  await fetch('/log', { method: 'POST', body: JSON.stringify({ returnUrl: '/orders' }) });"],
    ["another address in the data", "  await axios({ method: 'POST', url: '/log', data: { redirect: '/orders' } });"],
    ["an address in the data", "  await axios({ method: 'POST', url: '/log', data: { url: '/orders' } });"],
    ["another address in the headers", "  await fetch('/log', { method: 'POST', headers: { referer: '/orders' } });"],
  ])("%s is none", async (_, line) => {
    expect(await send("http:POST /orders", [line])).toBe(NO);
  });

  it("does not say that an element asks where its method stands behind more attributes than are read", async () => {
    const form = (count: number): string[] => [`  return <form method="post" ${Array.from({ length: count }, (_, i) => `d${i}="x"`).join(" ")} action="/orders" />;`];
    expect([await send("http:GET /orders", form(5)), await send("http:GET /orders", form(80)), await send("http:GET /orders", ["  return <a href=\"/orders\">Orders</a>;"])]).toEqual([NO, NO, OK]);
  });

  it.each([
    ["a call by its method", "  await api.get('/orders');", OK],
    ["a call that names no method", "  await fetch('/orders');", OK],
    ["a call of any name", "  await load('/orders');", OK],
    ["a link", "  return <a href=\"/orders\">Orders</a>;", OK],
    ["a link in a list", "  return o.map((x) => <a href=\"/orders\">{x}</a>);", OK],
    ["a call that takes the client first", "  await load(client, '/orders');", OK],
    ["an error", "  throw new Error('/orders');", NO],
    ["another address in the options", "  await fetch('/log', { referrer: '/orders' });", NO],
    ["another method", "  await api.post('/orders', o);", NO],
    ["another method in the options", "  await fetch('/orders', { method: 'POST' });", NO],
    ["a condition", "  if (o.path === '/orders') return;", NO],
  ])("GET is what a call sends that names no method: %s", async (_, line, want) => {
    expect(await send("http:GET /orders", [line])).toBe(want);
  });
});
