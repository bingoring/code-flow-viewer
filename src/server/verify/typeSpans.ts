import { isMark, isWord, type Scan, type Token } from "./codeScan";

// R401 (R-1): the types between `<` and `>` in the code of a file, read once from its first token to its last.

/** Words that a value stands behind: the `<` behind one begins an element, `return <Order>`. */
const BEFORE_VALUE = new Set(["return", "yield", "await", "default", "else", "case", "in", "of", "do"]);
/** What stands in no type: a `<` in front of it compares. */
const NO_TYPE = new Set([";", "&&", "||", "??", "==", "===", "!=", "!==", "<=", ">=", "+", "-", "/", "%", "!", "+=", "-=", "++", "--"]);
const NO_TYPE_WORD = new Set(["return", "const", "let", "var", "val", "if", "else", "for", "while", "throw", "fun", "function", "await"]);

/** The `<` that are open in a bracket, and whether an `extends` stands behind the first of them: `A extends B ? C : D`. */
interface Level {
  open: number[];
  isExtended: boolean;
}

/** Whether the `?` at `i` is one of a type: `Order?` in Kotlin, `? extends Order` in Java. */
const isTypeMark = (tokens: Token[], i: number): boolean =>
  [",", ">", "?", "&"].some((m) => isMark(tokens[i + 1], m)) || ((isMark(tokens[i - 1], "<") || isMark(tokens[i - 1], ",")) && (isWord(tokens[i + 1], "extends") || isWord(tokens[i + 1], "super")));

function read({ tokens }: Scan): Uint8Array {
  const steps = new Int32Array(tokens.length + 1);
  const levels: Level[] = [{ open: [], isExtended: false }];
  for (const [i, t] of tokens.entries()) {
    const level = levels.at(-1)!;
    if (t.kind === "open") levels.push({ open: [], isExtended: false });
    else if (t.kind === "close") {
      if (levels.length > 1) levels.pop();
    } else if (isMark(t, "<")) level.open.push(i);
    else if (level.open.length === 0) continue;
    else if (isMark(t, ">")) {
      const start = level.open.pop()!;
      const before = tokens[start - 1];
      if (isWord(before) && !BEFORE_VALUE.has(before!.text)) {
        steps[start]!++;
        steps[i]!--;
      }
    } else if (isWord(t, "extends")) level.isExtended = true;
    else if ((t.kind === "mark" && (NO_TYPE.has(t.text) || (t.text === "?" && !level.isExtended && !isTypeMark(tokens, i)))) || (t.kind === "word" && NO_TYPE_WORD.has(t.text))) level.open = [];
    if (level.open.length === 0) level.isExtended = false;
  }
  const out = new Uint8Array(tokens.length);
  let depth = 0;
  for (let i = 0; i < tokens.length; i++) {
    depth += steps[i]!;
    out[i] = depth > 0 ? 1 : 0;
  }
  return out;
}

/** The most tokens in front of a bracket that are read for what it is of, and the most brackets around it. */
const MAX_HEAD = 100;
const MAX_AROUND = 20;
/** Words that say what stands behind them: a type, or a value. */
const OF_TYPE = new Set(["interface", "class"]);
const OF_VALUE = new Set(["const", "let", "var", "return", "function"]);

/** The nearest word in front of the bracket at `at` that says what it is of: `type` for `type Job = {`, `const` for `const job: {`; null for none. */
function headOf({ tokens, pair }: Scan, at: number): string | null {
  let signs = 0;
  // `interface Job extends Base, Other {`
  const isDeclared = isWord(tokens[at - 1]) || isMark(tokens[at - 1], ">");
  for (let i = at - 1, n = 0; i >= 0 && n < MAX_HEAD; i--, n++) {
    const t = tokens[i]!;
    // The second `=` is that of a statement in front: `type A = B` and `job = {`.
    if (t.kind === "open" || (isMark(t, ",") && !isDeclared) || isMark(t, ";") || (isMark(t, "=") && ++signs > 1)) return null;
    // A line that begins with a word begins a statement, but not `extends Base {`.
    if (t.line < tokens[i + 1]!.line && isWord(tokens[i + 1]) && !isWord(tokens[i + 1], "extends") && !isWord(tokens[i + 1], "implements") && (t.kind !== "mark" || isMark(t, ">"))) return null;
    if (t.kind === "close") i = pair[i]!;
    else if (t.kind === "word" && (OF_TYPE.has(t.text) || OF_VALUE.has(t.text) || (t.text === "type" && isWord(tokens[i + 1])))) return t.text;
  }
  return null;
}

/** Whether the bracket at `open` stands in a type or is that of a class, where `run: (o: Order) => void` is no function: `type Job = {`, `interface Job {`, `(job: {`. */
export function isOfType(scan: Scan, open: number): boolean {
  const { tokens, parent } = scan;
  for (let at = open, n = 0; at !== -1 && n < MAX_AROUND; at = parent[at]!, n++) {
    if (isInTypes(scan, at)) return true;
    const before = tokens[at - 1];
    if (isMark(before, "|") || isMark(before, "&") || ["as", "satisfies", "is"].some((w) => isWord(before, w))) return true;
    const head = headOf(scan, at);
    if (head === "type" || (head !== null && OF_TYPE.has(head) && isMark(tokens[at], "{"))) return true;
    if (isMark(before, ":")) {
      const around = tokens[parent[at]!];
      // `const job: {`, `(job?: {`, but not `{ job: {`, `f(a ? b : {`
      const isChosen = !isMark(tokens[at - 2], "?") && isSideOfChoice(scan, at - 1);
      if (!isChosen && (head !== null || (around !== undefined && !isMark(around, "{")))) return true;
    } else if (before === undefined || !(before.kind === "open" || isMark(before, ",") || (isMark(before, "=>") && isMark(tokens[at], "{")))) return false;
  }
  return false;
}

/** Whether the `:` at `i` is that of a choice in the same bracket: `a ? b : c`. */
function isSideOfChoice({ tokens, pair }: Scan, i: number): boolean {
  for (let j = i - 1, n = 0; j >= 0 && n < MAX_HEAD && tokens[j]!.kind !== "open" && !isMark(tokens[j], ","); j = (tokens[j]!.kind === "close" ? pair[j]! : j) - 1, n++) if (isMark(tokens[j], "?")) return true;
  return false;
}

const spans = new WeakMap<Scan, Uint8Array>();

/** Whether the token at `i` stands between `<` and `>` of types: `Map<string, [pay, { a: pay }]>`. The value of an element is none: `<Button onPaid={pay}>`. */
export function isInTypes(scan: Scan, i: number): boolean {
  let own = spans.get(scan);
  if (own === undefined) spans.set(scan, (own = read(scan)));
  if (own[i] !== 1) return false;
  for (let open = scan.parent[i]!; open !== -1 && own[open] === 1; open = scan.parent[open]!) if (isMark(scan.tokens[open], "{") && isMark(scan.tokens[open - 1], "=")) return false;
  return true;
}
