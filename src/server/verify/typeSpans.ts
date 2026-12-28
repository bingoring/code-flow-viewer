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

const spans = new WeakMap<Scan, Uint8Array>();

/** Whether the token at `i` stands between `<` and `>` of types: `Map<string, [pay, { a: pay }]>`. The value of an element is none: `<Button onPaid={pay}>`. */
export function isInTypes(scan: Scan, i: number): boolean {
  let own = spans.get(scan);
  if (own === undefined) spans.set(scan, (own = read(scan)));
  if (own[i] !== 1) return false;
  for (let open = scan.parent[i]!; open !== -1 && own[open] === 1; open = scan.parent[open]!) if (isMark(scan.tokens[open], "{") && isMark(scan.tokens[open - 1], "=")) return false;
  return true;
}
