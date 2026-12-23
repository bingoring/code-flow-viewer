import { afterTypes, firstTokenAt, isMark, isWord, scanJs, type Scan } from "./codeScan";
import type { UnnamedUse } from "./unnamedUses";

// R335, R336 (2-11): whether a `.use(` runs before a later call of the same variable. Indentation does not tell: a function
// below may have its own variable of that name. So both are read as tokens and have to stand in the same block.

/** `if (a)`, `while (a)`: the statement behind the bracket hangs on it. */
const HEADS = new Set(["if", "while", "for", "with"]);
/** Words that a statement does not end with. */
const LEADING = new Set(["else", "do", "return", "throw", "case", "default", "await", "yield", "void", "typeof", "delete", "new", "in", "of", "instanceof", "extends"]);

/** Whether a statement of a block begins at `i`, and nothing decides whether it runs. */
function beginsStatement({ tokens, pair }: Scan, i: number): boolean {
  const before = tokens[i - 1];
  if (before === undefined || before.kind === "string" || isMark(before, "{") || isMark(before, "}") || isMark(before, "]") || isMark(before, ";")) return true;
  if (before.kind === "word") return !LEADING.has(before.text);
  if (!isMark(before, ")")) return false;
  const head = pair[i - 1]! - 1;
  return !HEADS.has(tokens[head]?.text ?? "") && !(isWord(tokens[head], "await") && isWord(tokens[head - 1], "for"));
}

/** Calls whose result stands for the same router: `router.route("/a").get(…)`, `router.get(…).name("a")`. */
const SAME_ROUTER = new Set(["use", "route", "all", "get", "post", "put", "patch", "delete", "head", "options"]);

/**
 * The variable whose method the statement on `line` calls, and where it starts. null for a member of the variable, for what
 * a call gives, and for a statement that ends above `end`: what stands there is another one.
 */
function callOn(scan: Scan, line: number, end: number): { receiver: string; start: number } | null {
  const { tokens, pair } = scan;
  const start = firstTokenAt(tokens, line);
  if (!isWord(tokens[start]) || !beginsStatement(scan, start)) return null;
  const inThis = isWord(tokens[start], "this") && isMark(tokens[start + 3], ".");
  const dot = inThis ? start + 3 : start + 1;
  const open = afterTypes(tokens, dot + 2);
  if (!isMark(tokens[dot], ".") || !isWord(tokens[dot + 1]) || !isMark(tokens[open], "(")) return null;
  let close = pair[open]!;
  if (isMark(tokens[close + 1], ".") && !SAME_ROUTER.has(tokens[dot + 1]!.text)) return null;
  while (isMark(tokens[close + 1], ".")) {
    const next = afterTypes(tokens, close + 3);
    if (!isMark(tokens[next], "(")) break;
    close = pair[next]!;
  }
  if (tokens[close]!.line < end) return null;
  return { receiver: inThis ? `this.${tokens[start + 2]!.text}` : tokens[start]!.text, start };
}

/** A statement that a `.use(` may run before: its first line, and the last line that is known to belong to it. */
interface Later {
  line: number;
  end: number;
}

/** Whether a statement registers on the variable itself: `router.get(…)`, but not `router.admin.get(…)`. */
export function registersOn(path: string, lines: string[], { line, end }: Later, receiver: string): boolean {
  const scan = scanJs(path, lines);
  return scan !== null && callOn(scan, line, end)?.receiver === receiver;
}

/** Whether the word at `i` gets a value there: `a =`, `[a] =`, `{ b: [a] } =`, `for (a of`. A `const` or a `let` makes another variable. */
function getsValue({ tokens, pair, parent }: Scan, i: number): boolean {
  let first = i;
  let last = i;
  while (!isMark(tokens[last + 1], "=")) {
    const open = parent[first]!;
    if (!isMark(tokens[open], "[") && !isMark(tokens[open], "{")) break;
    first = open;
    last = pair[open]!;
  }
  if (isWord(tokens[first - 1], "const") || isWord(tokens[first - 1], "let")) return false;
  return isMark(tokens[last + 1], "=") || isWord(tokens[last + 1], "of");
}

/** Whether the variable gets another value between the two tokens. */
function isReplaced(scan: Scan, receiver: string, from: number, to: number): boolean {
  const { tokens } = scan;
  const name = receiver.split(".").pop()!;
  const ofThis = name !== receiver;
  for (let i = from; i < to; i++) {
    if (!isWord(tokens[i], name)) continue;
    const ofMember = isMark(tokens[i - 1], ".");
    if ((ofThis ? ofMember && isWord(tokens[i - 2], "this") : !ofMember) && getsValue(scan, i)) return true;
  }
  return false;
}

/**
 * Whether the filter runs before a later statement, a registration or a mount: that one calls a method of the same
 * variable, stands below the filter in the same block, and nothing decides whether the filter runs.
 */
export function runsBefore(path: string, lines: string[], use: Pick<UnnamedUse, "line" | "receiver">, { line, end }: Later): boolean {
  const scan = scanJs(path, lines);
  const later = scan === null ? null : callOn(scan, line, end);
  if (scan === null || later?.receiver !== use.receiver) return false;
  const { tokens, pair, parent } = scan;
  const start = firstTokenAt(tokens, use.line);
  const block = parent[start]!;
  if (start >= later.start || parent[later.start] !== block || !beginsStatement(scan, start)) return false;
  // The branches of a switch share its brackets, and only one of them runs.
  if (isMark(tokens[block - 1], ")") && isWord(tokens[pair[block - 1]! - 1], "switch")) return false;
  return !isReplaced(scan, use.receiver, start, later.start);
}
