import { isMark, isWord, type Language, type Scan, type Token } from "./codeScan";
import { isDot } from "./useOrder";

// R296, R398, R399 (R-1): what the tokens say of where a statement ends, and for which name the code behind a condition runs.

/** What may follow a closing bracket and belong to the same statement: a return type, a body, a chained call. */
const GOES_ON = new Set([".", "?.", "{", "(", "[", "<", ">", "|", "&", "?", ":", "=", "=>", "->", "+", "-", "*", "/", "%", "&&", "||", "??", "==", "===", "!=", "!=="]);
/** The same for words. `else`, `catch` and `finally` go on with a body that is an expression (Kotlin). */
const WORD_GOES_ON = new Set(["throws", "where", "as", "satisfies", "extends", "implements", "else", "catch", "finally", "in", "instanceof", "is"]);
/** Those that are plain names in JS: `throws(() => {`, `is(a, b)`. */
const NAMES_IN_JS = new Set(["throws", "where", "is"]);

/** Whether a statement goes on with this token. */
export function goesOn(t: Token, language: Language): boolean {
  if (t.kind === "word") return WORD_GOES_ON.has(t.text) && !(language === "js" && NAMES_IN_JS.has(t.text));
  return t.kind !== "string" && t.behindRegex !== true && GOES_ON.has(t.text);
}

/** Whether the token at `i` ends a value or a type from behind: `a!`, `a++`, and in Kotlin `A?`. */
function closesValue(tokens: Token[], i: number, language: Language): boolean {
  const [before, sign] = [tokens[i - 1], tokens[i]!];
  if (!sign.tight) return false;
  // `as Order?`, `pay()!!`
  if (language === "kotlin" && (isMark(sign, "?") || (isMark(sign, "!") && isMark(before, "!")))) return true;
  if (isMark(sign, "!")) return before?.kind === "word" || before?.kind === "close";
  return ["+", "-"].some((m) => isMark(sign, m) && isMark(before, m)) && tokens[i - 2]?.kind !== "mark" && before!.tight;
}

/** Whether a statement without a `;` is over in front of the token at `i`: a line ends where nothing asks for more. */
export function endsBefore(tokens: Token[], i: number, language: Language): boolean {
  const [before, next] = [tokens[i - 1]!, tokens[i]!];
  if (next.line === before.line || goesOn(next, language)) return false;
  if (next.behindRegex === true) return true;
  return before.kind === "word" ? !WORD_GOES_ON.has(before.text) : before.kind === "string" || isMark(before, ">") || isMark(before, "]") || closesValue(tokens, i - 1, language);
}

/** Words with a bracket behind which the statement goes on: `if (a)`, `for (const b of c)`. */
const HEADS = new Set(["if", "for", "while", "with", "switch", "catch", "when"]);

/** Whether the bracket that closes at `i` is that of an `if` or a loop, whose statement follows. */
export function closesHead({ tokens, pair }: Scan, i: number): boolean {
  if (!isMark(tokens[i], ")") || pair[i] === -1) return false;
  const word = isWord(tokens[pair[i]! - 1], "await") ? pair[i]! - 2 : pair[i]! - 1;
  return isWord(tokens[word]) && HEADS.has(tokens[word]!.text) && !isDot(tokens[word - 1]);
}

/** Words in front of a block that is one of a statement by itself. */
const BLOCKS = new Set(["else", "do", "try", "catch", "finally"]);
/** Words that go on with a statement behind a block of it. */
const BEHIND_BLOCK = new Set(["else", "catch", "finally"]);
/** The most tokens in front of a body that are read for its `function`. */
const MAX_HEAD = 200;

/** Whether the `{` at `open` begins the body of a function that is a statement: `async function run(a): Promise<void> {`, not `const run = function () {`. */
function isOfDeclaration({ tokens, pair, parent }: Scan, open: number): boolean {
  let i = open - 1;
  for (let n = 0; n < MAX_HEAD && i > parent[open]! && !isWord(tokens[i], "function"); n++) {
    if (isMark(tokens[i], ";") || isMark(tokens[i], "=") || isMark(tokens[i], "=>")) return false;
    i = tokens[i]!.kind === "close" && pair[i] !== -1 ? pair[i]! - 1 : i - 1;
  }
  if (!isWord(tokens[i], "function") || i <= parent[open]!) return false;
  if (isWord(tokens[i - 1], "async")) i--;
  const before = tokens[i - 1];
  if (before === undefined || isWord(before, "export") || isWord(before, "default") || isMark(before, "{") || isMark(before, "}") || isMark(before, ";")) return true;
  return before.line < tokens[i]!.line && before.kind !== "mark" && before.kind !== "open";
}

/** R506: whether the bracket at `i` closes the block of a statement, so that another one begins behind it: `if (a) { … }`, not `const a = { … }`. */
function closesBlock(scan: Scan, i: number): boolean {
  const { tokens, pair } = scan;
  if (!isMark(tokens[i], "}") || pair[i] === -1) return false;
  const open = pair[i]!;
  const before = tokens[open - 1];
  if (isWord(before)) return BLOCKS.has(before!.text) && !isDot(tokens[open - 2]);
  return closesHead(scan, open - 1) || isOfDeclaration(scan, open);
}

/** Words that begin the declaration of a type or a class. */
const TYPES = new Set(["type", "interface", "class", "enum", "namespace", "module"]);
const IN_FRONT = new Set(["export", "default", "declare", "abstract", "const"]);

/** R506: whether what the `}` at `i` closes cannot be called or indexed in JS: the body of an arrow function, a block by itself, a type: `() => { … }`, and `["paid"].includes(` on the next line. */
function isNoValue({ tokens, pair, parent }: Scan, i: number): boolean {
  const open = isMark(tokens[i], "}") ? pair[i]! : -1;
  if (open === -1) return false;
  const before = tokens[open - 1];
  if (before === undefined || ["=>", ";", "{", "}"].some((m) => isMark(before, m))) return true;
  let j = open - 1;
  for (let n = 0; n < MAX_HEAD && j > parent[open]! && !(isWord(tokens[j]) && TYPES.has(tokens[j]!.text) && isWord(tokens[j + 1])) && !isMark(tokens[j], ";"); n++) j--;
  if (!isWord(tokens[j]) || !TYPES.has(tokens[j]!.text) || (isMark(before, "=") && !isWord(tokens[j], "type"))) return false;
  while (isWord(tokens[j - 1]) && IN_FRONT.has(tokens[j - 1]!.text)) j--;
  const front = tokens[j - 1];
  return front === undefined || isMark(front, ";") || isMark(front, "{") || front.line < tokens[j]!.line;
}

/** Whether one of the statements of a body is over in front of the token at `i`, with a `;` or without: also behind `run(a)` and `}`. */
export function endsAt(scan: Scan, i: number, language: Language): boolean {
  const { tokens } = scan;
  if (endsBefore(tokens, i, language)) return true;
  const [before, next] = [tokens[i - 1]!, tokens[i]!];
  if (language === "js" && next.line !== before.line && (isMark(next, "[") || isMark(next, "(")) && isNoValue(scan, i - 1)) return true;
  // In Kotlin an `if` is a value, and `.let {` may stand behind it.
  if (next.line !== before.line && !(isWord(next) && BEHIND_BLOCK.has(next.text)) && !(language === "kotlin" && (isDot(next) || isMark(next, "?"))) && closesBlock(scan, i - 1)) return true;
  return before.kind === "close" && next.line !== before.line && !goesOn(next, language) && !closesHead(scan, i - 1);
}

/** The index behind the block or the one statement at `start`, which a condition leads to. */
export function afterStatement(scan: Scan, start: number, language: Language): number {
  const { tokens, pair } = scan;
  if (isMark(tokens[start], "{")) return pair[start]! + 1;
  let i = start;
  for (; i < tokens.length; i++) {
    if (isMark(tokens[i], ";")) return i + 1;
    if (tokens[i]!.kind === "close" || (i > start && (isWord(tokens[i], "else") || endsAt(scan, i, language)))) return i;
    if (tokens[i]!.kind === "open") i = pair[i]!;
  }
  return i;
}

/** Words in front of a bracket that is no call. */
const NO_CALL = new Set(["if", "while", "return", "typeof", "await", "in", "of", "case", "when"]);

/** The first token of the value that goes on with the token at `at`. Of a chain only the last `most` members are read. */
export function firstOf({ tokens, pair }: Scan, at: number, most = Infinity): number {
  let first = at;
  for (let n = 0; n < most; n++) {
    const before = tokens[first - 1];
    const isCall = tokens[first]!.kind === "open" && !isMark(tokens[first], "{") && tokens[first]!.tight && (before?.kind === "close" || (isWord(before) && !NO_CALL.has(before!.text)));
    if (!isCall && !isDot(before)) break;
    const next = isCall ? first - 1 : first - 2;
    first = tokens[next]?.kind === "close" ? pair[next]! : next;
    if (first < 0) return -1;
  }
  return first;
}

/** The first and the last token of the value that the token at `at` is a part of: `!["paid"].includes(a)` without its `!`. */
export function valueAround(scan: Scan, at: number): { first: number; last: number } {
  const { tokens, pair } = scan;
  const first = firstOf(scan, at);
  if (first < 0) return { first: 0, last: at };
  let last = tokens[at]!.kind === "open" ? pair[at]! : at;
  for (;;) {
    const next = tokens[last + 1];
    if (isDot(next) && tokens[last + 2] !== undefined) last += 2;
    else if (next?.kind === "open" && !isMark(next, "{") && next.tight) last = pair[last + 1]!;
    else return { first, last };
  }
}

/** Checks that hold for every other name. */
const CHECKS_NOT = /^(?:not|isNot|not_?equals?|neq?|none|noneMatch|without|excludes?)$|^(?:is|has|are|matches|equals)(?:Not|Non|No|Never|Without)(?:[A-Z_]|$)/i;

/** Whether what a value is compared with says that it does not hold: `=== false`, `=== -1`, `< 0`, `-1 ===`, `0 >`. */
function isDenied(tokens: Token[], first: number, last: number): boolean {
  const isEqual = (t: Token | undefined): boolean => ["==", "===", "!=", "!=="].some((m) => isMark(t, m));
  const [behind, front] = [tokens[last + 1], tokens[first - 1]];
  const isMinusOne = (sign: number): boolean => isMark(tokens[sign], "-") && isWord(tokens[sign + 1], "1");
  if (isEqual(behind)) return isWord(tokens[last + 2], "false") || isMinusOne(last + 2);
  if (isMark(behind, "<")) return isWord(tokens[last + 2], "0");
  if (isMark(behind, "<=")) return isMinusOne(last + 2);
  if (isEqual(front)) return isWord(tokens[first - 2], "false") || isMinusOne(first - 3);
  if (isMark(front, ">")) return isWord(tokens[first - 2], "0") && !isWord(tokens[first - 3], "return");
  return isMark(front, ">=") && isMinusOne(first - 3);
}

/** R399: whether a condition holds for the name at `i`, and not for every other one: `a === "paid"`, not `a !== "paid"`. `root` is the bracket around the condition, -1 for none. */
export function holdsFor(scan: Scan, i: number, root: number): boolean {
  const { tokens, parent } = scan;
  let holds = true;
  for (let at = i; at !== root && at !== -1; at = parent[at]!) {
    const { first, last } = valueAround(scan, at);
    if ([tokens[first - 1], tokens[last + 1]].some((t) => isMark(t, "!=") || isMark(t, "!=="))) holds = !holds;
    if (isDenied(tokens, first, last)) holds = !holds;
    if (tokens[at]!.kind === "open" && isWord(tokens[at - 1]) && CHECKS_NOT.test(tokens[at - 1]!.text)) holds = !holds;
    // Kotlin: `a !in listOf("paid")`
    let sign = isWord(tokens[first - 1], "in") ? first - 2 : first - 1;
    // `!~["paid"].indexOf(a)`
    for (; isMark(tokens[sign], "!") || isMark(tokens[sign], "~"); sign--) if (isMark(tokens[sign], "!")) holds = !holds;
  }
  return holds;
}
