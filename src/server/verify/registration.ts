import type { NodeKind } from "../../shared/analyzerSchema";
import { containsNeedle, isParam, METHODS, parseLocator, registrationStrings, stringHolds, type Needle, type ParsedLocator } from "../../shared/locator";
import { endsPath, pathsOf, routePieces } from "./allRoutes";
import { argumentsOf, firstTokenAt, isMark, isWord, languageOf, lineUpTo, readAnnotation, scanFile, scanText, type Language, type Scan, type Token } from "./codeScan";
import { stripDot } from "./sanitize";
import { namesOutside, textOf } from "./unnamedUses";
import { callOpen, isDot, SAME_ROUTER } from "./useOrder";

// R356 (R-1): which call of a registration statement registers the start point. A statement may hold several, chained
// (`router.route("/a").get(b).post(c)`), side by side or in the callback of another. The handler, the filters and the path
// of the start point are those of its own call only.

/** What a statement says of the start point that it registers. */
export interface Registration {
  /** The text that can name the handler. */
  handler: string;
  /** The text that can name a filter that the statement takes. */
  filters: string;
  /** The `(` of the calls that register, as indexes of the tokens of the whole file; null when it is not known which do. */
  opens: number[] | null;
  /** The paths that the calls register; null when one of them is not read. */
  paths: string[] | null;
}

/** A start point and the lines of its statement. */
interface StartPoint {
  kind: NodeKind;
  locator: string;
  path: string;
  lineStart: number;
  registrationEnd: number | null;
}

/** A call: its name is at `name`, its arguments are between `open` and `close`. */
interface Call {
  name: number;
  open: number;
  close: number;
}

/** A place that may register the start point. The lower the rank, the more it fits. */
interface Place {
  rank: number;
  /** The tokens that say how: the arguments of a call, an object, the value of a key. */
  start: number;
  end: number;
  /** The call around it, or null. */
  call: Call | null;
  paths: string[] | null;
}

/** The end of the scripts of a `.vue` file and the like is not read, but their lines are JS. */
const SCRIPT_FILE = /\.(?:vue|svelte|astro)$/i;

function languageOfStatement(path: string): Language | null {
  const bare = stripDot(path);
  return SCRIPT_FILE.test(bare) ? "js" : languageOf(bare);
}

/** The tokens from `from` up to `to` as a scan of their own. A bracket that closes behind them is closed at their end. */
function partOf(all: Token[], from: number, to: number): Scan {
  const tokens = all.slice(from, to);
  const pair: number[] = [];
  const parent: number[] = [];
  const open: number[] = [];
  for (let i = 0; i < tokens.length || open.length > 0; i++) {
    const last = open.at(-1) ?? -1;
    if (i === tokens.length) tokens.push({ kind: "close", text: CLOSES[tokens[last]!.text]!, line: tokens[i - 1]!.line, tight: true });
    const token = tokens[i]!;
    pair.push(-1);
    parent.push(last);
    if (token.kind === "open") open.push(i);
    else if (token.kind === "close" && last !== -1 && CLOSES[tokens[last]!.text] === token.text) {
      open.pop();
      parent[i] = parent[last]!;
      pair[i] = last;
      pair[last] = i;
    }
  }
  return { tokens, pair, parent, sure: true, balanced: true };
}
const CLOSES: Record<string, string> = { "(": ")", "[": "]", "{": "}" };

/** The tokens of a statement, and the index of its first one in the tokens of the file (null when the file is not read for sure). */
function readStatement(path: string, lines: string[], first: number, last: number): { scan: Scan; offset: number | null } | null {
  const language = languageOfStatement(path);
  if (language === null) return null;
  const file = scanFile(path, lines);
  if (file !== null) {
    const from = firstTokenAt(file.tokens, first);
    return { scan: partOf(file.tokens, from, firstTokenAt(file.tokens, last + 1)), offset: from };
  }
  const own = scanText(lines.slice(first - 1, last).join("\n"), language, first);
  return own.sure ? { scan: partOf(own.tokens, 0, own.tokens.length), offset: null } : null;
}

/** Words in front of a `(` that is no call. */
const NO_CALL = new Set(["if", "for", "while", "switch", "catch", "return", "function", "await", "typeof", "with", "in", "of", "case"]);

function callsOf({ tokens, pair }: Scan): Call[] {
  return tokens.flatMap((_, name): Call[] => {
    const isKey = tokens[name]!.kind === "string" && isMark(tokens[name - 1], "[") && isMark(tokens[name + 1], "]"); // `router["get"](`
    if (!isKey && !isWord(tokens[name])) return [];
    if (isWord(tokens[name - 1], "function") || (!isKey && NO_CALL.has(tokens[name]!.text) && !isDot(tokens[name - 1]))) return [];
    const open = callOpen(tokens, isKey ? name + 2 : name + 1);
    return open === -1 ? [] : [{ name, open, close: pair[open]! }];
  });
}

/** Reads the places of one statement. */
class StatementReader {
  readonly calls: Call[];
  private readonly byClose: Map<number, Call>;
  private readonly byOpen: Map<number, Call>;
  private readonly byName: Map<number, Call>;

  constructor(readonly scan: Scan) {
    this.calls = callsOf(scan);
    this.byClose = new Map(this.calls.map((c) => [c.close, c]));
    this.byOpen = new Map(this.calls.map((c) => [c.open, c]));
    this.byName = new Map(this.calls.map((c) => [c.name, c]));
  }

  nameOf(call: Call): string {
    return this.scan.tokens[call.name]!.text;
  }

  isDecorator({ name }: Call): boolean {
    let i = name;
    while (isMark(this.scan.tokens[i - 1], ".")) i -= 2;
    return isMark(this.scan.tokens[i - 1], "@");
  }

  /** The call whose result this one is made on: `a.b(c)` for the `d` of `a.b(c).d(e)`. */
  before({ name }: Call): Call | undefined {
    const { tokens } = this.scan;
    if (!isDot(tokens[name - 1])) return undefined;
    return this.byClose.get(isMark(tokens[name - 2], "!") ? name - 3 : name - 2);
  }

  /** The call that is made on the result of this one. */
  behind({ close }: Call): Call | undefined {
    const { tokens } = this.scan;
    const dot = isMark(tokens[close + 1], "!") ? close + 2 : close + 1;
    return isDot(tokens[dot]) ? this.byName.get(dot + 1) : undefined;
  }

  /** The call whose name is the token `i`. */
  callAt(i: number): Call | undefined {
    return this.byName.get(i);
  }

  /** Where the first call of a chain is: two calls of one chain have the same. */
  rootOf(call: Call): number {
    let first = call;
    for (let c: Call | undefined = call; c !== undefined; c = this.before(c)) first = c;
    return first.open;
  }

  /** The call around the token `i`, or null; a function between the two hides it. */
  callAround(i: number): Call | null {
    const { tokens, parent } = this.scan;
    let open = parent[i]!;
    while (open !== -1 && !isMark(tokens[open], "(")) open = parent[open]!;
    return this.byOpen.get(open) ?? null;
  }
}

/** How well a route string fits the path of an endpoint: 1 the same pieces, 2 maybe, 3 it cannot be compared, 4 another one. */
function fits(route: string, endpoint: Endpoint, piece: Needle | undefined): number {
  const path = endpoint.path.split("/").filter((p) => p.length > 0);
  const pieces = routePieces(route);
  if (pieces !== null && pieces.length > 0 && (endsPath(pieces, path) || endsPath(path.map((p) => (isParam(p) ? ":" : p)), pieces))) return 1;
  if (pieces?.length === 0) return path.some(isParam) ? 4 : 2;
  if (piece !== undefined && containsNeedle(route, piece)) return 2;
  return pieces === null ? 3 : 4;
}

type Endpoint = Extract<ParsedLocator, { kind: "endpoint" }>;

/** The most brackets around the text of a method in which its path is looked for. */
const MAX_AROUND = 10;

class EndpointPlaces {
  private readonly piece: Needle | undefined;
  private readonly method: string;

  constructor(
    private readonly reader: StatementReader,
    private readonly endpoint: Endpoint,
  ) {
    this.piece = registrationStrings(endpoint, "receive").find((n) => n.kind === "path");
    this.method = endpoint.method.toLowerCase();
  }

  read(): Place[] {
    const places = [...this.calls(), ...this.texts()];
    // `.all(` stands for the method only where no call of the method fits.
    return places.some((p) => p.rank <= 2) ? places : [...places, ...this.everyMethod()];
  }

  /** The route strings of a call: its own, or those of the `.route(` in front of it. */
  private routesOf(call: Call): string[] {
    const { reader } = this;
    const { tokens } = reader.scan;
    if (reader.isDecorator(call)) {
      const args = argumentsOf(reader.scan, call.open);
      if (args.length === 0) return ["/"];
      // `@Get("orders")`, `@PostMapping(value = "/orders")`
      const texts = args.flatMap(({ start, end }) => (tokens[end - 1]!.kind === "string" && (end === start + 1 || isMark(tokens[end - 2], "=")) ? [tokens[end - 1]!.text] : []));
      return texts.map((t) => (t.startsWith("/") ? t : `/${t}`));
    }
    const own = pathsOf(reader.scan, call.open).filter((p) => p.startsWith("/"));
    if (own.length > 0) return own;
    for (let c = reader.before(call); c !== undefined; c = reader.before(c)) if (reader.nameOf(c) === "route") return pathsOf(reader.scan, c.open).filter((p) => p.startsWith("/"));
    return [];
  }

  private placeOf(call: Call, offset = 0): Place {
    const routes = this.routesOf(call);
    const rank = routes.length === 0 ? 3 : Math.min(...routes.map((r) => fits(r, this.endpoint, this.piece)));
    return { rank: rank + offset, start: call.open + 1, end: call.close, call, paths: routes.length === 0 ? null : routes };
  }

  /** `router.get(`, `@Get(`, `@GetMapping(`. */
  private calls(): Place[] {
    const { reader, method } = this;
    return reader.calls.filter((c) => reader.nameOf(c).toLowerCase() === method || (reader.isDecorator(c) && reader.nameOf(c).toLowerCase() === `${method}mapping`)).map((c) => this.placeOf(c));
  }

  private everyMethod(): Place[] {
    const { reader } = this;
    return reader.calls.filter((c) => reader.nameOf(c) === "all" && isDot(reader.scan.tokens[c.name - 1])).map((c) => this.placeOf(c)).filter((p) => p.rank === 1);
  }

  /** `app.on("GET", "/a", b)`, `server.route({ method: "GET", path: "/a", handler: b })`, `"GET /a": b`. */
  private texts(): Place[] {
    const { reader, method } = this;
    const { tokens, pair, parent } = reader.scan;
    return tokens.flatMap((token, i): Place[] => {
      if (token.kind !== "string" || !stringHolds(token.text, { text: method, kind: "method" })) return [];
      const call = reader.callAround(i);
      const name = call === null ? "" : reader.nameOf(call).toLowerCase();
      if (METHODS.has(name.toUpperCase())) return [];
      const whole = /^\s*[A-Za-z]+\s+(\/\S*)\s*$/.exec(token.text)?.[1];
      if (whole !== undefined) return [{ rank: fits(whole, this.endpoint, this.piece), ...unitAt(reader, i), paths: [whole] }];
      let around = parent[i]!;
      for (let n = 0; n < MAX_AROUND && around !== -1; n++) {
        const routes = isMark(tokens[around], "[") ? [] : this.textsIn(around, i);
        if (routes.length > 0) {
          const rank = Math.min(...routes.map((r) => fits(r, this.endpoint, this.piece)));
          return [{ rank, start: around + 1, end: pair[around]!, call, paths: routes }];
        }
        if (isMark(tokens[around], "(")) break;
        around = parent[around]!;
      }
      return [{ rank: 3, ...unitAt(reader, i), paths: null }];
    });
  }

  /** The strings in a bracket, but for the one at `but`, that look like a route. */
  private textsIn(open: number, but: number): string[] {
    const { tokens, pair, parent } = this.reader.scan;
    const out: string[] = [];
    for (let i = open + 1; i < pair[open]!; i++) {
      const inList = isMark(tokens[parent[i]!], "[") && parent[parent[i]!] === open;
      if (i !== but && tokens[i]!.kind === "string" && (parent[i] === open || inList) && tokens[i]!.text.startsWith("/")) out.push(tokens[i]!.text);
    }
    return out;
  }
}

/** Whether what stands between two tokens is made of texts and numbers only, with their keys. */
export function holdsOnlyTexts({ tokens }: Scan, start: number, end: number): boolean {
  for (let i = start; i < end; i++) {
    const t = tokens[i]!;
    const isKey = isMark(tokens[i + 1], ":");
    if ((t.kind === "word" && !isKey && !/^(?:\d.*|true|false|null)$/.test(t.text)) || isMark(t, "=>")) return false;
  }
  return true;
}

/** The end of a value that starts at `i`: a comma, a `;` or the bracket around it. */
function afterValue({ tokens, pair }: Scan, i: number): number {
  let j = i;
  while (j < tokens.length && tokens[j]!.kind !== "close" && !isMark(tokens[j], ",") && !isMark(tokens[j], ";")) j = tokens[j]!.kind === "open" ? pair[j]! + 1 : j + 1;
  return Math.min(j, tokens.length);
}

/** The end of what a `case` or an `if` leads to: the next `case`, `else` or `if` beside it, or the bracket around it. */
function afterBranch({ tokens, pair }: Scan, i: number): number {
  let j = i;
  while (j < tokens.length && tokens[j]!.kind !== "close" && !["case", "default", "else"].some((w) => isWord(tokens[j], w)) && !(j > i && isWord(tokens[j], "if"))) j = tokens[j]!.kind === "open" ? pair[j]! + 1 : j + 1;
  return Math.min(j, tokens.length);
}

/** The most brackets that are read around the name of an event. */
const MAX_UNITS = 10;

/** What the name at `i` (a text or a word) registers: the value of its key, the arguments of its call, its object. */
function unitAt(reader: StatementReader, i: number, depth = 0): Pick<Place, "start" | "end" | "call"> {
  const { scan } = reader;
  const { tokens, pair, parent } = scan;
  const whole = { start: 0, end: tokens.length, call: null };
  if (depth > MAX_UNITS) return whole;
  const last = tokens[i]!.kind === "open" ? pair[i]! : i;
  if (isMark(tokens[last + 1], ":")) {
    let first = i;
    while (isMark(tokens[first - 1], ".")) first -= 2;
    return { start: last + 2, end: isWord(tokens[first - 1], "case") ? afterBranch(scan, last + 2) : afterValue(scan, last + 2), call: null };
  }
  // `queues.paid.process(run)`
  if (isWord(tokens[i]) && isDot(tokens[i + 1])) {
    const call = reader.callAt(i + 2);
    if (call !== undefined) return { start: call.open + 1, end: call.close, call };
  }
  const open = parent[i]!;
  if (open === -1) return whole;
  const inside = { start: open + 1, end: pair[open]! };
  const call = reader.callAround(i);
  if (isMark(tokens[open], "(")) {
    if (isWord(tokens[open - 1], "if")) return { start: inside.end + 1, end: afterBranch(scan, inside.end + 1), call: null };
    return { ...inside, call };
  }
  // `[Actions.paid]: run`, `on(["paid", "refunded"], run)`, `add({ name: "paid" }, run)`: the names are not here.
  if ((isMark(tokens[open], "[") && isMark(tokens[inside.end + 1], ":")) || holdsOnlyTexts(scan, inside.start, inside.end)) return unitAt(reader, open, depth + 1);
  return { ...inside, call };
}

/** The places where the statement holds the name of an event, an action or a job, the outer ones first. */
function namedPlaces(reader: StatementReader, name: Needle): Place[] {
  const { tokens, parent } = reader.scan;
  const depthOf = (i: number): number => {
    let depth = 0;
    for (let open = parent[i]!; open !== -1 && depth < 100; open = parent[open]!) depth++;
    return depth;
  };
  return tokens.flatMap((token, i): Place[] => {
    const isIt = token.kind === "string" ? stringHolds(token.text, name) : token.kind === "word" && token.text === name.text;
    if (!isIt) return [];
    return [{ rank: (token.text === name.text ? 0 : 1000) + depthOf(i), ...unitAt(reader, i), paths: null }];
  });
}

/** Of the places the ones that register the start point: those that fit best, when it is sure which they are. Of several statements it is the first. */
function chosen(reader: StatementReader, places: Place[], isEndpoint: boolean): { own: Place[]; isOnly: boolean } {
  const best = Math.min(...places.map((p) => p.rank));
  const same = places.filter((p) => p.rank === best);
  const first = same[0]!;
  if (isEndpoint && ((best > 1 && same.length > 1) || (best === 4 && places.length > 1))) return { own: [], isOnly: false };
  const root = first.call === null ? null : reader.rootOf(first.call);
  const own = same.filter((p) => p === first || (p.call !== null && root === reader.rootOf(p.call)));
  return { own, isOnly: own.length === same.length };
}

/** The calls behind a registration that has no handler in it: `os.route({ … }).input(a).handler(run)`. */
function callsBehind(reader: StatementReader, { call, start, end, paths }: Place): Call[] {
  if (call === null || reader.isDecorator(call)) return [];
  const args = argumentsOf(reader.scan, call.open);
  const hasPath = paths !== null && pathsOf(reader.scan, call.open).some((p) => paths.includes(p));
  const isBare = holdsOnlyTexts(reader.scan, start, end) || (args.length === 1 && hasPath);
  const out: Call[] = [];
  for (let c = isBare ? reader.behind(call) : undefined; c !== undefined && !SAME_ROUTER.has(reader.nameOf(c)) && reader.nameOf(c) !== reader.nameOf(call); c = reader.behind(c)) out.push(c);
  return out;
}

/**
 * R358: the last line of the calls that register the start point: what the chain goes on with registers others, but for the
 * calls that take the handler of this one. null when it is not known.
 */
export function lastRegisteringLine(from: StartPoint, lines: string[]): number | null {
  const opens = readRegistration(from, lines, lines)?.opens;
  const scan = scanFile(from.path, lines);
  if (opens == null || opens.length === 0 || scan === null) return null;
  const { tokens, pair } = scan;
  const open = Math.max(...opens);
  let name = open - 1;
  while (isWord(tokens[name]) && isMark(tokens[name - 1], ".")) name -= 2;
  if (isMark(tokens[name - 1], "@")) return null; // the function below it
  let close = pair[open]!;
  for (;;) {
    if (isMark(tokens[close + 1], "{")) close = pair[close + 1]!; // Kotlin: `get("/a") { … }`
    const dot = isMark(tokens[close + 1], "!") ? close + 2 : close + 1;
    const next = isDot(tokens[dot]) && isWord(tokens[dot + 1]) && !SAME_ROUTER.has(tokens[dot + 1]!.text) ? callOpen(tokens, dot + 2) : -1;
    if (next === -1) return lineUpTo(tokens, close);
    close = pair[next]!;
  }
}

/** The pieces of a path that a `.use(` or a `.all(` names, null for one that cannot be compared; "" when it names none. */
function pathOf(scan: Scan, call: Call): string[] | null | "" {
  const first = argumentsOf(scan, call.open)[0];
  if (first === undefined) return null;
  const token = scan.tokens[first.start]!;
  if (first.end !== first.start + 1 || token.kind !== "string") return isMark(token, "[") || token.kind === "string" || token.behindRegex === true ? null : "";
  return routePieces(token.text);
}

/** The calls of the chain in front of the registration whose filters a request to it passes. */
function filtersInFront(reader: StatementReader, place: Place): Call[] {
  const { scan } = reader;
  const out: Call[] = [];
  if (place.call === null) return out;
  const routes = (place.paths ?? []).map(routePieces);
  for (let c = reader.before(place.call); c !== undefined; c = reader.before(c)) {
    const name = reader.nameOf(c);
    if (name !== "use" && name !== "all") continue;
    const path = pathOf(scan, c);
    if (path === null || scan.tokens[c.open + 1]?.behindRegex === true) continue;
    const covers = (route: string[] | null): boolean => route !== null && path !== "" && (name === "use" || route.length === path.length) && path.every((p, i) => p === route[i]);
    if (path === "" || (routes.length > 0 && routes.every(covers))) out.push(c);
  }
  return out;
}

/** The annotations around the one of the registration, and the head of the function below them. */
function declarationAround(scan: Scan, call: Call): { start: number; end: number } {
  const { tokens, pair } = scan;
  let start = 0;
  let end = 0;
  while (end <= call.name) {
    start = end;
    for (let a = readAnnotation(scan, end); a !== null; a = readAnnotation(scan, end)) end = a.end;
    if (end <= call.name) end++;
  }
  while (end < tokens.length && !isMark(tokens[end], "{") && !isMark(tokens[end], ";")) end = tokens[end]!.kind === "open" ? pair[end]! + 1 : end + 1;
  return { start, end: Math.min(end, tokens.length) };
}

/** Calls that give a route its filters behind it. */
const FILTERS_BEHIND = new Set(["middleware"]);

/**
 * What the statement of a start point says of it; null when the language of the file is not read. `masked` are the lines
 * without the imports (R113). When no place of the statement tells which call registers, all of it may.
 */
export function readRegistration(from: StartPoint, lines: string[], masked: string[]): Registration | null {
  if (from.registrationEnd === null || languageOfStatement(from.path) === null) return null;
  const nothing: Registration = { handler: "", filters: "", opens: null, paths: null };
  const statement = readStatement(from.path, lines, from.lineStart, from.registrationEnd);
  const locator = parseLocator(from.kind, from.locator);
  if (statement === null || locator === null) return nothing;
  const { scan, offset } = statement;
  const reader = new StatementReader(scan);
  // The lines of an import are no part of the statement.
  const isCode = (t: Token): boolean => masked[t.line - 1] !== "";
  const name = registrationStrings(locator, "receive")[0];
  // A text names a handler as `"OrderController.show"`. The path and the name of the start point name none, and no text names a filter.
  const mayName = (t: Token): boolean => isCode(t) && (t.kind !== "string" || (/[.@#:]/.test(t.text) && !t.text.startsWith("/") && t.text !== name?.text));
  const text = (start: number, end: number): string => textOf(scan.tokens, start, end, mayName);
  const names = (start: number, end: number): string => namesOutside(scan, start, end, (t) => t.kind !== "string" && isCode(t));
  const places = locator.kind === "endpoint" ? new EndpointPlaces(reader, locator).read() : name === undefined || locator.kind === "screen" ? [] : namedPlaces(reader, name);
  if (places.length === 0) return { ...nothing, handler: text(0, scan.tokens.length), filters: names(0, scan.tokens.length) };
  const { own, isOnly } = chosen(reader, places, locator.kind === "endpoint");
  if (own.length === 0) return nothing;
  const handler: string[] = [];
  const filters: string[] = [];
  for (const place of own) {
    if (place.call !== null && reader.isDecorator(place.call)) {
      const { start, end } = declarationAround(scan, place.call);
      handler.push(text(start, end));
      filters.push(names(start, end));
      continue;
    }
    handler.push(text(place.start, place.end), ...callsBehind(reader, place).map((c) => text(c.open + 1, c.close)));
    filters.push(names(place.start, place.end), ...filtersInFront(reader, place).map((c) => names(c.open + 1, c.close)));
    for (let c = place.call === null ? undefined : reader.behind(place.call); c !== undefined && FILTERS_BEHIND.has(reader.nameOf(c)); c = reader.behind(c)) filters.push(textOf(scan.tokens, c.open + 1, c.close, isCode));
  }
  const calls = own.map((p) => p.call);
  return {
    handler: handler.join("\n"),
    filters: filters.join("\n"),
    opens: offset === null || !isOnly || calls.includes(null) ? null : calls.map((c) => c!.open + offset),
    paths: own.some((p) => p.paths === null) ? null : own.flatMap((p) => p.paths!),
  };
}
