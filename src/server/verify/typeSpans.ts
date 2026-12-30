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
const MAX_HEAD = 500;
const MAX_AROUND = 20;
/** Words that say what stands behind them: a type, or a value. */
const OF_TYPE = new Set(["interface", "class"]);
const OF_VALUE = new Set(["const", "let", "var", "return", "function"]);
/** Words in front of a type: `load() as {`, `const jobs: readonly {`. */
const BEFORE_TYPE = ["as", "satisfies", "is", "readonly", "keyof"];
/** Words behind which the names of other types stand, on the next lines as well. */
const BEFORE_BASES = ["extends", "implements"];

/** Whether a line that begins with the word at `i` begins a statement: `type A = B` and `job = {`, but not `extends Base {`. */
function beginsLine(tokens: Token[], i: number): boolean {
  const before = tokens[i - 1];
  if (before === undefined || !isWord(tokens[i]) || before.line === tokens[i]!.line) return false;
  return !BEFORE_BASES.some((w) => isWord(tokens[i], w) || isWord(before, w)) && (before.kind !== "mark" || isMark(before, ">"));
}

/** The `<` of the types that the `>` at `i` ends; -1 for a `>` that compares, and null when it is not read to its beginning. */
function opensTypes({ tokens, pair }: Scan, i: number): number | null {
  for (let j = i, depth = 0, n = 0; j >= 0 && tokens[j]!.kind !== "open"; j--, n++) {
    if (n === MAX_HEAD) return null;
    const t = tokens[j]!;
    // `log(n); n > 3 ? { … }`: what stands in no type, or begins a line, stands in front of a comparison.
    if (isMark(t, ";") || (t.kind === "word" && NO_TYPE_WORD.has(t.text)) || beginsLine(tokens, j + 1)) return -1;
    if (t.kind === "close") j = pair[j]!;
    else if (isMark(tokens[j], ">")) depth++;
    else if (isMark(tokens[j], "<") && --depth === 0) return j;
  }
  return -1;
}

/** The nearest word in front of the bracket at `at` that says what it is of: `type` for `type Job = {`, `const` for `const job: {`; null for none. */
function headOf(scan: Scan, at: number): string | null {
  const { tokens, pair } = scan;
  // `interface Job extends Base, Other {`
  const isDeclared = isWord(tokens[at - 1]) || isMark(tokens[at - 1], ">");
  for (let i = at - 1, n = 0; i >= 0; i--, n++) {
    // What is not read to its beginning may be a type.
    if (n === MAX_HEAD) return "type";
    const t = tokens[i]!;
    if (t.kind === "open" || (isMark(t, ",") && !isDeclared) || isMark(t, ";")) return null;
    if (beginsLine(tokens, i + 1)) return null;
    // `type Job<`, `  T,`, `> = {`
    if (isMark(t, ">")) {
      const open = opensTypes(scan, i);
      if (open === null) return "type";
      if (open !== -1) {
        i = open;
        continue;
      }
    }
    if (t.kind === "close") i = pair[i]!;
    // `{ function: { name: "paid" } }`
    else if (t.kind === "word" && !isMark(tokens[i + 1], ":") && (OF_TYPE.has(t.text) || OF_VALUE.has(t.text) || (t.text === "type" && isWord(tokens[i + 1])))) return t.text;
  }
  return null;
}

/** Whether the bracket at `open` stands in a type or is that of a class, where `run: (o: Order) => void` is no function: `type Job = {`, `interface Job {`, `(job: {`. */
export function isOfType(scan: Scan, open: number): boolean {
  const { tokens, parent } = scan;
  for (let at = open, n = 0; at !== -1 && n < MAX_AROUND; at = parent[at]!, n++) {
    if (isInTypes(scan, at)) return true;
    const before = tokens[at - 1];
    if (isMark(before, "|") || isMark(before, "&") || BEFORE_TYPE.some((w) => isWord(before, w))) return true;
    const head = headOf(scan, at);
    if (head === "type" || (head !== null && OF_TYPE.has(head) && isMark(tokens[at], "{"))) return true;
    if (isMark(before, ":")) {
      const around = tokens[parent[at]!];
      // `const job: {`, `(job?: {`, `let a = 1, job: {`, but not `{ job: {`, `f(a ? b : {`
      const isChosen = !isMark(tokens[at - 2], "?") && isSideOfChoice(scan, at - 1);
      // `{ get(): {`
      if (!isChosen && (head !== null || isMark(tokens[at - 2], ")") || !isMark(around, "{"))) return true;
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
