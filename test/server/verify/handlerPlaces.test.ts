import { afterAll, describe, expect, it } from "vitest";
import type { NodeKind } from "../../../src/shared/analyzerSchema";
import { codeRepo } from "../../helpers/codeRepo";
import { scratch } from "../../helpers/scratch";

// R415 (R-1): the handler is what stands in its place. When that argument is not read, none of the others is the handler.

const s = scratch();
afterAll(() => s.cleanup());

const OK = "confirmed";
const NOT = "not_in_registration";
const FNS = ["auth", "guard", "list", "pay", "notify", "orderQuery", "onError"];

/** What a registration on the last of the lines says of a name: as a handler and as a filter. */
function claim(start: string, lines: string[], path = "src/a.ts") {
  const kind: NodeKind = start.startsWith("action:") ? "queue_action" : "endpoint";
  const repo = codeRepo(s, { [path]: lines, "src/fns.ts": FNS.map((n) => `export function ${n}() {}`) });
  const at = `${path}:${lines.length}`;
  const to = async (as: "function" | "filter", name: string): Promise<string> => {
    const from = await repo.node(kind, start, at);
    const node = { ...(await repo.node("function", "src/fns.ts#auth", "src/fns.ts:1")), kind: as, locator: `src/fns.ts#${name}` };
    return repo.link("register", from, node, as === "filter" ? at : undefined);
  };
  return { step: () => repo.step(kind, start, at), handler: (name: string) => to("function", name), filter: (name: string) => to("filter", name) };
}

describe("a handler whose name sounds like a setting", () => {
  it.each([
    ["getSettings", ["function getSettings(req, res) { res.end(); }"]],
    ["getSettings", ["const getSettings = async (req, res) => { res.end(); };"]],
    ["getSettings", ["import { getSettings } from './settings';"]],
    ["updateOptions", ["import { updateOptions } from './settings';"]],
    ["getConfig", ["const { getConfig } = require('./settings');"]],
    ["getSettings", ["const getSettings = asyncHandler(async (req, res) => { res.end(); });"]],
    ["getSchema", ["function getSchema(req, res) { res.end(); }"]],
    ["appConfig", ["function appConfig(req, res) { res.end(); }"]],
    ["options", ["function options(req, res) { res.end(); }"]],
    ["LIST", ["const LIST = (req, res) => { res.end(); };"]],
  ])("%s is the one of its route: %j", async (name, lines) => {
    const { handler, filter } = claim("GET /a", [...lines, `app.get('/a', auth, ${name});`]);
    expect([await handler(name), await handler("auth"), await filter("auth"), await filter(name)]).toEqual([OK, NOT, OK, "string_missing"]);
  });

  it("is one as a member and alone", async () => {
    const member = claim("GET /a", ["app.get('/a', auth, settings.getSettings);"]);
    expect([await member.handler("getSettings"), await member.handler("auth"), await member.filter("auth")]).toEqual([OK, NOT, OK]);
    expect(await claim("GET /a", ["app.get('/a', getSettings);"]).handler("getSettings")).toBe(OK);
  });

  it.each([
    ["listSchema", ["import { listSchema } from './schemas';"]],
    ["listSchema", ["const listSchema = z.object({ id: z.string() });"]],
    ["getSettings", ["const getSettings = { schema: listSchema };"]],
    ["getOptions", ["const getOptions = [auth];"]],
    ["routeOptions", ["import { routeOptions } from './options';"]],
    ["options", ["const options = { schema: listSchema };"]],
    ["LIMIT", ["const LIMIT = 5;"]],
  ])("%s is no handler: %j", async (name, lines) => {
    const { handler, filter } = claim("GET /a", [...lines, `app.get('/a', guard, list, ${name});`]);
    expect([await handler(name), await handler("guard")]).toEqual([NOT, NOT]);
    // What stands there is not known, so neither is what the ones in front of it are.
    expect([await handler("list"), await filter("guard"), await filter("list")]).toEqual([NOT, "string_missing", "string_missing"]);
  });
});

describe("the last argument of a route", () => {
  it.each(["((h) => (req, res) => h(req, res))(list)", "5", "LIMIT", "`list`", "routeOptions"])("is not read, and none in front of it is the handler: %s", async (last) => {
    const { step, handler, filter } = claim("GET /a", [`app.get('/a', auth, ${last});`]);
    expect([await step(), await handler("auth"), await filter("auth")]).toEqual([OK, NOT, "string_missing"]);
  });

  it.each(["{ schema: orderSchema }", "{ query: orderQuery }", "{ config: { rateLimit: 5 } }", "onError", "(err, req, res, next) => next(err)"])("may be more than the handler: %s", async (last) => {
    const { handler, filter } = claim("GET /a", [`app.get('/a', auth, list, ${last});`]);
    expect([await handler("list"), await handler("auth"), await filter("auth"), await handler("orderQuery")]).toEqual([OK, NOT, OK, NOT]);
  });

  it.each([
    ["{ handler: list }", OK],
    ["{ method: 'GET', url: '/a', query: orderQuery, handler: list }", OK],
  ])("holds the handler: %s", async (object, said) => {
    const { handler } = claim("GET /a", [object.includes("url") ? `app.route(${object});` : `app.get('/a', ${object});`]);
    expect([await handler("list"), await handler("orderQuery")]).toEqual([said, NOT]);
  });
});

describe("a call around a handler", () => {
  it.each(["withRetry(pay, notify)", "wrap(pay, notify)", "asyncHandler(pay, notify)", "withRetry(notify, pay, 5)"])("that takes two functions says neither: %s", async (call) => {
    const { step, handler } = claim("action:paid", [`queue.process('paid', ${call});`]);
    expect([await step(), await handler("pay"), await handler("notify")]).toEqual([OK, NOT, NOT]);
  });

  it.each(["withRetry(pay)", "withRetry(pay, 5)", "withRetry(pay, { times: 3 })", "withRetry(LIMIT, pay)", "withRetry(options, pay)", "catchAsync(pay, onError)", "withLog('paid', pay)"])("that takes one says it: %s", async (call) => {
    const { handler } = claim("action:paid", [`queue.process('paid', ${call});`]);
    expect([await handler("pay"), await handler("onError")]).toEqual([OK, NOT]);
  });

  it.each(["compose(auth, guard, list)", "chain(auth, guard, list)", "[auth, guard, list]"])("that puts functions together ends with it: %s", async (call) => {
    const { handler, filter } = claim("GET /a", [`app.get('/a', ${call});`]);
    expect([await handler("list"), await handler("guard"), await filter("guard"), await filter("auth")]).toEqual([OK, NOT, OK, OK]);
  });
});

describe("a call with a name for errors around a function (R501)", () => {
  const at = (args: string, above: string[] = []) => claim("GET /a", [...above, `app.get('/a', ${args});`]);

  it.each(["catchErrors(list)", "catchError((req, res) => list(req, res))", "catchErrors(asyncHandler(list))"])("that is named after a `catch` holds the handler: %s", async (call) => {
    const { step, handler, filter } = at(`auth, guard, ${call}`);
    expect([await step(), await handler("list"), await handler("guard"), await filter("guard"), await filter("auth")]).toEqual([OK, OK, NOT, OK, OK]);
  });

  it.each(["catchErrorHandler(list)", "handleErrors(list)", "errorHandler(pay)", "onError((req, res) => list(req, res))", "errors.handleErrors(list)", "handleErrors({ handler: list })", "handleErrors?.(list)", "(handleErrors(list))", "new ErrorHandler(list)", "errors['handleErrors'](list)"])("may be one or a handler: %s", async (call) => {
    const { step, handler, filter } = at(`auth, guard, ${call}`);
    // `guard` is the handler or a filter, and `auth` is a filter in both.
    expect([await step(), await handler("list"), await handler("pay"), await handler("guard"), await filter("guard"), await filter("auth")]).toEqual([OK, NOT, NOT, NOT, "string_missing", OK]);
  });

  it("may be one or a handler behind one that is known", async () => {
    const { handler, filter } = at("auth, list, onError, handleErrors(pay)");
    expect([await handler("list"), await handler("onError"), await handler("pay"), await filter("auth"), await filter("list")]).toEqual([NOT, NOT, NOT, OK, "string_missing"]);
  });

  it("may be one or a handler behind another one", async () => {
    const { handler, filter } = at("auth, guard, list, handleErrors(pay), errorHandler(notify)");
    expect([await handler("list"), await handler("pay"), await handler("notify"), await filter("auth"), await filter("guard"), await filter("list")]).toEqual([NOT, NOT, NOT, OK, OK, "string_missing"]);
  });

  it.each(["catchErrors(appLogger)", "catchErrors(this.sentry)", "catchErrors(logger)", "catchErrors((err) => report(err))", "catchErrors(({ error }) => report(error))", "catchErrors(notify)", "handleErrors({ log })(pay)"])("that is told the errors, or is made first, may be one: %s", async (call) => {
    const { step, handler, filter } = at(`auth, list, ${call}`);
    expect([await step(), await handler("list"), await handler("logger"), await handler("report"), await handler("notify"), await handler("pay"), await filter("auth"), await filter("list")]).toEqual([OK, NOT, NOT, NOT, NOT, NOT, OK, "string_missing"]);
  });

  it.each(["globalErrorHandler", "customErrorHandler", "onError"])("is one by its name alone: %s", async (name) => {
    const { handler, filter } = at(`auth, list, ${name}`);
    expect([await handler("list"), await handler(name), await filter("auth"), await filter("list")]).toEqual([OK, NOT, OK, "string_missing"]);
  });

  it("holds the handler where its name says so: asyncErrorHandler", async () => {
    const { handler, filter } = at("auth, guard, asyncErrorHandler(list)");
    expect([await handler("list"), await handler("guard"), await filter("guard")]).toEqual([OK, NOT, OK]);
  });

  it.each(["logError", "logErrors", "trackErrors", "renderError", "captureError", "errors.trackError", "logErrors(notify)", "globalErrorHandler(logger)", "apiErrorHandler(notify)"])("may be one or the handler: %s", async (last) => {
    const { step, handler, filter } = at(`auth, guard, ${last}`);
    expect([await step(), await handler("guard"), await handler("notify"), await handler("logger"), await handler("logError"), await filter("auth"), await filter("guard")]).toEqual([OK, NOT, NOT, NOT, NOT, OK, "string_missing"]);
  });

  it.each([["logError", "async function logError(req, res) { await save(req.body); }"], ["renderError", "const renderError = (req, res) => res.render('error');"], ["reportError", "export function reportError(req: Request, res: Response) { res.end(); }"]])("handles a request where the file says so: %s", async (name, made) => {
    const { handler, filter } = at(`auth, guard, ${name}`, [made]);
    expect([await handler(name), await handler("guard"), await filter("guard"), await filter("auth")]).toEqual([OK, NOT, OK, OK]);
  });

  // Review 3 of R501: only the variable that the name means says what it is.
  it.each([
    ["a key", "const client = createClient({ onError: (message) => log(message) });"],
    ["a method", "class Poller { onError(message: string) { log(message); } }"],
    ["a function with a name of its own", "const client = createClient({ onFail: function onError(message) { log(message); } });"],
    ["a variable of a function", "function poll() { const onError = (message) => log(message); return onError; }"],
    ["a member of a type", "type Opts = { onError: (message: string) => void };"],
  ])("is none of a request by another one with its name: %s", async (_, made) => {
    const { handler, filter } = at("auth, list, onError", ["import { onError } from './errors';", made]);
    expect([await handler("list"), await handler("onError"), await filter("auth"), await filter("list")]).toEqual([OK, NOT, OK, "string_missing"]);
  });

  it.each(["(httpError, req, res)", "(apiErr: ApiError, req, res)", "(thrown: unknown, c)", "(_: Error, c)", "(failure, ctx)", "({ message }, req, res)", "(this: Server, err: Error, req, res)"])("is none of a request where another thing comes first: %s", async (parameters) => {
    const { handler, filter } = at("auth, list, handleErrors", [`function handleErrors${parameters} { report(1); }`]);
    expect([await handler("list"), await handler("handleErrors"), await filter("auth"), await filter("list")]).toEqual([OK, NOT, OK, "string_missing"]);
    const mayBe = at("auth, list, logErrors", [`function logErrors${parameters} { report(1); }`]);
    expect([await mayBe.handler("logErrors"), await mayBe.filter("auth"), await mayBe.filter("list")]).toEqual([NOT, OK, "string_missing"]);
  });

  it.each(["(req, res)", "(this: Server, req, res)", "(this: Server, request)", "(request: Request, reply)", "(ctx, next)", "(_req, res)", "(request)", "(req, _res, _next)", "(request, h)", "(req, res, done)", "(req, { params })", "(req: Request<Params, ApiError>, res: Response<Page | ApiError>)"])("is one of a request where that comes first: %s", async (parameters) => {
    const { handler, filter } = at("auth, guard, handleErrors", [`async function handleErrors${parameters} { await save(1); }`]);
    expect([await handler("handleErrors"), await handler("guard"), await filter("guard")]).toEqual([OK, NOT, OK]);
  });

  // Review 4 of R501: what does not say that it takes errors, nor a request, may take either.
  it.each(["(_, res)", "({ query }, res)", "({ body }: Request, reply)", "(rq, rs)", "()", "({ req, res })", "(httpReq, httpRes)", "(ctx)", "(c)", "({ body: { reason } }, res)", "(req, res, { error })", "(ctx, { err })", "(req, res, [error])", "(req, { message })", "(req, res, problem: Readonly<Error>)", "(req, res, problem: null | Error)", "(req, res, errors)", "(req, res, errorInfo)", "(req, status)", "(ctx: ErrorContext, next)", "(request: FastifyError, reply)"])("may be either where its parameters do not say it: %s", async (parameters) => {
    const { step, handler, filter } = at("auth, guard, handleErrors", [`async function handleErrors${parameters} { await save(1); }`]);
    expect([await step(), await handler("handleErrors"), await handler("guard"), await filter("auth"), await filter("guard")]).toEqual([OK, NOT, NOT, OK, "string_missing"]);
  });

  it.each(["(request, error)", "(req, res, err)", "(res, err)", "(req, thrown: Error)", "(req, res, problem?: Error)", "(response)", "({ error })", "([err])"])("is none of a request where it takes an error, too: %s", async (parameters) => {
    const { handler, filter } = at("auth, list, handleErrors", [`function handleErrors${parameters} { report(1); }`]);
    expect([await handler("list"), await handler("handleErrors"), await filter("auth"), await filter("list")]).toEqual([OK, NOT, OK, "string_missing"]);
  });

  it("may be either where it is imported, and another function has one of a request with the name", async () => {
    for (const line of ["import { onError } from './errors';", "import log, { type A, onError } from './errors';", "import onError from './errors';", "import * as onError from './errors';"]) {
      const { handler, filter } = at("auth, list, onError", [line, "function admin(app) { const onError = (req, res) => res.redirect('/'); app.use(onError); }"]);
      expect.soft([await handler("onError"), await handler("list"), await filter("auth"), await filter("list")]).toEqual([NOT, NOT, OK, "string_missing"]);
    }
  });

  it("is one of a request with the types of more than one call", async () => {
    const { handler, filter } = at("auth, guard, handleErrors", ["function handleErrors(req: Request): void;", "function handleErrors(req: any) { save(req.body); }"]);
    expect([await handler("handleErrors"), await handler("guard"), await filter("guard")]).toEqual([OK, NOT, OK]);
  });

  it("may be either where the file has one of both", async () => {
    const { handler, filter } = at("auth, list, onError", ["async function onError(req, res) { await save(req.body); }", "function poll() { const onError = (message) => log(message); return onError; }"]);
    expect([await handler("onError"), await handler("list"), await filter("auth"), await filter("list")]).toEqual([NOT, NOT, OK, "string_missing"]);
  });

  it("handles none where the file makes it one for errors", async () => {
    const { handler } = at("auth, list, onError", ["const onError = (err, res) => res.end();"]);
    expect([await handler("list"), await handler("onError")]).toEqual([OK, NOT]);
  });

  it.each(["login", "logout", "blog", "catalog", "AuthController.login"])("holds the handler with a name that only looks like one that is told the errors: catchErrors(%s)", async (name) => {
    const { handler, filter } = at(`auth, guard, catchErrors(${name})`);
    expect([await handler(name.split(".").at(-1)!), await handler("guard"), await filter("guard")]).toEqual([OK, NOT, OK]);
  });

  it.each(["asyncHandler(list, logger)", "asyncHandler(list, notify)", "wrapAsync(list, Order)"])("makes no filter of one of two functions: %s", async (call) => {
    const { step, handler, filter } = at(`auth, ${call}`);
    expect([await step(), await handler("list"), await filter("list"), await filter("auth")]).toEqual([OK, NOT, "string_missing", OK]);
  });

  // Review 3 of R501
  it.each([
    ...["reporter", "tracker", "notifier", "logs", "logging", "sentryClient", "sentryReporter", "bugsnag", "errorReporter", "errorTracker", "this.reporter"],
    ...["reporter.send", "this.reporter.send", "sentryClient.send", "logger.child()", "notify.bind(null)", "reporter.send.bind(reporter)", "[notify]"],
    ...["handleErrorResponse", "handleErrorWith", "onerror"],
    // Review 4
    ...["handleException", "exceptionFilter", "handleFailure", "errorService.handle", "appLog.write", "rollbar", "winston", "console", "sentryApi.send", "loggerApi.write", "trackerRouter.push", "errorHandlers.handle", "errorHandlers.json", "exceptionHandlers.reply", "errorApi.create", "sentryApi.forward", "logHandlers.write", "this.errorApi.push"],
  ])("may be told the errors by what its name says: catchErrors(%s)", async (name) => {
    const { step, handler, filter } = at(`auth, list, catchErrors(${name})`);
    expect([await step(), await handler("list"), await handler(name.split(".").at(-1)!), await filter("auth"), await filter("list")]).toEqual([OK, NOT, NOT, OK, "string_missing"]);
  });

  it.each(["(ctx, err) => notify(err)", "function (this: Server, err: Error) { notify(err); }", "([err]) => notify(err)", "(thrown) => notify(thrown)", "(failure) => notify(failure)", "(a, b: HttpError) => notify(b)"])("may be told the errors by a function that takes one: catchErrors(%s)", async (fn) => {
    const { step, handler, filter } = at(`auth, list, catchErrors(${fn})`);
    expect([await step(), await handler("list"), await handler("notify"), await filter("auth"), await filter("list")]).toEqual([OK, NOT, NOT, OK, "string_missing"]);
  });

  it.each(["listLogs", "getErrorLogs", "trackerController.list", "trackerController.oneById", "errors.list", "errorsController.create", "logsApi.list", "ordersApi.send"])("holds the handler that gives what was logged: catchErrors(%s)", async (name) => {
    const { handler, filter } = at(`auth, guard, catchErrors(${name})`);
    expect([await handler(name.split(".").at(-1)!), await handler("guard"), await filter("guard")]).toEqual([OK, NOT, OK]);
  });

  it("that is made first holds the handler", async () => {
    const { handler, filter } = at("auth, guard, catchErrors()(list)");
    expect([await handler("list"), await handler("guard"), await filter("guard")]).toEqual([OK, NOT, OK]);
  });

  it.each(["catchErrors(list, { log: true })", "asyncHandler(list, { timeout: 5 })", "asyncHandler(list, onError)", "asyncHandler(list, 5)"])("does not make a filter of the handler: %s", async (call) => {
    const { handler, filter } = at(`auth, ${call}`);
    expect([await handler("list"), await filter("list"), await filter("auth")]).toEqual([OK, "string_missing", OK]);
  });

  it("holds the filters in the first one of the handler and one for errors", async () => {
    const { handler, filter } = at("asyncHandler(compose(auth, list), onError)");
    expect([await handler("list"), await filter("auth"), await filter("list")]).toEqual([OK, OK, "string_missing"]);
  });

  it("is not the one of the file when another object holds it", async () => {
    const { handler, filter } = at("auth, guard, audit.logError", ["async function logError(req, res) { await save(req.body); }"]);
    expect([await handler("logError"), await handler("guard"), await filter("guard"), await filter("auth")]).toEqual([NOT, NOT, "string_missing", OK]);
  });

  it("holds the filters in front of the handler and its options", async () => {
    const { handler, filter } = at("compose(auth, guard, list, { log: true })");
    expect([await handler("list"), await filter("auth"), await filter("guard"), await filter("list")]).toEqual([OK, OK, OK, "string_missing"]);
  });

  it.each(["errorHandler", "errorHandler()", "errorHandler({ log: true })", "errorHandler('orders', 5)", "handleErrors(options)"])("that takes no function is one: %s", async (call) => {
    const { handler, filter } = at(`auth, list, ${call}`);
    expect([await handler("list"), await filter("auth")]).toEqual([OK, OK]);
  });

  it("is one when the file gives the name to a function with four parameters", async () => {
    const { handler, filter } = at("auth, list, catchErrors(notify)", ["function catchErrors(err, req, res, next) { next(err); }"]);
    expect([await handler("list"), await handler("notify"), await filter("auth")]).toEqual([OK, NOT, OK]);
  });

  it.each(["handleErrors(list)", "catchErrors(list)", "errorHandler(list)"])("that stands alone holds the handler: %s", async (call) => {
    expect(await at(call).handler("list")).toBe(OK);
  });

  it("in a call that puts functions together may be one or the handler", async () => {
    const { handler } = at("compose(auth, guard, handleErrors(list))");
    expect([await handler("guard"), await handler("list")]).toEqual([NOT, NOT]);
    expect(await at("compose(auth, catchErrors(list))").handler("list")).toBe(OK);
  });
});

describe("a call around names that sound like settings (R505)", () => {
  it.each(["unlessElse(listOptions, makeOptions())", "unlessElse(listOptions, options)", "unlessElse(options, listOptions)", "unlessElse(listOptions as Run, options!)", "wrap(orders.listOptions, orders.options)"])("says none of them: %s", async (call) => {
    const { step, handler } = claim("GET /a", [`app.get('/a', ${call});`]);
    expect([await step(), await handler("listOptions"), await handler("options")]).toEqual([OK, NOT, NOT]);
  });

  it("says none that is made by a call", async () => {
    const { step, handler } = claim("GET /a", ["app.get('/a', unlessElse(listOptions, makeOptions()));"]);
    expect([await step(), await handler("makeOptions")]).toEqual([OK, NOT]);
  });

  it.each([
    ["asyncHandler(listOptions)", []],
    ["asyncHandler(listOptions, 5)", []],
    ["asyncHandler(listOptions, LIMIT)", []],
    ["asyncHandler(listOptions, options)", ["const options = { times: 3 };"]],
    ["asyncHandler(listOptions, options)", ["function listOptions(req, res) { res.end(); }"]],
  ])("says the one that is known to be left: %s %j", async (call, above) => {
    expect(await claim("GET /a", [...above, `app.get('/a', ${call});`]).handler("listOptions")).toBe(OK);
  });

  it("says one that sounds like a function", async () => {
    expect(await claim("GET /a", ["app.get('/a', asyncHandler(list, options));"]).handler("list")).toBe(OK);
  });
});
