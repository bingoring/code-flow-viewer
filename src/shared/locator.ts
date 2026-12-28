import type { LinkKey, NodeKind } from "./analyzerSchema";

// Locator grammar, node keys and search strings (2-4 domain-entities §2.2, R107, R113, R114).

export type ParsedLocator =
  | { kind: "endpoint"; method: string; path: string }
  | { kind: "socket_event"; event: string }
  | { kind: "queue_action"; action: string }
  | { kind: "cron"; job: string }
  | { kind: "screen"; route: string | null; component: string | null }
  | { kind: "send"; linkKey: LinkKey; file: string; symbol: string }
  | { kind: "function" | "filter"; file: string; symbol: string }
  | { kind: "db_query" | "external_call"; file: string; symbol: string; target: string };

export const METHODS: ReadonlySet<string> = new Set(["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"]);
const HAS_SPACE = /\s/;

function noSpace(s: string): boolean {
  return s.length > 0 && !HAS_SPACE.test(s);
}

// R107 + R108: a file slot is a space-free relative path without `..` segments or NUL characters.
function validFile(file: string): boolean {
  if (!noSpace(file) || file.includes("\0") || file.startsWith("/") || /^[A-Za-z]:/.test(file) || file.includes("\\")) return false;
  return !file.split("/").includes("..");
}

function parseEndpoint(text: string): { method: string; path: string } | null {
  const m = /^(\S+)\s+(\S+)$/.exec(text.trim());
  if (m === null) return null;
  const method = m[1]!.toUpperCase();
  const path = m[2]!;
  if (!METHODS.has(method) || !path.startsWith("/")) return null;
  return { method, path };
}

function parseLinkKey(text: string): LinkKey | null {
  if (text.startsWith("action:")) {
    const value = text.slice(7);
    return noSpace(value) ? { type: "action", value } : null;
  }
  if (text.startsWith("socket:")) {
    const value = text.slice(7);
    return noSpace(value) ? { type: "socket", value } : null;
  }
  if (text.startsWith("http:")) {
    const ep = parseEndpoint(text.slice(5));
    return ep === null ? null : { type: "http", value: `${ep.method} ${ep.path}` };
  }
  return null;
}

function parseSend(text: string): ParsedLocator | null {
  if (!text.startsWith("send:")) return null;
  const rest = text.slice(5);
  for (let at = rest.lastIndexOf("@"); at > 0; at = rest.lastIndexOf("@", at - 1)) {
    const tail = rest.slice(at + 1);
    const hash = tail.indexOf("#");
    if (hash <= 0) continue;
    const file = tail.slice(0, hash);
    const symbol = tail.slice(hash + 1);
    if (!noSpace(file) || symbol.length === 0) continue;
    // The symbol is a plain name or a start-point locator such as "POST /orders/:id/pay".
    let normSymbol = symbol;
    if (HAS_SPACE.test(symbol)) {
      const ep = parseEndpoint(symbol);
      if (ep === null) continue;
      normSymbol = `${ep.method} ${ep.path}`;
    }
    const linkKey = parseLinkKey(rest.slice(0, at));
    if (linkKey === null || !validFile(file)) return null;
    return { kind: "send", linkKey, file, symbol: normSymbol };
  }
  return null;
}

function splitFileSymbol(text: string): { file: string; symbol: string } | null {
  const hash = text.indexOf("#");
  if (hash <= 0) return null;
  const file = text.slice(0, hash);
  const symbol = text.slice(hash + 1);
  if (!validFile(file) || !noSpace(symbol)) return null;
  return { file, symbol };
}

export function parseLocator(kind: NodeKind, locator: string): ParsedLocator | null {
  const text = locator.trim();
  switch (kind) {
    case "endpoint": {
      const ep = parseEndpoint(text);
      return ep === null ? null : { kind, ...ep };
    }
    case "socket_event":
      return text.startsWith("socket:") && noSpace(text.slice(7)) ? { kind, event: text.slice(7) } : null;
    case "queue_action":
      return text.startsWith("action:") && noSpace(text.slice(7)) ? { kind, action: text.slice(7) } : null;
    case "cron":
      return text.startsWith("cron:") && noSpace(text.slice(5)) ? { kind, job: text.slice(5) } : null;
    case "screen": {
      if (!text.startsWith("screen:")) return null;
      const name = text.slice(7);
      if (!noSpace(name)) return null;
      return name.startsWith("/") ? { kind, route: name, component: null } : { kind, route: null, component: name };
    }
    case "send":
      return parseSend(text);
    case "function":
    case "filter": {
      const fs = splitFileSymbol(text);
      return fs === null ? null : { kind, ...fs };
    }
    case "db_query":
    case "external_call": {
      const at = text.lastIndexOf("@");
      if (at <= 0) return null;
      const target = text.slice(at + 1);
      if (!(/^db:\S/.test(target) || /^http:\S/.test(target)) || HAS_SPACE.test(target)) return null;
      const fs = splitFileSymbol(text.slice(0, at));
      return fs === null ? null : { kind, ...fs, target };
    }
  }
}

function format(p: ParsedLocator): string {
  switch (p.kind) {
    case "endpoint":
      return `${p.method} ${p.path}`;
    case "socket_event":
      return `socket:${p.event}`;
    case "queue_action":
      return `action:${p.action}`;
    case "cron":
      return `cron:${p.job}`;
    case "screen":
      return `screen:${p.route ?? p.component ?? ""}`;
    case "send":
      return `send:${p.linkKey.type}:${p.linkKey.value}@${p.file}#${p.symbol}`;
    case "function":
    case "filter":
      return `${p.file}#${p.symbol}`;
    case "db_query":
    case "external_call":
      return `${p.file}#${p.symbol}@${p.target}`;
  }
}

// R107: the normalized locator on success (method upper-cased, single space), the trimmed original otherwise.
export function normalizeLocator(kind: NodeKind, locator: string): string {
  const p = parseLocator(kind, locator);
  return p === null ? locator.trim() : format(p);
}

export function nodeKey(repoKey: string, kind: NodeKind, locator: string): string {
  return `${repoKey}\u0000${kind}\u0000${normalizeLocator(kind, locator)}`;
}

const UNNAMED_FILTER = /^(?:this\.)?[A-Za-z_$][\w$]*\.use#[1-9]\d*$/;

/** R329 (2-11): the symbol of a filter without a name, the n-th unnamed function that a variable takes: `router.use#2`. */
export function isUnnamedFilter(symbol: string): boolean {
  return UNNAMED_FILTER.test(symbol);
}

export function lastName(symbol: string): string {
  const i = symbol.lastIndexOf(".");
  const name = symbol.slice(i + 1);
  return name.length > 0 ? name : symbol;
}

export interface Needle {
  text: string;
  /** `key` is the name of an event, an action or a job; `name` is one of the code. */
  kind: "name" | "key" | "method" | "path";
  /** A path piece with a parameter right after it in the locator: in code a `/` and another piece may follow it. */
  beforeParam?: true;
}

export function isParam(segment: string): boolean {
  return /^:./.test(segment) || /^\{.*\}$/.test(segment) || /^\$\{.*\}$/.test(segment) || /^\[.*\]$/.test(segment);
}

function pathPiece(segments: string[], beforeParam: boolean): Needle | null {
  if (segments.length === 0) return null;
  return { text: `/${segments.join("/")}`, kind: "path", ...(beforeParam ? { beforeParam } : {}) };
}

// R114: the path piece of a route pattern, or null when nothing static is left to look for.
function routePiece(path: string, side: "receive" | "send"): Needle | null {
  const segs = path.split("/").filter((s) => s.length > 0);
  const lastParam = segs.findLastIndex(isParam);
  if (lastParam === -1) return pathPiece(segs.slice(-1), false);
  if (lastParam < segs.length - 1) return pathPiece(segs.slice(lastParam + 1), false);
  if (side === "receive") return null;
  // The last static segment before the parameters at the end ("/orders" in "/api/orders/:id"): the method alone would
  // also pass on a line like `selected.delete(id)`. Code often keeps the front part in a base address, like a path
  // without parameters, so only that one segment is looked for.
  const last = segs.findLastIndex((s) => !isParam(s));
  return last === -1 ? null : pathPiece([segs[last]!], true);
}

function routeStrings(method: string, path: string, side: "receive" | "send"): Needle[] {
  const out: Needle[] = [];
  const m = method.toUpperCase();
  // On the sending side GET has no text in the code (fetch(url)), so it is not searched.
  if (!(side === "send" && m === "GET")) out.push({ text: m.toLowerCase(), kind: "method" });
  const piece = routePiece(path, side);
  if (piece !== null) out.push(piece);
  return out;
}

// R114: the strings that identify a start point or a link key in code. An empty list never passes a check.
export function registrationStrings(p: ParsedLocator | LinkKey, side: "receive" | "send"): Needle[] {
  if (!("kind" in p)) {
    if (p.type === "http") {
      const ep = parseEndpoint(p.value);
      return ep === null ? [] : routeStrings(ep.method, ep.path, side);
    }
    return p.value.length > 0 ? [{ text: p.value, kind: "key" }] : [];
  }
  switch (p.kind) {
    case "endpoint":
      return routeStrings(p.method, p.path, side);
    case "socket_event":
      return [{ text: p.event, kind: "key" }];
    case "queue_action":
      return [{ text: p.action, kind: "key" }];
    case "cron":
      return [{ text: p.job, kind: "key" }];
    case "screen": {
      if (p.component !== null) return [{ text: p.component, kind: "name" }];
      const segs = (p.route ?? "").split("/").filter((s) => s.length > 0);
      const last = segs.findLastIndex((s) => !isParam(s));
      const piece = last === -1 ? null : pathPiece([segs[last]!], last < segs.length - 1);
      return piece === null ? [] : [piece];
    }
    case "send":
      return registrationStrings(p.linkKey, side);
    case "function":
    case "filter":
    case "db_query":
    case "external_call":
      return [{ text: lastName(p.symbol), kind: "name" }];
  }
}

const IDENT = /[\p{L}\p{N}_$]/u;
/** What may stand behind a path; anything else is more of it. */
const AFTER_PATH = /[\s"'`?#),;<>}\]|&]/;
/** Signs that join the words of one name in a text: `order.paid`, `order:paid`, `refund-requested`, `@shop/paid`. */
const JOINS = /[.\-:/@#|+>!*~=\\]/;
/** Behind a method in a text: its end, more methods, or an address: `"GET, POST"`, `"GET /orders"`. */
const AFTER_METHOD = /^\s*(?:$|["'`,|]|(?:get|post|put|patch|delete|head|options)\b)|^(?:\s+|:)(?:\/|\{|\$\{|\*|https?:)/i;
const ONLY_METHODS = /^\s*(?:(?:get|post|put|patch|delete|head|options)[\s,|]+)*$/i;
/** A text in front of a path that goes on with it and has begun a query or a fragment: `"/login?next=" + `. */
const QUERY_IN_FRONT = /[?&#][^"'`]*["'`]\s*\+[^"'`;,]*$/;
/** The most characters in front of a path that are read for it. */
const MAX_FRONT = 500;
/** What a language puts into a text: `${id}`, `#{id}`. */
const INSERTED = /[$#]\{[^{}]*\}/g;

/** Tells for places of a text, asked for from the left to the right, whether they are in a string of the code. */
class Quotes {
  private at = 0;
  private open = -1;

  constructor(private readonly text: string) {}

  /** The index of the quote that opens the string around `i`, or -1. */
  before(i: number): number {
    const { text } = this;
    for (; this.at < i; this.at++) {
      const c = text[this.at]!;
      if (this.open === -1) {
        const isLetter = c === "'" && IDENT.test(text.charAt(this.at - 1)) && IDENT.test(text.charAt(this.at + 1)); // `don't` in a comment
        if ((c === '"' || c === "'" || c === "`") && !isLetter) this.open = this.at;
      } else if (c === "\\") this.at++;
      else if (c === text[this.open] || (c === "\n" && text[this.open] !== "`")) this.open = -1;
    }
    return this.open;
  }
}

/** Whether the path piece that ends at `end` is a whole piece there. */
function endsPiece(text: string, end: number, n: Needle): boolean {
  const slash = text.startsWith("\\/", end) ? end + 1 : end; // in a regular expression
  const next = text.charAt(slash);
  if (next === "/") {
    const after = text.charAt(slash + 1);
    return n.beforeParam === true || after === "" || (AFTER_PATH.test(after) && !text.startsWith("#{", slash + 1));
  }
  // `/orders(/:id)?`, `/orders{/:id}`
  return next === "" || (AFTER_PATH.test(next) && !text.startsWith("#{", slash)) || ((next === "(" || next === "{") && text[end + 1] === "/");
}

/** Whether a path that starts at `i` is one of a query or a fragment: `"/login?next=/orders"`, `"/login#/orders"`. */
function isInQuery(text: string, i: number, quote: number): boolean {
  const start = quote === -1 ? Math.max(...[" ", "\n", '"', "'", "`"].map((c) => text.lastIndexOf(c, i - 1))) : quote;
  const front = text.slice(start + 1, i).replace(INSERTED, "");
  return front.includes("#") || /[?&].*=/s.test(front) || (quote !== -1 && QUERY_IN_FRONT.test(text.slice(Math.max(0, quote - MAX_FRONT), quote)));
}

/** Whether a space joins the text in front of `i`, or behind it (`step` 1), to another word of a string: `"order paid"`, but not `"paid, refunded"`. */
function isJoinedBySpace(text: string, i: number, step: 1 | -1, quote: number): boolean {
  let j = i;
  while (text.charAt(j) === " " || text.charAt(j) === "\t") j += step;
  return j !== i && j !== quote && (IDENT.test(text.charAt(j)) || JOINS.test(text.charAt(j)));
}

/** R357: whether the text at `i` is the needle, and no part of something longer. */
function standsAlone(text: string, i: number, n: Needle, quotes: Quotes): boolean {
  const end = i + n.text.length;
  const [prev, next] = [text.charAt(i - 1), text.charAt(end)];
  if (n.kind === "path") return prev !== "/" && endsPiece(text, end, n) && !isInQuery(text, i, quotes.before(i));
  if (IDENT.test(prev) || prev === "/") return false;
  if (n.kind === "method" && prev === "@" && /^mapping\b/i.test(text.slice(end, end + 8))) return true; // Spring
  if (IDENT.test(next)) return false;
  const quote = quotes.before(i);
  const isInserted = prev === "}"; // `${PREFIX}paid`
  if (n.kind === "name") return quote === -1 || (prev !== "-" && next !== "-" && !isInserted);
  if (n.kind === "method") {
    if (prev === "-" || next === "-") return false;
    return quote === -1 || (ONLY_METHODS.test(text.slice(quote + 1, i)) && AFTER_METHOD.test(text.slice(end, end + 20)));
  }
  if (quote !== -1) return !JOINS.test(prev) && !JOINS.test(next) && !isInserted && !isJoinedBySpace(text, i - 1, -1, quote) && !isJoinedBySpace(text, end, 1, quote);
  if (/[\-/@#]/.test(prev) || /[\-/@#]/.test(next)) return false;
  // `Actions.paid` and `queues.paid.process(run)`, but not `Actions.paid.late`.
  return next !== "." || /^\.[\p{L}\p{N}_$]+\s*\(/u.test(text.slice(end, end + 100));
}

/** The most places of a needle in one text that are looked at (R366). */
const MAX_PLACES = 1000;

/**
 * R113, R357: the index of the first place of the text that holds the needle by itself, or -1. Methods ignore case. In a
 * string a sign may join more words to a name, which the code would tell apart.
 */
export function needleIndex(text: string, n: Needle): number {
  if (n.text.length === 0) return -1;
  const hay = n.kind === "method" ? text.toLowerCase() : text;
  const needle = n.kind === "method" ? n.text.toLowerCase() : n.text;
  const quotes = new Quotes(text);
  let places = 0;
  for (let i = hay.indexOf(needle); i !== -1 && places < MAX_PLACES; i = hay.indexOf(needle, i + 1), places++) if (standsAlone(text, i, n, quotes)) return i;
  return -1;
}

export function containsNeedle(text: string, n: Needle): boolean {
  return needleIndex(text, n) !== -1;
}

/** The same for what a string holds, without its quotes. */
export function stringHolds(value: string, n: Needle): boolean {
  return containsNeedle(`"${value.replaceAll('"', " ")}"`, n);
}

const IMPORT_SCAN_LIMIT = 100;
const STATIC_IMPORT = /^import(?:\s+(?!\()|(?=["'{*]))/;
const MODULE_STRING = /\bfrom\s*["']/;
const EXPORT_FROM_START = /^export\s*(?:type\s*)?[{*]/;
/** What gives a module, or a member of it, and nothing else: `require("a")`, `(await import("a")).b`. A call of what it gives is one. */
const GIVES_MODULE = String.raw`=\s*(?:\(\s*)?(?:require|await\s+import)\([^()]*\)(?:\s*\))?(?:\s*\.\w+)*(?:\s*;)?(?:\s*//.*)?\s*$`;
const REQUIRE_LINE = new RegExp(String.raw`^(?:const|let|var)\s.*${GIVES_MODULE}`);
const REQUIRE_LIST_START = /^(?:const|let|var)\s*\{[^}]*$/;
const REQUIRE_LIST_END = new RegExp(String.raw`^\}.*${GIVES_MODULE}`);
/** Python. */
const FROM_IMPORT = /^from\s+[\w.]+\s+import\b/;
/** The names that a static import binds, and the part of such a statement that a line below the first one may be. */
const IMPORT_CLAUSE = /^import\s+(?:type\s+)?[\w$\s{},*]*$/;
const CLAUSE_PART = /^[\w$\s{},*"'-]*$/;

/** The lines from `i` on that an import may take, without their comments. */
function withoutComments(lines: string[], i: number): string[] {
  const text = lines.slice(i, i + IMPORT_SCAN_LIMIT).join("\n");
  return text.replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, "")).split("\n").map((l) => l.replace(/\/\/.*$/, (c) => (MODULE_STRING.test(c) ? c : "")).trim());
}

/** The last line of the static import that begins at `i`: the one with the module, or `i` when no module follows its names. */
function staticImportEnd(lines: string[], i: number): number {
  const first = lines[i]!.trimStart();
  if (MODULE_STRING.test(first) || /^import\s*["']/.test(first)) return i;
  const parts = withoutComments(lines, i);
  if (!IMPORT_CLAUSE.test(parts[0]!)) return i;
  let text = parts[0]!;
  for (let j = 1; j < parts.length; j++) {
    const part = parts[j]!;
    if (part === "") continue;
    const isOpen = text.lastIndexOf("{") > text.lastIndexOf("}") || text.endsWith(",") || text.endsWith("*");
    if (!isOpen && !/^(?:[{},*]|from\b|as\b)/.test(part)) return i;
    if (MODULE_STRING.test(part) && CLAUSE_PART.test(part.slice(0, part.search(MODULE_STRING)))) return i + j;
    if (!CLAUSE_PART.test(part)) return i;
    text += ` ${part}`;
  }
  return i;
}

/** The last line of the Python import that begins at `i`: a bracket or a `\` lets it go on. */
function fromImportEnd(lines: string[], i: number): number {
  const last = Math.min(lines.length - 1, i + IMPORT_SCAN_LIMIT - 1);
  let j = i;
  if (/\(\s*(?:#.*)?$|\([^)]*$/.test(lines[i]!)) while (j < last && !lines[j]!.includes(")")) j++;
  else while (j < last && lines[j]!.trimEnd().endsWith("\\")) j++;
  return j;
}

/**
 * R113, R360: lines of module-import statements are never searched. Returns an array of the same length with those lines
 * replaced by "": static imports, `export ... from '...'`, `const|let|var ... = require(` and `= await import(`, also with
 * a list of names over several lines, and `from ... import ...` of Python.
 */
export function maskImports(lines: string[]): string[] {
  const out = lines.slice();
  const mask = (from: number, to: number): number => {
    for (let k = from; k <= to; k++) out[k] = "";
    return to;
  };
  for (let i = 0; i < lines.length; i++) {
    const t = lines[i]!.trimStart();
    if (STATIC_IMPORT.test(t)) i = mask(i, staticImportEnd(lines, i));
    else if (FROM_IMPORT.test(t)) i = mask(i, fromImportEnd(lines, i));
    else if (EXPORT_FROM_START.test(t)) {
      const last = Math.min(lines.length - 1, i + IMPORT_SCAN_LIMIT - 1);
      for (let j = i; j <= last; j++) {
        const lt = lines[j]!;
        if (MODULE_STRING.test(lt)) {
          i = mask(i, j);
          break;
        }
        // The export list ended without a module string: a plain `export { a };`.
        if (lt.includes("}") || lt.includes(";")) break;
      }
    } else if (REQUIRE_LINE.test(t)) out[i] = "";
    else if (REQUIRE_LIST_START.test(t)) {
      const last = Math.min(lines.length - 1, i + IMPORT_SCAN_LIMIT - 1);
      let j = i + 1;
      while (j < last && !lines[j]!.trimStart().startsWith("}")) j++;
      if (j <= last && REQUIRE_LIST_END.test(lines[j]!.trimStart())) i = mask(i, j);
    }
  }
  return out;
}
