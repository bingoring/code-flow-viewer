import { firstTokenAt, isMark, readAnnotation, scanFile, type Token } from "./codeScan";
import { indentOf } from "./codeText";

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

/** Whether a statement without a `;` is over between two tokens: a line ends where nothing asks for more. */
function endsBetween(before: Token, next: Token): boolean {
  if (next.line === before.line || goesOn(next)) return false;
  return before.kind === "word" ? !WORD_GOES_ON.has(before.text) : before.kind === "string" || isMark(before, ">") || isMark(before, "]");
}

/** Whether the next line with text agrees that a statement of this indentation is over. */
function dedentsAfter(lines: string[], line: number, indent: number): boolean {
  const next = lines.slice(line).find((l) => l.trim() !== "");
  return next === undefined || indentOf(next) < indent || (indentOf(next) === indent && !/^[)\]}]/.test(next.trimStart()));
}

/** The last line of the function or registration that begins at `lineStart`, or null when it is not certain. */
export function bodyEnd(file: string, lines: string[], lineStart: number): number | null {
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
  let body = false;
  let list = false;
  let afterAnnotation = true;
  for (let i = start; i < tokens.length; i++) {
    const t = tokens[i]!;
    if (depth === 0) {
      if (!afterAnnotation && types === 0 && endsBetween(tokens[i - 1]!, t)) return body ? settle(tokens[i - 1]!.line) : null;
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
      if (depth === 0) return null;
      depth--;
      if (depth === 0 && t.text !== "]" && types === 0 && endsAfter(tokens, i)) return body ? settle(t.line) : null;
    } else if (t.text === "=>") body = true;
    else if (depth > 0) continue;
    else if (t.text === "=") body = true;
    else if (LISTS.has(t.text)) list = true;
    else if (t.text === "<" && t.tight && tokens[i - 1]?.kind === "word" && tokens[i + 1]?.tight === true) types++;
    else if (t.text === ">" && types > 0) types--;
    else if ((t.text === ";" || (t.text === "," && !list)) && types === 0) return body ? settle(t.line) : null;
  }
  return null;
}
