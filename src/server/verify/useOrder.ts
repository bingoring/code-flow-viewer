import { afterTypes, firstTokenAt, isMark, isWord, scanJs, type Scan, type Token } from "./codeScan";
import type { UnnamedUse } from "./unnamedUses";
import { isReplaced, variableOf } from "./variables";

// R335, R336 (2-11), R341-R344 (2-12): whether a `.use(` runs before a later call of the same variable. Indentation does not
// tell: a function below may have its own variable of that name. So both are read as tokens and have to stand in the same block.

/** `if (a)`, `while (a)`: the statement behind the bracket hangs on it. */
const HEADS = new Set(["if", "while", "for", "with"]);
/** Words that a statement does not end with. A `return` does when the line ends there. */
const LEADING = new Set(["else", "do", "throw", "case", "default", "await", "yield", "void", "typeof", "delete", "new", "in", "of", "instanceof", "extends"]);

/** The most tokens of a type, of a tag or of a loop that are read back. */
const MAX_BACK = 100;

/** Whether the name that ends at `i` is a type: `let a: B`, `c as B`, `type A = B`. */
function isType({ tokens }: Scan, i: number): boolean {
  let first = i;
  while (isMark(tokens[first - 1], ".") && isWord(tokens[first - 2])) first -= 2;
  const before = tokens[first - 1];
  if (["as", "satisfies"].some((w) => isWord(before, w))) return true;
  if (isMark(before, ":")) return isWord(tokens[first - 2]) && ["const", "let", "var"].some((w) => isWord(tokens[first - 3], w));
  if (!isMark(before, "=")) return false;
  let start = first - 1;
  while (tokens[start - 1]?.line === before!.line) start--;
  while (isWord(tokens[start], "export") || isWord(tokens[start], "declare")) start++;
  return isWord(tokens[start], "type") && isWord(tokens[start + 1]);
}

/** Whether the `>` in front of `end` closes the types of a name (`let a: Map<B, C>`) or a tag (`</a>`, `<a />`). Any other one compares, or casts what follows. */
function closesTypes(scan: Scan, end: number): boolean {
  const { tokens, pair } = scan;
  if (isMark(tokens[end - 2], "/")) return true;
  for (let i = end - 2; i > 0 && i > end - MAX_BACK; i--) {
    if (tokens[i]!.kind === "open") return false;
    if (tokens[i]!.kind === "close") i = pair[i]!;
    else if (isMark(tokens[i], "<") && afterTypes(tokens, i) === end) return isMark(tokens[i + 1], "/") || (tokens[i]!.tight && isWord(tokens[i - 1]) && isType(scan, i - 1));
  }
  return false;
}

/** Whether the `while` at `i` ends a `do` without braces: `do a(); while (b)`. */
function closesLoop({ tokens, pair }: Scan, i: number): boolean {
  if (!isMark(tokens[i - 1], ";")) return false;
  for (let j = i - 2; j >= 0 && j > i - MAX_BACK; j--) {
    if (tokens[j]!.kind === "close") j = pair[j]!;
    else if (isWord(tokens[j], "do")) return !isDot(tokens[j - 1]);
    else if (tokens[j]!.kind === "open" || isMark(tokens[j], ";") || isWord(tokens[j], "while")) return false;
  }
  return false;
}

/** Whether a statement of a block begins at `i`, and nothing decides whether it runs. */
function beginsStatement(scan: Scan, i: number): boolean {
  const { tokens, pair } = scan;
  // Without a semicolon: `a!` and `a++` end where `a` does.
  let end = i;
  while (tokens[end]?.behindRegex !== true) {
    const before = tokens[end - 1];
    if (isMark(before, "!")) end--;
    else if (before?.tight === true && ["+", "-"].some((m) => isMark(before, m) && isMark(tokens[end - 2], m))) end -= 2;
    else break;
  }
  const before = tokens[end - 1];
  if (tokens[end]?.behindRegex === true || before === undefined || before.kind === "string") return true;
  if (["{", "}", "]", ";"].some((m) => isMark(before, m))) return true;
  if (before.kind === "word") return !LEADING.has(before.text) || isMark(tokens[end - 2], ".");
  if (isMark(before, ">")) return before.line < tokens[end]!.line && closesTypes(scan, end);
  if (!isMark(before, ")")) return false;
  const head = pair[end - 1]! - 1;
  if (isDot(tokens[head - 1])) return true; // `list.with(0, 1)`
  if (isWord(tokens[head], "while") && closesLoop(scan, head)) return true;
  if (isWord(tokens[head], "while") && isMark(tokens[head - 1], "}")) return isWord(tokens[pair[head - 1]! - 1], "do"); // `do { … } while (a)`
  return !HEADS.has(tokens[head]?.text ?? "") && !(isWord(tokens[head], "await") && isWord(tokens[head - 1], "for"));
}

/** Methods that register on a router, and whose result stands for the same one: `router.route("/a").get(…)`, `socket.on(…).on(…)`. */
export const SAME_ROUTER = new Set(["use", "on", "once", "param", "route", "all", "get", "post", "put", "patch", "delete", "head", "options"]);
/** Of these the ones that take a function which is no handler of a request: what is written into it may register on another router. */
const LISTENS = new Set(["on", "once"]);

export const isDot = (token: Token | undefined): boolean => isMark(token, ".") || isMark(token, "?.");

/** The `(` of the call whose name is in front of `i`: `<T>(`, `?.(`, `(`; -1 when it is not called. */
export function callOpen(tokens: Token[], i: number): number {
  const after = afterTypes(tokens, i);
  const open = isMark(tokens[after], "?.") ? after + 1 : after;
  return isMark(tokens[open], "(") ? open : -1;
}

/** Whether the bracket at `open` holds one argument: `app.get("name")` reads a setting, and what it gives is no router. */
function holdsOne({ tokens, pair }: Scan, open: number): boolean {
  for (let i = open + 1; i < pair[open]!; i++) {
    if (isMark(tokens[i], ",")) return false;
    if (tokens[i]!.kind === "open") i = pair[i]!;
  }
  return true;
}

/** Whether a call in the bracket at `open` registers something itself: `app.listen(80, () => admin.get("/", show))`. */
function registersInside(scan: Scan, open: number): boolean {
  const { tokens, pair } = scan;
  for (let i = open + 1; i < pair[open]!; i++) {
    if (!isWord(tokens[i]) || !isDot(tokens[i - 1]) || !SAME_ROUTER.has(tokens[i]!.text)) continue;
    const inner = callOpen(tokens, i + 1);
    if (inner !== -1 && (tokens[i]!.text === "route" || !holdsOne(scan, inner))) return true;
  }
  return false;
}

/** A statement that a `.use(` may run before. */
export interface Later {
  /** Its first line, and the last line that it may reach. */
  line: number;
  end: number;
  /** R356: the `(` of the calls that register what is meant, as indexes of the tokens of the file. Without them any call of the statement may. */
  opens?: number[] | null;
}

/**
 * The variable that a statement registers on, and where it starts. null for a member of the variable and for what a call
 * gives. The calls in front of the one that registers have to give the same router. When it is not known which one it is,
 * all have to, and none may stand behind the statement up to its last line.
 */
function callOn(scan: Scan, { line, end, opens }: Later): { receiver: string; start: number } | null {
  const { tokens, pair } = scan;
  const start = firstTokenAt(tokens, line);
  if (!isWord(tokens[start]) || tokens[start]!.line > end || !beginsStatement(scan, start)) return null;
  const inThis = isWord(tokens[start], "this") && isMark(tokens[start + 3], ".");
  const dot = inThis ? start + 3 : start + 1;
  if (!isMark(tokens[dot], ".") || !isWord(tokens[dot + 1])) return null;
  const chain: { method: string; open: number }[] = [];
  let close = dot - 1;
  while (isDot(tokens[close + 1]) && isWord(tokens[close + 2])) {
    const open = callOpen(tokens, close + 3);
    if (open === -1) break;
    chain.push({ method: tokens[close + 2]!.text, open });
    close = pair[open]!;
  }
  if (chain.length === 0) return null;
  // What an unknown method gives may be another router, and `app.get("name")` reads a setting.
  const givesSame = ({ method, open }: (typeof chain)[number]): boolean => SAME_ROUTER.has(method) && !(method === "get" && holdsOne(scan, open));
  const found = { receiver: inThis ? `this.${tokens[start + 2]!.text}` : tokens[start]!.text, start };
  if (opens) {
    const last = chain.findLastIndex((c) => opens.includes(c.open));
    const isHere = opens.every((o) => chain.some((c) => c.open === o));
    return isHere && chain.slice(0, last).every(givesSame) ? found : null;
  }
  if (isDot(tokens[close + 1]) || !chain.slice(0, -1).every(givesSame)) return null;
  if (chain.some((c) => (!SAME_ROUTER.has(c.method) || LISTENS.has(c.method)) && registersInside(scan, c.open))) return null;
  const last = Math.max(tokens[close]!.line, end);
  for (let i = close + 1; i < tokens.length && tokens[i]!.line <= last; i++) {
    const isMethod = (isWord(tokens[i]) && isDot(tokens[i - 1])) || isMark(tokens[i], "]"); // `a.b(`, `a["b"](`
    if (isMethod && callOpen(tokens, i + 1) !== -1) return null;
  }
  return found;
}

/** Whether a statement registers on the variable itself: `router.get(…)`, but not `router.admin.get(…)`. */
export function registersOn(path: string, lines: string[], later: Later, receiver: string): boolean {
  const scan = scanJs(path, lines);
  return scan !== null && callOn(scan, later)?.receiver === receiver;
}

type Use = Pick<UnnamedUse, "line" | "receiver">;

/** R341: where the statement `<receiver>.use(` begins on its line, or -1: a line of a comment or a text may look like one. */
function useAt({ tokens }: Scan, { line, receiver }: Use): number {
  const start = firstTokenAt(tokens, line);
  const words = [...receiver.split("."), "use"];
  const begins =
    tokens[start]?.line === line &&
    words.every((w, i) => isWord(tokens[start + 2 * i], w) && isMark(tokens[start + 2 * i + 1], i === words.length - 1 ? "(" : "."));
  return begins ? start : -1;
}

/** R341: whether a `.use(` line is a statement of the code. */
export function beginsUse(path: string, lines: string[], use: Use): boolean {
  const scan = scanJs(path, lines);
  return scan !== null && useAt(scan, use) !== -1;
}

/**
 * R344: whether the statement on a line stands in the block that declares the variable, and nothing decides whether it runs:
 * a function around it may have its own variable of that name.
 */
export function standsBesideDeclaration(path: string, lines: string[], line: number, name: string): boolean {
  const scan = scanJs(path, lines);
  if (scan === null) return false;
  const variable = variableOf(scan, name);
  if (variable === null) return false;
  const start = firstTokenAt(scan.tokens, line);
  return scan.tokens[start]?.line === line && scan.parent[start] === variable.block && beginsStatement(scan, start);
}

/**
 * Whether the filter runs before a later statement, a registration or a mount: that one calls a method of the same
 * variable, stands below the filter in the same block, and nothing decides whether the filter runs.
 */
export function runsBefore(path: string, lines: string[], use: Use, statement: Later): boolean {
  const scan = scanJs(path, lines);
  const later = scan === null ? null : callOn(scan, statement);
  if (scan === null || later?.receiver !== use.receiver) return false;
  const { tokens, pair, parent } = scan;
  const start = useAt(scan, use);
  if (start === -1) return false;
  const block = parent[start]!;
  if (start >= later.start || parent[later.start] !== block || !beginsStatement(scan, start)) return false;
  // The branches of a switch share its brackets, and only one of them runs.
  if (isMark(tokens[block - 1], ")") && isWord(tokens[pair[block - 1]! - 1], "switch")) return false;
  return !isReplaced(scan, use.receiver, start, later.start);
}
