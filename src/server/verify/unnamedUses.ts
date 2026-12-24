import { afterReturnType, afterTypes, firstTokenAt, isMark, isWord, scanJs, type Scan, type Token } from "./codeScan";
import { USE_CALL } from "./codeText";

// R330-R332, R337 (2-11): filters without a name, `router.use((req, res, next) => { … })`. Nothing in the code names them, so
// a locator says which one it is by counting (`router.use#2`), and one reader counts for the step and for its link.

/** A function in the tokens: its parameters are at `open` (a bracket, or the one name before `=>`), `end` is the index after it. */
interface FunctionAt {
  name: number | null;
  open: number;
  body: number;
  end: number;
}

/** `<variable>.use(` whose first argument is a function without a name. */
export interface UnnamedUse {
  /** The symbol part of its locator: `router.use#2`. */
  symbol: string;
  receiver: string;
  /** 1-based: the first line of the statement, and the line of the bracket that closes it. */
  line: number;
  lastLine: number;
  fn: FunctionAt;
  /** Whether it can be a filter step (R332). The others only take a number. */
  filter: boolean;
}

/** Index after an expression: at the comma, the `;` or the bracket that ends it. */
function afterExpression({ tokens, pair }: Scan, i: number): number {
  let j = i;
  while (j < tokens.length && tokens[j]!.kind !== "close" && !isMark(tokens[j], ",") && !isMark(tokens[j], ";")) j = tokens[j]!.kind === "open" ? pair[j]! + 1 : j + 1;
  return j;
}

/** R330: the function that starts at `i`, or null. Every bracket of the scan has its pair. */
export function functionAt(scan: Scan, i: number): FunctionAt | null {
  const { tokens, pair } = scan;
  const start = isWord(tokens[i], "async") && !isMark(tokens[i + 1], "=>") ? i + 1 : i;
  if (isWord(tokens[start], "function")) {
    let open = isMark(tokens[start + 1], "*") ? start + 2 : start + 1;
    const name = isWord(tokens[open]) ? open++ : null;
    if (!isMark(tokens[open], "(")) return null;
    const body = afterReturnType(scan, pair[open]! + 1, "{");
    return body === -1 ? null : { name, open, body, end: pair[body]! + 1 };
  }
  const bare = isWord(tokens[start]) && isMark(tokens[start + 1], "=>");
  if (!bare && !isMark(tokens[start], "(")) return null;
  const arrow = bare ? start + 1 : afterReturnType(scan, pair[start]! + 1, "=>");
  if (arrow === -1) return null;
  return { name: null, open: start, body: arrow + 1, end: isMark(tokens[arrow + 1], "{") ? pair[arrow + 1]! + 1 : afterExpression(scan, arrow + 1) };
}

/** The number of parameters; a comma in a type (`Request<A, B>`) parts none, and `this: Server` is no parameter. */
export function parameterCount({ tokens, pair }: Scan, open: number): number {
  if (!isMark(tokens[open], "(")) return 1;
  let count = 0;
  let any = false;
  for (let i = open + 1; i < pair[open]!; i++) {
    if (isMark(tokens[i], ",")) {
      if (any) count++;
      any = false;
      continue;
    }
    any = true;
    i = tokens[i]!.kind === "open" ? pair[i]! : Math.max(i, afterTypes(tokens, i) - 1);
  }
  return (any ? count + 1 : count) - (isWord(tokens[open + 1], "this") ? 1 : 0);
}

/**
 * R332: whether the function takes what comes next. It is the second or the third parameter; with four it handles errors, and
 * one that takes only the request (or the app) lets nothing pass.
 */
function takesNext(scan: Scan, open: number): boolean {
  const count = parameterCount(scan, open);
  if (count !== 1) return count === 2 || count === 3;
  const only = scan.tokens[isMark(scan.tokens[open], "(") ? open + 1 : open];
  return isWord(only, "next") || isMark(only, "."); // `(...args) =>`
}

/** What the tokens from `start` up to `end` say, but for those that `isCode` leaves out. */
export function textOf(tokens: Token[], start: number, end: number, isCode: (token: Token) => boolean = () => true): string {
  return tokens.slice(start, end).filter(isCode).map((t) => `${t.tight ? "" : " "}${t.kind === "string" ? `"${t.text}"` : t.text}`).join("");
}

/** R332: whether the argument ends with the function, or with one `.bind(…)` of it. */
function endsWith({ tokens, pair }: Scan, end: number, close: number): boolean {
  const bound = isMark(tokens[end], ".") && isWord(tokens[end + 1], "bind") && isMark(tokens[end + 2], "(");
  const after = bound ? pair[end + 2]! + 1 : end;
  return after === close || isMark(tokens[after], ",");
}

/** The variable before the `.use(` whose `use` is at `i`, and the index it starts at; null for the member of another value. */
function receiverBefore(tokens: Token[], i: number): { name: string; start: number } | null {
  const variable = tokens[i - 2];
  if (!isMark(tokens[i - 1], ".") || !isWord(variable)) return null;
  if (isMark(tokens[i - 3], "#")) return null;
  if (isMark(tokens[i - 3], ".") && isWord(tokens[i - 4], "this")) return { name: `this.${variable!.text}`, start: i - 4 };
  return isMark(tokens[i - 3], ".") || isMark(tokens[i - 3], "?.") ? null : { name: variable!.text, start: i - 2 };
}

/** R331: the unnamed functions that a file hands to `.use(`, from the top. None when the file is not read for sure. */
export function unnamedUses(path: string, lines: string[]): UnnamedUse[] {
  const scan = scanJs(path, lines);
  if (scan === null) return [];
  const { tokens, pair } = scan;
  const counts = new Map<string, number>();
  return tokens.flatMap((token, i): UnnamedUse[] => {
    const open = i + 1;
    if (!isWord(token, "use") || !isMark(tokens[open], "(")) return [];
    const receiver = receiverBefore(tokens, i);
    const fn = receiver === null ? null : functionAt(scan, open + 1);
    if (receiver === null || fn === null || fn.name !== null || isWord(tokens[fn.end], "as") || isWord(tokens[fn.end], "satisfies")) return [];
    const count = (counts.get(receiver.name) ?? 0) + 1;
    counts.set(receiver.name, count);
    const close = pair[open]!;
    const { line } = tokens[receiver.start]!;
    const filter = firstTokenAt(tokens, line) === receiver.start && tokens[open]!.line === line && endsWith(scan, fn.end, close) && takesNext(scan, fn.open);
    return [{ symbol: `${receiver.name}.use#${count}`, receiver: receiver.name, line, lastLine: tokens[close]!.line, fn, filter }];
  });
}

/** The unnamed functions of whole files by their array of lines, which a CodeReader makes once per file. */
const files = new WeakMap<string[], UnnamedUse[]>();

/** The unnamed filter with this symbol, or undefined when the file has none or it can be no filter step. */
export function unnamedFilter(path: string, lines: string[], symbol: string): UnnamedUse | undefined {
  const uses = files.get(lines) ?? unnamedUses(path, lines);
  files.set(lines, uses);
  return uses.find((u) => u.symbol === symbol && u.filter);
}

/**
 * R338: the lines of the body of an unnamed filter. A last line that holds more of the statement is not one of them. `head`
 * is what the first line holds of the body.
 */
export function unnamedBody(path: string, lines: string[], { fn }: UnnamedUse): { start: number; end: number; head: string } | null {
  const tokens = scanJs(path, lines)?.tokens;
  if (tokens === undefined) return null;
  const start = tokens[fn.body]!.line;
  const last = tokens[fn.end - 1]!.line;
  let after = fn.end;
  while (tokens[after]?.line === last && (tokens[after]!.kind === "close" || isMark(tokens[after], ",") || isMark(tokens[after], ";"))) after++;
  const end = tokens[after]?.line === last ? last - 1 : last;
  return { start, end, head: textOf(tokens, fn.body, firstTokenAt(tokens, start + 1)) };
}

/** The index of the bracket that closes the method of an object at `i` (`handle(req, next) { … }`); -1 when none starts there. */
function methodEnd(scan: Scan, i: number): number {
  if (!isWord(scan.tokens[i]) || !isMark(scan.tokens[i + 1], "(")) return -1;
  const body = afterReturnType(scan, scan.pair[i + 1]! + 1, "{");
  return body === -1 ? -1 : scan.pair[body]!;
}

/** R337, R356: what the tokens say but for the parameters and the body of each function among them; the name of one stays. */
export function namesOutside(scan: Scan, start: number, end: number, isCode?: (token: Token) => boolean): string {
  let names = "";
  for (let i = start; i < end; i++) {
    const fn = functionAt(scan, i);
    const method = fn === null ? methodEnd(scan, i) : -1;
    if (fn?.name != null) names += textOf(scan.tokens, fn.name, fn.name + 1, isCode);
    if (fn === null && method === -1) names += textOf(scan.tokens, i, i + 1, isCode);
    else i = fn === null ? method : fn.end - 1;
  }
  return names.trim();
}

const ANY_USE = /\.use\(/;

/**
 * R337: what a line with a `.use(` names, without the parameters and the body of a function written into its arguments:
 * `next` is no filter of `router.use((req, res, next) => {`. Of a line that begins with `<variable>.use(` only the arguments
 * are read, all of them though they may go on for lines (R367). null for a line without a `.use(`.
 */
export function argumentNames(path: string, lines: string[], line: number): string | null {
  const text = lines[line - 1] ?? "";
  const use = USE_CALL.exec(text);
  if (use === null && !ANY_USE.test(text)) return null;
  const scan = scanJs(path, lines);
  // In a file that is not read for sure, a function hides every name.
  if (scan === null) return /=>|\bfunction\b/.test(text) ? "" : text.slice(use?.[0].length ?? 0);
  const { tokens, pair } = scan;
  let i = firstTokenAt(tokens, line);
  let end = tokens.length;
  if (use !== null) {
    const open = i + 2 * use[1]!.split(".").length + 1;
    if (tokens[i]?.line !== line || !isMark(tokens[open], "(") || !isWord(tokens[open - 1], "use")) return ""; // a comment or a text
    i = open + 1;
    end = pair[open]!;
  }
  let args = use === null ? -1 : end;
  let names = "";
  for (; i < end && (use !== null || tokens[i]!.line === line); i++) {
    if (isWord(tokens[i - 2], "use") && isMark(tokens[i - 1], "(")) args = Math.max(args, pair[i - 1]!);
    const fn = i < args ? functionAt(scan, i) : null;
    const method = fn === null && i < args ? methodEnd(scan, i) : -1;
    if (fn?.name != null) names += textOf(tokens, fn.name, fn.name + 1);
    if (fn !== null || method !== -1) i = fn === null ? method : fn.end - 1;
    // The key of an option is no filter: `guard({\n  audit: true,\n})`.
    else if (tokens[i]!.line === line || !isMark(tokens[i + 1], ":")) names += textOf(tokens, i, i + 1);
  }
  return names.trim();
}
