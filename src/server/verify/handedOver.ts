import { afterTypes, argumentsOf, isMark, isWord, readAnnotation, type Language, type Scan, type Token } from "./codeScan";
import { functionAt, methodEnd, parameterCount, parametersOf, textOf } from "./functionAt";
import { functionOf, isErrorHandlerIn } from "./functions";
import { madeIn, wordsOf } from "./scopes";
import { wordsOf as partsOf } from "./sendCalls";
import { holdsOnlyTexts } from "./statementReader";
import { isInTypes } from "./typeSpans";
import { isDot } from "./useOrder";

// R337, R407 (R-1): which names of a registration are its handler, and which its filters. Only a name in a place that is known
// to be the one or the other counts: what is not understood names nothing.

interface Range {
  start: number;
  end: number;
}

/** What a file makes of its names that sound like none of a function: one, a value, or null when it does not tell. */
const madeNames = new WeakMap<Scan, Map<string, "function" | "value" | null>>();

function madeAs(scan: Scan, name: string): "function" | "value" | null {
  const known = madeNames.get(scan) ?? new Map<string, "function" | "value" | null>();
  madeNames.set(scan, known);
  const before = known.get(name);
  if (before !== undefined) return before;
  const { tokens } = scan;
  const own = wordsOf(scan, name);
  const isValue = own.some((i) => isMark(tokens[i + 1], "=") && (isMark(tokens[i + 2], "{") || isMark(tokens[i + 2], "[") || tokens[i + 2]?.kind === "string"));
  const made = own.some((i) => functionOf(scan, i) !== null) ? "function" : isValue ? "value" : null;
  known.set(name, made);
  return made;
}

/** Whether a name is none of a function in the file: `LIMIT`, `options`, `5`. */
export function namesNoFunction(scan: Scan, name: string): boolean {
  if (!NO_FUNCTION.test(name)) return false;
  const made = madeAs(scan, name);
  return made === null ? !HANDLES_SETTINGS.test(name) : made === "value";
}

/** The keys of the objects of a file whose value is a text, a number or the like, as `cfg.guard`. */
const settings = new WeakMap<Scan, Set<string>>();

function settingsOf(scan: Scan): Set<string> {
  let known = settings.get(scan);
  if (known === undefined) {
    known = new Set();
    const { tokens, pair } = scan;
    for (let i = 0; i < tokens.length; i++) {
      if (!isWord(tokens[i]) || isDot(tokens[i - 1]) || !isMark(tokens[i + 1], "=") || !isMark(tokens[i + 2], "{") || pair[i + 2] === -1) continue;
      for (const { start, end } of argumentsOf(scan, i + 2)) if (isMark(tokens[start + 1], ":") && holdsOnlyTexts(scan, start + 2, end)) known.add(`${tokens[i]!.text}.${tokens[start]!.text}`);
    }
    settings.set(scan, known);
  }
  return known;
}

/** Keys that hold what runs for a registration. */
export const HANDLER_KEYS = new Set([
  ...["handler", "handlers", "handle", "controller", "run", "action", "callback", "cb", "fn", "func", "function", "execute", "exec", "process", "processor", "perform", "invoke", "work"],
  ...["job", "task", "worker", "consumer", "consume", "listener", "listen", "reducer", "effect", "resolve", "resolver", "query", "mutation", "uses"],
  ...["onMessage", "onEvent", "onTick", "eachMessage", "eachBatch", "handleMessage", "handleMessageBatch", "requestHandler", "routeHandler"],
  ...["component", "Component", "components", "element", "render", "view", "page", "screen", "lazy", "getComponent", "loadComponent"],
]);
/** Those of a route: its `query` is what the request holds. */
export const ROUTE_KEYS = new Set([...HANDLER_KEYS].filter((k) => k !== "query" && k !== "mutation"));
/** Calls behind a registration that take what runs for it. */
export const HANDLER_CALLS = new Set([...HANDLER_KEYS, "subscription", "to", "do", "implement"]);
/** Keys that hold what a request passes in front of the handler. */
const FILTER_KEYS = new Set(["pre", "preHandler", "preHandlers", "preValidation", "preParsing", "onRequest", "beforeHandler", "beforeHandle", "beforeEnter", "before", "use", "middleware", "middlewares", "guard", "guards", "canActivate"]);
/** Keys of an object of options that may hold those. */
const OPTIONS = new Set(["options", "opts", "config", "hooks"]);
/** Calls whose arguments are filters or a handler, put together or changed. */
const WRAPS = /^(?:compose\w*|chain|pipe(?:line)?|flow|combine\w*|sequence|series|wrap\w*|async\w*|catch\w*|unless|some|every)$/i;
/** Of those the ones that put several together: the last of them is the handler. */
const JOINS = /^(?:compose\w*|chain|pipe(?:line)?|flow|combine\w*|sequence|series)$/i;
/** A call around a handler that is a filter itself: `withAuth(list)`. */
const WITH = /^with[A-Z_]/;
/** Annotations that take filters, and those of a parameter, which take pipes. */
const FILTER_ANNOTATIONS = /^(?:Use(?:Guards?|Interceptors?|Pipes?|Before|Middlewares?)?|Guards?|Middlewares?|Before|Interceptors?)$/;
const PARAMETERS = /^(?:Body|Param|Query|Headers?|Cookies?|Session|Request(?:Param|Body|Header)|UploadedFiles?)$/;
/** Annotations that say of themselves that they check a request: `@Auth()`, `@RequireAdmin()`. */
const CHECKS = /^(?!(?:Skip|No|Public|Disable|Ignore|Allow|Without|Un)[A-Z])\w*(?:Auth|Guard|Role|Permission|Limit|Throttl|Valid|Csrf|Secur|Protect|Requir|Check|Verif|Polic|Scope|Admin|Session)\w*$/;
/** Names of an argument that is none of a function: `LIMIT`, `options`, `5`. */
const NO_FUNCTION = /^(?:\d.*|true|false|null|undefined|[A-Z][A-Z0-9_]+|(?:\w*_)?(?:opts?|options?|config|settings|schema|params)|\w+(?:Opts|Options|Config|Settings|Schema))$/;
/** Of those the ones that are none whatever the file says. */
const NEVER_FUNCTION = /^(?:\d.*|true|false|null|undefined|[A-Z][A-Z0-9_]+)$/;
/** Of those the ones that say that they do something with settings: `getSettings`. */
const HANDLES_SETTINGS = /^(?:get|fetch|load|read|show|list|find|save|store|create|add|update|set|reset|change|edit|patch|put|remove|delete|clear|handle)(?:[A-Z]\w*)?(?:Opts|Options|Config|Settings)$/;
/** Names of a function that is called for errors: `onError`, `errorHandler`, `handleErrors`. */
const FOR_ERRORS = /^(?:on|handle|catch|send|report)?(?:err|errors?)(?:Handler|Middleware)?$/i;
/** The same with a word in front that says of which errors: `globalErrorHandler`. */
const FOR_ALL_ERRORS = /^(?:global|default|common|custom|central(?:ized)?|api|app|express|http|base|main|generic|shared|root|async)Err(?:or)?s?(?:Handler|Middleware)$/i;
/** Names of one that may just as well handle a request: `app.post("/errors", guard, logError)`. */
const MAY_BE_FOR_ERRORS = /^(?:log|render|track|capture)Err(?:or)?s?(?:Handler|Middleware)?$/i;
/** Of those the ones of a call around the handler: `catchErrors(list)`. */
const CATCHES = /^catch(?:err|errors?)$/i;
/** The words that a name begins with, and those anywhere in one, that say that such a call tells the errors to it: `catchErrors(reportTo)`, `catchErrors(sentryClient)`. */
const TELLS = new Set(["report", "notify", "capture", "track", "on"]);
const SERVICES = ["sentry", "bugsnag", "rollbar", "airbrake", "honeybadger", "raygun", "newrelic", "datadog", "winston", "pino", "telemetry", "console"];
const TOLD = new Set([...["log", "logs", "logger", "logging", "reporter", "tracker", "notifier", ...SERVICES], ...["err", "errs", "error", "errors", "onerror", "exception", "exceptions", "failure", "failures"]]);
/** The words of what errors are told to whatever is called of it: `reporter.send`, `errorService.handle`, but not `errors.list`, `trackerController.list`. */
const HEARS = new Set(["log", "logger", "reporter", "tracker", "notifier", "error", "exception", ...SERVICES]);
const HANDLES_REQUESTS = /(?:Controller|Router|Routes)$/i;
/** Members that tell even those something: `trackerRouter.push`, but not `trackerController.oneById`. */
const TELLS_IT = /^(?:send|push|write|handle|emit|add|publish|post|call|run|apply|dispatch|process|on)(?![a-z])/;
/** Names of what gives the logs, and is told nothing: `listLogs`. */
const GIVES_LOGS = /^(?:get|fetch|load|read|show|list|find|search|query|download|export|delete|clear)\w*Logs$/;
/** The first parameter of a function that handles a request, and that of one that gets an answer. */
const IS_REQUEST = /^_?(?:req|request|ctx|context|c|r)$/i;
const IS_RESPONSE = /^_?(?:res|resp|response|reply)$/i;
/** Words of a type or a name that is of an error: `FastifyError`, `ErrorContext`. */
const IN_ERRORS = new Set(["err", "error", "errors", "exception", "exceptions"]);
/** What else a function for requests takes beside the request and the response. */
const IS_NEXT = /^_*(?:next|done|h|cb|callback|_)?$/i;
const IS_ERROR = /^_?(?:e|er|err|error|ex|exc|exception|cause|reason|thrown|failure)$|(?:^|[a-z\d])(?:Err|Error|Exception)$/;
const namesError = (t: Token | undefined): boolean => t?.kind === "word" && IS_ERROR.test(t.text);
/** A handler that a text names: `"OrderController.show"`, `"orders#show"`. */
const NAMED_IN_TEXT = /^[\w$]+(?:[.@#:][\w$]+)+$/;
/** Words in front of a bracket that is no call. */
const NO_CALL = new Set(["if", "for", "while", "switch", "catch", "return", "function", "await", "typeof", "with", "in", "of", "case", "when", "async", "synchronized", "super", "import", "require", "throw", "yield", "void", "do", "else", "try", "fun"]);

/** The most values in one another that are read. */
const MAX_DEPTH = 20;

/** The entries between two tokens, parted by commas. */
function entriesOf({ tokens, pair }: Scan, { start, end }: Range): Range[] {
  const out: Range[] = [];
  let from = start;
  for (let i = start; i <= end; i++) {
    if (i < end && tokens[i]!.kind === "open") i = pair[i]!;
    else if (i >= end || isMark(tokens[i], ",") || isMark(tokens[i], ";")) {
      if (Math.min(i, end) > from) out.push({ start: from, end: Math.min(i, end) });
      from = i + 1;
    }
  }
  return out;
}

/** A name in a value, and the bracket of the call of it that gives the value; -1 when the name itself does. */
interface Named {
  name: number;
  call: number;
}

export class HandedOver {
  /** `file` is the file around the tokens, or what is read of it. `isCode` tells which tokens may name something, and `own` is the name of the start point, which is none of a handler. `keys` are those that hold a handler. */
  constructor(
    private readonly scan: Scan,
    private readonly language: Language,
    private readonly file: Scan,
    private readonly isCode: (t: Token) => boolean = () => true,
    private readonly own?: string,
    private readonly keys: Set<string> = HANDLER_KEYS,
  ) {}

  /** The names of what runs for a start point that is registered by the tokens of a range. With `runs` they are statements. */
  handlers(range: Range, { isEndpoint, runs }: { isEndpoint: boolean; runs?: boolean }): string {
    if (runs === true) return this.called(range).join("\n");
    if (this.isElement(range.start)) return this.elements(range).join("\n");
    const entries = entriesOf(this.scan, range);
    if (entries.some((e) => this.keyOf(e) !== null)) return this.handlersInObject(entries).join("\n");
    const { at } = this.handlerAmong(entries, isEndpoint);
    return at === -1 ? "" : this.handler(entries[at]!).join("\n");
  }

  /** The names of the filters among them. */
  filters(range: Range, { isEndpoint, runs }: { isEndpoint: boolean; runs?: boolean }): string {
    if (runs === true || this.isElement(range.start)) return "";
    const entries = entriesOf(this.scan, range);
    if (entries.some((e) => this.keyOf(e) !== null)) return this.filtersInObject(entries).join("\n");
    const { at, first } = this.handlerAmong(entries, isEndpoint);
    if (first === -1) return "";
    return entries.flatMap((e, i) => (i < first ? (this.isOwn(e) ? [] : this.filter(e)) : i === at ? this.filtersAround(e) : this.objectsIn(e))).join("\n");
  }

  /** The names that the arguments of a `.use(` give, all of which are filters. */
  used(range: Range): string {
    const entries = entriesOf(this.scan, range);
    // `app.use(PATH, guard)`
    const isPath = entries.length > 1 && entries[0]!.end === entries[0]!.start + 1 && this.isNoFunction(this.scan.tokens[entries[0]!.start]!.text);
    return entries.slice(isPath ? 1 : 0).flatMap((e) => [...this.filter(e), ...this.sidesOf(e).flatMap((v) => (this.isWhole(v, "{") ? this.valuesOf(argumentsOf(this.scan, v.start), this.keys, (h) => this.filter(h)) : []))]).join("\n");
  }

  /** The handler that a call behind the registration takes: `.handler(run)`. */
  behind(name: string, args: Range): string {
    return HANDLER_CALLS.has(name) ? this.handlers(args, { isEndpoint: true }) : "";
  }

  /** The name of the function, or the class, whose head stands between two tokens. */
  declared({ start, end }: Range): string {
    const { tokens, pair } = this.scan;
    let name = -1;
    for (let i = start; i < end; i++) {
      const annotation = readAnnotation(this.scan, i);
      if (annotation !== null) i = annotation.end - 1;
      else if (isMark(tokens[i], "(")) break;
      else if (isMark(tokens[i], "=") || isMark(tokens[i], ":") || isWord(tokens[i], "extends") || isWord(tokens[i], "implements")) break;
      else if (isMark(tokens[i], "<")) i = Math.max(i, afterTypes(tokens, i) - 1);
      else if (tokens[i]!.kind === "open") i = pair[i]!;
      else if (tokens[i]!.kind === "word") name = i;
    }
    return name === -1 ? "" : this.nameAt(name).join("");
  }

  /** The filters of the annotations between two tokens: what `@UseGuards(auth)` takes, and `@Auth()` itself. */
  filtersInAnnotations({ start, end }: Range): string {
    const out: string[] = [];
    for (let i = start; i < end; i++) {
      const annotation = readAnnotation(this.scan, i);
      if (annotation === null) continue;
      const { name, open } = annotation;
      if (CHECKS.test(name)) out.push(name);
      if (open !== -1 && (FILTER_ANNOTATIONS.test(name) || PARAMETERS.test(name))) out.push(...argumentsOf(this.scan, open).flatMap((a) => this.filter(a)));
      i = annotation.end - 1;
    }
    return out.join("\n");
  }

  private nameAt(i: number): string[] {
    const { tokens } = this.scan;
    const t = tokens[i]!;
    const isSetting = isDot(tokens[i - 1]) && isWord(tokens[i - 2]) && !isDot(tokens[i - 3]) && settingsOf(this.file).has(`${tokens[i - 2]!.text}.${t.text}`);
    // `this.#guard`
    return isSetting || !this.isCode(t) ? [] : [isMark(tokens[i - 1], "#") ? `#${t.text}` : t.text];
  }

  private isWhole({ start, end }: Range, open: string): boolean {
    return isMark(this.scan.tokens[start], open) && this.scan.pair[start] === end - 1;
  }

  /** Whether an element of JSX begins at `i`, and no cast: `<Checkout />`, `<Private>{…}</Private>`, not `<Handler>run`. */
  private isElement(i: number): boolean {
    const { tokens } = this.scan;
    if (this.language !== "js" || !isMark(tokens[i], "<")) return false;
    if (isMark(tokens[i + 1], ">")) return true;
    if (!isWord(tokens[i + 1])) return false;
    const next = tokens[afterTypes(tokens, i)];
    return next === undefined || !(isWord(next) || isMark(next, "("));
  }

  /** The key of an entry and where its value begins: `a: b`, `"a": b`, in Kotlin `a = b`. */
  private keyOf({ start, end }: Range): { key: string; value: Range } | null {
    const { tokens } = this.scan;
    const t = tokens[start]!;
    const isKey = (t.kind === "word" || t.kind === "string") && ((isMark(tokens[start + 1], ":") && !isMark(tokens[start + 2], ":")) || (this.language === "kotlin" && isMark(tokens[start + 1], "=")));
    return isKey ? { key: t.text, value: { start: Math.min(start + 2, end), end } } : null;
  }

  /** What the values of the keys give: also `run(m) { … }` and `{ run }`. */
  private valuesOf(entries: Range[], keys: Set<string>, read: (value: Range) => string[]): string[] {
    const { tokens, pair } = this.scan;
    return entries.flatMap((e) => {
      const own = this.keyOf(e);
      if (own !== null) return keys.has(own.key) ? read(own.value) : [];
      const name = isWord(tokens[e.start], "async") ? e.start + 1 : e.start;
      if (name >= e.end || !isWord(tokens[name]) || !keys.has(tokens[name]!.text)) return [];
      if (name === e.end - 1) return this.nameAt(name);
      const close = this.language === "js" ? methodEnd(this.scan, name) : -1;
      return close !== -1 && keys === this.keys ? this.called({ start: pair[close]! + 1, end: close }) : [];
    });
  }

  /** The handlers in an object: the values of their keys, also in its options (`{ options: { handler: run } }`). */
  private handlersInObject(entries: Range[], depth = 0): string[] {
    const inner = entries.flatMap((e) => {
      const own = this.keyOf(e);
      return own !== null && depth < MAX_DEPTH && OPTIONS.has(own.key) && this.isWhole(own.value, "{") ? this.handlersInObject(argumentsOf(this.scan, own.value.start), depth + 1) : [];
    });
    return [...this.valuesOf(entries, this.keys, (v) => this.handler(v, depth + 1)), ...inner];
  }

  private filtersInObject(entries: Range[], depth = 0): string[] {
    const inner = entries.flatMap((e) => {
      const own = this.keyOf(e);
      if (own === null || depth > MAX_DEPTH || !(OPTIONS.has(own.key) || this.keys.has(own.key))) return [];
      if (OPTIONS.has(own.key)) return this.isWhole(own.value, "{") ? this.filtersInObject(argumentsOf(this.scan, own.value.start), depth + 1) : [];
      return this.filtersAround(own.value, depth + 1);
    });
    return [...this.valuesOf(entries, FILTER_KEYS, (v) => this.filter(v)), ...inner];
  }

  /** The filters that the options in a value hold. */
  private objectsIn(value: Range): string[] {
    return this.sidesOf(value).flatMap((v) => (this.isWhole(v, "{") ? this.filtersInObject(argumentsOf(this.scan, v.start)) : []));
  }

  /**
   * Which of the arguments is the handler: the last one of an endpoint, and the first one behind a name; -1 when none is known
   * to be. `first` is the first one that may be it, in front of which all are filters.
   */
  private handlerAmong(entries: Range[], isEndpoint: boolean): { at: number; first: number } {
    const may = entries.map((e, i) => this.mayHandle(e, i > 0 || entries.length === 1) && (isEndpoint || !this.asksFor(e)));
    if (isEndpoint) {
      // R402: behind the handler a function for errors may stand.
      const forErrors = entries.map((e) => this.isForErrors(e));
      const own = [...may.keys()].filter((i) => may[i]! && forErrors[i] !== true);
      const last = own.pop();
      if (last === undefined) return { at: may.lastIndexOf(true), first: may.lastIndexOf(true) };
      // R415: when something else stands behind it, that may be the handler.
      if (!entries.slice(last + 1).every((e, i) => forErrors[last + 1 + i] === true || this.isWhole(e, "{"))) return { at: -1, first: -1 };
      // R501: when that is not known of the last one, the one in front of it may be the handler.
      let first = last;
      while (forErrors[first] === null && own.length > 0) first = own.pop()!;
      return { at: first === last ? last : -1, first };
    }
    const at = may.indexOf(true);
    // `on(paid, run)`: the first name is that of the start point.
    const isSaid = at === -1 || !this.isOwn(entries[at]!) || entries.slice(0, at).some((e) => this.scan.tokens[e.start]!.text === this.own);
    const own = isSaid ? at : Math.max(at, may.indexOf(true, at + 1));
    return { at: own, first: own };
  }

  /**
   * Whether an argument is a function for errors: one with four parameters, or a name that says so. R501: a call with such a
   * name that takes a function may be one (`errorHandler(logger)`) or hold the handler (`handleErrors(list)`): then it is null.
   */
  private isForErrors({ start, end }: Range): boolean | null {
    const { tokens, pair } = this.scan;
    const fn = functionAt(this.scan, start);
    if (fn !== null) return parameterCount(this.scan, fn.open) === 4;
    // `(handleErrors(list))`, `new ErrorHandler(list)`
    if (isMark(tokens[start], "(") && pair[start] === end - 1) return this.isForErrors({ start: start + 1, end: end - 1 });
    const first = isWord(tokens[start], "new") ? start + 1 : start;
    if (!isWord(tokens[first])) return false;
    let { text } = tokens[first]!;
    let at = first + 1;
    // `utils.handleErrors(list)`, `utils["handleErrors"](list)`, `handleErrors?.(list)`
    while (at + 1 < end && ((isDot(tokens[at]) && isWord(tokens[at + 1])) || (isMark(tokens[at], "[") && tokens[at + 1]!.kind === "string"))) {
      text = tokens[at + 1]!.text;
      at = isMark(tokens[at], "[") ? pair[at]! + 1 : at + 2;
    }
    if (isMark(tokens[at], "?.")) at++;
    const isCall = at < end && isMark(tokens[at], "(");
    if (at !== end && !isCall) return false;
    if (at === start + 1 && isErrorHandlerIn(this.file, text)) return true;
    const mayHandle = MAY_BE_FOR_ERRORS.test(text);
    if (!mayHandle && !FOR_ERRORS.test(text) && !FOR_ALL_ERRORS.test(text)) return false;
    const made = at === start + 1 && !isCall ? this.madeForRequests(text) : false;
    if (!isCall) return made === true ? false : mayHandle || made === null ? null : true;
    let open = at;
    // `catchErrors({ log })(list)`
    while (pair[open]! + 1 < end && isMark(tokens[pair[open]! + 1], "(")) open = pair[open]! + 1;
    const taken = argumentsOf(this.scan, open).filter((a) => this.mayHandle(a, false));
    if (taken.length === 0) return true;
    return /^async/i.test(text) || (CATCHES.test(text) && !taken.some((a) => this.tellsErrors(a))) ? false : null;
  }

  /** Whether the file makes the name a function that takes a request: `async function logError(req, res) {`. False when it is one for errors by all that the file says, null when that is not known. */
  private madeForRequests(name: string): boolean | null {
    const { tokens } = this.file;
    const own = wordsOf(this.file, name);
    // `function logError(req: Request): void;` above the one with a body
    const made = own.filter((i) => (madeIn(this.file, i) ?? null) !== null && !(isWord(tokens[i - 1], "function") && functionOf(this.file, i) === null));
    const taken = made.map((i) => {
      const fn = functionOf(this.file, i);
      return fn === null ? "errors" : this.takenBy(this.file, fn.open);
    });
    const isImported = own.some((i) => this.isImported(i));
    if (taken.includes("request")) return !isImported && taken.every((t) => t === "request") ? true : null;
    return !isImported && taken.includes(null) ? null : false;
  }

  /** `import { onError } from "./errors"`, `import onError, { log } from "./errors"` */
  private isImported(i: number): boolean {
    const { tokens, parent } = this.file;
    let at = parent[i] !== -1 && isMark(tokens[parent[i]!], "{") ? parent[i]! : i;
    if (parent[at] !== -1) return false;
    while (["type", "as"].some((w) => isWord(tokens[at - 1], w)) || isMark(tokens[at - 1], ",") || isMark(tokens[at - 1], "*") || (isWord(tokens[at - 1]) && isMark(tokens[at], ","))) at--;
    return isWord(tokens[at - 1], "import");
  }

  /** What the function whose parameters begin at `open` takes by their names: `(req, res)`, `(err) =>`. One that takes only a `ctx` may be either: `onError(ctx) { log(ctx.error); }`. */
  private takenBy(scan: Scan, open: number): "request" | "errors" | null {
    const { tokens } = scan;
    const own = parametersOf(scan, open);
    const isPlain = (p: Range): boolean => isWord(tokens[p.start]);
    const at = own.findIndex((p) => isPlain(p) && IS_REQUEST.test(tokens[p.start]!.text));
    if (at > 0 || own.some((p, n) => n !== at && (isPlain(p) || own.length === 1) && this.isError(scan, p))) return "errors";
    // `(req, res, { error })`, `(req, res, problem: Readonly<Error>)` and `(ctx: ErrorContext, next)` do not tell, `(req, { params })` and `(req, res: Response<Page | ApiError>)` do.
    const isBeside = ({ start }: Range): boolean => IS_RESPONSE.test(tokens[start]!.text) || IS_NEXT.test(tokens[start]!.text) || (isMark(tokens[start], "{") && isWord(tokens[start + 1], "params"));
    const isKnown = own.every((p, n) => (n === 0 || isBeside(p)) && !tokens.slice(p.start, p.end).some((t, k) => t.kind === "word" && !isInTypes(scan, p.start + k) && partsOf(t.text).some((w) => IN_ERRORS.has(w))));
    if (at === 0) return isKnown && (own.length > 1 || /^_?req/i.test(tokens[own[0]!.start]!.text)) ? "request" : null;
    return own.length > 0 && IS_RESPONSE.test(tokens[own[0]!.start]!.text) ? "errors" : null;
  }

  /** Whether a parameter is an error by its name or type, or holds one: `err`, `thrown: Error`, `{ error }`. */
  private isError({ tokens, pair }: Scan, { start }: Range): boolean {
    if (tokens[start]!.kind === "open") return tokens.slice(start, pair[start]!).some(namesError);
    const colon = isMark(tokens[start + 1], "?") ? start + 2 : start + 1;
    return namesError(tokens[start]) || (isMark(tokens[colon], ":") && namesError(tokens[colon + 1]));
  }

  /** Whether an argument is what errors are told to: a name that says so, or a function that takes one. */
  private tellsErrors({ start, end }: Range): boolean {
    const { tokens, pair } = this.scan;
    const fn = functionAt(this.scan, start);
    if (fn !== null) return parametersOf(this.scan, fn.open).some((p) => this.isError(this.scan, p));
    if (isMark(tokens[start], "[")) return argumentsOf(this.scan, start).some((a) => this.tellsErrors(a));
    const names: string[] = [];
    for (let i = start; i < end; i = tokens[i]!.kind === "open" ? pair[i]! + 1 : i + 1) if (isWord(tokens[i]) && !(isWord(tokens[i], "bind") && isDot(tokens[i - 1]))) names.push(tokens[i]!.text);
    const last = names.pop() ?? "";
    const words = partsOf(last);
    return TELLS.has(words[0] ?? "") || (words.some((w) => TOLD.has(w)) && !GIVES_LOGS.test(last)) || names.some((n) => (!HANDLES_REQUESTS.test(n) || TELLS_IT.test(last)) && partsOf(n).some((w) => HEARS.has(w)));
  }

  /** Whether an argument only asks for the name: `(a) => a.type === "paid"`. */
  private asksFor({ start, end }: Range): boolean {
    const { tokens } = this.scan;
    const arrow = tokens.findIndex((t, i) => i > start && i < end && isMark(t, "=>"));
    const asked = arrow === -1 ? [] : tokens.slice(arrow + 1, end);
    return asked.some((t) => t.text === this.own) && asked.every((t) => t.kind !== "open");
  }

  /** Whether an argument is made of names, with that of the start point among them: `paid`, `actions.paid.done`. */
  private isOwn({ start, end }: Range): boolean {
    const own = this.scan.tokens.slice(start, end);
    return own.every((t) => isWord(t) || isDot(t)) && own.some((t) => t.text === this.own);
  }

  private mayHandle(value: Range, isText: boolean): boolean {
    const { tokens } = this.scan;
    return this.sidesOf(value).some((v) => {
      if (this.bodyOf(v) !== null || this.isElement(v.start)) return true;
      if (tokens[v.start]!.kind === "string" && v.end === v.start + 1) return isText && this.isNameText(tokens[v.start]!);
      if (this.isWhole(v, "[")) return argumentsOf(this.scan, v.start).slice(-1).some((last) => this.mayHandle(last, false));
      if (this.isWhole(v, "{")) return argumentsOf(this.scan, v.start).some((e) => this.keys.has(this.keyOf(e)?.key ?? tokens[isWord(tokens[e.start], "async") ? e.start + 1 : e.start]!.text));
      const named = this.namedIn(v);
      return named !== null && (named.call !== -1 || !this.isNoFunction(tokens[named.name]!.text));
    });
  }

  /** Whether a name is none of a function: it says so, and the file does not define one with it. */
  private isNoFunction(name: string): boolean {
    return namesNoFunction(this.file, name);
  }

  /** R505: whether an argument is a name that only sounds like that of a setting, and may be one of a function: `options`, `listOptions`, not `LIMIT`. */
  private maySet(value: Range): boolean {
    return this.sidesOf(value).some((v) => {
      const named = this.bodyOf(v) === null ? this.namedIn(v) : null;
      if (named === null) return false;
      const name = this.scan.tokens[named.name]!.text;
      return NO_FUNCTION.test(name) && !NEVER_FUNCTION.test(name) && madeAs(this.file, name) === null;
    });
  }

  private isNameText(t: Token): boolean {
    return this.isCode(t) && t.whole === undefined && NAMED_IN_TEXT.test(t.text) && t.text !== this.own;
  }

  /** What a value may be: without what only casts it or waits for it, and both sides of a choice. */
  private sidesOf(value: Range, depth = 0): Range[] {
    const { tokens, pair } = this.scan;
    let { start, end } = value;
    for (;;) {
      if (start >= end || depth > MAX_DEPTH) return [];
      const [first, last] = [tokens[start]!, tokens[end - 1]!];
      if (isMark(last, ";") || isMark(last, "!")) end--;
      else if (isMark(first, ".") || (isWord(first) && ["await", "new", "yield"].includes(first.text) && start + 1 < end)) start++;
      else if (functionAt(this.scan, start) !== null || this.isElement(start)) return [{ start, end }];
      else if (isMark(first, "<")) start = Math.max(start + 1, afterTypes(tokens, start));
      else if (isMark(first, "(") && pair[start] === end - 1) [start, end] = [start + 1, end - 1];
      else break;
    }
    if (this.arrowOf({ start, end }) !== -1) return [{ start, end }];
    const parts = (at: number, behind: number, to: number): Range[] => [...this.sidesOf({ start: at, end: behind }, depth + 1), ...this.sidesOf({ start: behind + 1, end: to }, depth + 1)];
    for (let i = start; i < end; i++) {
      if (tokens[i]!.kind === "open") i = pair[i]!;
      else if (i > start && (isWord(tokens[i], "as") || isWord(tokens[i], "satisfies"))) return this.sidesOf({ start, end: i }, depth + 1);
      else if (isMark(tokens[i], "??") || isMark(tokens[i], "||")) return parts(start, i, end);
      else if (isMark(tokens[i], "&&")) return this.sidesOf({ start: i + 1, end }, depth + 1);
      else if (isMark(tokens[i], "?")) {
        let colon = i + 1;
        for (let open = 0; colon < end && !(isMark(tokens[colon], ":") && open-- === 0); colon = tokens[colon]!.kind === "open" ? pair[colon]! + 1 : colon + 1) if (isMark(tokens[colon], "?")) open++;
        return colon < end ? parts(i + 1, colon, end) : [];
      }
    }
    return [{ start, end }];
  }

  /** The `->` of a lambda in Java, of `a -> b` or `(a, b) -> c`; -1 for another value. */
  private arrowOf({ start, end }: Range): number {
    const { tokens, pair } = this.scan;
    const at = isMark(tokens[start], "(") ? pair[start]! + 1 : start + 1;
    return this.language !== "js" && at < end && isMark(tokens[at], "->") ? at : -1;
  }

  /** The body of a function that is written there, and its name. */
  private bodyOf(value: Range): { name: number | null; body: Range } | null {
    const { tokens } = this.scan;
    const { start, end } = value;
    const fn = functionAt(this.scan, start);
    if (fn !== null) return { name: fn.name, body: { start: fn.body, end: Math.min(fn.end, end) } };
    const arrow = this.arrowOf(value);
    if (arrow !== -1) return { name: null, body: { start: arrow + 1, end } };
    if (this.language !== "kotlin" || !this.isWhole(value, "{")) return null;
    const inner = isWord(tokens[start + 1]) && isMark(tokens[start + 2], "->") ? start + 3 : start + 1;
    return { name: null, body: { start: inner, end: end - 1 } };
  }

  /** The name that a value is or is made by: `list`, `orders.list`, `this::ship`, `auth({ … })`, `handlers["list"]`; null for one that is not read. */
  private namedIn({ start, end }: Range): Named | null {
    const { tokens, pair } = this.scan;
    let now: Named = { name: -1, call: -1 };
    let before = now;
    let i = start;
    if (isMark(tokens[i], "(")) i = pair[i]! + 1;
    else if (isWord(tokens[i])) now = { name: i++, call: -1 };
    else if (!isMark(tokens[i], ":")) return null;
    while (i < end) {
      const t = tokens[i]!;
      const isColons = isMark(t, ":") && isMark(tokens[i + 1], ":");
      if (isDot(t) || isColons) {
        i += isColons ? 2 : 1;
        if (isMark(tokens[i], "#")) i++;
        if (tokens[i]?.kind === "open") continue; // `a?.(b)`
        if (i >= end || !isWord(tokens[i])) return null;
        // `Orders.class`
        if (!isWord(tokens[i], "class")) {
          before = now;
          now = { name: i, call: -1 };
        }
        i++;
      } else if (isMark(t, "!")) i++;
      else if (isMark(t, "<") && afterTypes(tokens, i) > i) i = afterTypes(tokens, i);
      else if (isMark(t, "(")) {
        now = isWord(tokens[now.name], "bind") && isDot(tokens[now.name - 1]) ? before : { name: now.name, call: i };
        i = pair[i]! + 1;
      } else if (isMark(t, "[")) {
        if (pair[i] === i + 2 && tokens[i + 1]!.kind === "string") now = { name: i + 1, call: -1 };
        else now = { name: now.name, call: -1 };
        i = pair[i]! + 1;
      } else return null;
    }
    return now.name === -1 ? null : now;
  }

  /** The names of the handler that a value is, or that a call in it takes or makes. */
  private handler(value: Range, depth = 0): string[] {
    const { tokens } = this.scan;
    if (depth > MAX_DEPTH) return [];
    return this.sidesOf(value).flatMap((v) => {
      const fn = this.bodyOf(v);
      if (fn !== null) return [...(fn.name === null ? [] : this.nameAt(fn.name)), ...this.called(fn.body)];
      if (this.isElement(v.start)) return this.elements(v);
      const first = tokens[v.start]!;
      if (first.kind === "string") return v.end === v.start + 1 && this.isNameText(first) ? [textOf(tokens, v.start, v.end)] : [];
      if (this.isWhole(v, "[")) return argumentsOf(this.scan, v.start).slice(-1).flatMap((last) => this.handler(last, depth + 1));
      if (this.isWhole(v, "{")) return this.valuesOf(argumentsOf(this.scan, v.start), this.keys, (h) => this.handler(h, depth + 1));
      const named = this.namedIn(v);
      if (named === null) return [];
      const inner = named.call === -1 ? undefined : this.wrappedIn(tokens[named.name]!.text, argumentsOf(this.scan, named.call));
      return [...this.nameAt(named.name), ...(inner === undefined ? [] : this.handler(inner, depth + 1))];
    });
  }

  /** R415: the handler among the arguments of a call around it. Of two functions none is known to be the one. */
  private wrappedIn(name: string, args: Range[]): Range | undefined {
    const may = args.filter((a) => this.mayHandle(a, false));
    const handlers = may.filter((a) => this.isForErrors(a) !== true);
    const last = handlers.at(-1) ?? may.at(-1);
    if (last === undefined) return undefined;
    if (handlers.length > 1) return JOINS.test(name) && this.isForErrors(last) === false ? last : undefined;
    // R505: `unlessElse(listOptions, options)`: either may be a function, or both.
    return this.maySet(last) && args.some((a) => a !== last && this.maySet(a)) ? undefined : last;
  }

  /** The names of the filters that a value gives. */
  private filter(value: Range, depth = 0): string[] {
    const { tokens } = this.scan;
    if (depth > MAX_DEPTH) return [];
    return this.sidesOf(value).flatMap((v) => {
      const fn = this.bodyOf(v);
      if (fn !== null) return fn.name === null ? [] : this.nameAt(fn.name);
      if (this.isElement(v.start) || tokens[v.start]!.kind === "string") return [];
      if (this.isWhole(v, "[")) return argumentsOf(this.scan, v.start).flatMap((e) => this.filter(e, depth + 1));
      if (this.isWhole(v, "{")) return this.filtersInObject(argumentsOf(this.scan, v.start), depth + 1);
      const named = this.namedIn(v);
      if (named === null) return [];
      const wrapped = named.call !== -1 && WRAPS.test(tokens[named.name]!.text) ? argumentsOf(this.scan, named.call) : [];
      return [...this.nameAt(named.name), ...wrapped.flatMap((a) => this.filter(a, depth + 1))];
    });
  }

  /** The filters in the argument that holds the handler: in front of it in a list, in a call that puts them together, in its options. */
  private filtersAround(value: Range, depth = 0): string[] {
    if (depth > MAX_DEPTH) return [];
    const inFront = (entries: Range[]): string[] => entries.flatMap((e, i) => (i < entries.length - 1 ? this.filter(e, depth + 1) : this.filtersAround(e, depth + 1)));
    return this.sidesOf(value).flatMap((v) => {
      if (this.bodyOf(v) !== null || this.isElement(v.start)) return [];
      if (this.isWhole(v, "[")) return inFront(argumentsOf(this.scan, v.start));
      if (this.isWhole(v, "{")) return this.filtersInObject(argumentsOf(this.scan, v.start), depth + 1);
      const named = this.namedIn(v);
      if (named === null || named.call === -1) return [];
      const name = this.scan.tokens[named.name]!.text;
      const args = argumentsOf(this.scan, named.call);
      if (WRAPS.test(name)) {
        // Of two functions none is known to be the handler: `asyncHandler(list, logger)`.
        if (!JOINS.test(name) && args.filter((a) => this.mayHandle(a, false) && this.isForErrors(a) !== true).length > 1) return [];
        // The handler may stand in front of its options: `asyncHandler(list, { timeout: 5 })`.
        const { at, first } = this.handlerAmong(args, true);
        return args.slice(0, Math.max(first, 0)).flatMap((a) => this.filter(a, depth + 1)).concat(at === -1 ? [] : this.filtersAround(args[at]!, depth + 1));
      }
      return WITH.test(name) ? [...this.nameAt(named.name), ...args.slice(-1).flatMap((a) => this.filtersAround(a, depth + 1))] : [];
    });
  }

  /** The elements of JSX between two tokens, but for those in an attribute that holds no page: `fallback={<Wait />}`. */
  private elements({ start, end }: Range): string[] {
    const { tokens, pair } = this.scan;
    const out: string[] = [];
    for (let i = start; i < end; i++) {
      if (isMark(tokens[i], "<") && isWord(tokens[i + 1])) {
        let name = i + 1;
        while (isMark(tokens[name + 1], ".") && isWord(tokens[name + 2])) name += 2;
        out.push(...this.nameAt(name));
        i = name;
      } else if (isMark(tokens[i], "{") && isMark(tokens[i - 1], "=")) {
        if (HANDLER_KEYS.has(tokens[i - 2]?.text ?? "")) out.push(...this.handler({ start: i + 1, end: pair[i]! }));
        i = pair[i]!;
      }
    }
    return out;
  }

  /** The names that some statements call, make or give back. */
  private called(range: Range): string[] {
    const { tokens } = this.scan;
    const { start, end } = range;
    const out: string[] = [];
    /** `return list;`, and an arrow that gives a function. */
    const given = (from: number): void => {
      let to = from;
      while (to < end && (isWord(tokens[to]) || isDot(tokens[to]) || isMark(tokens[to], ":")) && !(to > from && isWord(tokens[to]) && isWord(tokens[to - 1]))) to++;
      const isAll = to >= end || tokens[to]!.kind === "close" || isMark(tokens[to], ";") || tokens[to]!.line > tokens[to - 1]!.line;
      const named = to > from && isAll ? this.namedIn({ start: from, end: to }) : null;
      if (named !== null && !this.isNoFunction(tokens[named.name]!.text)) out.push(...this.nameAt(named.name));
    };
    given(start);
    for (let i = start; i < end; i++) {
      const t = tokens[i]!;
      if (isMark(t, "<") && isWord(tokens[i + 1]) && this.isElement(i) && (!isWord(tokens[i - 1]) || isWord(tokens[i - 1], "return")) && tokens[i - 1]?.kind !== "close") {
        out.push(...this.nameAt(i + 1));
        continue;
      }
      if (isMark(t, ":") && isMark(tokens[i + 1], ":") && isWord(tokens[i + 2]) && !isMark(tokens[i + 3], "(")) out.push(...this.nameAt(i + 2));
      if (t.kind !== "word") continue;
      if (t.text === "return" && !isDot(tokens[i - 1])) given(i + 1);
      if (NO_CALL.has(t.text) && !isDot(tokens[i - 1])) continue;
      const open = isMark(tokens[i + 1], "?.") ? i + 2 : afterTypes(tokens, i + 1);
      if (isMark(tokens[open], "(") && !isWord(tokens[i - 1], "function") && (this.language !== "js" || isDot(tokens[i - 1]) || methodEnd(this.scan, i) === -1)) out.push(...this.nameAt(i));
    }
    return out;
  }
}
