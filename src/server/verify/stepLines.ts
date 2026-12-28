import { stepEnd } from "./bodyEnd";
import { firstTokenAt, isMark, readAnnotation, scanFile, type Scan } from "./codeScan";
import { indentOf } from "./codeText";
import { definesFunction } from "./functions";

// R400 (R-1): the lines of a step whose range begins above its code: at a comment, at an annotation, in another function.

/** `# a comment`, `#!…`, but not the `#name` of a class. */
const LINE_COMMENT = /^\s*(?:\/\/|#(?:[\s!#]|$))/;

/** The first line from `first` on that holds code; `first` when none up to `last` does. */
export function firstCodeLine(lines: string[], first: number, last: number): number {
  let inBlock = false;
  for (let line = first; line <= last; line++) {
    let text = (lines[line - 1] ?? "").trim();
    while (inBlock || text.startsWith("/*")) {
      const end = text.indexOf("*/", inBlock ? 0 : 2);
      inBlock = end === -1;
      if (inBlock) break;
      text = text.slice(end + 2).trim();
    }
    if (!inBlock && text !== "" && !LINE_COMMENT.test(text)) return line;
  }
  return first;
}

/** The most lines of one decorator. */
const MAX_DECORATOR = 30;

/** Whether an annotation ends in front of the token at `i`. */
export function endsAnnotation(scan: Scan, i: number): boolean {
  return annotationBefore(scan, i) !== null;
}

/** The index of the name of the annotation that ends in front of the token at `i`; null when none does. */
function annotationBefore(scan: Scan, i: number): number | null {
  const { tokens, pair } = scan;
  let name = isMark(tokens[i - 1], ")") ? pair[i - 1]! - 1 : i - 1;
  while (isMark(tokens[name - 1], ".")) name -= 2;
  return readAnnotation(scan, name - 1)?.end === i ? name : null;
}

/** The first line of the annotations right above the function on `line`; `line` when it has none. */
function annotationsAbove(path: string, lines: string[], line: number, first: number): number {
  const scan = scanFile(path, lines);
  if (scan !== null) {
    const { tokens } = scan;
    let top = firstTokenAt(tokens, line);
    for (;;) {
      const name = annotationBefore(scan, top);
      if (name === null || tokens[name - 1]!.line < first) return tokens[top]?.line ?? line;
      top = name - 1;
    }
  }
  let top = line;
  while (top > first) {
    let above = top - 1;
    if (/^\s*[)\]}]/.test(lines[above - 1]!)) while (above > first && above > top - MAX_DECORATOR && !/^\s*@/.test(lines[above - 1]!) && indentOf(lines[above - 1]!) >= indentOf(lines[line - 1]!)) above--;
    if (!/^\s*@/.test(lines[above - 1]!)) return top;
    top = above;
  }
  return top;
}

/**
 * The lines of a query or an outside call: those of the function `name` when the range holds the line that defines it, with
 * its annotations. The whole range otherwise: it may be a part of the function.
 */
export function ownLines(path: string, lines: string[], lineStart: number, lineEnd: number, name: string): { start: number; end: number } {
  for (let line = lineStart; line <= lineEnd; line++) {
    if (!lines[line - 1]!.includes(name) || !definesFunction(path, lines, line, name)) continue;
    const start = annotationsAbove(path, lines, line, lineStart);
    return { start, end: Math.min(lineEnd, stepEnd(path, lines, start) ?? lineEnd) };
  }
  return { start: lineStart, end: lineEnd };
}
