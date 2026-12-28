import { containsNeedle, METHODS, needleIndex, type Needle } from "../../shared/locator";
import { argumentsOf, firstTokenAt, isMark, languageOf, readAnnotation, scanFile, scanPart, scanSure, wholeOf, type Scan } from "./codeScan";
import { stripDot } from "./sanitize";

// 2-10: sends whose path and method are not on one line. R290-R292 a call over several lines, R293 an annotation.

/** The lines of a call that sends, from its name to the later one of its path and its method. */
export interface SendLines {
  from: number;
  to: number;
}

interface Range {
  start: number;
  end: number;
}

/** Words before a `(` that is no call. */
const NO_CALL = new Set(["if", "for", "while", "switch", "catch", "return", "function", "fun", "await", "typeof", "in", "of", "when", "with"]);
const DEFINES = new Set(["function", "fun"]);
export const URL_KEYS = new Set(["url", "uri"]);
/** `/orders/:id` as it is written in a route: nothing is sent there. */
const ROUTE_PARAM = /\/:[A-Za-z_]/;

// R291: a route is registered, mocked or checked in the shapes a request is sent (`api.post("/orders", save)`), so a call
// counts only when every word of its names is one of these. `httpClient` is `http` and `client`; `clientRoutes` is not known.

/** Calls that do nothing but send. */
export const SENDS = new Set(["fetch", "$fetch", "ofetch", "ajax", "request", "axios"]);
/** Words of a variable that is an HTTP client. */
const CLIENT_WORDS = new Set(["axios", "fetch", "fetcher", "ajax", "request", "superagent", "ky", "got"]);
/** Words of a variable that may be a router or a mock just as well. */
const MAYBE_CLIENT_WORDS = new Set(["api", "http", "https", "rest"]);
/** Words of a function of the project that sends, `callApi` or `requestJson`: one of the first, and any of the second. */
const SEND_WORDS = new Set(["fetch", "request", "send", "call", "ajax", "axios", "http", "api"]);
const SEND_DETAILS = new Set(["do", "json", "body", "form"]);
/** Words that say nothing: `apiV1`, `axiosInstance`, `httpClient`. A `client` alone may be one of a cache or a mock. */
const EMPTY_WORD = /^(?:v?\d+|instance|client)$/;
/** Names of clients that their words do not tell. */
const CLIENTS = new Set(["$", "jQuery", "$http"]);
/** What a chain may begin with: `this.http.post(`, `window.fetch(`. */
const SELF = new Set(["this", "self", "window", "globalThis"]);
const XHR = new Set(["xhr", "req", "request"]);
/** What reads the answer of a call: `api.post(…).then(…)`. */
const READS_ANSWER = new Set(["then", "catch", "finally", "subscribe", "pipe", "toPromise", "execute", "enqueue"]);

/** The most tokens of type arguments that are read. */
const MAX_TYPES = 500;

/** The index of the name a call has: the word before its `(` or before its type arguments. */
export function calleeOf({ tokens, pair }: Scan, open: number): number | null {
  let i = open - 1;
  if (isMark(tokens[i], ">")) {
    let depth = 0;
    const last = Math.max(0, i - MAX_TYPES);
    for (; i >= last; i--) {
      if (isMark(tokens[i], ">")) depth++;
      else if (isMark(tokens[i], "<") && --depth === 0) break;
      else if (tokens[i]!.kind === "close") i = pair[i]!; // `api<{ id: number; name: string }>(`
      else if (isMark(tokens[i], ";")) return null;
    }
    i--;
  } else if (isMark(tokens[i], "?.")) i--;
  const name = tokens[i];
  if (name?.kind !== "word" || NO_CALL.has(name.text) || DEFINES.has(tokens[i - 1]?.text ?? "")) return null;
  return i;
}

/** The names a call is made on, `this` and `http` for `this.http.post(`, and where they begin; null when one is no plain name. */
export function ownersOf({ tokens }: Scan, callee: number): { start: number; owners: string[] } | null {
  const owners: string[] = [];
  let start = callee;
  while (isMark(tokens[start - 1], ".") || isMark(tokens[start - 1], "?.")) {
    const owner = tokens[start - 2]; // none when the text begins in the middle of a chain
    if (owner?.kind !== "word") return null;
    owners.unshift(owner.text);
    start -= 2;
  }
  return { start, owners };
}

export const wordsOf = (name: string): string[] => name.replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 0);

/** Whether a name is made of known words only, and at least one of `needed`. */
function isMadeOf(name: string, needed: Set<string>, others: Set<string>): boolean {
  const words = wordsOf(name);
  return words.some((w) => needed.has(w)) && words.every((w) => needed.has(w) || others.has(w) || EMPTY_WORD.test(w));
}

const isClient = (name: string): boolean => CLIENTS.has(name) || isMadeOf(name, CLIENT_WORDS, MAYBE_CLIENT_WORDS);
const isHttp = (name: string): boolean => isClient(name) || isMadeOf(name, MAYBE_CLIENT_WORDS, CLIENT_WORDS);

/** R291: whether the names of a call, and where they do not suffice the use of its answer, say that it sends. */
function isSend(scan: Scan, callee: number, open: number, named: boolean): boolean {
  const { tokens, pair } = scan;
  const chain = ownersOf(scan, callee);
  if (chain === null) return false;
  const { start, owners } = chain;
  const before = tokens[start - 1];
  if (isMark(before, "@") || before?.text === "new") return false;
  const name = tokens[callee]!.text;
  const owner = owners.at(-1);
  const known = owners.filter((o) => !SELF.has(o));
  if (name === "open") return known.length === 1 && XHR.has(known[0]!);
  if (!known.every(isHttp)) return false;
  if (named ? owner !== undefined && isClient(owner) : SENDS.has(name)) return true;
  if (named ? known.length === 0 : !isMadeOf(name, SEND_WORDS, SEND_DETAILS)) return false;
  const after = tokens[pair[open]! + 2]?.text ?? "";
  return before?.text === "await" || before?.text === "yield" || (isMark(tokens[pair[open]! + 1], ".") && READS_ANSWER.has(after));
}

/** The address an argument makes: its strings put together with `+`, `${}` for every name and call; null for anything else. */
function addressOf({ tokens, pair }: Scan, { start, end }: Range): string | null {
  let out = "";
  let isValue = false;
  for (let i = start; i < end; i++) {
    const t = tokens[i]!;
    if (t.kind === "string") {
      if (isMark(tokens[i + 1], ".")) return null; // `"/orders/".concat(id, "/cancel")`
      out += t.text;
      isValue = false;
    } else if (t.kind === "word") {
      if (!isValue) out += "${}";
      isValue = true;
    } else if (isMark(t, "(") && i > start && tokens[i - 1]!.kind === "word") i = pair[i]!;
    else if (isMark(t, "+")) isValue = false;
    else if (!isMark(t, ".")) return null;
  }
  return out;
}

/** A piece of an address that is a parameter and nothing else: `${}`, `$id`, `{id}`, `42`. */
const VALUE_PIECE = /^(?:\$\{\}|\$\w+|\{[^{}]+\}|\d+)$/;

/** Whether an address is the path of the needle: one that ends in parameters holds nothing else after its last fixed piece. R357: its query is none of the path. */
function leadsTo(whole: string, path: Needle): boolean {
  const address = whole.split(/[?#]/)[0]!;
  const at = needleIndex(address, path);
  if (at === -1 || path.beforeParam !== true) return at !== -1;
  const rest = address.slice(at + path.text.length).split("/").filter((p) => p.length > 0);
  return rest.length > 0 && rest.every((p) => VALUE_PIECE.test(p));
}

/** The entries of an object with their key; no key for a shorthand or a spread, whose value starts at the entry. */
export function entriesOf(scan: Scan, open: number): { key: string | null; start: number; end: number }[] {
  return argumentsOf(scan, open).map(({ start, end }) => {
    const keyed = isMark(scan.tokens[start + 1], ":") && (scan.tokens[start]!.kind === "word" || scan.tokens[start]!.kind === "string");
    return keyed ? { key: scan.tokens[start]!.text, start: start + 2, end } : { key: null, start, end };
  });
}

/** R290, R291: the lines of the call around the string at `at` when that call sends to `path` with `method`, else null. */
function sendAround(scan: Scan, at: number, method: string, path: Needle): SendLines | null {
  const { tokens, pair, parent } = scan;
  let open = parent[at]!;
  let object = -1;
  if (isMark(tokens[open], "{")) {
    object = open;
    open = parent[open]!;
    // Only the first argument is the request; behind an address an object is the data.
    if (object !== open + 1) return null;
  }
  if (!isMark(tokens[open], "(") || pair[open] === -1) return null;
  const callee = calleeOf(scan, open);
  if (callee === null || ROUTE_PARAM.test(tokens[at]!.text)) return null;
  const name = tokens[callee]!.text;
  const named = METHODS.has(name.toUpperCase());
  if (!isSend(scan, callee, open, named)) return null;
  const args = argumentsOf(scan, open);
  const isObject = (a: Range): boolean => isMark(tokens[a.start], "{") && pair[a.start] === a.end - 1;
  const isMethod = (a: Range): boolean => a.end === a.start + 1 && tokens[a.start]!.kind === "string" && METHODS.has(tokens[a.start]!.text);

  // The string is where the call is sent to.
  let address: string | null;
  if (object === -1) {
    const own = args.slice(0, named ? 1 : 2).findIndex((a) => at >= a.start && at < a.end);
    // `open("POST", "/orders")`; behind anything else there is only data.
    if (own === -1 || (own === 1 && !isMethod(args[0]!))) return null;
    address = addressOf(scan, args[own]!);
  } else {
    // `hooks.post({ url: "/orders" })`: of a call by its method the object may be the data, but for these two.
    if (!isObject(args[0]!) || (named && !["request", "$"].includes(tokens[callee - 2]?.text ?? ""))) return null;
    const entry = entriesOf(scan, object).find((e) => at >= e.start && at < e.end);
    // `path` is the address of Node's `http.request`; elsewhere it is a part of a table of routes.
    if (entry?.key == null || !(URL_KEYS.has(entry.key) || (entry.key === "path" && name === "request"))) return null;
    address = addressOf(scan, entry);
  }
  if (address === null || !leadsTo(address, path)) return null;

  const lines = (methodLine: number): SendLines => ({ from: tokens[callee]!.line, to: Math.max(tokens[at]!.line, methodLine) });
  if (named) return name.toUpperCase() === method ? lines(tokens[callee]!.line) : null;
  const given: number[] = [];
  for (const a of args) {
    if (isMethod(a)) given.push(a.start);
    if (!isObject(a)) continue;
    for (const e of entriesOf(scan, a.start)) {
      const single = e.end === e.start + 1;
      if (e.key === null && single && tokens[e.start]!.text === "method") return null; // `{ method }`: known at run time only
      if (e.key !== "method" && !(e.key === "type" && a.start === object)) continue;
      if (!single || tokens[e.start]!.kind !== "string") return null;
      given.push(e.start);
    }
  }
  if (given.length === 0 || given.some((i) => tokens[i]!.text.toUpperCase() !== method)) return null;
  return lines(Math.max(...given.map((i) => tokens[i]!.line)));
}

/** The tokens between two lines of a file that cannot be read as a whole; null when they may begin inside a comment. */
function scanLines(file: string, lines: string[], lineStart: number, lineEnd: number): Scan | null {
  const language = file.endsWith(".vue") ? "js" : languageOf(file);
  if (language === null) return null;
  const above = lines.slice(0, lineStart - 1).join("\n");
  if (above.lastIndexOf("/*") > above.lastIndexOf("*/")) return null;
  return scanPart(file, language, lines, lineStart, lineEnd);
}

/**
 * R290: the calls between two lines that send with the method and to the path of `needles` (R114). Empty for a send
 * that has no method to look for. `lines` are the file's own lines.
 */
export function sendsOverLines(file: string, lines: string[], lineStart: number, lineEnd: number, needles: Needle[]): SendLines[] {
  const method = needles.find((n) => n.kind === "method")?.text.toUpperCase();
  const path = needles.find((n) => n.kind === "path");
  if (method === undefined || path === undefined) return [];
  const bare = stripDot(file);
  const scan = scanSure(bare, lines) ?? scanLines(bare, lines, lineStart, lineEnd);
  if (scan === null) return [];
  const out: SendLines[] = [];
  const last = firstTokenAt(scan.tokens, lineEnd + 1);
  for (let i = firstTokenAt(scan.tokens, lineStart); i < last; i++) {
    const t = scan.tokens[i]!;
    if (t.kind !== "string" || scan.parent[i] === -1 || !containsNeedle(wholeOf(t), path)) continue;
    const call = sendAround(scan, i, method, path);
    if (call !== null && call.from >= lineStart && call.to <= lineEnd) out.push(call);
  }
  return out;
}

/** R293: whether nothing but annotations stands between two lines, one of them `@<method>("<path>")`. */
function hasSendAnnotation(scan: Scan, sendStart: number, fnStart: number, method: string, path: Needle): boolean {
  const { tokens } = scan;
  let found = false;
  let i = firstTokenAt(tokens, sendStart);
  while (i < tokens.length && tokens[i]!.line < fnStart) {
    const a = readAnnotation(scan, i);
    if (a === null) return false;
    if (a.open !== -1 && a.name.toUpperCase() === method) {
      found ||= tokens.slice(a.open, a.end).some((t) => t.kind === "string" && leadsTo(wholeOf(t), path));
    }
    i = a.end;
  }
  return found;
}

/** Words that begin the next declaration of a Kotlin interface. */
const DECLARES = new Set(["fun", "suspend", "val", "var", "public", "private", "protected", "internal", "abstract", "override", "open", "companion", "class", "interface", "object", "data", "sealed", "enum", "typealias", "inline", "operator", "infix"]);

/**
 * Whether the function that begins at `fnStart` has no body for sure: Java ends it with `;`, Kotlin with the next
 * declaration or the end of the interface, and no `{` or `=` comes before that.
 */
function hasNoBody(scan: Scan, fnStart: number, isKotlin: boolean): boolean {
  const { tokens, pair } = scan;
  let i = firstTokenAt(tokens, fnStart);
  for (let a = readAnnotation(scan, i); a !== null; a = readAnnotation(scan, i)) i = a.end;
  while (i < tokens.length && !isMark(tokens[i], "(")) {
    if (tokens[i]!.kind === "open" || tokens[i]!.kind === "close") return false;
    i++;
  }
  if (i === tokens.length) return false;
  let types = 0;
  for (i = pair[i]! + 1; i < tokens.length; i++) {
    const t = tokens[i]!;
    if (isMark(t, "{") || isMark(t, "=")) return false;
    if (isMark(t, ";")) return true;
    if (t.kind === "close") return isKotlin && types === 0 && t.text === "}";
    if (t.kind === "open") i = pair[i]!;
    else if (isMark(t, "<")) types++;
    else if (isMark(t, ">")) types--;
    else if (isKotlin && types === 0 && t.line > tokens[i - 1]!.line && (tokens[i - 1]!.kind !== "mark" || isMark(tokens[i - 1], ">") || isMark(tokens[i - 1], "?"))) {
      if (isMark(t, "@") || DECLARES.has(t.text)) return true;
    }
  }
  return false;
}

/** R293: a send that starts above a function's first line, at the annotation that makes the function send. */
export function sendsByAnnotation(file: string, lines: string[], sendStart: number, fnStart: number, method: string, path: Needle): boolean {
  const language = languageOf(stripDot(file));
  if (sendStart >= fnStart || language === null || language === "js") return false;
  const scan = scanFile(file, lines);
  return scan !== null && hasSendAnnotation(scan, sendStart, fnStart, method.toUpperCase(), path) && hasNoBody(scan, fnStart, language === "kotlin");
}
