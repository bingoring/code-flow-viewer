import { afterTypes, firstTokenAt, isMark, languageOf, scanFile, type Scan, type Token } from "./codeScan";
import { USE_CALL } from "./codeText";
import { stripDot } from "./sanitize";

// R330-R332, R337 (2-11): filters without a name, `router.use((req, res, next) => { … })`. Nothing in the code names them, so
// a locator says which one it is by counting (`router.use#2`), and one reader counts for the step and for its link.

/** `<variable>.use(` whose first argument is a function without a name. */
export interface UnnamedUse {
  /** The symbol part of its locator: `router.use#2`. */
  symbol: string;
  receiver: string;
  /** 1-based: the first line of the statement, and the line of the bracket that closes it. */
  line: number;
  lastLine: number;
  /** Whether it can be a filter step (R332). The others only take a number. */
  filter: boolean;
}

/** A function in the tokens: its parameters are at `open` (a bracket, or the one name before `=>`), `end` is the index after it. */
interface FunctionAt {
  name: number | null;
  open: number;
  end: number;
}

/** The tokens of a JS or TS file whose brackets all have their pair; null for any other file. */
const scanJs = (path: string, lines: string[]): Scan | null => (languageOf(stripDot(path)) === "js" ? scanFile(path, lines) : null);

const isWord = (token: Token | undefined, text?: string): boolean => token?.kind === "word" && (text === undefined || token.text === text);

/** The most tokens of a return type that are read: the `:` may be that of `a ? (b) : c` in a long chain. */
const MAX_RETURN_TYPE = 500;

/** Index after the return type that starts at `i`, where `end` stands (`{` or `=>`); -1 when it does not come. */
function afterReturnType({ tokens, pair }: Scan, i: number, end: "{" | "=>"): number {
  if (!isMark(tokens[i], ":")) return isMark(tokens[i], end) ? i : -1;
  const last = Math.min(tokens.length, i + MAX_RETURN_TYPE);
  for (let j = i + 1; j < last; j++) {
    const joins = [":", "|", "&"].some((m) => isMark(tokens[j - 1], m));
    if (isMark(tokens[j], end) && !(end === "{" && joins)) return j;
    if (tokens[j]!.kind === "open") {
      if (pair[j] === -1) return -1;
      j = pair[j]!;
    } else if (tokens[j]!.kind === "close" || isMark(tokens[j], ",") || isMark(tokens[j], ";")) return -1;
    else j = Math.max(j, afterTypes(tokens, j) - 1);
  }
  return -1;
}

/** Index after an expression: at the comma, the `;` or the bracket that ends it. */
function afterExpression({ tokens, pair }: Scan, i: number): number {
  let j = i;
  while (j < tokens.length && tokens[j]!.kind !== "close" && !isMark(tokens[j], ",") && !isMark(tokens[j], ";")) j = tokens[j]!.kind === "open" ? pair[j]! + 1 : j + 1;
  return j;
}

/** R330: the function that starts at `i`, or null. Every bracket of the scan has its pair. */
function functionAt(scan: Scan, i: number): FunctionAt | null {
  const { tokens, pair } = scan;
  const start = isWord(tokens[i], "async") && !isMark(tokens[i + 1], "=>") ? i + 1 : i;
  if (isWord(tokens[start], "function")) {
    let open = isMark(tokens[start + 1], "*") ? start + 2 : start + 1;
    const name = isWord(tokens[open]) ? open++ : null;
    if (!isMark(tokens[open], "(")) return null;
    const body = afterReturnType(scan, pair[open]! + 1, "{");
    return body === -1 ? null : { name, open, end: pair[body]! + 1 };
  }
  const bare = isWord(tokens[start]) && isMark(tokens[start + 1], "=>");
  if (!bare && !isMark(tokens[start], "(")) return null;
  const arrow = bare ? start + 1 : afterReturnType(scan, pair[start]! + 1, "=>");
  if (arrow === -1) return null;
  return { name: null, open: start, end: isMark(tokens[arrow + 1], "{") ? pair[arrow + 1]! + 1 : afterExpression(scan, arrow + 1) };
}

/** The number of parameters; a comma in a type (`Request<A, B>`) parts none. */
function parameterCount({ tokens, pair }: Scan, open: number): number {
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
  return any ? count + 1 : count;
}

/** The most parameters a filter has; with four it handles errors. */
const MAX_PARAMETERS = 3;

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
    if (receiver === null || fn === null || fn.name !== null) return [];
    const count = (counts.get(receiver.name) ?? 0) + 1;
    counts.set(receiver.name, count);
    const close = pair[open]!;
    const { line } = tokens[receiver.start]!;
    const filter = firstTokenAt(tokens, line) === receiver.start && tokens[open]!.line === line && endsWith(scan, fn.end, close) && parameterCount(scan, fn.open) <= MAX_PARAMETERS;
    return [{ symbol: `${receiver.name}.use#${count}`, receiver: receiver.name, line, lastLine: tokens[close]!.line, filter }];
  });
}

/** The unnamed filter with this symbol, or undefined when the file has none or it can be no filter step. */
export function unnamedFilter(path: string, lines: string[], symbol: string): UnnamedUse | undefined {
  return unnamedUses(path, lines).find((u) => u.symbol === symbol && u.filter);
}

/**
 * R337: what a line that begins a `.use(` statement names in its arguments, without the parameters and the body of a function
 * written there: `next` is no filter of `router.use((req, res, next) => {`. null for any other line.
 */
export function argumentNames(path: string, lines: string[], line: number): string | null {
  const text = lines[line - 1] ?? "";
  const use = USE_CALL.exec(text);
  if (use === null) return null;
  // Where the tokens do not show the statement (a file that is not read for sure, a comment), a function hides every name.
  const unread = /=>|\bfunction\b/.test(text) ? "" : text.slice(use[0].length);
  const scan = scanJs(path, lines);
  if (scan === null) return unread;
  const { tokens, pair } = scan;
  const open = firstTokenAt(tokens, line) + 2 * use[1]!.split(".").length + 1;
  if (!isMark(tokens[open], "(") || !isWord(tokens[open - 1], "use") || tokens[open]!.line !== line) return unread;
  const words: string[] = [];
  for (let i = open + 1; i < pair[open]! && tokens[i]!.line === line; i++) {
    const fn = functionAt(scan, i);
    if (fn?.name != null) words.push(tokens[fn.name]!.text);
    if (fn !== null) i = fn.end - 1;
    else words.push(tokens[i]!.kind === "string" ? `"${tokens[i]!.text}"` : tokens[i]!.text);
  }
  return words.join(" ");
}
