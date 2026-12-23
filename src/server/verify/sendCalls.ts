import { containsNeedle, METHODS, needleIndex, type Needle } from "../../shared/locator";
import { argumentsOf, firstTokenAt, isMark, languageOf, readAnnotation, scanFile, scanSure, scanText, type Language, type Scan } from "./codeScan";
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
const URL_KEYS = new Set(["url", "uri"]);
/** `/orders/:id` as it is written in a route: nothing is sent there. */
const ROUTE_PARAM = /\/:[A-Za-z_]/;

// R291: a route is registered, mocked or checked in the shapes a request is sent (`api.post("/orders", save)`), so a call
// counts only when its names say that it sends. The names are compared word by word: `httpClient` is `http` and `client`.

/** Calls that do nothing but send. */
const SENDS = new Set(["fetch", "$fetch", "ofetch", "ajax", "request", "axios"]);
/** The first word of a function of the project that sends: `callApi`, `requestJson`; or its last: `authFetch`. */
const SEND_VERBS = new Set(["fetch", "request", "send", "call", "ajax", "http", "api", "async", "do"]);
const NO_SEND_WORDS = new Set(["build", "builder", "create", "make", "mock", "stub", "spy", "match", "matcher", "log", "logger", "key", "id", "name", "option", "options", "config", "permission", "guard", "handler", "route", "router", "spec", "schema", "type", "url", "path", "later", "queue", "mail", "email", "event", "message"]);
/** Variables that are HTTP clients, and those that may be a router or a mock just as well. */
const CLIENT_WORDS = new Set(["axios", "client", "fetch", "fetcher", "ajax", "request", "superagent", "ky", "got", "jquery"]);
const MAYBE_CLIENT_WORDS = new Set(["api", "http"]);
const NO_CLIENT_WORDS = new Set(["mock", "stub", "fake", "spy", "nock", "server", "router", "route", "app", "redis", "cache", "storage", "store", "db"]);
/** What reads the answer of a call: `api.post(…).then(…)`. */
const READS_ANSWER = new Set(["then", "catch", "finally", "subscribe", "pipe", "toPromise", "execute", "enqueue", "done", "fail"]);
/** Modules that register or mock routes with a call that looks like a request. */
const TAKES_REQUESTS = /^(?:msw|nock|fetch-mock|express|hono|fastify|koa|@koa\/router|koa-router|elysia|restify|polka|itty-router)(?:\/|$)/;
/** The most tokens of type arguments that are read. */
const MAX_TYPES = 500;

/** The index of the name a call has: the word before its `(` or before its type arguments. */
function calleeOf({ tokens }: Scan, open: number): number | null {
  let i = open - 1;
  if (isMark(tokens[i], ">")) {
    let depth = 0;
    const last = Math.max(0, i - MAX_TYPES);
    for (; i >= last; i--) {
      if (isMark(tokens[i], ">")) depth++;
      else if (isMark(tokens[i], "<") && --depth === 0) break;
      else if (isMark(tokens[i], ";")) return null;
    }
    i--;
  } else if (isMark(tokens[i], "?.")) i--;
  const name = tokens[i];
  if (name?.kind !== "word" || NO_CALL.has(name.text) || DEFINES.has(tokens[i - 1]?.text ?? "")) return null;
  return i;
}

/** The variable or member a call is made on: `http` in `this.http.post(`. */
function ownerOf({ tokens }: Scan, callee: number): string {
  return isMark(tokens[callee - 1], ".") ? (tokens[callee - 2]?.text ?? "") : "";
}

/** The index where the chain that ends in the name at `callee` begins: `this` in `this.http.post`. */
function chainStart({ tokens, pair }: Scan, callee: number): number {
  let i = callee;
  while (isMark(tokens[i - 1], ".") || isMark(tokens[i - 1], "?.")) {
    let j = i - 2;
    while (tokens[j]?.kind === "close" && pair[j] !== -1) j = pair[j]! - 1;
    if (tokens[j]?.kind !== "word") return j + 1;
    i = j;
  }
  return i;
}

const wordsOf = (name: string): string[] => name.replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 0);

interface FileFacts {
  /** The names of the parameters of every function. */
  parameters: Set<string>;
  /** Whether it imports a module that registers or mocks routes. */
  takesRequests: boolean;
}

/** What `usesAnswer` asks about a whole text; found once per text. */
const facts = new WeakMap<Scan, FileFacts>();

function factsOf(scan: Scan): FileFacts {
  let known = facts.get(scan);
  if (known === undefined) {
    const { tokens } = scan;
    const isImport = (i: number): boolean => tokens[i - 1]?.text === "from" || tokens[i - 2]?.text === "require";
    known = { parameters: parametersOf(scan), takesRequests: tokens.some((t, i) => t.kind === "string" && TAKES_REQUESTS.test(t.text) && isImport(i)) };
    facts.set(scan, known);
  }
  return known;
}

function parametersOf({ tokens, pair, parent }: Scan): Set<string> {
  const out = new Set<string>();
  for (const [i, t] of tokens.entries()) {
    if (t.kind !== "word") continue;
    if (isMark(tokens[i + 1], "=>") || isMark(tokens[i + 1], "->")) out.add(t.text);
    // `{ api }`, a parameter that is taken apart.
    const open = isMark(tokens[parent[i]!], "{") ? parent[parent[i]!]! : parent[i]!;
    if (!isMark(tokens[open], "(") || pair[open] === -1 || !(tokens[i - 1]!.kind === "open" || isMark(tokens[i - 1], ",") || tokens[i - 1]!.kind === "word")) continue;
    if (["if", "for", "while", "switch", "with"].includes(tokens[open - 1]?.text ?? "")) continue;
    const after = tokens[pair[open]! + 1];
    if (["{", "=>", "->", ":", "="].some((m) => isMark(after, m))) out.add(t.text);
  }
  return out;
}

/** Whether a function is written anywhere in the arguments of a call, but for the entries of an object: `wrap((req) => …)`. */
function takesFunction({ tokens, pair }: Scan, open: number, language: Language): boolean {
  for (let i = open + 1; i < pair[open]!; i++) {
    const t = tokens[i]!;
    if (isMark(t, "{")) {
      if (language !== "js") return true; // a lambda of Kotlin
      i = pair[i]!;
    } else if (isMark(t, "=>") || isMark(t, "->") || t.text === "function" || (isMark(t, ":") && isMark(tokens[i + 1], ":"))) return true;
  }
  return false;
}

/** What the names of a call say: it sends, it sends when its answer is used, or nothing. */
function namesSay({ tokens }: Scan, callee: number, named: boolean, language: Language): "sends" | "may send" | null {
  const name = tokens[callee]!.text;
  const owner = isMark(tokens[callee - 1], ".") || isMark(tokens[callee - 1], "?.") ? (tokens[callee - 2]!.kind === "word" ? tokens[callee - 2]!.text : ")") : "";
  const ownerWords = wordsOf(owner);
  if (ownerWords.some((w) => NO_CLIENT_WORDS.has(w))) return null;
  if (named) {
    if (owner.startsWith("$") || ownerWords.some((w) => CLIENT_WORDS.has(w))) return "sends";
    // Java and Kotlin keep the answer of a router too (`val routes = api.post("/orders", save)`).
    return language === "js" && ownerWords.some((w) => MAYBE_CLIENT_WORDS.has(w)) ? "may send" : null;
  }
  if (SENDS.has(name) || (name === "open" && ownerWords.some((w) => w === "xhr" || w === "request" || w === "req"))) return "sends";
  const words = wordsOf(name);
  return (SEND_VERBS.has(words[0] ?? "") || words.at(-1) === "fetch") && !words.some((w) => NO_SEND_WORDS.has(w)) ? "may send" : null;
}

/** R291: whether the answer of a call is used in a way that a registration is not. */
function usesAnswer(scan: Scan, callee: number, open: number, language: Language): boolean {
  const { tokens, pair } = scan;
  const start = chainStart(scan, callee);
  const before = tokens[start - 1];
  if (before?.text === "await" || before?.text === "yield") return true;
  if (isMark(tokens[pair[open]! + 1], ".") && READS_ANSWER.has(tokens[pair[open]! + 2]?.text ?? "")) return true;
  // `return api.post("/orders", save)` may give back a router or a mock.
  if (before?.text !== "return" && !isMark(before, "=>") && !isMark(before, "->") && !(language !== "js" && isMark(before, "="))) return false;
  const { parameters, takesRequests } = factsOf(scan);
  return !takesFunction(scan, open, language) && !parameters.has(tokens[start]!.text) && !takesRequests;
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

/** Whether an address is the path of the needle: one that ends in parameters holds nothing else after its last fixed piece. */
function leadsTo(address: string, path: Needle): boolean {
  const at = needleIndex(address, path);
  if (at === -1 || path.beforeParam !== true) return at !== -1;
  const rest = address.slice(at + path.text.length).split(/[?#]/)[0]!.split("/").filter((p) => p.length > 0);
  return rest.length > 0 && rest.every((p) => VALUE_PIECE.test(p));
}

/** The entries of an object with their key; no key for a shorthand or a spread, whose value starts at the entry. */
function entriesOf(scan: Scan, open: number): { key: string | null; start: number; end: number }[] {
  return argumentsOf(scan, open).map(({ start, end }) => {
    const keyed = isMark(scan.tokens[start + 1], ":") && (scan.tokens[start]!.kind === "word" || scan.tokens[start]!.kind === "string");
    return keyed ? { key: scan.tokens[start]!.text, start: start + 2, end } : { key: null, start, end };
  });
}

/** R290, R291: the lines of the call around the string at `at` when that call sends to `path` with `method`, else null. */
function sendAround(scan: Scan, at: number, method: string, path: Needle, language: Language): SendLines | null {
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
  if (callee === null || isMark(tokens[callee - 1], "@") || ROUTE_PARAM.test(tokens[at]!.text)) return null;
  const name = tokens[callee]!.text;
  const named = METHODS.has(name.toUpperCase());
  const said = namesSay(scan, callee, named, language);
  if (said === null || (said === "may send" && !usesAnswer(scan, callee, open, language))) return null;
  const args = argumentsOf(scan, open);
  const isObject = (a: Range): boolean => isMark(tokens[a.start], "{") && pair[a.start] === a.end - 1;

  // The string is where the call is sent to.
  let address: string | null;
  if (object === -1) {
    const own = args.slice(0, named ? 1 : 2).findIndex((a) => at >= a.start && at < a.end);
    // Behind an address there is only data; `open("POST", "/orders")` has a method there.
    if (own === -1 || (own === 1 && addressOf(scan, args[0]!)?.includes("/") === true)) return null;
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
    if (a.end === a.start + 1 && tokens[a.start]!.kind === "string" && METHODS.has(tokens[a.start]!.text)) given.push(a.start);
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
  const scan = scanText(lines.slice(lineStart - 1, lineEnd).join("\n"), language, lineStart);
  return scan.sure ? scan : null;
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
  const language = languageOf(bare) ?? "js"; // a `.vue` file
  const out: SendLines[] = [];
  const last = firstTokenAt(scan.tokens, lineEnd + 1);
  for (let i = firstTokenAt(scan.tokens, lineStart); i < last; i++) {
    const t = scan.tokens[i]!;
    if (t.kind !== "string" || scan.parent[i] === -1 || !containsNeedle(t.text, path)) continue;
    const call = sendAround(scan, i, method, path, language);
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
      found ||= tokens.slice(a.open, a.end).some((t) => t.kind === "string" && leadsTo(t.text, path));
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
