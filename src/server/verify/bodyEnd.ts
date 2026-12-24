import { afterTypes, firstTokenAt, isMark, isWord, languageOf, lineUpTo, readAnnotation, scanFile, type Scan, type Token } from "./codeScan";
import { indentOf } from "./codeText";
import { holdsOnlyTexts } from "./registration";
import { isDot } from "./useOrder";

// R296 (2-10): where the function or registration that begins on a line ends. Brackets tell it and the indentation of the
// next line must agree; when the two do not, or the file is not read for sure, the end is unknown.

/** What may follow a closing bracket and belong to the same statement: a return type, a body, a chained call. */
const GOES_ON = new Set([".", "?.", "{", "(", "[", "<", ">", "|", "&", "?", ":", "=", "=>", "->", "+", "-", "*", "/", "%", "&&", "||", "??", "==", "===", "!=", "!=="]);
/** The same for words. `else`, `catch` and `finally` go on with a body that is an expression (Kotlin). */
const WORD_GOES_ON = new Set(["throws", "where", "as", "satisfies", "extends", "implements", "else", "catch", "finally", "in", "instanceof", "is"]);
/** After these a comma parts names, not statements. */
const LISTS = new Set(["throws", "extends", "implements"]);
const CLOSERS = new Set([")", "]", ";", ","]);

/** Whether the statement is over after the closing bracket at `i`. */
function endsAfter(tokens: Token[], i: number): boolean {
  const line = tokens[i]!.line;
  let j = i + 1;
  while (tokens[j]?.line === line && tokens[j]!.kind !== "string" && CLOSERS.has(tokens[j]!.text)) j++;
  const next = tokens[j];
  if (next === undefined) return true;
  if (next.line === line) return false;
  if (isMark(tokens[j - 1], ";") || isMark(tokens[j - 1], ",")) return true;
  return !goesOn(next);
}

const goesOn = (t: Token): boolean => (t.kind === "word" ? WORD_GOES_ON.has(t.text) : t.kind !== "string" && GOES_ON.has(t.text));

/** Whether the token at `i` ends a value from behind: `a!`, `a++`. */
function closesValue(tokens: Token[], i: number): boolean {
  const [before, sign] = [tokens[i - 1], tokens[i]!];
  if (!sign.tight) return false;
  if (isMark(sign, "!")) return before?.kind === "word" || before?.kind === "close";
  return ["+", "-"].some((m) => isMark(sign, m) && isMark(before, m)) && tokens[i - 2]?.kind !== "mark" && before!.tight;
}

/** Whether a statement without a `;` is over in front of the token at `i`: a line ends where nothing asks for more. */
function endsBefore(tokens: Token[], i: number): boolean {
  const [before, next] = [tokens[i - 1]!, tokens[i]!];
  if (next.line === before.line || goesOn(next)) return false;
  if (next.behindRegex === true) return true;
  return before.kind === "word" ? !WORD_GOES_ON.has(before.text) : before.kind === "string" || isMark(before, ">") || isMark(before, "]") || closesValue(tokens, i - 1);
}

/** Whether the next line with text agrees that a statement of this indentation is over. */
function dedentsAfter(lines: string[], line: number, indent: number): boolean {
  const next = lines.slice(line).find((l) => l.trim() !== "");
  return next === undefined || indentOf(next) < indent || (indentOf(next) === indent && !/^[)\]}]/.test(next.trimStart()));
}

/**
 * The last line of the function or registration that begins at `lineStart`, or null when it is not certain. With `bare` it
 * is the end of the statement, whether it has a body or not.
 */
export function bodyEnd(file: string, lines: string[], lineStart: number, bare = false): number | null {
  const scan = scanFile(file, lines);
  if (scan === null) return null;
  const { tokens } = scan;
  const start = firstTokenAt(tokens, lineStart);
  const first = tokens[start];
  if (first?.line !== lineStart || isMark(first, "<")) return null;
  const settle = (line: number): number | null => (dedentsAfter(lines, line, indentOf(lines[lineStart - 1]!)) ? line : null);
  let depth = 0;
  let types = 0;
  // Without a body it is a declaration only, and an overload or another member may follow.
  let body = bare;
  let list = false;
  const isJs = languageOf(file) === "js";
  let afterAnnotation = true;
  for (let i = start; i < tokens.length; i++) {
    const t = tokens[i]!;
    if (depth === 0) {
      if (!afterAnnotation && types === 0 && endsBefore(tokens, i)) return body ? settle(tokens[i - 1]!.line) : null;
      const annotation = readAnnotation(scan, i);
      afterAnnotation = annotation !== null;
      if (annotation !== null) {
        i = annotation.end - 1;
        continue;
      }
    }
    if (t.kind === "string") continue;
    if (t.kind === "open") {
      // `): { ok: true }` and `Promise<{ ok: true }>` are types, which an overload has too.
      if (t.text === "{" && types === 0 && ![":", "|", "&"].some((m) => isMark(tokens[i - 1], m))) body = true;
      list = false;
      depth++;
    } else if (t.kind === "close") {
      if (depth === 0) return body && i > start ? settle(tokens[i - 1]!.line) : null;
      depth--;
      if (depth === 0 && t.text !== "]" && types === 0 && endsAfter(tokens, i)) return body ? settle(t.line) : null;
    } else if (t.text === "=>") body = true;
    else if (depth > 0) continue;
    else if (t.text === "=") body = true;
    else if (LISTS.has(t.text)) list = true;
    else if (t.text === "<" && isJs) i = Math.max(i, afterTypes(tokens, i) - 1);
    else if (t.text === "<" && t.tight && tokens[i - 1]?.kind === "word" && tokens[i + 1]?.tight === true) types++;
    else if (t.text === ">" && types > 0) types--;
    else if ((t.text === ";" || (t.text === "," && !list)) && types === 0) return body ? settle(t.line) : null;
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

/** The last line of what an `if` that asks for one name leads to: `if (a === "paid") {`, `} else if (…) {`. null for one that asks for more, or for what it is not. */
function branchEnd({ tokens, pair }: Scan, start: number): number | null {
  let at = start;
  while (isMark(tokens[at], "}") || isWord(tokens[at], "else")) at++;
  if (!isWord(tokens[at], "if") || !isMark(tokens[at + 1], "(")) return null;
  const close = pair[at + 1]!;
  if (tokens.slice(at + 1, close).some((t) => isMark(t, "!") || isMark(t, "!=") || isMark(t, "!=="))) return null;
  if (isMark(tokens[close + 1], "{")) return lineUpTo(tokens, pair[close + 1]!);
  for (let i = close + 1; i < tokens.length; i++) {
    if (tokens[i]!.kind === "close") return tokens[i - 1]!.line;
    if (isMark(tokens[i], ";") || (i > close + 1 && endsBefore(tokens, i))) return tokens[isMark(tokens[i], ";") ? i : i - 1]!.line;
    if (tokens[i]!.kind === "open") i = pair[i]!;
  }
  return null;
}

const DECLARES = ["export", "const", "let", "var"];

/**
 * R358: the last line that a step which begins at `lineStart` can have, whatever its range says; null when it is not known.
 * `bare` is for a start point: its statement may have no body. A file that is not read for sure is judged by its indentation.
 */
export function stepEnd(file: string, lines: string[], lineStart: number, bare = false): number | null {
  const scan = scanFile(file, lines);
  if (scan === null) return endByIndent(lines, lineStart);
  if (!bare) return bodyEnd(file, lines, lineStart);
  const { tokens, pair } = scan;
  const start = firstTokenAt(tokens, lineStart);
  const first = tokens[start];
  if (first?.line !== lineStart) return null;
  if (isWord(first, "case")) return caseEnd(scan, start);
  if (isWord(first, "if") || isWord(first, "else") || isMark(first, "}")) return branchEnd(scan, start);
  // An entry of a list, and one call of a chain.
  if (first.kind === "open" && !isMark(tokens[pair[start]! + 1], ":")) return lineUpTo(tokens, pair[start]!);
  if (isDot(first) && isMark(tokens[start + 2], "(")) return lineUpTo(tokens, pair[start + 2]!);
  const end = bodyEnd(file, lines, lineStart, true);
  if (end === null) return null;
  // Nothing runs yet in `const paid = queue("paid", options);` and `queue.define("paid", { retries: 3 });`: what does is below.
  const after = firstTokenAt(tokens, end + 1);
  const isDeclared = DECLARES.some((w) => isWord(first, w));
  const runs = isDeclared ? tokens.slice(start, after).some((t) => isMark(t, "=>") || isWord(t, "function")) : !holdsOnlyTexts(scan, argumentsFrom(tokens, start), after);
  return runs ? end : null;
}

/** The index behind the first bracket or colon of the statement at `start`: behind the name of what is called, or of the key. */
function argumentsFrom(tokens: Token[], start: number): number {
  let i = start;
  while (i < tokens.length && tokens[i]!.kind !== "open" && !isMark(tokens[i], ":")) i++;
  return i + 1;
}
