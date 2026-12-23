import { containsNeedle, METHODS, type Needle } from "../../shared/locator";
import { argumentsOf, firstTokenAt, isMark, languageOf, readAnnotation, scanFile, scanText, type Scan } from "./codeScan";
import { stripDot } from "./sanitize";

// 2-10: sends whose path and method are not on one line. R290-R292 a call over several lines, R293 an annotation.

/** The lines of a call that sends, from its name to the later one of its path and its method. */
export interface SendLines {
  from: number;
  to: number;
}

/** Words before a `(` that is no call. */
const NO_CALL = new Set(["if", "for", "while", "switch", "catch", "return", "function", "fun", "await", "typeof", "in", "of", "when", "with"]);
const DEFINES = new Set(["function", "fun"]);
const URL_KEYS = new Set(["url", "uri"]);
/** Variables that take requests: `router.post("/orders", save)` registers. */
const TAKES_REQUESTS = /^(?:app|server|fastify|router)$|Router$/;
/** `/orders/:id` as it is written in a route: nothing is sent there. */
const ROUTE_PARAM = /\/:[A-Za-z_]/;

/** The index of the name a call has: the word before its `(` or before its type arguments. */
function calleeOf({ tokens }: Scan, open: number): number | null {
  let i = open - 1;
  if (isMark(tokens[i], ">")) {
    let depth = 0;
    for (; i >= 0; i--) {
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

/** Whether an argument is an address: a string, alone or put together with `+` from names and calls. */
function isAddress({ tokens, pair }: Scan, { start, end }: { start: number; end: number }): boolean {
  for (let i = start; i < end; i++) {
    const t = tokens[i]!;
    if (isMark(t, "(") && i > start && tokens[i - 1]!.kind === "word") i = pair[i]!;
    else if (t.kind !== "word" && t.kind !== "string" && !isMark(t, "+") && !isMark(t, ".")) return false;
  }
  return true;
}

/** The entries of an object with their key; no key for a shorthand or a spread, whose value starts at the entry. */
function entriesOf(scan: Scan, open: number): { key: string | null; start: number; end: number }[] {
  return argumentsOf(scan, open).map(({ start, end }) => {
    const keyed = isMark(scan.tokens[start + 1], ":") && (scan.tokens[start]!.kind === "word" || scan.tokens[start]!.kind === "string");
    return keyed ? { key: scan.tokens[start]!.text, start: start + 2, end } : { key: null, start, end };
  });
}

/** R290, R291: the lines of the call around the string at `at` when that call sends to it with `method`, else null. */
function sendAround(scan: Scan, at: number, method: string): SendLines | null {
  const { tokens, pair, parent } = scan;
  let open = parent[at]!;
  let object = -1;
  if (isMark(tokens[open], "{")) {
    object = open;
    open = parent[open]!;
  }
  if (!isMark(tokens[open], "(") || pair[open] === -1 || isMark(tokens[pair[open]! + 1], "{") || isMark(tokens[pair[open]! + 1], "=>")) return null;
  const callee = calleeOf(scan, open);
  if (callee === null || ROUTE_PARAM.test(tokens[at]!.text)) return null;
  const name = tokens[callee]!.text;
  if (name === "route" || (isMark(tokens[callee - 1], ".") && TAKES_REQUESTS.test(tokens[callee - 2]?.text ?? ""))) return null;
  const args = argumentsOf(scan, open);
  const isObject = (a: { start: number; end: number }): boolean => isMark(tokens[a.start], "{") && pair[a.start] === a.end - 1;
  const own = args.findIndex((a) => at >= a.start && at < a.end);
  if (own === -1) return null;
  const named = METHODS.has(name.toUpperCase());

  // The string is where the call is sent to.
  if (object === -1) {
    if (own > (named ? 0 : 1) || !isAddress(scan, args[own]!)) return null;
  } else {
    if (args[own]!.start !== object || !isObject(args[own]!)) return null;
    const entries = entriesOf(scan, object);
    const entry = entries.find((e) => at >= e.start && at < e.end);
    // `path` is the address of Node's `http.request`; elsewhere it is a part of a table of routes, like `handler`.
    if (entry?.key == null || !(URL_KEYS.has(entry.key) || (entry.key === "path" && name === "request")) || !isAddress(scan, entry)) return null;
    if (entries.some((e) => e.key === "handler")) return null;
  }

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

/**
 * R290: the calls between two lines that send with the method and to the path of `needles` (R114). Empty for a send
 * that has no method to look for. `lines` are the masked lines of the file (R113).
 */
export function sendsOverLines(file: string, lines: string[], lineStart: number, lineEnd: number, needles: Needle[]): SendLines[] {
  const method = needles.find((n) => n.kind === "method")?.text.toUpperCase();
  const path = needles.find((n) => n.kind === "path");
  const language = file.endsWith(".vue") ? "js" : languageOf(stripDot(file));
  if (method === undefined || path === undefined || language === null) return [];
  const scan = scanText(lines.slice(lineStart - 1, lineEnd).join("\n"), language, lineStart);
  if (!scan.sure) return [];
  const out: SendLines[] = [];
  for (const [i, t] of scan.tokens.entries()) {
    if (t.kind !== "string" || scan.parent[i] === -1 || !containsNeedle(t.text, path)) continue;
    const call = sendAround(scan, i, method);
    if (call !== null) out.push(call);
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
    if (a === null || tokens[a.end - 1]!.line >= fnStart) return false;
    if (a.open !== -1 && a.name.toUpperCase() === method) {
      found ||= tokens.slice(a.open, a.end).some((t) => t.kind === "string" && containsNeedle(t.text, path));
    }
    i = a.end;
  }
  return found;
}

/** Whether the function that begins at `fnStart` has no body: neither `{` nor `=` after its parameters. */
function hasNoBody(scan: Scan, fnStart: number): boolean {
  const { tokens, pair } = scan;
  let i = firstTokenAt(tokens, fnStart);
  for (let a = readAnnotation(scan, i); a !== null; a = readAnnotation(scan, i)) i = a.end;
  while (i < tokens.length && !isMark(tokens[i], "(")) {
    if (tokens[i]!.kind === "open" || tokens[i]!.kind === "close") return false;
    i++;
  }
  if (i === tokens.length) return false;
  for (i = pair[i]! + 1; i < tokens.length; i++) {
    const t = tokens[i]!;
    if (isMark(t, "{") || isMark(t, "=")) return false;
    if (isMark(t, "}") || isMark(t, ";")) return true;
    // The next declaration starts on a line of its own; a return type or a `throws` may too.
    if (t.line > tokens[i - 1]!.line && !isMark(t, ":") && t.text !== "throws" && t.text !== "where" && !isMark(tokens[i - 1], ":") && !isMark(tokens[i - 1], ",")) return true;
  }
  return true;
}

/** R293: a send that starts above a function's first line, at the annotation that makes the function send. */
export function sendsByAnnotation(file: string, lines: string[], sendStart: number, fnStart: number, method: string, path: Needle): boolean {
  if (sendStart >= fnStart || languageOf(stripDot(file)) !== "jvm") return false;
  const scan = scanFile(file, lines);
  return scan !== null && hasSendAnnotation(scan, sendStart, fnStart, method.toUpperCase(), path) && hasNoBody(scan, fnStart);
}
