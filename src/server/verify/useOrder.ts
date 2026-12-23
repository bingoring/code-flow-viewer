import { afterTypes, firstTokenAt, isMark, isWord, scanJs, type Scan, type Token } from "./codeScan";
import type { UnnamedUse } from "./unnamedUses";
import { isReplaced, variableOf } from "./variables";

// R335, R336 (2-11), R341-R344 (2-12): whether a `.use(` runs before a later call of the same variable. Indentation does not
// tell: a function below may have its own variable of that name. So both are read as tokens and have to stand in the same block.

/** `if (a)`, `while (a)`: the statement behind the bracket hangs on it. */
const HEADS = new Set(["if", "while", "for", "with"]);
/** Words that a statement does not end with. A `return` does when the line ends there. */
const LEADING = new Set(["else", "do", "throw", "case", "default", "await", "yield", "void", "typeof", "delete", "new", "in", "of", "instanceof", "extends"]);

/** The most tokens of a type or of a tag that are read back. */
const MAX_BACK = 100;

/** Whether the `>` in front of `end` closes the types of a name (`let a: Map<B, C>`) or a tag (`</a>`, `<a />`). Any other one compares, or casts what follows. */
function closesTypes({ tokens, pair }: Scan, end: number): boolean {
  if (isMark(tokens[end - 2], "/")) return true;
  for (let i = end - 2; i > 0 && i > end - MAX_BACK; i--) {
    if (tokens[i]!.kind === "open") return false;
    if (tokens[i]!.kind === "close") i = pair[i]!;
    else if (isMark(tokens[i], "<") && afterTypes(tokens, i) === end) return isWord(tokens[i - 1]) || isMark(tokens[i + 1], "/");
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
  if (isWord(tokens[head], "while") && isMark(tokens[head - 1], "}")) return isWord(tokens[pair[head - 1]! - 1], "do"); // `do { … } while (a)`
  return !HEADS.has(tokens[head]?.text ?? "") && !(isWord(tokens[head], "await") && isWord(tokens[head - 1], "for"));
}

/** Methods that register on a router, and whose result stands for the same one: `router.route("/a").get(…)`, `socket.on(…).on(…)`. */
const SAME_ROUTER = new Set(["use", "on", "once", "param", "route", "all", "get", "post", "put", "patch", "delete", "head", "options"]);

const isDot = (token: Token | undefined): boolean => isMark(token, ".") || isMark(token, "?.");

/** Whether the bracket at `open` holds one argument: `app.get("name")` reads a setting, and what it gives is no router. */
function holdsOne({ tokens, pair, parent }: Scan, open: number): boolean {
  for (let i = open + 1; i < pair[open]!; i++) if (parent[i] === open && isMark(tokens[i], ",")) return false;
  return true;
}

/** Whether a call in the bracket at `open` registers something itself: `app.listen(80, () => admin.get("/", show))`. */
function registersInside(scan: Scan, open: number): boolean {
  const { tokens, pair } = scan;
  for (let i = open + 1; i < pair[open]!; i++) {
    if (!isWord(tokens[i]) || !isDot(tokens[i - 1]) || !SAME_ROUTER.has(tokens[i]!.text)) continue;
    const inner = afterTypes(tokens, i + 1);
    if (isMark(tokens[inner], "(") && tokens[inner + 1]?.kind === "string" && !holdsOne(scan, inner)) return true;
  }
  return false;
}

/**
 * The variable that the statement between the lines `line` and `end` registers on, and where it starts. null for a member of
 * the variable, for what a call gives, and when another method is called behind the statement up to the line `end`: that one
 * may be what is meant.
 */
function callOn(scan: Scan, line: number, end: number): { receiver: string; start: number } | null {
  const { tokens, pair } = scan;
  const start = firstTokenAt(tokens, line);
  if (!isWord(tokens[start]) || tokens[start]!.line > end || !beginsStatement(scan, start)) return null;
  const inThis = isWord(tokens[start], "this") && isMark(tokens[start + 3], ".");
  const dot = inThis ? start + 3 : start + 1;
  const open = afterTypes(tokens, dot + 2);
  if (!isMark(tokens[dot], ".") || !isWord(tokens[dot + 1]) || !isMark(tokens[open], "(")) return null;
  let close = pair[open]!;
  const method = tokens[dot + 1]!.text;
  // What an unknown method gives may be another router, and what is written into it may register on one: `app.listen(80, () => …)`.
  if (!SAME_ROUTER.has(method) && (isDot(tokens[close + 1]) || registersInside(scan, open))) return null;
  if (isDot(tokens[close + 1]) && method === "get" && holdsOne(scan, open)) return null;
  while (isDot(tokens[close + 1])) {
    const next = afterTypes(tokens, close + 3);
    if (!isMark(tokens[next], "(")) break;
    close = pair[next]!;
  }
  const last = Math.max(tokens[close]!.line, end);
  for (let i = close + 1; i < tokens.length && tokens[i]!.line <= last; i++) {
    const isMethod = (isWord(tokens[i]) && isDot(tokens[i - 1])) || isMark(tokens[i], "]"); // `a.b(`, `a["b"](`
    if (isMethod && isMark(tokens[afterTypes(tokens, i + 1)], "(")) return null;
  }
  return { receiver: inThis ? `this.${tokens[start + 2]!.text}` : tokens[start]!.text, start };
}

/** A statement that a `.use(` may run before: its first line, and the last line that it may reach. */
interface Later {
  line: number;
  end: number;
}

/** Whether a statement registers on the variable itself: `router.get(…)`, but not `router.admin.get(…)`. */
export function registersOn(path: string, lines: string[], { line, end }: Later, receiver: string): boolean {
  const scan = scanJs(path, lines);
  return scan !== null && callOn(scan, line, end)?.receiver === receiver;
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
export function runsBefore(path: string, lines: string[], use: Use, { line, end }: Later): boolean {
  const scan = scanJs(path, lines);
  const later = scan === null ? null : callOn(scan, line, end);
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
