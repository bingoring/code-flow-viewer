import { afterReturnType, afterTypes, firstTokenAt, isMark, isWord, languageOfPart, partOf, scanFile, scanPart, type Language, type Scan, type Token } from "./codeScan";
import { searchedColumns } from "./searchedLines";
import { beginsEntry, escapeName, functionOf, isKotlinFunction, isMember, isMethod, looksDefined } from "./functions";
import { functionAt } from "./functionAt";
import { isDot } from "./useOrder";

// R401 (R-1): which names on a line are no use of what they name: that of a definition, a key, a parameter, a type. Such a
// line is no evidence of a call.

const BINDS = new Set(["const", "let", "var", "val"]);
const DEFINES = new Set([...BINDS, "function", "class", "interface", "type", "enum", "fun", "object"]);

/** Whether the bracket at `open` holds the parameters of a function. */
function isParameters(scan: Scan, language: Language, open: number): boolean {
  const { tokens, pair } = scan;
  if (pair[open] === -1) return false;
  if (isMark(tokens[pair[open]! + 1], "->") || afterReturnType(scan, pair[open]! + 1, "=>") !== -1) return true;
  const isFunction = [1, 2, 3].some((n) => isWord(tokens[open - n], "function") && tokens.slice(open - n + 1, open).every((t) => t.kind === "word" || isMark(t, "*")));
  return isFunction || isWord(tokens[open - 1], "catch") || (isWord(tokens[open - 1]) && isMethod(scan, language, open - 1, open));
}

/** Whether the name at `i` is bound by a pattern or is a parameter: `const { pay } = order`, `(pay) =>`, `[a, pay]: B`. */
function isBound(scan: Scan, language: Language, i: number): boolean {
  const { tokens, parent } = scan;
  const next = tokens[i + 1];
  if (next !== undefined && next.kind !== "close" && !isMark(next, ",")) return false;
  /** What stands in front of a pattern or a name in one: not a `=`, which gives a value. */
  const isPart = (t: Token | undefined): boolean => t?.kind === "open" || [",", ":", "."].some((m) => isMark(t, m));
  const isTyped = language === "java" && (isWord(tokens[i - 1]) || isMark(tokens[i - 1], ">") || isMark(tokens[i - 1], "]"));
  if (!isPart(tokens[i - 1]) && !isTyped) return false;
  let open = parent[i]!;
  while (open !== -1 && !isMark(tokens[open], "(")) {
    const head = tokens[open - 1];
    if (isWord(head) && BINDS.has(head!.text)) return true;
    if (!isPart(head)) return false;
    open = parent[open]!;
  }
  return open !== -1 && isParameters(scan, language, open);
}

/** Words in front of a type, and those that only ask for the kind of a value. */
const BEFORE_TYPE = new Set(["as", "satisfies", "implements", "extends", "instanceof", "is", "keyof", "typeof"]);
/** Words that a value stands behind: the `<` behind one begins an element, `return <Order>`. */
const BEFORE_VALUE = new Set(["return", "yield", "await", "default", "else", "case", "in", "of", "do"]);
/** The most tokens in front of a name in which the types around it begin. */
const MAX_TYPES = 50;

/** The first token of the members that end at `i`, and of the types in front of it that it is one of: `a.B | c.D`. */
function typeStart(tokens: Token[], i: number): number {
  let first = i;
  for (;;) {
    while (isDot(tokens[first - 1]) && isWord(tokens[first - 2])) first -= 2;
    if (!(isMark(tokens[first - 1], "|") || isMark(tokens[first - 1], "&")) || !isWord(tokens[first - 2])) return first;
    first -= 2;
  }
}

/** Whether the name at `i` stands for a type, or its kind is asked for: `let a: pay`, `Promise<pay>`, `typeof pay`. */
function isType(scan: Scan, language: Language, i: number): boolean {
  const { tokens, parent, pair } = scan;
  const next = tokens[i + 1];
  if (isMark(next, "(")) return false;
  if (isMark(next, "[") && isMark(tokens[i + 2], "]")) return true;
  if (language === "java" && isWord(next) && !isWord(next, "instanceof")) return true;
  for (let j = i - 1; j > 0 && j > i - MAX_TYPES && tokens[j]!.kind !== "open" && !isMark(tokens[j], ";"); j--) {
    if (isMark(tokens[j], "<") && isWord(tokens[j - 1]) && !BEFORE_VALUE.has(tokens[j - 1]!.text) && afterTypes(tokens, j) > i) return true;
  }
  const first = typeStart(tokens, i);
  const before = tokens[first - 1];
  if (isWord(before) && BEFORE_TYPE.has(before!.text) && !isDot(tokens[first - 2])) return true;
  if (!isMark(before, ":")) return false;
  const named = first - (isMark(tokens[first - 2], "?") || isMark(tokens[first - 2], "!") ? 3 : 2);
  if (isMark(tokens[named], ")")) return isMark(next, "=>") || isMark(next, "{"); // `(a): pay => a`
  const head = tokens[named]?.kind === "close" ? pair[named]! - 1 : named - 1; // `const { a }: pay`
  const open = parent[i]!;
  return (isWord(tokens[head]) && BINDS.has(tokens[head]!.text)) || (open !== -1 && isMark(tokens[open], "(") && isParameters(scan, language, open));
}

/** Whether the name at `i` (a word, or a key in quotes) is no use of what it names. */
function isNoUse(scan: Scan, language: Language, i: number): boolean {
  const { tokens } = scan;
  const next = tokens[i + 1];
  if (isMark(next, "=")) return true;
  const isKey = isMark(next, ":") || (language === "js" && isMark(next, "?") && isMark(tokens[i + 2], ":"));
  if (isKey && !isMember(tokens, i) && beginsEntry(tokens, i)) return true;
  if (tokens[i]!.kind === "string") return false;
  if (isType(scan, language, i) || (language === "kotlin" && isKotlinFunction(tokens, i))) return true;
  if (isMember(tokens, i)) return false;
  if (isMark(next, "=>") || isMark(next, "->")) return !isWord(tokens[i - 1], "case");
  const before = isMark(tokens[i - 1], "*") ? tokens[i - 2] : tokens[i - 1];
  if (isWord(before) && DEFINES.has(before!.text)) return true;
  const open = isMark(next, "<") ? afterTypes(tokens, i + 1) : i + 1;
  return isMark(tokens[open], "(") ? isMethod(scan, language, i, open) : isBound(scan, language, i);
}

/** The tokens of some lines: those of the file, or where it is not read for sure of the lines alone. */
function tokensOf(path: string, lines: string[], first: number, last: number): { scan: Scan; from: number; to: number } | null {
  const file = scanFile(path, lines);
  if (file !== null) return { scan: file, from: firstTokenAt(file.tokens, first), to: firstTokenAt(file.tokens, last + 1) };
  const language = languageOfPart(path);
  const part = language === null ? null : scanPart(path, language, lines, first, last);
  return part === null ? null : { scan: partOf(part.tokens, 0, part.tokens.length), from: 0, to: part.tokens.length };
}

/** Whether the lines from `first` to `last` give a function this name, which hides one of another file: `const pay = () => 1`, `const pay = useCallback(() => 1)`. */
export function hidesFunction(path: string, lines: string[], first: number, last: number, name: string): boolean {
  const read = tokensOf(path, lines, first, last);
  if (read === null) return false;
  const { scan, from, to } = read;
  const { tokens, pair } = scan;
  for (let i = from; i < to; i++) {
    if (!isWord(tokens[i], name)) continue;
    const before = isMark(tokens[i - 1], "*") ? tokens[i - 2] : tokens[i - 1];
    if (isWord(before, "function") || isWord(before, "fun")) return true;
    if (!isWord(before) || !BINDS.has(before!.text)) continue;
    if (functionOf(scan, i) !== null) return true;
    // A function that a call takes: `= useCallback(async () => {`.
    let open = i + 1;
    while (open < to && !isMark(tokens[open], "(") && !isMark(tokens[open], ";") && tokens[open]!.kind !== "close") open++;
    if (isMark(tokens[open], "(") && isWord(tokens[open - 1]) && pair[open] !== -1 && functionAt(scan, open + 1) !== null) return true;
  }
  return false;
}

/** The text without the first place that a line in another language defines the name at. */
export function withoutDefinition(text: string, name: string): string {
  const n = escapeName(name);
  const own = new RegExp(String.raw`(?<![\p{L}\p{N}_$])${n}(?![\p{L}\p{N}_$])`, "u").exec(text);
  const rest = own === null ? text : text.slice(0, own.index) + text.slice(own.index + name.length);
  return rest.replace(new RegExp(String.raw`(?<![\w$])function(?:\s*\*\s*|\s+)${n}(?![\w$])`), "function ");
}

/** R401: what a line (its text is `text`) says without the names that are no use. With `isHidden` only members are one: `shop.pay()`. `others` are the tokens that do not run for the step. */
export function withoutNames(path: string, lines: string[], line: number, text: string, name: string, { isHidden, others }: { isHidden: boolean; others: ReadonlySet<Token> }): string {
  if (!text.includes(name)) return text;
  const language = languageOfPart(path);
  const read = tokensOf(path, lines, line, line);
  if (language === null || read === null) return looksDefined(text, name) ? withoutDefinition(text, name) : text;
  const { scan, from, to } = read;
  const columnOf = searchedColumns(lines, line);
  let rest = "";
  let done = 0;
  for (let i = from; i < to; i++) {
    const t = scan.tokens[i]!;
    if (t.text !== name || (t.kind !== "word" && t.kind !== "string")) continue;
    if (!others.has(t) && !isNoUse(scan, language, i) && !(isHidden && t.kind === "word" && !isMember(scan.tokens, i))) continue;
    const length = t.kind === "string" ? name.length + 2 : name.length;
    const col = columnOf(t.col);
    rest += text.slice(done, col) + " ".repeat(length);
    done = col + length;
  }
  return rest + text.slice(done);
}
