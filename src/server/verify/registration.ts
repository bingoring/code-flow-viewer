import type { NodeKind } from "../../shared/analyzerSchema";
import { parseLocator, registrationStrings } from "../../shared/locator";
import { pathsOf, routePieces } from "./allRoutes";
import { argumentsOf, isMark, isWord, languageOfPart, lineUpTo, readAnnotation, scanFile, wholeOf, type Scan, type Token } from "./codeScan";
import { EndpointPlaces, RANK, type Place } from "./endpointPlaces";
import { handlersIn, namesOutside, textWithoutKeys } from "./filterNames";
import { textOf } from "./functionAt";
import { exportedUnits, namedPlaces } from "./namedPlaces";
import { holdsOnlyTexts, readStatement, StatementReader, type Call } from "./statementReader";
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

/** What is read of a statement for its start point. */
interface Read {
  reader: StatementReader;
  offset: number | null;
  places: Place[];
  /** Whether a token is one of the statement: the lines of an import are not. */
  isCode: (t: Token) => boolean;
}

/** The places of a statement that register the start point; null when the statement is not read. `masked` are the lines without the imports (R113). */
function readPlaces(from: StartPoint, lines: string[], masked: string[]): Read | null {
  const locator = parseLocator(from.kind, from.locator);
  const statement = locator === null || from.registrationEnd === null ? null : readStatement(from.path, lines, from.lineStart, from.registrationEnd);
  if (locator === null || statement === null) return null;
  const reader = new StatementReader(statement);
  const isCode = (t: Token): boolean => masked[t.line - 1] !== "";
  const name = registrationStrings(locator, "receive")[0];
  const route = locator.kind === "screen" ? locator.route : null;
  const places = locator.kind === "endpoint" ? new EndpointPlaces(reader, locator, lines, isCode).read() : name === undefined ? [] : namedPlaces(reader, from.kind, name, route, isCode);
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

/** The brackets of the annotations in the head of a function: `create(@Body(pipe) order: Order)`. */
function annotationsIn(scan: Scan, start: number, end: number): { start: number; end: number }[] {
  const out: { start: number; end: number }[] = [];
  for (let i = start; i < end; i++) {
    const annotation = readAnnotation(scan, i);
    if (annotation === null) continue;
    if (annotation.open !== -1) out.push({ start: annotation.open + 1, end: annotation.end - 1 });
    i = annotation.end - 1;
  }
  return out;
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
  const { scan } = reader;
  const name = registrationStrings(locator, "receive")[0];
  // A text names a handler as `"OrderController.show"`. The path and the name of the start point name none, and no text names a filter.
  const mayName = (t: Token): boolean => isCode(t) && (t.kind !== "string" || (/[.@#:]/.test(t.text) && !t.text.startsWith("/") && t.text !== name?.text));
  const file = scanFile(from.path, lines) ?? scan;
  const text = (range: { start: number; end: number }): string => textWithoutKeys(scan, range, file, mayName);
  const names = (range: { start: number; end: number }, isOut?: (i: number) => boolean): string => namesOutside(scan, range, file, (t) => t.kind !== "string" && isCode(t), isOut);
  /** The names among them that can be filters: not the handler, and none that a body calls. */
  const filtersIn = (ranges: { start: number; end: number }[], { runs }: { runs?: true }): string[] => {
    if (runs === true) return [];
    const handlers = ranges.flatMap((r) => handlersIn(scan, r));
    return ranges.map((r) => names(r, (i) => handlers.some((h) => h.start <= i && i < h.end)));
  };
  const argumentsIn = (c: Call): { start: number; end: number } => ({ start: c.open + 1, end: c.close });
  if (places.length === 0) {
    const units = exportedUnits(reader, locator.kind === "endpoint" ? locator.method : null, isCode);
    return { ...nothing, handler: units.map(text).join("\n"), filters: units.flatMap((u) => filtersIn([u], u)).join("\n") };
  }
  const { own, isOnly } = chosen(reader, places, locator.kind === "endpoint");
  if (own.length === 0) return nothing;
  const handler: string[] = [];
  const filters: string[] = [];
  for (const place of own) {
    if (place.annotationsEnd !== undefined) {
      const head = { start: place.annotationsEnd, end: place.end };
      handler.push(text(place));
      filters.push(names({ start: place.start, end: head.start }), ...annotationsIn(scan, head.start, head.end).map((r) => names(r)));
      continue;
    }
    const parts = place.parts ?? [place];
    handler.push(...parts.map(text), ...callsBehind(reader, place).map((c) => text(argumentsIn(c))));
    filters.push(...filtersIn(parts, place), ...filtersInFront(reader, place).map((c) => names(argumentsIn(c))));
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
