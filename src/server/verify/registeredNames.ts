import { argumentsOf, isMark, isWord, type Scan } from "./codeScan";
import { functionAt } from "./functionAt";
import { functionOf } from "./functions";
import { HANDLER_KEYS, namesNoFunction } from "./handedOver";
import { arrowBehind, chainStart, conditionUnit, elementAround, isChoice, isClassBody, isInCase, methodBody } from "./ownUnits";
import { madeIn, wordsOf } from "./scopes";
import { calleeOf } from "./sendCalls";
import { afterValue, holdsOnlyTexts, StatementReader, type Call } from "./statementReader";
import { holdsFor } from "./statements";
import { isOfType } from "./typeSpans";
import { isDot } from "./useOrder";
import { sidesOf, type Range } from "./valueSides";

// R406 (R-1): whether a name in the code is the one that is registered there. A name also stands where it is sent, left, shown
// or linked to, so only the places that are known to register one count: a key, a branch, a call or an annotation that does.

/** Calls that register the name they are given. */
const REGISTERS = new RegExp(
  `^(?:${[
    ...["on", "once", "every", "command", "task", "topic", "channel", "when", "case", "take", "takeEvery", "takeLatest", "takeLeading", "throttle", "debounce", "route", "ofType"],
    ...["process", "consume", "subscribe", "register", "handle", "listen", "schedule", "define", "cron", "worker", "queue", "action", "event", "job", "receive", "bind", "match"].map((w) => `${w}\\w*`),
    ...["Listener", "Handler", "Case", "Matcher", "Job", "Task", "Event", "Command", "Action", "Processor", "Consumer", "Worker", "Function", "Subscriber", "Subscription", "Queue", "Cron", "Trigger"].map((w) => `(?:add|set|create|make|new|cron)\\w*${w}`),
  ].join("|")})$`,
  "i",
);
/** Those of them that may send, make or look for what has the name just as well (R418): `addJob("paid", data)`, `createEvent("paid")`. */
const MAY_SEND = /^(?:(?:add|set|create|make|new)\w*(?:Job|Task|Event|Command|Action)|task|topic|channel|Queue\w+|register\w*Queue|(?:schedule|queue|action|event|job)\w*)$/;
/** Calls that register the endpoint whose method and path they are given. */
const REGISTERS_ENDPOINT =
  /^(?:on|add|with|when|match|handle|handler|register|routes?|mount|method|openapi|endpoint|operation|contract|procedure|bind|map|define|implement|all|any|(?:create|add|define|make|register|build|set|with|use|handle|mount|match)\w*(?:Routes?|Endpoints?|Handler|Operation|Procedure|Contract|Path)|\w*Route)$/i;
/** Annotations that do. */
const ENDPOINT_ANNOTATIONS = /^(?:\w*Route|\w*Mapping|\w*Endpoint|Action|Http\w*|HTTP|Handler|Operation)$/;
/** The same for the route of a screen. */
const REGISTERS_ROUTE = /^(?:(?:create|add|define|use|match|register|make|file|root|go)\w*(?:Route|Screen|Page|Path|Match)\w*|routes?|screen|page|path|composable|get|all|use|view|matchPath|useMatch)$/i;
/** Calls that put a value into a table by its name, when the table says what it holds. */
const PUTS = /^(?:set|put|add)$/;
const TABLE = /handler|listener|action|job|route|command|event|consumer|worker|registry|map$|callback|process|strateg|reducer|resolver|screen|page/i;
/** Calls that make a table of names. */
const TABLES = /^(?:of|entry|ofEntries|mapOf|hashMapOf|mutableMapOf|\w*Map|fromEntries|asList|listOf|arrayOf)$/;

/** Calls that tell a name, or take it away: an object in their arguments registers nothing. */
const TELLS = /^(?:(?:emit|publish|send|dispatch|trigger|notify|fire|enqueue|produce|invoke|track|remove|delete|clear|cancel|log|update|insert|navigate|redirect)\w*|un[a-z]+[A-Z]\w*|off|push|info|warn|error|debug|trace|json|post|patch|put|fetch|replace|save|assign|stringify)$/;

/** Keys of an object, and arguments with a name, that hold the name of what it registers. */
const NAME_KEYS = /^(?:name|type|kind|id|events?|eventName|eventType|event_type|actions?|topics?|topicPattern|queues?|queueNames?|queue_name|patterns?|cmd|command|jobs?|jobName|job_name|tasks?|channels?|subject|subscriptions?|destinations?|routingKey|key|value|cron|cronTime|crontab|schedule|expression|rule|when|on|triggers?)$/;
const ROUTE_KEYS = /^(?:paths?|routes?|pattern|url|uri|value|name|alias)$/;
/** Keys of an object that says something of another start point: `meta: { path: "/orders" }`. */
const OF_ANOTHER = /^(?:meta|links?|next|prev(?:ious)?|parents?|back|breadcrumbs?|redirect\w*|dead\w*|dl[qt]\w*|retr(?:y|ies)\w*|redrive\w*|fallback\w*|replyTo|outputs?|errors?|errorQueue|failures?|forward\w*|exclude\w*|emits?|publish\w*|produces?|sends?|to|from|target|onSuccess|onError|onFailure|responses?|examples?|docs?|payload|data|body|menu|nav\w*)$/i;

/** Keys of what runs for a name, and those of what a route shows. */
const SHOWS = new Set(["component", "Component", "components", "element", "render", "view", "page", "screen", "lazy", "getComponent", "loadComponent"]);
/** R512: those of them that hold as well which page of a list or which view of a page it is. */
const MAY_BE_VALUE = new Set(["view", "page", "screen", "render"]);
/** R512: those where a name alone is that of what is shown. */
const NAMES_SHOWN = new Set(["component", "Component"]);
const RUNS = new Set([...[...HANDLER_KEYS].filter((k) => !SHOWS.has(k)), "do"]);
/** R512: those that hold nothing else than what runs, wherever they stand: not `callback`, `action`, `query`. */
const ALWAYS_RUNS = new Set([...["handler", "handlers", "handle", "controller", "run", "do", "fn", "func", "function", "execute", "exec", "process", "processor", "perform", "invoke", "work", "worker", "consumer", "consume"], ...["listener", "listen", "reducer", "resolver", "onMessage", "onEvent", "onTick", "eachMessage", "eachBatch", "handleMessage", "handleMessageBatch", "requestHandler", "routeHandler"]]);
/** Those that do unless a promise ends there: `{ resolve: (v) => …, reject: (e) => … }`. */
const RUNS_BESIDE = new Set(["resolve", "effect"]);
/** Calls that load what a route shows: `lazy(() => import("./orders"))`. Of others the function is none that is shown. */
const LOADS = /^(?:\w*lazy\w*|dynamic|loadable|import|\w*async\w*)$/i;
/** The component of an entry of a menu that leads to a screen: `component: NavLink`. */
const IS_LINK = /^\w*Link$/;
/** Calls that look for something by the name of its kind. */
const LOOKS_UP = /^(?:query|get|find|select)/;
/** Keys of an object in an annotation that say more of the same start point: `@Consume({ from: { topic: "paid" } })`. */
const MORE = /^(?:from|source|input|on|options|config)$/;
const ROUTE_ENTRIES = new Set([...SHOWS, "children", "routes", "loader", "redirect", "loadChildren"]);
const SHOWS_ROUTE = /route|screen|page|redirect/i;
/** Variables that a framework reads from a file: `export const config = { event: "paid" }`. */
const SETTINGS = /(?:config|options|trigger|job|task|worker|subscription)$/i;

/** Annotations of a function or a class that is called for a name. */
const ANNOTATIONS =
  /^(?:On\w*|\w*Listener|\w*Listeners|\w*Handler|\w*Consumer|\w*Processor|Process|Cron\w*|Interval|Timeout|Scheduled?|\w*Subscribe\w*|\w*Pattern|\w*Job|Queue\w*|Consume\w*|Worker|\w*Task|Action|Event\w*|Command|Topic\w*|\w*Trigger|Incoming|Input|Receive\w*|Handle\w*|Rabbit\w*|\w*Mapping|\w*Route|\w*Page|\w*Screen|Get|Path)$/;

/** The most lists of routes, or calls, in one another that are read. */
const MAX_LISTS = 10;
/** The most brackets around a name that are read. Behind them it is not known what the name is of, so it registers nothing. */
const MAX_AROUND = 10;

/** The index of the key of the entry that the token at `i` stands in, when it is a part of its value: `{ name: "paid" }`, `f(name = "paid")`; -1 for none. */
function keyBefore({ scan, language }: StatementReader, i: number): number {
  const { tokens, pair, parent } = scan;
  let start = i;
  while (start > 0 && !(tokens[start - 1]!.kind === "open") && !isMark(tokens[start - 1], ",") && !isMark(tokens[start - 1], ";")) {
    if (tokens[start - 1]!.kind === "close" && pair[start - 1] === -1) break;
    start = tokens[start - 1]!.kind === "close" ? pair[start - 1]! : start - 1;
  }
  const open = parent[i]!;
  const isObject = open === -1 || isMark(tokens[open], "{");
  if (start + 1 < i && (isWord(tokens[start]) || tokens[start]!.kind === "string") && isMark(tokens[start + 1], ":") && (isObject || language === "java" || language === "js")) return start;
  return !isObject && start + 1 < i && isWord(tokens[start]) && isMark(tokens[start + 1], "=") ? start : -1;
}

/** What a name is of. */
type Kind = "name" | "screen" | "endpoint";
const KEYS: Record<Kind, RegExp> = { name: NAME_KEYS, screen: ROUTE_KEYS, endpoint: /^(?:route|routeKey|key|endpoint|name|event|pattern)$/ };
const CALLS: Record<Kind, RegExp> = { name: REGISTERS, screen: REGISTERS_ROUTE, endpoint: REGISTERS_ENDPOINT };

export class RegisteredNames {
  private readonly keys: RegExp;
  private readonly calls: RegExp;
  private readonly annotations: RegExp;
  /** The keys that say that an object registers its name. */
  private readonly entries: Set<string>;
  /** Whether an object has a `reject`, by its bracket. */
  private readonly rejects = new Map<number, boolean>();
  /** The same for the whole file; undefined until it is asked for. */
  private inFile: RegisteredNames | undefined;

  /** `offset` is the index of the first token of the statement in the tokens of the file; null when it is not known. */
  constructor(
    private readonly reader: StatementReader,
    private readonly file: Scan | null,
    private readonly kind: Kind,
    private readonly offset: number | null = null,
  ) {
    this.entries = kind === "screen" ? ROUTE_ENTRIES : kind === "name" ? RUNS : HANDLER_KEYS;
    this.keys = KEYS[kind];
    this.calls = CALLS[kind];
    this.annotations = kind === "endpoint" ? ENDPOINT_ANNOTATIONS : ANNOTATIONS;
  }

  /** Whether the method and the path of an endpoint, which stand in the bracket at `open`, are registered there. */
  isEndpointIn(open: number): boolean {
    const { reader } = this;
    const { tokens, parent } = reader.scan;
    let isInObject = false;
    for (let at = open, n = 0; at !== -1; at = parent[at]!, n++) {
      if (n === MAX_AROUND) return false;
      if (isMark(tokens[at], "(")) {
        const call = reader.callOf(at);
        if (call === undefined) return !isInObject;
        return (reader.isDecorator(call) ? this.annotations : this.calls).test(reader.nameOf(call));
      }
      const isObject = isMark(tokens[at], "{");
      if (isObject && (isMark(tokens[at - 1], ")") || isMark(tokens[at - 1], "=>"))) return !isInObject;
      const key = keyBefore(reader, at);
      if (key !== -1 && OF_ANOTHER.test(tokens[key]!.text)) return false;
      if (isObject && this.takesHandler({ name: at, open: at, close: reader.scan.pair[at]! })) return true;
      isInObject ||= isObject && at === open;
      if (isObject && this.isSettings(at)) return true;
    }
    // R418: `{ method: "GET", path: "/orders", max: 10 }` says only something of it.
    return !isInObject;
  }

  /** Whether the name at `i`, a text or a word, is registered there. */
  isAt(i: number): boolean {
    const { reader } = this;
    const { scan, language } = reader;
    const { tokens, pair, parent } = scan;
    const first = chainStart(tokens, i);
    const [before, next] = [tokens[first - 1], tokens[i + 1]];
    const open = parent[i]!;
    const inBlock = open === -1 || isMark(tokens[open], "{");
    if (isWord(before, "delete") || isWord(before, "typeof")) return false;
    if (isMark(next, ":") && !isChoice(scan, first)) return isInCase(scan, i) ? holdsFor(scan, i, open) : this.holdsValue(i + 2) && !this.isTold(i);
    if (language !== "js" && inBlock && arrowBehind(scan, i + 1) !== -1) return holdsFor(scan, i, open);
    if (language === "kotlin" && isWord(next, "to")) return this.holdsValue(i + 2) && !this.isTold(i);
    if (isMark(next, "=")) return elementAround(scan, first) === null && this.holdsValue(i + 2);
    if (isMark(next, "(")) return methodBody(reader, i + 1) !== -1 || (isWord(tokens[i]) && this.takesFunction(i + 1));
    if (isDot(next) && isWord(tokens[i])) return this.isMemberSet(i + 1);
    const condition = conditionUnit(reader, i);
    if (condition !== undefined) return condition !== null;
    const isShort = isWord(tokens[i]) && first === i && inBlock && (before === undefined || isMark(before, "{") || isMark(before, ",")) && (next === undefined || isMark(next, ",") || next.kind === "close");
    // `const { paid } = order`, `({ paid }) => paid`
    if (isShort) return !(open !== -1 && (isMark(tokens[pair[open]! + 1], "=") || this.isParameter(open))) && !this.isTold(i);
    if (isMark(before, "=") && isWord(tokens[first - 2])) {
      const element = elementAround(scan, first);
      if (element !== null) return this.isOfRoute(element, tokens[first - 2]!.text);
      const named = isMark(tokens[first - 3], ":") ? first - 4 : first - 2; // `name: string = "paid"`
      if (inBlock) return isWord(tokens[named]) && this.isKept(named, open);
    }
    return this.isGiven(first) && holdsFor(scan, i, -1);
  }

  /**
   * Whether the variable or the field at `i`, which has the name as its value, says what the code around it is called for:
   * `queue = "paid"` in a class, `export const name = "paid"`, `const PAID = "paid"` where the file registers `PAID`.
   */
  private isKept(i: number, open: number): boolean {
    const { tokens } = this.reader.scan;
    const { text } = tokens[i]!;
    const isKey = this.keys.test(text);
    if (open !== -1 && isClassBody(this.reader.scan, open)) return isKey;
    if (isKey && isWord(tokens[i - 2], "export")) return true;
    if (this.file === null) return false;
    const { tokens: all, parent } = this.file;
    return all.some((t, j) => {
      if (t.text !== text || !isWord(t) || parent[j] === -1) return false;
      const name = all[parent[j]! - 1];
      return isMark(all[parent[j]!], "(") && isWord(name) && (this.calls.test(name!.text) || (isMark(all[parent[j]! - 2], "@") && this.annotations.test(name!.text)));
    });
  }

  /** Whether the value at `i` is more than a text or a number: `paid: true` registers nothing. */
  private holdsValue(i: number): boolean {
    const { scan, language } = this.reader;
    // `const paid = {`: it goes on below the statement.
    return (scan.tokens[i]?.kind === "open" && scan.pair[i] === i + 1) || !holdsOnlyTexts(scan, i, afterValue(scan, i, language));
  }

  /** Whether the attribute of an element is the path of a route that it shows (R418): `<Route path="/orders">`, but not `<MenuItem path="/orders">`. */
  private isOfRoute({ start, end }: { start: number; end: number }, key: string): boolean {
    const { tokens, parent } = this.reader.scan;
    if (this.kind !== "screen" || !this.keys.test(key)) return false;
    for (let j = start + 1; j < end && !(isMark(tokens[j], ">") && parent[j] === parent[start]); j++) if (isWord(tokens[j]) && parent[j] === parent[start] && (isMark(tokens[j + 1], "=") ? SHOWS.has(tokens[j]!.text) : SHOWS_ROUTE.test(tokens[j]!.text))) return true;
    return false;
  }

  /**
   * R418: whether the entries around the token at `i` say what runs for their name, or what is shown for it: `{ name: "paid", run }`.
   * R512: also below the statement, behind other entries of the same object. What tells the name may stand above it then, and
   * what a key holds there has to be something that runs: `{ kind: "paid", meta: {`, …, `}, action: linkOf(card) }` is a value.
   */
  private isEntry(i: number): boolean {
    if (this.file === null || this.offset === null) return this.hasEntry(i);
    const at = i + this.offset;
    const open = this.file.parent[at]!;
    if (open !== -1 && this.reader.language === "js" && isOfType(this.file, open)) return false;
    if (this.hasEntry(i)) return true;
    this.inFile ??= new RegisteredNames(new StatementReader({ scan: this.file, language: this.reader.language, offset: 0 }), this.file, this.kind);
    return open !== -1 && this.inFile.hasRunningEntry(at) && !this.inFile.isTold(at);
  }

  private hasEntry(i: number): boolean {
    const { tokens, pair, parent } = this.reader.scan;
    const open = parent[i]!;
    let start = open + 1;
    if (open === -1) for (start = i; start > 0 && tokens[start - 1]!.kind !== "open" && !isMark(tokens[start - 1], ";"); ) start = tokens[start - 1]!.kind === "close" && pair[start - 1] !== -1 ? pair[start - 1]! : start - 1;
    for (let j = start; j < tokens.length && tokens[j]!.kind !== "close" && !isMark(tokens[j], ";"); j = tokens[j]!.kind === "open" ? pair[j]! + 1 : j + 1) {
      if (!this.entries.has(tokens[j]!.text) || isDot(tokens[j - 1])) continue;
      const next = tokens[j + 1];
      if (isMark(next, ":") || isMark(next, "=") ? this.holdsValue(j + 2) && !this.isListOfNone(j + 2) : next === undefined || isMark(next, "(") || isMark(next, ",") || next.kind === "close") return true;
    }
    return false;
  }

  /** Whether the value at `i` is a list for a screen in which nothing is shown: `children: [{ path: "/orders/new", icon: Plus }]`, `children: []`. */
  private isListOfNone(i: number): boolean {
    const { scan, language } = this.reader;
    const { tokens, pair } = scan;
    if (this.kind !== "screen" || language !== "js" || !isMark(tokens[i], "[")) return false;
    // `children: [`: it goes on below the statement.
    if (pair[i] === i + 1) return this.file !== null && this.offset !== null && this.file.pair[i + this.offset] === i + this.offset + 1;
    return argumentsOf(scan, i).every(({ start, end }) => (isMark(tokens[start], "{") && pair[start] === end - 1 ? !this.hasEntry(start + 1) : end === start + 1 && tokens[start]!.kind === "string"));
  }

  /** The same for the bracket around the token at `i`, where only a key counts (`success: function (res) {` is none) that holds what runs. */
  private hasRunningEntry(i: number, depth = 0): boolean {
    const { reader } = this;
    const { tokens, pair, parent } = reader.scan;
    const open = parent[i]!;
    for (let j = open + 1, isFirst = true; j < pair[open]!; j = tokens[j]!.kind === "open" ? pair[j]! + 1 : j + 1) {
      if (isMark(tokens[j], ";")) return false;
      if (isMark(tokens[j], ",")) isFirst = true;
      else if (isFirst && !isMark(tokens[j], "*") && !["async", "suspend", "fun", "override"].some((w) => isWord(tokens[j], w) && isWord(tokens[j + 1]))) {
        isFirst = false;
        if (!this.entries.has(tokens[j]!.text)) continue;
        if ((this.kind !== "name" || ALWAYS_RUNS.has(tokens[j]!.text) || (RUNS_BESIDE.has(tokens[j]!.text) && !this.endsPromise(j))) && this.isRunningEntry(j, depth)) return true;
      }
    }
    return false;
  }

  /** Whether the entry at `key` stands next to a `reject`: `{ resolve: (v) => …, reject: (e) => … }`. */
  private endsPromise(key: number): boolean {
    const { tokens, pair, parent } = this.reader.scan;
    const open = parent[key]!;
    let has = this.rejects.get(open);
    if (has === undefined) {
      has = false;
      for (let j = open + 1; j < pair[open]! && !has; j = tokens[j]!.kind === "open" ? pair[j]! + 1 : j + 1) has = isWord(tokens[j], "reject");
      this.rejects.set(open, has);
    }
    return has;
  }

  /** `run: (o) => pay(o),`, `run(o) {`, and `component: Orders` for a screen. Nothing else says what a value is for there, and a name alone tells no function: `work: hours`. */
  private isRunningEntry(key: number, depth: number): boolean {
    const { reader } = this;
    const { tokens } = reader.scan;
    const next = tokens[key + 1];
    if (isMark(next, "(")) return methodBody(reader, key + 1) !== -1;
    if (!isMark(next, ":")) return false;
    if (this.kind !== "screen") return functionAt(reader.scan, key + 2) !== null;
    return this.mayShow({ start: key + 2, end: afterValue(reader.scan, key + 2, reader.language) }, tokens[key]!.text, depth);
  }

  /** Whether a value is what a route shows: an element, a function, what loads one, or a list of routes that show something. A name counts only for `component: Orders`: that of `view: Compact` or `element: Kind.List` may be of anything. */
  private mayShow(value: Range, key: string, depth: number): boolean {
    const { scan } = this.reader;
    const { tokens, pair } = scan;
    if (depth === MAX_LISTS) return false;
    return sidesOf(scan, value).some(({ start, end }) => {
      // `loader: <Spinner />` is what is shown until then.
      if (functionAt(scan, start) !== null || (isMark(tokens[start], "<") && key !== "loader")) return true;
      const entries = tokens[start]!.kind === "open" ? argumentsOf(scan, start) : [];
      if (isMark(tokens[start], "[")) return !MAY_BE_VALUE.has(key) && entries.some((e) => isMark(tokens[e.start], "<") || (isMark(tokens[e.start], "{") && this.hasRunningEntry(e.start + 1, depth + 1)));
      // `components: { default: Orders, side: Menu }`, but not `components: { Row: TableRow }`
      if (key === "components" && isMark(tokens[start], "{")) return entries.some((e) => isWord(tokens[e.start], "default")) && entries.some((e) => isMark(tokens[e.start + 1], ":") && this.mayShow({ start: e.start + 2, end: e.end }, "component", depth + 1));
      const isNamed = NAMES_SHOWN.has(key);
      return (isNamed && this.namesComponent({ start, end })) || this.isShownByCall({ start, end }, isNamed || key === "element");
    });
  }

  /** Whether a value is a call that is given what is shown, or a function that loads it: `withAuth(<Orders />)`, `lazy(() => import("./orders"))`, and `withAuth(Orders)` where names count. */
  private isShownByCall({ start, end }: Range, isNamed: boolean, depth = 0): boolean {
    const { scan } = this.reader;
    const { tokens, pair } = scan;
    const open = isMark(tokens[end - 1], ")") ? pair[end - 1]! : -1;
    if (open < start || depth === MAX_LISTS) return false;
    const callee = tokens[calleeOf(scan, open) ?? open - 1]?.text ?? "";
    if (callee === "import") return true;
    // `element: document.querySelector(Selector)`
    if (LOOKS_UP.test(callee)) return false;
    return argumentsOf(scan, open).some((a) => isMark(tokens[a.start], "<") || (LOADS.test(callee) && functionAt(scan, a.start) !== null) || (isNamed && this.namesComponent(a)) || this.isShownByCall(a, isNamed, depth + 1));
  }

  /** Whether a value is the name of a component: `Orders`, `Views.Orders as FC`, but not `View.LIST`, `value as Component`. */
  private namesComponent(value: Range): boolean {
    const { tokens } = this.reader.scan;
    return sidesOf(this.reader.scan, value).some(({ start, end }) => tokens.slice(start, end).every((t, n) => (n % 2 === 0 ? isWord(t) : isDot(t))) && /^[A-Z]\w*[a-z]/.test(tokens[end - 1]!.text) && !IS_LINK.test(tokens[end - 1]!.text));
  }

  /** Whether the object at `open` is one that a framework reads from the file: `export const config = {`. */
  private isSettings(open: number): boolean {
    const { tokens, parent } = this.reader.scan;
    if (parent[open] !== -1 || !isMark(tokens[open - 1], "=")) return false;
    let i = open - 2;
    while (i > 0 && !["const", "let", "var"].some((w) => isWord(tokens[i - 1], w))) i--;
    return isWord(tokens[i - 2], "export") && SETTINGS.test(tokens[i]!.text);
  }

  /** Whether the name is one of a function as far as the file tells: one that it makes otherwise is a value. */
  private mayBeFunction(name: string, isMember: boolean): boolean {
    const file = this.file ?? this.reader.scan;
    const made = wordsOf(file, name).filter((i) => (isMember ? !isDot(file.tokens[i - 1]) : madeIn(file, i) !== undefined));
    return isMember ? made.some((i) => functionOf(file, i) !== null) : made.length === 0 || made.some((i) => functionOf(file, i) !== null);
  }

  /** R418: whether a call is given what runs for the name: a function, the name of one, or an object with a key for it. */
  private isGivenHandler(call: Call): boolean {
    if (this.takesFunction(call.open) || this.takesHandler(call)) return true;
    return argumentsOf(this.reader.scan, call.open).some((range) => this.mayRun(range));
  }

  /** Whether a value is a function, the name of one, or a method of `this`. */
  private mayRun({ start, end }: { start: number; end: number }): boolean {
    const { scan, language } = this.reader;
    const { tokens } = scan;
    if (functionAt(scan, start) !== null || (language === "kotlin" && isMark(tokens[start], "{"))) return true;
    if (language === "java" || language === "kotlin") return tokens.slice(start, end).some((t, n, all) => isMark(t, "::") || (isMark(t, ":") && isMark(all[n + 1], ":")));
    if (!isWord(tokens[start])) return false;
    if (end === start + 1) return !isWord(tokens[start], "this") && !namesNoFunction(this.file ?? scan, tokens[start]!.text) && this.mayBeFunction(tokens[start]!.text, false);
    if (!isWord(tokens[start], "this") || !isWord(tokens[start + 2])) return false;
    return end === start + 3 ? this.mayBeFunction(tokens[start + 2]!.text, true) : isWord(tokens[start + 4], "bind");
  }

  /** `queue("paid").process(run)`: a call behind it takes what runs for the name. */
  private isRunBehind(call: Call): boolean {
    const { reader } = this;
    for (let c = reader.behind(call), n = 0; c !== undefined && n < MAX_AROUND; c = reader.behind(c), n++) if ((this.calls.test(reader.nameOf(c)) || HANDLER_KEYS.has(reader.nameOf(c))) && this.isGivenHandler(c)) return true;
    return false;
  }

  /** Whether a function is written into the arguments of the call at `open`. */
  private takesFunction(open: number): boolean {
    const { scan, language } = this.reader;
    const { tokens, pair } = scan;
    for (let j = open + 1; j < pair[open]!; j = tokens[j]!.kind === "open" ? pair[j]! + 1 : j + 1) if (functionAt(scan, j) !== null || (language !== "js" && isMark(tokens[j], "->"))) return true;
    return language === "kotlin" && isMark(tokens[pair[open]! + 1], "{");
  }

  /** What follows the members behind a name: `queues.paid.process(run)`, `handlers.paid.run = pay`. */
  private isMemberSet(dot: number): boolean {
    const { tokens } = this.reader.scan;
    for (let j = dot + 1; isWord(tokens[j]); j += 2) {
      if (this.reader.callAt(j) !== undefined) return this.calls.test(tokens[j]!.text);
      if (isMark(tokens[j + 1], "=")) return this.holdsValue(j + 2);
      if (!isDot(tokens[j + 1])) return this.isGiven(dot);
    }
    return false;
  }

  /** Whether the bracket at `open` holds the parameters of a function, or stands in them. */
  private isParameter(open: number): boolean {
    const { scan } = this.reader;
    const outer = scan.parent[open]!;
    return outer !== -1 && functionAt(scan, outer) !== null;
  }

  /** Whether a call around the token at `i`, with no function between, tells the name or takes it away, or an object around it is of another start point. */
  private isTold(i: number): boolean {
    const { reader } = this;
    const { tokens, parent } = reader.scan;
    const tells = (call: Call): boolean => !this.putsInto(call.name) && (TELLS.test(reader.nameOf(call)) || (reader.nameOf(call) === "add" && !this.takesHandler(call)));
    if (reader.callsAround(i).some(({ call, isInFunction }) => !isInFunction && tells(call))) return true;
    for (let at = parent[i]!, n = 0; at !== -1; at = parent[at]!, n++) {
      if (n === MAX_AROUND) return true;
      const key = keyBefore(reader, at);
      if (key !== -1 && OF_ANOTHER.test(tokens[key]!.text)) return true;
      if (isMark(tokens[at], "(")) return false;
    }
    return false;
  }

  /** `add({ name: "paid", handler: run })` */
  private takesHandler({ open, close }: Call): boolean {
    const { tokens } = this.reader.scan;
    for (let j = open + 1; j < close; j++) if (isWord(tokens[j]) && HANDLER_KEYS.has(tokens[j]!.text) && !isDot(tokens[j - 1]) && ["(", ":", ",", "}"].some((m) => isMark(tokens[j + 1], m))) return true;
    return false;
  }

  /** `handlers.set("paid", run)`, `new Map().set("paid", run)`, `ImmutableMap.builder().put("paid", run)` */
  private putsInto(name: number): boolean {
    const { reader } = this;
    const { tokens } = reader.scan;
    if (!PUTS.test(tokens[name]!.text) || !isDot(tokens[name - 1])) return false;
    let first = reader.callAt(name);
    for (let c = first; c !== undefined; c = reader.before(c)) first = c;
    if (first !== undefined && first.name !== name && /^builder$|map$/i.test(reader.nameOf(first))) return true;
    const call = reader.callAt(name);
    return isWord(tokens[name - 2]) && TABLE.test(tokens[name - 2]!.text) && (tokens[name]!.text !== "add" || (call !== undefined && this.isGivenHandler(call)));
  }

  /** R505: whether the objects around the token at `i` say what the annotation is for, whose arguments are in the bracket at `open`: not `@SqsConsumer({ queue: "orders", deadLetter: { queue: "paid" } })`. */
  private isOfAnnotation(i: number, open: number): boolean {
    const { tokens, parent } = this.reader.scan;
    for (let at = parent[i]!, n = 0; at !== open; at = parent[at]!, n++) {
      if (n === MAX_AROUND) return false;
      const key = isMark(tokens[at], "(") ? -1 : keyBefore(this.reader, at);
      if (key !== -1 && !this.keys.test(tokens[key]!.text) && !MORE.test(tokens[key]!.text)) return false;
    }
    return true;
  }

  /** Whether the value at `i` is given to something that registers it. */
  private isGiven(i: number): boolean {
    const { reader } = this;
    const { scan } = reader;
    const { tokens, pair, parent } = scan;
    let isKeyed = false;
    /** Whether the entries around the name say what runs for it. */
    let isEntry = false;
    for (let at = i, n = 0; n < MAX_AROUND; n++) {
      const key = isKeyed ? -1 : keyBefore(reader, at);
      if (key !== -1) {
        if (!this.keys.test(tokens[key]!.text)) return false;
        isKeyed = true;
        isEntry = this.isEntry(at);
      }
      const open = parent[at]!;
      if (open === -1) return isEntry && !this.isTold(i);
      if (isMark(tokens[open], "(")) {
        const call = reader.callOf(open);
        if (call !== undefined) {
          const name = reader.nameOf(call);
          if (reader.isDecorator(call)) return this.annotations.test(name) && this.isOfAnnotation(i, open);
          const isRegistering = this.calls.test(name) && (this.kind !== "name" || !MAY_SEND.test(name));
          if (isKeyed) return (isEntry || isRegistering || this.isGivenHandler(call)) && !this.isTold(i);
          return isRegistering || TABLES.test(name) || this.putsInto(call.name) || (this.calls.test(name) && (this.isGivenHandler(call) || this.isRunBehind(call)));
        }
      } else if (isMark(tokens[open], "[")) {
        const behind = tokens[pair[open]! + 1];
        const isIndex = tokens[open]!.tight && (isWord(tokens[open - 1]) || tokens[open - 1]?.kind === "close");
        if (isIndex) return isMark(behind, "=") ? this.holdsValue(pair[open]! + 2) : isDot(behind) && this.isMemberSet(pair[open]! + 1);
        // `[Actions.paid]: run`, `[Actions.paid](m) {`
        if (isMark(behind, ":") || (isMark(behind, "(") && methodBody(reader, pair[open]! + 1) !== -1)) return !this.isTold(open);
        // `["paid", run]`
        if (!isKeyed && !holdsOnlyTexts(scan, open + 1, pair[open]!) && at === open + 1) return !this.isTold(open);
      } else {
        // `path={"/orders"}`
        if (isMark(tokens[open - 1], "=") && isWord(tokens[open - 2]) && elementAround(scan, open) !== null) return this.isOfRoute(elementAround(scan, open)!, tokens[open - 2]!.text);
        // `queues = {"paid", "late"}`
        if (reader.language !== "java" && !isKeyed) return false;
        if (isKeyed && (isEntry || this.isSettings(open))) return !this.isTold(i);
        if (isKeyed && (isMark(tokens[open - 1], ")") || isMark(tokens[open - 1], "=>"))) return false;
      }
      at = open;
    }
    return false;
  }
}

/** Whether a call registers a name that it is given. */
export const registers = (name: string): boolean => REGISTERS.test(name);
