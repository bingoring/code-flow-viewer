import { firstTokenAt, isMark, isWord, languageOfPart, partOf, scanJs, scanPart, type Scan, type Token } from "./codeScan";
import { USE_CALL } from "./codeText";
import { functionAt, parameterCount, textOf, type FunctionAt } from "./functionAt";
import { HandedOver } from "./handedOver";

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
  fn: FunctionAt;
  /** Whether it can be a filter step (R332). The others only take a number. */
  filter: boolean;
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
  const file = scanJs(path, lines);
  // In a file that is not read for sure, a function hides every name, and only the line is read.
  const language = languageOfPart(path);
  const own = file ?? (language === null || /=>|\bfunction\b/.test(text) ? null : scanPart(path, language, lines, line, line));
  if (own === null) return "";
  const scan = file ?? partOf(own.tokens, 0, own.tokens.length);
  const { tokens, pair } = scan;
  const handed = new HandedOver(scan, language ?? "js", scan);
  const first = firstTokenAt(tokens, line);
  if (use !== null) {
    const open = first + 2 * use[1]!.split(".").length + 1;
    if (tokens[first]?.line !== line || !isMark(tokens[open], "(") || !isWord(tokens[open - 1], "use")) return ""; // a comment or a text
    return handed.used({ start: open + 1, end: pair[open]! });
  }
  const end = firstTokenAt(tokens, line + 1);
  const args = (i: number): boolean => isWord(tokens[i - 2], "use") && isMark(tokens[i - 1], "(");
  const names: string[] = [];
  let front = -1;
  for (let i = first; i < end; i++) {
    if (!args(i)) continue;
    if (front === -1) front = i;
    names.push(handed.used({ start: i, end: pair[i - 1]! }));
    i = pair[i - 1]!;
  }
  const isName = (t: Token): boolean => t.kind !== "string";
  return [textOf(tokens, first, front === -1 ? end : front, isName), ...names].join("\n").trim();
}
