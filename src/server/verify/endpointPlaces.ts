import { isParam, METHODS, registrationStrings, stringHolds, type Needle, type ParsedLocator } from "../../shared/locator";
import { pathsOf, textOfValue } from "./allRoutes";
import { argumentsOf, isMark, isWord, readAnnotation, wholeOf, type Scan, type Token } from "./codeScan";
import { conditionUnit, unitAt } from "./ownUnits";
import { holdsFor } from "./statements";
import { holdsOnlyTexts, type Call, type StatementReader, type Unit } from "./statementReader";
import { isDot } from "./useOrder";

// R405 (R-1): the places of a statement that register an endpoint. The method and the path of a place are those of one call, of
// one annotated function, or of one entry of a table; what stands in the arguments of another registration is none.

/** A place that may register the start point. The lower the rank, the more it fits. */
export interface Place extends Unit {
  rank: number;
  /** The paths that it registers; null when they are not known. */
  paths: string[] | null;
  /** The parts of the unit that count, where not all of it does. */
  parts?: { start: number; end: number }[];
  /** For an annotation, whose unit is the head of the function below it: where the annotations end. */
  annotationsEnd?: number;
  /** A `.all(`, which registers every method. */
  isAll?: true;
}

export type Endpoint = Extract<ParsedLocator, { kind: "endpoint" }>;

/** How well a route fits the path of an endpoint. */
export const RANK = {
  /** The same path. */
  same: 1,
  /** The end of the path: the router is mounted with what stands in front. */
  end: 2,
  /** It may be the path: a part is not known, or the root of a router. */
  maybe: 3,
  /** Nothing of the path is known. */
  unknown: 4,
  /** Another path. */
  other: 5,
} as const;

/** The most places of a statement that are read (R366): the time for one grows with the size of the statement. */
export const MAX_PLACES = 200;

const UNKNOWN = "${}";
const isStatic = (piece: string): boolean => /^[\p{L}\p{N}_.~%@&=,'!-]+$/u.test(piece);
const piecesOf = (path: string): string[] => path.split("/").filter((p) => p.length > 0);

/** Compares a route with the path of an endpoint piece by piece. */
export function fits(route: string, path: string): number {
  if (route === path) return RANK.same;
  const claimed = piecesOf(path);
  const pieces = piecesOf(route.replace(/\$$/, ""));
  // `${BASE}/orders`
  const isBehindBase = !route.startsWith("/") && pieces[0]?.includes(UNKNOWN) === true;
  if (isBehindBase) pieces.shift();
  if (pieces.length === 0) return claimed.some(isParam) ? RANK.other : RANK.maybe;
  if (pieces.length > claimed.length) return RANK.other;
  let isSure = !isBehindBase;
  for (const [i, piece] of pieces.entries()) {
    const other = claimed[claimed.length - pieces.length + i]!;
    if (piece === other) continue;
    if (isParam(piece) || isStatic(piece)) {
      if (!isParam(piece) || !isParam(other)) return RANK.other;
    } else isSure = false;
  }
  if (!isSure) return RANK.maybe;
  return pieces.length === claimed.length ? RANK.same : RANK.end;
}

/** The route of a regular expression that is made of pieces only: `/^\/orders\/(\d+)$/`; null for another one. */
function routeOfRegex(source: string): string | null {
  const body = /^\/\^?((?:\\\/(?:[\w.~%-]|\\[.-]|\((?:[^()]|\\.)*\)[+*?]?)+)+)(?:\\\/\??)?\$?\/[a-z]*$/.exec(source)?.[1];
  return body === undefined ? null : body.split("\\/").map((p) => (p.includes("(") ? ":x" : p.replaceAll("\\", ""))).join("/");
}

/** Keys that hold the path of a route, and those that hold its method. */
const PATH_KEY = /^(?:path|url|uri|route|pattern|value)$/;
const METHOD_KEY = /^(?:methods?|verb|httpMethod|type)$/;
const isRoute = (text: string): boolean => /^(?:\$\{\})?\//.test(text);
const withSlash = (text: string): string => (isRoute(text) ? text : `/${text}`);

/** The annotations around the token at `i`, and the head of the function below them. */
export function declarationAround(scan: Scan, i: number): { start: number; annotationsEnd: number; end: number } {
  const { tokens, pair } = scan;
  let start = 0;
  let annotationsEnd = 0;
  while (annotationsEnd <= i) {
    start = annotationsEnd;
    for (let a = readAnnotation(scan, annotationsEnd); a !== null; a = readAnnotation(scan, annotationsEnd)) annotationsEnd = a.end;
    if (annotationsEnd <= i) annotationsEnd++;
  }
  let end = annotationsEnd;
  while (end < tokens.length && !isMark(tokens[end], "{") && !isMark(tokens[end], ";")) end = tokens[end]!.kind === "open" ? pair[end]! + 1 : end + 1;
  return { start, annotationsEnd, end: Math.min(end, tokens.length) };
}

export class EndpointPlaces {
  private readonly scan: Scan;
  private readonly piece: Needle | undefined;
  /** The brackets that hold a method as a text: what stands deeper in them is of that registration. */
  private readonly ofMethod: Set<number>;

  /** `isCode` tells which tokens may name something; `lines` are those of the file. */
  constructor(
    private readonly reader: StatementReader,
    private readonly endpoint: Endpoint,
    private readonly lines: string[],
    private readonly isCode: (t: Token) => boolean,
  ) {
    this.scan = reader.scan;
    this.piece = registrationStrings(endpoint, "receive").find((n) => n.kind === "path");
    const { tokens, parent } = this.scan;
    this.ofMethod = new Set(tokens.flatMap((t, i) => (t.kind === "string" && METHODS.has(t.text.toUpperCase()) && reader.callAt(i) === undefined ? [parent[i]!] : [])));
  }

  /** The places that register the endpoint, or may; none when there are too many. */
  read(): Place[] {
    const { tokens } = this.scan;
    const at = tokens.flatMap((t, i) => (this.namesMethod(t, i) && this.isCode(t) ? [i] : []));
    if (at.length > MAX_PLACES) return [];
    const places = at.flatMap((i) => this.placesAt(i)).filter((p) => p.rank < RANK.other);
    // `.all(` stands for the method only where no call of the method fits.
    if (places.some((p) => p.rank < RANK.unknown)) return places.filter((p) => p.rank < RANK.unknown);
    const all = this.everyMethod();
    if (all.length > 0) return all;
    return places.length === 1 ? places : [];
  }

  /** Whether a token may say the method: `router.get`, `"GET"`, `RequestMethod.GET`, `{ GET: … }`, `@GetMapping`. */
  private namesMethod(t: Token, i: number): boolean {
    const { method } = this.endpoint;
    if (t.kind === "string") return this.reader.callAt(i) !== undefined ? t.text.toUpperCase() === method : stringHolds(wholeOf(t), { text: method.toLowerCase(), kind: "method" });
    if (t.kind !== "word") return false;
    const name = t.text.toUpperCase();
    return name === method || (name === `${method}MAPPING` && isMark(this.scan.tokens[i - 1], "@"));
  }

  /** Whether the token at `i` is a key of an object: `{ GET: a }`, `{ GET(req) { … } }`, `{ GET }`. */
  private isKey(i: number): boolean {
    const { tokens, parent } = this.scan;
    const [before, after] = [tokens[i - 1], tokens[i + 1]];
    const inObject = parent[i] === -1 || isMark(tokens[parent[i]!], "{");
    if (!inObject || !(before === undefined || isMark(before, "{") || isMark(before, ",") || isWord(before, "async"))) return false;
    return isMark(after, ":") || (tokens[i]!.kind === "word" && (after === undefined || isMark(after, ",") || isMark(after, "}")));
  }

  private rankOf(routes: string[]): number {
    return Math.min(RANK.other, ...routes.map((r) => fits(r, this.endpoint.path)));
  }

  private placesAt(i: number): Place[] {
    const { reader } = this;
    const { tokens } = this.scan;
    if (isMark(tokens[i - 1], "@")) return this.annotated(i);
    const call = reader.callAt(i);
    if (call !== undefined && !this.isMethodOfObject(i)) return this.called(call);
    if (tokens[i]!.text.toUpperCase() === this.endpoint.method && (this.isKey(i) || this.isMethodOfObject(i))) return this.keyed(i);
    if (tokens[i]!.kind === "word") {
      // `RequestMethod.GET`, and `get` as a name is none.
      if (tokens[i]!.text !== this.endpoint.method || !(isDot(tokens[i - 1]) || isMark(tokens[i - 1], ":") || isMark(tokens[i - 1], "=")) || isDot(tokens[i + 1])) return [];
    }
    return this.written(i);
  }

  /** `{ GET(req) { … } }` */
  private isMethodOfObject(i: number): boolean {
    const { tokens, pair, parent } = this.scan;
    const before = tokens[i - 1];
    const inObject = parent[i] !== -1 && isMark(tokens[parent[i]!], "{") && (isMark(before, "{") || isMark(before, ",") || isWord(before, "async"));
    return inObject && isMark(tokens[i + 1], "(") && isMark(tokens[pair[i + 1]! + 1], "{");
  }

  /** Whether the token at `i` stands in the arguments of another registration, or in the function of a filter. */
  private isInAnother(i: number): boolean {
    const { parent } = this.scan;
    for (let open = parent[i]!, n = 0; open !== -1 && n < MAX_PLACES; open = parent[open]!, n++) if (this.ofMethod.has(open)) return true;
    return this.isInCallOfAnother(i);
  }

  private isInCallOfAnother(i: number): boolean {
    const { reader } = this;
    return reader.callsAround(i).some(({ call, isInFunction }) => {
      const name = reader.nameOf(call);
      if (reader.isDecorator(call)) return false;
      return METHODS.has(name.toUpperCase()) || name === "all" || name === "del" || (name === "use" && isInFunction);
    });
  }

  /** `@Get("orders")`, `@GetMapping`, `@GET @Path("/orders")`. */
  private annotated(i: number): Place[] {
    const { tokens } = this.scan;
    const { start, annotationsEnd, end } = declarationAround(this.scan, i);
    const own = readAnnotation(this.scan, i - 1);
    let routes: string[] | null = own === null || own.open === -1 ? ["/"] : this.annotationRoutes(own.open);
    for (let j = start; j < annotationsEnd; j++) {
      const other = readAnnotation(this.scan, j);
      if (other === null) continue;
      if (other.name === "Path" && other.open !== -1 && isWord(tokens[i], this.endpoint.method)) routes = this.annotationRoutes(other.open);
      j = other.end - 1;
    }
    return [this.declared(i, { start, end, annotationsEnd }, routes)];
  }

  private declared(i: number, around: { start: number; end: number; annotationsEnd: number }, routes: string[] | null): Place {
    const rank = routes !== null ? this.rankOf(routes) : this.piece === undefined ? RANK.unknown : RANK.other;
    return { rank, ...around, call: this.reader.callAt(i) ?? null, paths: routes };
  }

  /** The routes in the brackets of an annotation: `("orders")`, `(["a", "b"])`, `({ path: "a" })`, `(value = "/a", produces = "b")`; null when they are not read. */
  private annotationRoutes(open: number): string[] | null {
    const { tokens, pair } = this.scan;
    const args = argumentsOf(this.scan, open);
    const isNamed = (a: { start: number }): boolean => isWord(tokens[a.start]) && isMark(tokens[a.start + 1], "=");
    const named = args.filter((a) => isNamed(a) && PATH_KEY.test(tokens[a.start]!.text)).map((a) => ({ start: a.start + 2, end: a.end }));
    const [value] = named.length > 0 ? named : args.filter((a) => !isNamed(a));
    if (value === undefined) return ["/"];
    const isList = pair[value.start] === value.end - 1;
    const entries = isList ? argumentsOf(this.scan, value.start) : [value];
    const isObject = isList && isMark(tokens[entries[0]?.start === undefined ? -1 : entries[0].start + 1], ":");
    const values = isObject ? entries.filter((e) => PATH_KEY.test(tokens[e.start]!.text)).map((e) => ({ start: e.start + 2, end: e.end })) : entries;
    if (isObject && values.length === 0) return ["/"];
    const texts = values.flatMap((v) => textOfValue(tokens, v) ?? []);
    return texts.length === 0 ? null : texts.map(withSlash);
  }

  /** `router.get("/orders", …)`, `router.route("/orders").get(…)`. */
  private called(call: Call): Place[] {
    const { reader } = this;
    if (this.isInAnother(call.name)) return [];
    const routes = this.routesOf(call);
    const rank = routes !== null ? this.rankOf(routes) : this.piece === undefined && this.hasHandler(call) ? RANK.unknown : RANK.other;
    return [{ rank, start: call.open + 1, end: call.close, call: reader.callOf(call.open)!, paths: routes }];
  }

  /** The route strings of a call: its own, or those of the call in front of it that names a path; null when they are not known, and none for a text that is no route. */
  private routesOf(call: Call): string[] | null {
    const { reader, scan } = this;
    const { tokens } = scan;
    const texts = pathsOf(scan, call.open);
    const own = texts.filter((t) => isRoute(t) || t === "");
    if (own.length > 0) return own;
    const first = tokens[call.open + 1];
    if (first?.behindRegex === true && first.line === tokens[call.open]!.line) {
      const route = routeOfRegex(this.lines[first.line - 1]!.slice(tokens[call.open]!.col + 1, first.col).trim());
      if (route !== null) return [route];
    }
    for (let c = reader.before(call); c !== undefined; c = reader.before(c)) {
      const name = reader.nameOf(c);
      if (METHODS.has(name.toUpperCase()) || name === "use" || name === "all" || name === "on") continue;
      const paths = pathsOf(scan, c.open).filter(isRoute);
      if (paths.length > 0) return paths;
    }
    // `cache.get("orders")`, and `Route.get("orders/:id", show)`
    if (texts.length === 0) return null;
    const route = `/${texts[0]!}`;
    return this.piece === undefined && fits(route, this.endpoint.path) < RANK.other ? [route] : [];
  }

  /** Whether a call that names no path takes a handler: more than one argument, or a block behind it. */
  private hasHandler(call: Call): boolean {
    const { tokens } = this.scan;
    return argumentsOf(this.scan, call.open).length > 1 || isMark(tokens[call.close + 1], "{");
  }

  /** `.all(` of the path. */
  private everyMethod(): Place[] {
    const { reader } = this;
    const calls = reader.calls.filter((c) => reader.nameOf(c) === "all" && isDot(this.scan.tokens[c.name - 1]));
    if (calls.length > MAX_PLACES) return [];
    return calls.flatMap((c) => this.called(c)).filter((p) => p.rank <= RANK.end).map((p) => ({ ...p, isAll: true as const }));
  }

  /** `{ GET: list }` of a path, `{ "/orders": { GET: list } }`, `{ GET: { "/orders": list } }`. */
  private keyed(i: number): Place[] {
    const { reader, scan } = this;
    const { tokens, pair, parent } = scan;
    if (this.isInAnother(i)) return [];
    const unit = unitAt(reader, i);
    if (unit === null) return [];
    const inner = isMark(tokens[i + 1], ":") && isMark(tokens[i + 2], "{") ? i + 2 : -1;
    const routes = inner === -1 ? [] : argumentsOf(scan, inner).filter((e) => tokens[e.start]!.kind === "string" && isMark(tokens[e.start + 1], ":") && isRoute(wholeOf(tokens[e.start]!)));
    if (routes.length > 0) return routes.slice(0, MAX_PLACES).map((e) => ({ rank: this.rankOf([wholeOf(tokens[e.start]!)]), start: e.start + 2, end: e.end, call: null, paths: [wholeOf(tokens[e.start]!)] }));
    let around = parent[i]!;
    for (let n = 0; n < MAX_AROUND; n++) {
      const found = this.pathOfKey(around) ?? this.pathInObject(around, i);
      if (found !== undefined) return [{ rank: found === null ? (this.piece === undefined ? RANK.unknown : RANK.other) : this.rankOf(found), ...unit, paths: found }];
      if (around === -1 || isMark(tokens[around], "(")) break;
      around = parent[around]!;
    }
    // The path of an object that begins above the statement is not known.
    return parent[i] === -1 && pair[i] === -1 && this.piece === undefined && isMark(tokens[i + 1], ":") ? [{ rank: RANK.unknown, ...unit, paths: null }] : [];
  }

  /** The path that is the key of the object at `open`: `"/orders": {`. */
  private pathOfKey(open: number): string[] | undefined {
    const { tokens } = this.scan;
    const key = tokens[open - 2];
    return open > 1 && isMark(tokens[open], "{") && isMark(tokens[open - 1], ":") && key?.kind === "string" && isRoute(wholeOf(key)) ? [wholeOf(key)] : undefined;
  }

  /** The entries in the bracket at `open` (-1 for those of the statement around `i`). */
  private entriesIn(open: number, i: number): { start: number; end: number }[] {
    if (open !== -1) return argumentsOf(this.scan, open);
    const { tokens, pair } = this.scan;
    const out: { start: number; end: number }[] = [];
    const isEnd = (j: number): boolean => isMark(tokens[j], ";") || (tokens[j]!.kind === "close" && pair[j] === -1);
    let isOwn = false;
    let start = 0;
    let own: { start: number; end: number }[] = [];
    for (let j = 0; j <= tokens.length; j++) {
      if (j < tokens.length && tokens[j]!.kind === "open") {
        isOwn ||= j <= i && i <= pair[j]!;
        j = pair[j]!;
        continue;
      }
      isOwn ||= j === i;
      if (j < tokens.length && !isEnd(j) && !isMark(tokens[j], ",")) continue;
      if (j > start) own.push({ start, end: j });
      start = j + 1;
      if (j < tokens.length && isMark(tokens[j], ",")) continue;
      if (isOwn) return own;
      own = [];
    }
    return out;
  }

  /** The value of the key of an object that holds its path: null when it is no text, undefined when it has none. */
  private pathInObject(open: number, i: number): string[] | null | undefined {
    const { tokens } = this.scan;
    if (open !== -1 && !isMark(tokens[open], "{")) return undefined;
    const values = this.entriesIn(open, i).filter((e) => PATH_KEY.test(tokens[e.start]!.text) && isMark(tokens[e.start + 1], ":"));
    if (values.length === 0) return undefined;
    const texts = values.flatMap((v) => (isMark(tokens[v.start + 2], "[") ? argumentsOf(this.scan, v.start + 2) : [{ start: v.start + 2, end: v.end }])).flatMap((v) => textOfValue(tokens, v) ?? []);
    return texts.length === 0 ? null : texts.map(withSlash);
  }

  /** `app.on("GET", "/a", b)`, `server.route({ method: "GET", path: "/a", handler: b })`, `"GET /a": b`, `["GET", "/a", b]`. */
  private written(i: number): Place[] {
    const { reader, scan } = this;
    const { tokens, pair, parent } = scan;
    if (this.isInCallOfAnother(i)) return [];
    const whole = tokens[i]!.kind === "string" ? /^\s*[A-Za-z]+\s+((?:\$\{\})?\/\S*)\s*$/.exec(wholeOf(tokens[i]!))?.[1] : undefined;
    if (whole !== undefined) return this.isInAnother(parent[i]!) ? [] : [{ rank: this.rankOf([whole]), ...(unitAt(reader, i) ?? { start: i, end: i, call: null }), paths: [whole] }];
    let around = parent[i]!;
    for (let n = 0; n < MAX_AROUND; n++) {
      const routes = this.pathOfKey(around) ?? this.pathInObject(around, i) ?? this.pathBeside(around, i);
      if (routes !== undefined) {
        if (around !== -1 && this.isInAnother(around)) return [];
        const rank = routes === null ? (this.piece === undefined ? RANK.unknown : RANK.other) : this.rankOf(routes);
        return this.isMethodHere(around, i) ? [{ rank, ...this.unitIn(around, i), paths: routes }].filter((p) => p.start <= p.end) : [];
      }
      if (around === -1 || isMark(tokens[around], "(")) break;
      around = parent[around]!;
    }
    const call = parent[i] === -1 ? undefined : reader.callOf(parent[i]!);
    // `app.on("GET", ORDER, show)`
    if (call !== undefined && this.piece === undefined && !reader.isDecorator(call) && call.open === i - 1 && argumentsOf(scan, call.open).length > 2) return this.isInAnother(call.open) ? [] : [{ rank: RANK.unknown, start: call.open + 1, end: pair[call.open]!, call, paths: null }];
    return [];
  }

  /** The routes among the texts beside the one at `i`; in the condition of an `if` at any depth. */
  private pathBeside(open: number, i: number): string[] | undefined {
    const { tokens, pair, parent } = this.scan;
    const isIn = (j: number): boolean => {
      if (parent[j] === open) return true;
      if (isWord(tokens[open - 1], "if")) return true;
      return parent[parent[j]!] === open && (isMark(tokens[parent[j]!], "[") || conditionCall(tokens, parent[j]!));
    };
    const range = open === -1 ? this.rangeAround(i) : { start: open + 1, end: pair[open]! };
    if (open !== -1 && isMark(tokens[open], "{")) return undefined;
    const out: string[] = [];
    for (let j = range.start; j < range.end; j++) if (j !== i && tokens[j]!.kind === "string" && isRoute(wholeOf(tokens[j]!)) && isIn(j) && (!isCompared(tokens, j) || holdsFor(this.scan, j, open))) out.push(wholeOf(tokens[j]!));
    return out.length === 0 ? undefined : out;
  }

  /** The statement around `i` among those of the line. */
  private rangeAround(i: number): { start: number; end: number } {
    const entries = this.entriesIn(-1, i);
    return entries.length === 0 ? { start: 0, end: this.scan.tokens.length } : { start: entries[0]!.start, end: entries.at(-1)!.end };
  }

  /** Whether an object that has a key for its method has the text at `i` there. */
  private isMethodHere(open: number, i: number): boolean {
    const { tokens } = this.scan;
    if (open !== -1 && !isMark(tokens[open], "{")) return true;
    const entries = this.entriesIn(open, i).filter((e) => METHOD_KEY.test(tokens[e.start]!.text) && isMark(tokens[e.start + 1], ":"));
    const own = entries.filter((e) => /^(?:methods?|verb|httpMethod)$/.test(tokens[e.start]!.text));
    const keys = own.length > 0 ? own : entries;
    return keys.length === 0 || keys.some((e) => e.start < i && i < e.end);
  }

  /** What the place in the bracket at `open` leads to; for a condition its branch. */
  private unitIn(open: number, i: number): Unit & { annotationsEnd?: number } {
    const { reader, scan } = this;
    const { tokens, pair, parent } = scan;
    const condition = conditionUnit(reader, i);
    if (condition !== undefined) return condition === null || !holdsFor(scan, i, open) ? { start: 1, end: 0, call: null } : condition;
    if (open === -1) return { ...this.rangeAround(i), call: null };
    const call = reader.callAround(open + 1);
    if (call !== null && reader.isDecorator(call)) {
      return { ...declarationAround(scan, call.name), call };
    }
    // `with({ method: "GET", path: "/a" }, b)`: the handler stands behind the object.
    const isBare = call !== null && parent[open] === call.open && holdsOnlyTexts(scan, open + 1, pair[open]!) && argumentsOf(scan, call.open).length > 1;
    return isBare ? { start: call.open + 1, end: call.close, call } : { start: open + 1, end: pair[open]!, call };
  }
}

/** The most brackets around the text of a method in which its path is looked for. */
const MAX_AROUND = 10;

/** `url.startsWith(` */
const conditionCall = (tokens: Token[], open: number): boolean => isMark(tokens[open], "(") && isWord(tokens[open - 1]) && isDot(tokens[open - 2]) && /^(?:startsWith|equals|is|match|test|includes)$/.test(tokens[open - 1]!.text);

const isCompared = (tokens: Token[], j: number): boolean => ["==", "===", "!=", "!=="].some((m) => isMark(tokens[j - 1], m) || isMark(tokens[j + 1], m));
