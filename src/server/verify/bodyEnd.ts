import { afterTypes, firstTokenAt, isMark, isWord, languageOf, lineUpTo, readAnnotation, scanFile, type Language, type Scan, type Token } from "./codeScan";
import { indentOf } from "./codeText";
import { behindElse, isTakenBefore, knownFrom } from "./conditions";
import { holdsOnlyTexts } from "./statementReader";
import { afterStatement, endsBefore, goesOn, holdsFor } from "./statements";
import { isDot } from "./useOrder";

// R296 (2-10), R398 (R-1): where the function or registration that begins on a line ends. Its brackets tell it.

/** After these a comma parts names, not statements. */
const LISTS = new Set(["throws", "extends", "implements"]);
const CLOSERS = new Set([")", "]", ";", ","]);
/** R398: what goes on with a value and begins something new behind a body: `(async () => {`, `[a, b].map(`, `*items() {`, `<T> T save(`. */
const NEW_BEHIND_BODY = new Set(["(", "[", "{", "<", "+", "-", "*", "/", "%"]);
/** Words in front of the `{` of a value. */
const BEFORE_VALUE = new Set(["return", "throw", "yield", "await", "default", "typeof", "case", "in", "of", "new"]);
/** Words of a head whose `{` may stand on the next line. */
const HEADS = new Set(["function", "fun", "class", "interface", "object", "enum", "if", "for", "while", "switch", "catch", "with", "when", "synchronized"]);

/** Whether the bracket at `open` holds the body of a function or a class and not a value that a sign may go on with. `isValue` tells whether the statement gave one with a `=`. */
function isBodyAt(tokens: Token[], open: number, isValue: boolean): boolean {
  const before = tokens[open - 1];
  if (!isMark(tokens[open], "{") || before === undefined) return false;
  if (isMark(before, "=>") || isMark(before, "->")) return true;
  if (isValue) return false;
  return before.kind === "close" || isMark(before, ">") || (before.kind === "word" && !BEFORE_VALUE.has(before.text));
}

/** Whether a `{` on the line below the bracket at `i` is that of the statement from `start` on: the head of a function has it there, a call does not. */
function isHead({ tokens, pair }: Scan, start: number, i: number): boolean {
  const name = tokens[i]!.text === ")" ? pair[i]! - 1 : -1;
  if (name < start) return false;
  for (let j = start; j <= name; j++) {
    if (tokens[j]!.kind === "open") j = pair[j]!;
    else if (isWord(tokens[j]) && HEADS.has(tokens[j]!.text)) return true;
  }
  // `public List<Order> list(`, and a method of a class: `list(` alone.
  const before = tokens[name - 1];
  return isWord(tokens[name]) && (name === start || before?.kind === "word" || isMark(before, ">") || isMark(before, "]") || isMark(before, "*"));
}

/** Whether a statement begins with the name that it calls: `run(`, `app.get(`. */
function beginsWithCall(tokens: Token[], start: number): boolean {
  let i = start;
  while (isWord(tokens[i]) && isDot(tokens[i + 1])) i += 2;
  return isWord(tokens[i]) && isMark(tokens[i + 1], "(");
}

/** Where the statement from `start` on stands behind a closing bracket. */
interface Closed {
  start: number;
  /** Whether the bracket closes a body. */
  isBody: boolean;
  /** Whether what begins there is a call that registers. */
  bare: boolean;
  language: Language;
}

/** Whether the statement is over after the closing bracket at `i`. */
function endsAfter(scan: Scan, i: number, { start, isBody, bare, language }: Closed): boolean {
  const { tokens } = scan;
  const line = tokens[i]!.line;
  let j = i + 1;
  while (tokens[j]?.line === line && tokens[j]!.kind !== "string" && CLOSERS.has(tokens[j]!.text)) j++;
  const next = tokens[j];
  if (next === undefined) return true;
  // `else` and `catch` below the body of a function are the names of methods.
  const hasBranches = isWord(tokens[start], "if") || isWord(tokens[start], "try");
  const beginsNew = next.kind === "word" ? isBody && !hasBranches : NEW_BEHIND_BODY.has(next.text) && (isBody || (language === "kotlin" && next.line > line));
  if (next.line === line) return isBody && j === i + 1 && (beginsNew || !goesOn(next, language));
  if (isMark(tokens[j - 1], ";") || isMark(tokens[j - 1], ",")) return true;
  // The body of a function may stand below its head; what a call is followed by is a block.
  if (isMark(next, "{") && !isBody) return !isHead(scan, start, i) || (bare && beginsWithCall(tokens, start));
  return beginsNew || !goesOn(next, language);
}

/** Whether `get() = …` or `set(value) { … }` of the property in front of it begins at `i`. */
function isAccessor({ tokens, pair }: Scan, i: number): boolean {
  const open = i + 1;
  const isNamed = (isWord(tokens[i], "get") && pair[open] === open + 1) || (isWord(tokens[i], "set") && pair[open] === open + 2 && isWord(tokens[open + 1]));
  return isNamed && isMark(tokens[open], "(") && ["=", "{", ":"].some((m) => isMark(tokens[pair[open]! + 1], m));
}

/** Words that begin a declaration, which may have no body: `abstract pay(): void`, `function pay(a: string): void;`. */
const DECLARATION = new Set(["export", "declare", "default", "abstract", "public", "private", "protected", "internal", "static", "async", "function", "fun", "override", "readonly"]);

/** The name in front of the first parameters of the statement at `start`; null when it calls something or has none. */
function declaredName({ tokens, pair }: Scan, start: number): string | null {
  let isDeclaration = false;
  for (let i = start; i < tokens.length; i++) {
    const t = tokens[i]!;
    if (isMark(t, "<")) i = Math.max(i, afterTypes(tokens, i) - 1);
    else if (isMark(t, "(")) {
      const last = isMark(tokens[i - 1], ">") ? tokens.findLastIndex((x, j) => j < i && isMark(x, "<")) - 1 : i - 1;
      const name = tokens[last];
      // `Order pay(`, `Order[] pay(`
      const isTyped = tokens[last - 1]?.kind === "word" || isMark(tokens[last - 1], ">") || isMark(tokens[last - 1], "]");
      const hasResult = isMark(tokens[pair[i]! + 1], ":");
      return last >= start && isWord(name) && (isDeclaration || hasResult || (last > start && isTyped)) && !isDot(tokens[last - 1]) ? name!.text : null;
    } else if (t.kind === "word") isDeclaration ||= DECLARATION.has(t.text);
    else if (!isMark(t, "[") && !isMark(t, "]") && !isDot(t)) return null;
  }
  return null;
}

/**
 * The last line of the function or registration that begins at `lineStart`, or null when it is not certain. With `bare` it
 * is the end of the statement, whether it has a body or not. The names of a function in front of its body are a part of it.
 */
export function bodyEnd(file: string, lines: string[], lineStart: number, bare = false): number | null {
  const scan = scanFile(file, lines);
  if (scan === null) return null;
  const { tokens, pair } = scan;
  let start = firstTokenAt(tokens, lineStart);
  const first = tokens[start];
  const language = languageOf(file)!;
  const isJs = language === "js";
  if (first?.line !== lineStart || (isJs && isMark(first, "<"))) return null;
  let depth = 0;
  let types = 0;
  // Without a body it is a declaration only.
  let body = bare;
  let isValue = false;
  let list = false;
  let afterAnnotation = true;
  /** The end when a statement that has no body is over in front of the token at `behind`; undefined when what follows is the function that it declares. */
  const withoutBody = (behind: number): number | null | undefined => {
    const own = declaredName(scan, start);
    if (own === null) return null;
    const next = isMark(tokens[behind], ";") || isMark(tokens[behind], ",") ? behind + 1 : behind;
    if (next >= tokens.length || tokens[next]!.kind === "close" || declaredName(scan, next) !== own) return tokens[next - 1]!.line;
    start = next;
    return undefined;
  };
  for (let i = start; i < tokens.length; i++) {
    const t = tokens[i]!;
    if (depth === 0) {
      if (!afterAnnotation && types === 0 && i > start && endsBefore(tokens, i, language) && !(language === "kotlin" && isAccessor(scan, i))) {
        const end = body ? tokens[i - 1]!.line : withoutBody(i);
        if (end !== undefined) return end;
      }
      const annotation = readAnnotation(scan, i);
      if (annotation !== null) {
        if (i === start) start = annotation.end;
        afterAnnotation = true;
        i = annotation.end - 1;
        continue;
      }
      afterAnnotation = false;
    }
    if (t.kind === "string") continue;
    if (t.kind === "open") {
      // `): { ok: true }` and `Promise<{ ok: true }>` are types, which an overload has too.
      if (t.text === "{" && types === 0 && ![":", "|", "&"].some((m) => isMark(tokens[i - 1], m))) body = true;
      list = false;
      depth++;
    } else if (t.kind === "close") {
      if (depth === 0) return i > start ? (body ? tokens[i - 1]!.line : (withoutBody(i) ?? null)) : null;
      depth--;
      if (depth === 0 && t.text !== "]" && types === 0 && !(language === "kotlin" && isAccessor(scan, i + 1)) && endsAfter(scan, i, { start, isBody: isBodyAt(tokens, pair[i]!, isValue), bare, language })) {
        const end = body ? lineUpTo(tokens, i) : withoutBody(i + 1);
        if (end !== undefined) return end;
      }
    } else if (t.text === "=>") body = true;
    else if (depth > 0) continue;
    else if (t.text === "=") body = isValue = true;
    else if (LISTS.has(t.text)) list = true;
    else if (t.text === "<" && isJs) i = Math.max(i, afterTypes(tokens, i) - 1);
    else if (t.text === "<" && t.tight && tokens[i - 1]?.kind === "word" && tokens[i + 1]?.tight === true) types++;
    else if (t.text === ">" && types > 0) types--;
    else if ((t.text === ";" || (t.text === "," && !list)) && types === 0) {
      const end = body ? t.line : withoutBody(i + 1);
      if (end !== undefined) return end;
    }
  }
  return null;
}

/** A line that begins with a closing bracket: what is behind the brackets. */
const CLOSING_LINE = /^\s*[)\]}][\s)\]}]*(.*?)\s*$/;
/** Behind the brackets: nothing more of the statement. */
const IS_OVER = /^[;,]?\s*(?:(?:\/\/|\/\*|#).*)?$/;
/** Behind the brackets: another call of the chain, another branch, another entry. */
const IS_NEXT = /^(?:\?|!)?\.|^(?:else|catch|finally|while)\b|^,\s*[{[(]$/;
/** The end of a line whose body is below it. */
const OPENS_BODY = /(?:[{(:[=]|=>|->)$/;

/** The last line of what begins at `lineStart` by the indentation of the lines alone: its decorators, its head, and the lines below that are indented more. */
function endByIndent(lines: string[], lineStart: number): number {
  const indent = indentOf(lines[lineStart - 1] ?? "");
  let last = lineStart;
  let isDecorator = /^\s*@/.test(lines[lineStart - 1] ?? "");
  for (let line = lineStart + 1; line <= lines.length; line++) {
    const text = lines[line - 1]!;
    if (text.trim() === "") continue;
    const own = indentOf(text);
    if (own < indent) return last;
    if (own === indent && !isDecorator && text.trim() !== "{") {
      const behind = CLOSING_LINE.exec(text)?.[1];
      if (behind === undefined || IS_NEXT.test(behind)) return last;
      if (IS_OVER.test(behind) || !OPENS_BODY.test(behind)) return line;
    }
    if (own === indent) isDecorator &&= CLOSING_LINE.test(text) || /^\s*@/.test(text);
    last = line;
  }
  return last;
}

/**
 * The last line that belongs to `lineStart` in a language that is not read, by the indentation; the line itself in the
 * others. Good enough to look for a name in, but a guess: a reader is not told that the code ends there. A line that begins
 * with `@` can be a decorator or a variable, so it is taken alone.
 */
export const guessedEnd = (file: string, lines: string[], lineStart: number): number =>
  languageOf(file) !== null || /^\s*@/.test(lines[lineStart - 1] ?? "") ? lineStart : endByIndent(lines, lineStart);

/** The last line of the `case` at `start`: in front of the next one, or of the bracket of the `switch`. A `case` right below another one is the same. */
function caseEnd({ tokens, pair }: Scan, start: number): number | null {
  const isCase = (i: number): boolean => !isDot(tokens[i - 1]) && (isWord(tokens[i], "case") || (isWord(tokens[i], "default") && isMark(tokens[i + 1], ":")));
  const isHead = (i: number): boolean => isMark(tokens[i], ":") || isMark(tokens[i], "->");
  let i = start;
  while (isCase(i)) {
    while (i < tokens.length && !isHead(i)) i = tokens[i]!.kind === "open" ? pair[i]! + 1 : i + 1;
    i++;
  }
  for (; i < tokens.length; i++) {
    if (tokens[i]!.kind === "close" || isCase(i)) return lineUpTo(tokens, i - 1);
    if (tokens[i]!.kind === "open") i = pair[i]!;
  }
  return null;
}

/** The lines of what an `if` at `start` leads to. */
interface Lines {
  start: number;
  end: number;
}

/**
 * R399: the lines that run for the names that the `if` at `start` asks for: its branch, or for `a !== "paid"` its `else` and
 * without one what stands below it in the same block. null where no `if` is. `names` tell which tokens are a name.
 */
function branchLines(scan: Scan, start: number, language: Language, names: ((t: Token) => boolean)[]): Lines | null {
  const { tokens, pair, parent } = scan;
  let at = start;
  while (isMark(tokens[at], "}") || isWord(tokens[at], "else")) at++;
  const open = at + 1;
  if (!isWord(tokens[at], "if") || !isMark(tokens[open], "(")) return null;
  const close = pair[open]!;
  const after = afterStatement(scan, close + 1, language);
  const asked = names.map((isName) => tokens.slice(open, close).flatMap((t, i) => (isName(t) ? [open + i] : [])));
  const known = knownFrom(scan, asked.flat());
  if (isTakenBefore(scan, at, known)) return { start: tokens[at]!.line, end: tokens[at]!.line - 1 };
  const isAskedFor = asked.every((own) => own.length === 0 || own.some((i) => holdsFor(scan, i, open)));
  if (isAskedFor) return { start: tokens[at]!.line, end: lineUpTo(tokens, after - 1) };
  const next = tokens[after];
  if (next === undefined || next.kind === "close") return { start: tokens[at]!.line, end: tokens[at]!.line - 1 };
  if (!isWord(next, "else")) return { start: next.line, end: lineUpTo(tokens, (parent[after] === -1 ? tokens.length : pair[parent[after]!]!) - 1) };
  const rest = behindElse(scan, after + 1, language, known);
  return rest.start >= rest.end ? { start: next.line, end: next.line - 1 } : { start: tokens[rest.start]!.line, end: lineUpTo(tokens, rest.end - 1) };
}

/** `if (a != "paid")`, `if not a == "paid":`: a condition of a file that is not read for sure, which may hold for every other name. */
const IS_NOT = /!|\bnot\b|<>/;

/** R399: the lines that run for a start point whose range begins with an `if`; null for one that begins with something else. */
export function conditionLines(file: string, lines: string[], lineStart: number, names: ((t: Token) => boolean)[]): Lines | null {
  const text = lines[lineStart - 1] ?? "";
  if (!/^\s*(?:\}\s*)?(?:else\s+|el)?if\b/.test(text)) return null;
  const scan = scanFile(file, lines);
  if (scan === null) return IS_NOT.test(text) ? { start: lineStart, end: lineStart - 1 } : null;
  const start = firstTokenAt(scan.tokens, lineStart);
  return scan.tokens[start]?.line === lineStart ? branchLines(scan, start, languageOf(file)!, names) : null;
}

const DECLARES = ["export", "const", "let", "var"];

/**
 * R358: the last line that a step which begins at `lineStart` can have, whatever its range says; null when it is not known.
 * `bare` is for a start point: its statement may have no body. A file that is not read for sure is judged by its indentation.
 */
export function stepEnd(file: string, lines: string[], lineStart: number, bare = false): number | null {
  const scan = scanFile(file, lines);
  if (scan === null) return endByIndent(lines, lineStart);
  if (!bare) return bodyEnd(file, lines, lineStart) ?? bodyEnd(file, lines, lineStart, true) ?? lineStart;
  const { tokens, pair } = scan;
  const start = firstTokenAt(tokens, lineStart);
  const first = tokens[start];
  if (first?.line !== lineStart) return null;
  if (isWord(first, "case")) return caseEnd(scan, start);
  if (isWord(first, "if") || isWord(first, "else") || isMark(first, "}")) return branchLines(scan, start, languageOf(file)!, [])?.end ?? null;
  // An entry of a list, and one call of a chain.
  if (first.kind === "open" && !isMark(tokens[pair[start]! + 1], ":")) return lineUpTo(tokens, pair[start]!);
  if (isDot(first) && isMark(tokens[start + 2], "(")) return lineUpTo(tokens, pair[start + 2]!);
  const end = bodyEnd(file, lines, lineStart, true);
  if (end === null) return null;
  // Nothing runs in `const QUEUE = "paid";` and `name: "paid",`: what does is below. A call that makes a queue is all of it.
  const after = firstTokenAt(tokens, end + 1);
  if (tokens.slice(start, after).some((t) => isMark(t, "(") || isMark(t, "=>"))) return end;
  return DECLARES.some((w) => isWord(first, w)) || holdsOnlyTexts(scan, argumentsFrom(tokens, start), after) ? null : end;
}

/** The index behind the first bracket or colon of the statement at `start`: behind the name of what is called, or of the key. */
function argumentsFrom(tokens: Token[], start: number): number {
  let i = start;
  while (i < tokens.length && tokens[i]!.kind !== "open" && !isMark(tokens[i], ":")) i++;
  return i + 1;
}
