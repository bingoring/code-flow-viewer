import type { NodeKind } from "../../shared/analyzerSchema";
import { parseLocator, registrationStrings } from "../../shared/locator";
import { pathsOf, routePieces } from "./allRoutes";
import { bodyEnd } from "./bodyEnd";
import { argumentsOf, isMark, isWord, languageOfPart, lineUpTo, partOf, scanFile, wholeOf, type Scan, type Token } from "./codeScan";
import { EndpointPlaces, pathsInFront, RANK, type Place } from "./endpointPlaces";
import { HANDLER_KEYS, HandedOver, ROUTE_KEYS } from "./handedOver";
import { exportedUnits, namedPlaces } from "./namedPlaces";
import { unitAt } from "./ownUnits";
import { tokensOfOthers } from "./otherMethods";
import { holdsOnlyTexts, readStatement, StatementReader, type Call, type Statement, type Unit } from "./statementReader";
import { valueAround } from "./statements";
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
export interface StartPoint {
  kind: NodeKind;
  locator: string;
  path: string;
  lineStart: number;
  registrationEnd: number | null;
}

/** A part of the tokens. */
interface Range {
  start: number;
  end: number;
}

/**
 * The names in the parts of a statement. One that ends in the middle of a call, or of another value, does not say what the
 * last name is of: there the brackets of the file do, and only the names on the lines of the statement count.
 */
class Names {
  private readonly scan: Scan;
  private readonly part: HandedOver;
  private readonly whole: HandedOver | null;
  /** How many tokens of the statement are those of the file: behind them stand the brackets that close what is cut off. */
  private readonly count: number;

  constructor({ scan, language }: StatementReader, private readonly file: Scan | null, private readonly offset: number | null, lastLine: number, isCode: (t: Token) => boolean, own: string | undefined, isEndpoint: boolean) {
    const keys = isEndpoint ? ROUTE_KEYS : HANDLER_KEYS;
    this.scan = scan;
    this.part = new HandedOver(scan, language, file ?? scan, isCode, own, keys);
    this.whole = file === null || offset === null ? null : new HandedOver(file, language, file, (t) => isCode(t) && t.line <= lastLine, own, keys);
    let count = scan.tokens.length;
    if (this.whole !== null) while (count > 0 && scan.tokens[count - 1] !== file!.tokens[offset! + count - 1]) count--;
    this.count = count;
  }

  /** What `read` finds in a part of the statement. */
  in<T>({ start, end }: Range, read: (names: HandedOver, range: Range) => T): T {
    if (this.whole === null || end < this.count || (end === this.count && this.scan.tokens[end] === undefined)) return read(this.part, { start, end });
    const isClose = this.scan.tokens[end] !== undefined;
    const close = this.file!.pair[this.offset! + this.scan.pair[isClose ? end : end - 1]!]!;
    return read(this.whole, { start: this.offset! + start, end: isClose ? close : close + 1 });
  }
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

/**
 * R358: the lines of what the name of the start point leads to, read in the whole file: the branch of a `case`, the value of
 * a key, the function below an annotation. null when that is not known, or when a call takes it (`lastRegisteringLine`).
 */
export function linesOfName(from: StartPoint, lines: string[]): { start: number; end: number } | null {
  const read = readPlaces(from, lines, lines);
  const scan = scanFile(from.path, lines);
  if (read === null || read.offset === null || scan === null || read.places.length === 0) return null;
  const { tokens } = scan;
  const { reader, offset } = read;
  const { own } = chosen(reader, read.places, from.kind === "endpoint");
  const [place] = own;
  if (place?.at === undefined || own.length > 1) return null;
  if (place.annotationsEnd !== undefined) {
    let sign = offset + place.at;
    while (sign > 0 && !isMark(tokens[sign], "@")) sign--;
    const { line } = tokens[sign]!;
    const end = bodyEnd(from.path, lines, line);
    return end === null ? null : { start: line, end };
  }
  // `const paid = new Queue("paid")`, `const QUEUE = "paid"`: what runs is below.
  const at = offset + place.at;
  if (place.call !== null || ["const", "let", "var", "val"].some((w) => isWord(tokens[at - 1], w))) return null;
  const unit = unitAt(new StatementReader({ scan, language: reader.language, offset: 0 }), at);
  return unit === null || unit.start >= unit.end || (unit.start === at + 1 && unit.runs !== true) ? null : { start: tokens[unit.start]!.line, end: lineUpTo(tokens, unit.end - 1) };
}

/** The pieces of a path that a `.use(` or a `.all(` names, null for one that cannot be compared; "" when it names none. */
function pathOf(scan: Scan, call: Call): string[] | null | "" {
  const first = argumentsOf(scan, call.open)[0];
  if (first === undefined) return null;
  const token = scan.tokens[first.start]!;
  if (first.end !== first.start + 1 || token.kind !== "string") return isMark(token, "[") || token.kind === "string" || token.behindRegex === true ? null : "";
  return routePieces(wholeOf(token));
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

/** Calls that give a route its filters behind it. */
const FILTERS_BEHIND = new Set(["middleware"]);

/** The paths that the chain names above a statement that goes on with it: `app.route("/orders/:id")` above `.get(show)`. */
function pathsAbove(file: Scan | null, { scan, offset, language }: Statement): string[] {
  if (file === null || offset === null || !isDot(scan.tokens[0])) return [];
  const { first } = valueAround(file, offset + 1);
  const above = new StatementReader({ scan: partOf(file.tokens, first, offset), language, offset: first });
  const last = above.calls.find((c) => c.close === offset - first - 1);
  return last === undefined ? [] : pathsInFront(above, last);
}

/** What is read of a statement for its start point. */
interface Read {
  reader: StatementReader;
  offset: number | null;
  places: Place[];
  /** Whether a token is one of the statement: the lines of an import are not, nor is what runs for other methods. */
  isCode: (t: Token) => boolean;
}

/** The places of a statement that register the start point; null when the statement is not read. `masked` are the lines without the imports (R113). */
function readPlaces(from: StartPoint, lines: string[], masked: string[]): Read | null {
  const locator = parseLocator(from.kind, from.locator);
  const statement = locator === null || from.registrationEnd === null ? null : readStatement(from.path, lines, from.lineStart, from.registrationEnd);
  if (locator === null || statement === null) return null;
  const reader = new StatementReader(statement);
  const file = scanFile(from.path, lines);
  const others: ReadonlySet<Token> = locator.kind === "endpoint" ? tokensOfOthers(from.path, lines, from.lineStart, from.registrationEnd!, locator.method) : new Set();
  const isCode = (t: Token): boolean => masked[t.line - 1] !== "" && !others.has(t);
  const name = registrationStrings(locator, "receive")[0];
  const route = locator.kind === "screen" ? locator.route : null;
  const places = locator.kind === "endpoint" ? new EndpointPlaces(reader, locator, lines, isCode, pathsAbove(file, statement)).read() : name === undefined ? [] : namedPlaces(reader, from.kind, name, route, file, statement.offset, isCode);
  return { reader, offset: statement.offset, places, isCode };
}

/** R405, R406: whether a statement registers the start point, but for a `.all(`; null when it is not read and only its text can tell. */
export function registersStart(from: StartPoint, lines: string[], masked: string[]): boolean | null {
  const read = readPlaces(from, lines, masked);
  return read === null ? null : read.places.some((p) => p.isAll !== true);
}

/** Of the places the ones that register the start point: those that fit best, when it is sure which they are. Of several statements it is the first. */
function chosen(reader: StatementReader, places: Place[], isEndpoint: boolean): { own: Place[]; isOnly: boolean } {
  const best = Math.min(...places.map((p) => p.rank));
  const same = places.filter((p) => p.rank === best);
  const first = same[0]!;
  if (isEndpoint && best > RANK.same && same.length > 1) {
    // `/orders` and `/:id/orders` may both be the end of a path, where the router is mounted with the rest.
    const paths = new Set(same.map((p) => JSON.stringify(p.paths)));
    if (best > RANK.end || paths.size > 1) return { own: [], isOnly: false };
  }
  const root = first.call === null ? null : reader.rootOf(first.call);
  const own = same.filter((p) => p === first || (p.call !== null && root === reader.rootOf(p.call)));
  return { own, isOnly: own.length === same.length };
}

/**
 * What the statement of a start point says of it; null when the language of the file is not read. When no place of the
 * statement registers it, the file does by its path, and only what it exports counts.
 */
export function readRegistration(from: StartPoint, lines: string[], masked: string[]): Registration | null {
  if (from.registrationEnd === null || languageOfPart(from.path) === null) return null;
  const nothing: Registration = { handler: "", filters: "", opens: null, paths: null };
  const read = readPlaces(from, lines, masked);
  const locator = parseLocator(from.kind, from.locator);
  if (read === null || locator === null) return nothing;
  const { reader, offset, places, isCode } = read;
  const isEndpoint = locator.kind === "endpoint";
  const names = new Names(reader, scanFile(from.path, lines), offset, from.registrationEnd, isCode, registrationStrings(locator, "receive")[0]?.text, isEndpoint);
  const used = (c: Call): string => names.in({ start: c.open + 1, end: c.close }, (n, args) => n.used(args));
  if (places.length === 0) {
    const units = exportedUnits(reader, locator.kind === "endpoint" ? locator.method : null, isCode);
    const read = (u: Unit): { isEndpoint: boolean; runs?: true } => ({ isEndpoint, ...(u.runs === true && { runs: true }) });
    return { ...nothing, handler: units.map((u) => names.in(u, (n, r) => n.handlers(r, read(u)))).join("\n"), filters: units.flatMap((u) => [names.in(u, (n, r) => n.filters(r, read(u))), ...filtersInFront(reader, { ...u, rank: RANK.same, paths: null }).map(used)]).join("\n") };
  }
  const { own, isOnly } = chosen(reader, places, isEndpoint);
  if (own.length === 0) return nothing;
  const handler: string[] = [];
  const filters: string[] = [];
  for (const place of own) {
    if (place.annotationsEnd !== undefined) {
      const head = { start: place.annotationsEnd, end: place.end };
      handler.push(names.in(head, (n, r) => n.declared(r)));
      filters.push(names.in(place, (n, r) => n.filtersInAnnotations(r)));
      continue;
    }
    const parts = place.parts ?? [place];
    const how = { isEndpoint, runs: place.runs === true };
    handler.push(...parts.map((p) => names.in(p, (n, r) => n.handlers(r, how))), ...callsBehind(reader, place).map((c) => names.in({ start: c.open + 1, end: c.close }, (n, args) => n.behind(reader.nameOf(c), args))));
    filters.push(...parts.map((p) => names.in(p, (n, r) => n.filters(r, how))), ...filtersInFront(reader, place).map(used));
    for (let c = place.call === null ? undefined : reader.behind(place.call); c !== undefined && FILTERS_BEHIND.has(reader.nameOf(c)); c = reader.behind(c)) filters.push(used(c));
  }
  const calls = own.map((p) => p.call);
  return {
    handler: handler.join("\n"),
    filters: filters.join("\n"),
    opens: offset === null || !isOnly || calls.includes(null) ? null : calls.map((c) => c!.open + offset),
    paths: own.some((p) => p.paths === null) ? null : own.flatMap((p) => p.paths!),
  };
}
