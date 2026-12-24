import { describe, expect, it } from "vitest";
import { argumentNames, unnamedUses } from "../../../src/server/verify/unnamedUses";
import { isUnnamedFilter, parseLocator } from "../../../src/shared/locator";

// R329-R332, R337 (2-11): the `.use(` statements that take a function without a name. All code here is made up.

const read = (...lines: string[]): string[] => unnamedUses("src/app.ts", lines).map((u) => `${u.symbol} ${u.line}-${u.lastLine}${u.filter ? "" : " no filter"}`);

describe("the symbol of an unnamed filter (R329)", () => {
  it.each(["router.use#1", "app.use#12", "this.app.use#3", "$r_1.use#2", "this.use#1"])("takes %s", (symbol) => {
    expect(isUnnamedFilter(symbol)).toBe(true);
    expect(parseLocator("filter", `src/a.ts#${symbol}`)).toEqual({ kind: "filter", file: "src/a.ts", symbol });
  });

  it.each(["requireUser", "router.use", "router.use#0", "router.use#01", "router.use#", "router.use#1a", "router.use[1]", "a.b.use#1", "router.get#1", ".use#1", "router.use#1.x"])("leaves %s alone", (symbol) => {
    expect(isUnnamedFilter(symbol)).toBe(false);
  });
});

describe("reading and counting (R330-R332)", () => {
  it.each<[string, string[], string[]]>([
    ["an arrow function", ["router.use((req, res, next) => {", "  next();", "});"], ["router.use#1 1-3"]],
    ["an async one", ["router.use(async (req, res, next) => {", "  next();", "});"], ["router.use#1 1-3"]],
    ["a function", ["router.use(function (req, res, next) {", "  next();", "});"], ["router.use#1 1-3"]],
    ["an async function without a space", ["router.use(async function(req, res, next) {", "  next();", "});"], ["router.use#1 1-3"]],
    ["a generator", ["app.use(function* (next) {", "  yield next;", "});"], ["app.use#1 1-3"]],
    ["what goes on to the next one without brackets", ["app.use(next => {", "  next();", "});"], ["app.use#1 1-3"]],
    ["all arguments at once", ["app.use((...args) => check(...args));"], ["app.use#1 1-1"]],
    ["a parameter type with semicolons", ["app.use((req: Request<{}, {}, { email: string; password: string }>, res: Response, next: NextFunction) => {", "  next();", "});"], ["app.use#1 1-3"]],
    ["a return type with semicolons", ["app.use(async function (req, res, next): Promise<{ a: string; b: string }> {", "  next();", "});"], ["app.use#1 1-3"]],
    ["the type of `this`", ["app.use(function (this: Server, req, res, next) {", "  next();", "});"], ["app.use#1 1-3"]],
    ["an expression as body", ["router.use((req, res, next) => check(req, res, next));"], ["router.use#1 1-1"]],
    ["a return type", ["router.use(async (req, res, next): Promise<void> => {", "  next();", "});"], ["router.use#1 1-3"]],
    ["a return type with commas", ["router.use((req, res, next): Map<string, number> => {", "  next();", "});"], ["router.use#1 1-3"]],
    ["a function with a return type", ["router.use(function (req, res, next): { ok: boolean } {", "  next();", "});"], ["router.use#1 1-3"]],
    ["parameter types with commas", ["router.use((req: Request<{}, A, B>, res: Response<C, D>, next: NextFunction) => {", "  next();", "});"], ["router.use#1 1-3"]],
    ["parameters over several lines", ["router.use((", "  req,", "  res,", "  next,", ") => {", "  next();", "});"], ["router.use#1 1-7"]],
    ["the function on the next line", ["router.use(", "  (req, res, next) => {", "    next();", "  },", ");"], ["router.use#1 1-5"]],
    ["a bound function", ["router.use(function (req, res, next) {", "  next();", "}.bind(this));"], ["router.use#1 1-3"]],
    ["another argument behind it", ["router.use((req, res, next) => next(), requireUser);"], ["router.use#1 1-1"]],
    ["the app of a class", ["class Server {", "  start() {", "    this.app.use((req, res, next) => next());", "  }", "}"], ["this.app.use#1 3-3"]],
    ["a body with a pattern, quotes and brackets", ["router.use((req, res, next) => {", "  req.url = req.url.replace(/^\\/v1\\//, '/').replace(/[\"'(]/g, '');", "  next();", "});"], ["router.use#1 1-4"]],
    ["comments and spaces", ["router.use( /* all */ async /* x */ (req, res, next) => { // go", "  next(); // });", "}); // end"], ["router.use#1 1-3"]],
  ])("reads %s", (_, lines, expected) => {
    expect(read(...lines)).toEqual(expected);
  });

  it("counts for each variable from the top", () => {
    expect(
      read(
        "app.use((req, res, next) => next());",
        "router.use((req, res, next) => next());",
        "app.use(requireUser);",
        "app.use((req, res, next) => next());",
        "this.app.use((req, res, next) => next());",
        "router.use((req, res, next) => next());",
      ),
    ).toEqual(["app.use#1 1-1", "router.use#1 2-2", "app.use#2 4-4", "this.app.use#1 5-5", "router.use#2 6-6"]);
  });

  it.each<[string, string]>([
    ["an error handler", "app.use((err, req, res, next) => { res.end(); });"],
    ["an error handler with types", "app.use((err: Error, req: Request<A, B>, res: Response, next: NextFunction) => { res.end(); });"],
    ["an error handler with comparisons", "app.use((err, req, res = a < b || c, next = d > e) => { res.end(); });"],
    ["an error handler written as a function", "app.use(function (err, req, res, next) { res.end(); });"],
    ["one behind other code on its line", "if (debug) app.use((req, res, next) => next());"],
    ["one whose value is used", "const a = app.use((req, res, next) => next());"],
    ["a function that is called at once", "app.use(function () { return cors(); }());"],
    ["a function that is called with something", "app.use(function (req, res, next) { next(); }.call(this));"],
    ["one that goes on to nothing", "app.use((ctx) => { ctx.body = 1; });"],
    ["one that goes on to nothing, without brackets", "app.use(async ctx => { ctx.body = 1; });"],
    ["one that only takes the app", "app.use((app) => app.decorate('db', db));"],
    ["one without parameters", "app.use(() => { ready(); });"],
    ["a function with something else behind it", "app.use(function (req, res, next) { next(); }.wrap(this).bind(1));"],
  ])("gives %s a number, but takes it for no filter", (_, line) => {
    expect(read(line, "app.use((req, res, next) => next());")).toEqual(["app.use#1 1-1 no filter", "app.use#2 2-2"]);
  });

  it("a variable on another line than its `.use(` is no filter", () => {
    expect(read("app", "  .use((req, res, next) => next());")).toEqual(["app.use#1 1-2 no filter"]);
  });

  it.each<[string, string]>([
    ["a name", "app.use(requireUser);"],
    ["a call", "app.use(cors({ origin: () => true }));"],
    ["a path in front", "app.use('/a', (req, res, next) => next());"],
    ["a pattern in front", "app.use(/^\\/a/, (req, res, next) => next());"],
    ["a list", "app.use([(req, res, next) => next()]);"],
    ["a name in front", "app.use(requireUser, (req, res, next) => next());"],
    ["a wrapped function", "app.use(wrap((req, res, next) => next()));"],
    ["a function with a name", "app.use(function audit(req, res, next) { next(); });"],
    ["a function in brackets", "app.use(((req, res, next) => next()) as Handler);"],
    ["what a function returns", "app.use((debug ? a : b)((x) => x));"],
    ["a function with a type cast", "app.use(function (req, res, next) { next(); } as Handler);"],
    ["a function with a type check", "app.use(function (req, res, next) { next(); } satisfies Handler);"],
    ["a private member", "this.#app.use((req, res, next) => next());"],
    ["the member of another value", "server.app.use((req, res, next) => next());"],
    ["the member of a value that may be missing", "server?.app.use((req, res, next) => next());"],
    ["a chained call", "app.use(requireUser).use((req, res, next) => next());"],
    ["the result of a call", "getApp().use((req, res, next) => next());"],
    ["another method", "app.useAll((req, res, next) => next());"],
    ["a comment", "// app.use((req, res, next) => next());"],
    ["a comment over several lines", "/*\napp.use((req, res, next) => next());\n*/"],
    ["a template string", "const t = `\napp.use((req, res, next) => next());\n`;"],
    ["no argument", "app.use();"],
  ])("does not count %s", (_, text) => {
    expect(read(...text.split("\n"), "app.use((req, res, next) => next());")).toEqual([`app.use#1 ${text.split("\n").length + 1}-${text.split("\n").length + 1}`]);
  });

  it("finds nothing in a file that is not read for sure, or in another language", () => {
    const line = "app.use((req, res, next) => next());";
    expect(read(line, "const a = 'open;")).toEqual([]);
    expect(read(line, "if (a) {")).toEqual([]);
    expect(unnamedUses("src/App.kt", [line])).toEqual([]);
    expect(unnamedUses("./src/app.js", [line])).toHaveLength(1);
  });

  it("a parameter may be called async", () => {
    expect(argumentNames("a.ts", ["app.use(async => next(async));"], 1)).toBe("");
  });

  it("ends on any text", () => {
    for (const text of ["app.use(", "app.use((", "app.use(async", "app.use(function", "app.use(function (", "app.use((a) :", "app.use((a) : b", "app.use(a =>", "app.use((a) =>)", "app.use(function () )", ".use((a) => a)", "use((a) => a)"]) {
      expect(() => read(text)).not.toThrow();
      expect(() => argumentNames("a.ts", [text], 1)).not.toThrow();
    }
  });
});

describe("long lines (NFR)", () => {
  it.each<[string, string]>([
    ["a chain of choices", `app.use(${"a ? (b) : ".repeat(10_000)}c);`],
    ["functions in functions", `app.use(${"(a) => app.use(".repeat(2_000)}b${")".repeat(2_001)};`],
    ["many arguments", `app.use(${"(a, b) => a, ".repeat(40_000)}c);`],
    ["many statements", "app.use((a, b) => a);".repeat(20_000)],
    ["return types that do not end", `app.use(${"(a):<".repeat(20_000)}b);`],
    ["choices with comparisons", `app.use(${"a<b?(c):".repeat(20_000)}d);`],
    ["comparisons", `app.use((a = ${"b < c || ".repeat(20_000)}d) => a);`],
  ])("%s", (_, line) => {
    const start = performance.now();
    unnamedUses("a.ts", [line]);
    argumentNames("a.ts", [line], 1);
    expect(performance.now() - start).toBeLessThan(2_000);
  });
});

describe("the names a `.use(` line may be searched for (R337)", () => {
  const names = (...lines: string[]): string | null => argumentNames("src/app.ts", lines, 1);

  it.each<[string, string, string[], string[]]>([
    ["an unnamed function", "router.use((req, res, next) => {", ["router", "use", "req", "res", "next"], []],
    ["a path in front", "router.use('/a', (req, res, next) => audit(req, next));", ["req", "next", "audit"], []],
    ["a wrapped function", "router.use(wrap(async (req, res, next) => {", ["req", "next"], ["wrap"]],
    ["a function with a name", "router.use(function audit(req, res, next) {", ["req", "next", "function"], ["audit"]],
    ["names around it", "router.use(requireUser, (req, res, next) => next(), auth.requireAdmin);", ["next"], ["requireUser", "requireAdmin"]],
    ["a call with options", "router.use(requireUser({ role: (r) => r.id }));", ["r", "id", "role"], ["requireUser"]],
    ["one parameter without brackets", "router.use(ctx => ctx.next());", ["ctx", "next"], []],
    ["a choice between functions", "router.use(a ? (b) : c ? auth : (d) => d);", ["d"], ["b", "auth"]],
    ["what `new` makes", "router.use(new Guard().run);", ["Guard"], ["run"]],
    ["texts", "router.use(only('audit'), limit({ name: 'guard' }));", ["audit", "guard"], ["only", "limit"]],
    ["a method in an object", "router.use(wrap({ handle(req, res, next) { next(); } }));", ["req", "next", "handle"], ["wrap"]],
    ["a method with a type", "router.use(wrap({ handle(req): void { req.next(); } }, a ? b(c) : d));", ["req", "next", "handle", "c"], ["wrap", "b", "d"]],
  ])("%s", (_, line, absent, present) => {
    const closed = line.endsWith("{") ? [line, "  next();", line.includes("wrap(") ? "}));" : "});"] : [line];
    const words = names(...closed)!.split(/[^\w$]+/);
    for (const name of absent) expect(words).not.toContain(name);
    for (const name of present) expect(words).toContain(name);
  });

  it("is null for a line that begins no `.use(` statement", () => {
    expect(names("router.get('/a', requireUser);")).toBeNull();
    expect(names("export const requireUser = (req, res, next) => next();")).toBeNull();
    expect(names("")).toBeNull();
  });

  it("a line that is no code has no names", () => {
    const code = ["/*", "router.use(audit);", "*/", "router.use(requireUser);", "const t = `", "router.use(audit);", "router.use(audit` + b(c);"];
    expect([2, 4, 6, 7].map((line) => argumentNames("src/app.ts", code, line))).toEqual(["", "requireUser", "", ""]);
  });

  it("without sure tokens a line with a function has no names, and one without keeps its text", () => {
    expect(names("router.use((req, res, next) => {", "  const a = 'open;")).toBe("");
    expect(names("router.use(function (req, res, next) {", "  const a = 'open;")).toBe("");
    expect(names("router.use(requireUser);", "const a = 'open;")).toContain("requireUser");
  });
});
