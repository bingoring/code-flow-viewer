import { afterReturnType, afterTypes, firstTokenAt, isMark, isWord, languageOf, scanFile, scanJs, type Language, type Scan, type Token } from "./codeScan";
import { stripDot } from "./sanitize";
import { isDot } from "./useOrder";
import { functionAt, parameterCount } from "./functionAt";
import { wordsOf } from "./scopes";
import { afterValue } from "./statementReader";

// R359, R367 (R-1): what a line says of the function that it names: whether it defines it, and with which parameters.

/** `-` stays as it is: with `u` a regular expression takes it with a backslash only in a class. */
export const escapeName = (name: string): string => name.replace(/[\\^$.*+?()[\]{}|/]/g, "\\$&");

/** `function a`, `const a`, `def a`; `a: (b) => c`, `this.a = b`; `async a(b) {`, `public void a(B b) throws C {`. */
export function looksDefined(line: string, name: string): boolean {
  const n = String.raw`(?<![\p{L}\p{N}_$])${escapeName(name)}(?![\p{L}\p{N}_$])`;
  const declared = String.raw`\b(?:function\s*\*?|(?:const|let|var|val|def|fun|func|fn)\s)\s*${n}`;
  const bound = String.raw`${n}["']?\s*(?::(?!:)|=(?![=>]))`;
  const method = String.raw`^[\s\p{L}\p{N}_$<>\[\],.@?*#]*(?<!\.)${n}\s*(?:<[^()]*>\s*)?\((?:[^()]|\([^()]*\))*\)[^(){};=]*\{`;
  return new RegExp(`${declared}|${bound}|${method}`, "u").test(line);
}

const MODIFIERS = new Set(["public", "private", "protected", "internal", "static", "readonly", "abstract", "override", "declare", "async", "get", "set", "final"]);
/** Words in front of a name that is no type of Java. */
const NO_TYPE = new Set(["new", "return", "throw", "else", "do", "yield", "case", "assert", "instanceof"]);

/** Whether the name at `i` is the member of a value: `shop.pay`, but not `...pay`. */
export const isMember = (tokens: Token[], i: number): boolean => isDot(tokens[i - 1]) && !isMark(tokens[i - 2], ".");

/** Whether an entry begins at `i`: of an object, a list, a type, the parameters or the members of a class. */
export function beginsEntry(tokens: Token[], i: number): boolean {
  const before = tokens[i - 1];
  if (before === undefined || before.kind === "open" || isMark(before, ",") || isMark(before, ";")) return true;
  if (before.kind === "word" && MODIFIERS.has(before.text) && !isDot(tokens[i - 2])) return beginsEntry(tokens, i - 1);
  return before.line < tokens[i]!.line && before.kind !== "mark";
}

/** Whether `fun` stands in front of the name at `i`, with the types and the receiver between them: `fun <T> Order.pay(`. */
export function isKotlinFunction(tokens: Token[], i: number): boolean {
  let first = i;
  while (isDot(tokens[first - 1])) first -= 2;
  if (isMark(tokens[first - 1], ">")) {
    first--;
    while (first > 0 && !isMark(tokens[first], "<")) first--;
  }
  return isWord(tokens[first - 1], "fun");
}

/** Whether the name at `i` with its parameters at `open` is a method or its type, and not a call. */
export function isMethod(scan: Scan, language: Language, i: number, open: number): boolean {
  const { tokens, pair, parent } = scan;
  const close = pair[open]!;
  if (close === -1) return false;
  const before = tokens[i - 1];
  if (language === "kotlin") return isKotlinFunction(tokens, i);
  if (language === "java") return (isWord(before) && !NO_TYPE.has(before!.text)) || ((isMark(before, ">") || isMark(before, "]")) && ["{", ";"].some((m) => isMark(tokens[close + 1], m)));
  if (!beginsEntry(tokens, isMark(before, "*") || isMark(before, "#") ? i - 1 : i)) return false;
  const body = afterReturnType(scan, close + 1, "{");
  if (body !== -1 && tokens[body]!.line === tokens[body - 1]!.line) return true;
  return isMark(tokens[close + 1], ":") && parent[i] !== -1 && isMark(tokens[parent[i]!], "{");
}

/** The indexes of a name on a line that is no member. */
function namesOn({ tokens }: Scan, line: number, name: string): number[] {
  const out: number[] = [];
  for (let i = firstTokenAt(tokens, line); tokens[i]?.line === line; i++) if (tokens[i]!.text === name && tokens[i]!.kind !== "mark") out.push(i);
  return out;
}

/** Whether a line defines a function: the analyzer may also give the line that calls it as its place. */
export function definesFunction(path: string, lines: string[], line: number, name: string): boolean {
  if (looksDefined(lines[line - 1] ?? "", name)) return true;
  const scan = scanFile(path, lines);
  const language = languageOf(stripDot(path));
  // `a(` with its parameters on the lines below, and `Order a();` without a body.
  return scan !== null && language !== null && namesOn(scan, line, name).some((i) => !isDot(scan.tokens[i - 1]) && (bodyBehind(scan, i) !== null || isMethod(scan, language, i, i + 1)));
}

/** The `(` of the parameters behind the name at `i` and the `{` of the body behind them: `a<B>(b: B): C {`. */
function bodyBehind(scan: Scan, i: number): { open: number; body: number } | null {
  const open = isMark(scan.tokens[i + 1], "<") ? afterTypes(scan.tokens, i + 1) : i + 1;
  if (!isMark(scan.tokens[open], "(")) return null;
  const body = afterReturnType(scan, scan.pair[open]! + 1, "{");
  return body === -1 ? null : { open, body };
}

/** The `(` of the parameters and the first token of the body of the function that a line gives the name at `i`; null when it gives none. */
export function functionOf(scan: Scan, i: number): { open: number; body: number } | null {
  const { tokens } = scan;
  if (isWord(tokens[i - 1], "function")) return functionAt(scan, i - 1);
  if (isMark(tokens[i + 1], "(") || isMark(tokens[i + 1], "<")) return isDot(tokens[i - 1]) ? null : bodyBehind(scan, i);
  if (isMark(tokens[i + 1], ":")) {
    const own = functionAt(scan, i + 2);
    if (own !== null) return own;
  }
  // `const a: ErrorRequestHandler = (`
  if (!isMark(tokens[i + 1], ":") && !isMark(tokens[i + 1], "=")) return null;
  let value = i + 1;
  while (value < i + 20 && tokens[value] !== undefined && !isMark(tokens[value], "=") && !isMark(tokens[value], ";")) value++;
  return isMark(tokens[value], "=") ? functionAt(scan, value + 1) : null;
}

/** The functions that a function gives, as `(a, b, c, d) => (req, res, next) => {` does. */
function givenBy(scan: Scan, body: number): { open: number; body: number }[] {
  const { tokens, pair, parent } = scan;
  const at = isMark(tokens[body], "{") ? [] : [body];
  if (at.length === 0) for (let i = body + 1; i < pair[body]!; i++) if (parent[i] === body && isWord(tokens[i], "return")) at.push(i + 1);
  return at.flatMap((i) => functionAt(scan, i) ?? []);
}

/** The most functions that give one another. */
const MAX_GIVEN = 5;

/** Whether a function takes four parameters, or the one that it gives does. */
function takesFour(scan: Scan, fn: { open: number; body: number }, depth = 0): boolean {
  const given = depth < MAX_GIVEN ? givenBy(scan, fn.body) : [];
  return given.length === 0 ? parameterCount(scan, fn.open) === 4 : given.some((g) => takesFour(scan, g, depth + 1));
}

/** The type that Express gives a function with four parameters. */
const ERROR_TYPE = "ErrorRequestHandler";

/** Index of the value that a line gives the name at `i`: behind the `=` of a variable, or the `:` of a key; -1 when it gives none. */
function valueOf(scan: Scan, i: number): number {
  const { tokens, pair } = scan;
  if (isMark(tokens[i + 1], "=")) return i + 2;
  if (!isMark(tokens[i + 1], ":")) return -1;
  if (!["const", "let", "var"].some((w) => isWord(tokens[i - 1], w))) return beginsEntry(tokens, i) ? i + 2 : -1;
  let j = i + 2;
  while (j < tokens.length && !isMark(tokens[j], "=") && !isMark(tokens[j], ";") && tokens[j]!.kind !== "close") j = tokens[j]!.kind === "open" ? pair[j]! + 1 : j + 1;
  return isMark(tokens[j], "=") ? j + 1 : -1;
}

/** Whether the value between `start` and `end` is a function for errors, or holds one in brackets or in calls: `wrap((err, req, res, next) => …)`. */
function holdsErrorHandler(scan: Scan, start: number, end: number): boolean {
  const { tokens } = scan;
  for (let i = start; i < end; i++) {
    if (isWord(tokens[i], ERROR_TYPE)) return true;
    const fn = functionAt(scan, i);
    if (fn !== null) {
      if (takesFour(scan, fn)) return true;
      i = fn.end - 1;
    } else if (tokens[i]!.kind === "open" && !isMark(tokens[i], "(")) i = scan.pair[i]!;
  }
  return false;
}

/** Whether the function that a line gives the name at `i` is one for errors; null when it gives none. */
function isErrorHandler(scan: Scan, i: number): boolean | null {
  const { tokens, pair } = scan;
  const fn = functionOf(scan, i);
  if (fn !== null && !isMark(tokens[i + 1], "=") && !isMark(tokens[i + 1], ":")) {
    const type = isMark(tokens[fn.open], "(") ? tokens.slice(pair[fn.open]! + 1, fn.body) : [];
    return type.some((t) => isWord(t, ERROR_TYPE)) || takesFour(scan, fn);
  }
  const value = valueOf(scan, i);
  if (value === -1) return null;
  return tokens.slice(i, value).some((t) => isWord(t, ERROR_TYPE)) || holdsErrorHandler(scan, value, afterValue(scan, value, "js"));
}

/** The names of a file for which that is known: many arguments may have the same (R366). */
const errorHandlers = new WeakMap<Scan, Map<string, boolean>>();

/** R402: whether the tokens of a file give the name to a function for errors. */
export function isErrorHandlerIn(scan: Scan, name: string): boolean {
  const known = errorHandlers.get(scan) ?? new Map<string, boolean>();
  errorHandlers.set(scan, known);
  const found = known.get(name) ?? wordsOf(scan, name).some((i) => isErrorHandler(scan, i) === true);
  known.set(name, found);
  return found;
}

/** R402: whether a name is a function with four parameters: the one that the line defines, or for a line that only uses it one of the file. */
export function handlesErrors(path: string, lines: string[], line: number, name: string): boolean {
  const scan = scanJs(path, lines);
  if (scan === null) return false;
  const here = namesOn(scan, line, name).flatMap((i) => isErrorHandler(scan, i) ?? []);
  return here.length > 0 ? here.includes(true) : isErrorHandlerIn(scan, name);
}
