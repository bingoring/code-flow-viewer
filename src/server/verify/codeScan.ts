import { stripDot } from "./sanitize";

// R287: splits code into tokens for the checks that must tell code from strings and comments (2-10). It is no parser:
// where it cannot be sure it says so, and the caller keeps the older rule.

export type Language = "js" | "java" | "kotlin";

export interface Token {
  /** `open` and `close` are brackets, `mark` is every other sign. */
  kind: "word" | "string" | "open" | "close" | "mark";
  /** For a string what is between the quotes, with `${}` for each `${…}` of a template. */
  text: string;
  /** 1-based, where the token starts. */
  line: number;
  /** Nothing stands between this token and the one before. */
  tight: boolean;
  /** Set when a regular expression, which is no token, stands between this token and the one before. */
  behindRegex?: true;
}

export interface Scan {
  tokens: Token[];
  /** For a bracket the index of the one it pairs with; -1 for other tokens and for a bracket without a pair. */
  pair: number[];
  /** For every token the index of the innermost bracket that is open there, -1 for none. */
  parent: number[];
  /** False after a quote or a comment that does not close: the tokens say nothing then. */
  sure: boolean;
  /** Whether every bracket has its pair. */
  balanced: boolean;
}

const JS_FILE = /\.(?:[jt]sx?|[mc][jt]s)$/i;
const JAVA_FILE = /\.java$/i;
const KOTLIN_FILE = /\.kts?$/i;

export function languageOf(path: string): Language | null {
  return JS_FILE.test(path) ? "js" : JAVA_FILE.test(path) ? "java" : KOTLIN_FILE.test(path) ? "kotlin" : null;
}

const WORD = /[\p{L}\p{N}_$]+/uy;
/** Signs of more than one character that would read as something else one by one. */
const LONG_MARK = /=>|->|[=!]==?|<=|>=|\?\.|&&|\|\||\?\?/y;
const SPACE = /\s/;
const PAIRS: Record<string, string> = { ")": "(", "]": "[", "}": "{" };
/** A `/` after one of these starts a regular expression; after anything else it divides or closes a JSX tag. */
const BEFORE_REGEX = new Set(["(", ",", "=", ":", "[", "!", "&", "|", "?", "{", ";", "=>", "+", "-", "*", "%", "~", "^", "&&", "||", "??", "==", "===", "!=", "!=="]);
const WORD_BEFORE_REGEX = new Set(["return", "typeof", "case", "in", "of", "delete", "void", "throw", "new", "else", "do", "await", "yield"]);
/** `if (a) /b/.test(c)`: behind the bracket of one of these a statement starts, so a `/` does not divide. */
const HEAD_BEFORE_REGEX = new Set(["if", "while", "for", "with"]);
/** Before one of these words: `a.with(b) / c` calls a method. */
const MEMBER = new Set([".", "?.", "#"]);
const MAX_REGEX = 1000;
const MAX_TEMPLATE_DEPTH = 20;

/** Index after the string that starts at `i` and does not leave its line, or -1. */
function closeQuote(text: string, i: number): number {
  const quote = text[i]!;
  for (let j = i + 1; j < text.length; j++) {
    if (text[j] === "\\") j++;
    else if (text[j] === quote) return j + 1;
    else if (text[j] === "\n") return -1;
  }
  return -1;
}

/** Index after the comment at `i`; `i` when none starts there, -1 when it does not close. Kotlin's hold others inside. */
function closeComment(text: string, i: number, language: Language): number {
  if (text[i] !== "/") return i;
  if (text[i + 1] === "/") {
    const end = text.indexOf("\n", i);
    return end === -1 ? text.length : end;
  }
  if (text[i + 1] !== "*") return i;
  let end = text.indexOf("*/", i + 2);
  if (language === "kotlin") {
    let inner = text.indexOf("/*", i + 2);
    while (end !== -1 && inner !== -1 && inner < end) {
      end = text.indexOf("*/", end + 2);
      inner = text.indexOf("/*", inner + 2);
    }
  }
  return end === -1 ? -1 : end + 2;
}

/**
 * The string with `${…}` in it that starts at `i`, a template or one of Kotlin: the index after it, or -1, and its text
 * without what `${…}` holds.
 */
function readTemplate(text: string, i: number, language: Language, depth = 0): { end: number; value: string } {
  const none = { end: -1, value: "" };
  if (depth > MAX_TEMPLATE_DEPTH) return none;
  const quote = text[i]!;
  let value = "";
  let j = i + 1;
  while (j < text.length) {
    const c = text[j]!;
    if (c === quote) return { end: j + 1, value };
    if (c === "\n" && quote !== "`") return none;
    if (c === "\\") {
      value += text.slice(j, j + 2);
      j += 2;
    } else if (c === "$" && text[j + 1] === "{") {
      value += "${}";
      j = closeExpression(text, j + 2, language, depth);
      if (j === -1) return none;
    } else {
      value += c;
      j++;
    }
  }
  return none;
}

/** Index after the `}` that closes the `${` whose content starts at `i`, or -1. */
function closeExpression(text: string, i: number, language: Language, depth: number): number {
  let open = 1;
  for (let j = i; j < text.length; ) {
    const c = text[j]!;
    let next = j + 1;
    if (c === (language === "kotlin" ? '"' : "`")) next = readTemplate(text, j, language, depth + 1).end;
    else if (c === '"' || c === "'") next = closeQuote(text, j);
    else if (c === "/") {
      const after = closeComment(text, j, language);
      if (after !== j) next = after;
    } else if (c === "{") open++;
    else if (c === "}" && --open === 0) return j + 1;
    if (next === -1) return -1;
    j = next;
  }
  return -1;
}

/** Index after the regular expression at `i`, or `i` when none ends on that line. */
function closeRegex(text: string, i: number): number {
  let inClass = false;
  const last = Math.min(text.length, i + MAX_REGEX);
  for (let j = i + 1; j < last; j++) {
    const c = text[j]!;
    if (c === "\n") return i;
    if (c === "\\") j++;
    else if (c === "[") inClass = true;
    else if (c === "]") inClass = false;
    else if (c === "/" && !inClass) {
      WORD.lastIndex = j + 1;
      return WORD.test(text) ? WORD.lastIndex : j + 1;
    }
  }
  return i;
}

const UNSURE: Scan = { tokens: [], pair: [], parent: [], sure: false, balanced: false };

/** The tokens of a text; `firstLine` is the number of its first line. */
export function scanText(text: string, language: Language, firstLine = 1): Scan {
  const tokens: Token[] = [];
  const pair: number[] = [];
  const parent: number[] = [];
  const open: number[] = [];
  let balanced = true;
  let line = firstLine;
  let end = -1;
  let regex = false;
  const push = (kind: Token["kind"], value: string, at: number, next: number): void => {
    tokens.push({ kind, text: value, line, tight: at === end, ...(regex && { behindRegex: true }) });
    regex = false;
    pair.push(-1);
    parent.push(open.at(-1) ?? -1);
    end = next;
  };
  /** Moves to `next` and counts the lines on the way. */
  const skip = (from: number, next: number): number => {
    for (let k = text.indexOf("\n", from); k !== -1 && k < next; k = text.indexOf("\n", k + 1)) line++;
    return next;
  };
  let i = text.startsWith("#!") ? Math.max(text.indexOf("\n"), 0) : 0;
  while (i < text.length) {
    const c = text[i]!;
    if (SPACE.test(c)) {
      if (c === "\n") line++;
      i++;
      continue;
    }
    const afterComment = closeComment(text, i, language);
    if (afterComment === -1) return UNSURE;
    if (afterComment !== i) {
      i = skip(i, afterComment);
      continue;
    }
    if (c === '"' || c === "'" || c === "`") {
      let next: number;
      let value: string;
      if (c === "`" && language === "js") ({ end: next, value } = readTemplate(text, i, language));
      else if (language !== "js" && text.startsWith('"""', i)) {
        const close = text.indexOf('"""', i + 3);
        next = close === -1 ? -1 : close + 3;
        value = text.slice(i + 3, close);
      } else if (c === '"' && language === "kotlin") ({ end: next, value } = readTemplate(text, i, language));
      else {
        next = closeQuote(text, i);
        value = text.slice(i + 1, next - 1);
      }
      if (next === -1) return UNSURE;
      push(c === "`" && language !== "js" ? "word" : "string", value, i, next);
      i = skip(i, next);
      continue;
    }
    WORD.lastIndex = i;
    if (WORD.test(text)) {
      const next = WORD.lastIndex;
      push("word", text.slice(i, next), i, next);
      i = next;
      continue;
    }
    if (c === "/" && language === "js") {
      const before = tokens.at(-1);
      const head = before?.kind === "close" && before.text === ")" ? pair[tokens.length - 1]! - 1 : -1;
      const starts =
        before === undefined ||
        (before.kind === "word" ? WORD_BEFORE_REGEX.has(before.text) : before.kind !== "string" && BEFORE_REGEX.has(before.text)) ||
        (tokens[head]?.kind === "word" && HEAD_BEFORE_REGEX.has(tokens[head]!.text) && !(tokens[head - 1]?.kind === "mark" && MEMBER.has(tokens[head - 1]!.text)));
      const next = starts ? closeRegex(text, i) : i;
      if (next !== i) {
        i = next;
        regex = true;
        continue;
      }
    }
    if (c === "(" || c === "[" || c === "{") {
      push("open", c, i, i + 1);
      open.push(tokens.length - 1);
      i++;
      continue;
    }
    if (PAIRS[c] !== undefined) {
      const from = open.at(-1);
      if (from !== undefined && tokens[from]!.text === PAIRS[c]) {
        open.pop();
        push("close", c, i, i + 1);
        pair[from] = tokens.length - 1;
        pair[tokens.length - 1] = from;
      } else {
        balanced = false;
        push("close", c, i, i + 1);
      }
      i++;
      continue;
    }
    LONG_MARK.lastIndex = i;
    const next = LONG_MARK.test(text) ? LONG_MARK.lastIndex : i + 1;
    push("mark", text.slice(i, next), i, next);
    i = next;
  }
  return { tokens, pair, parent, sure: true, balanced: balanced && open.length === 0 };
}

/** The tokens of whole files by their array of lines, which a CodeReader makes once per file. */
const files = new WeakMap<string[], Scan>();

/** The tokens of a file, or null when its language is not read or the tokens are not sure. Its brackets may not all pair. */
export function scanSure(path: string, lines: string[]): Scan | null {
  const language = languageOf(stripDot(path));
  if (language === null) return null;
  let scan = files.get(lines);
  if (scan === undefined) {
    scan = scanText(lines.join("\n"), language);
    files.set(lines, scan);
  }
  return scan.sure ? scan : null;
}

/** The same for a check that needs every bracket to have its pair. */
export function scanFile(path: string, lines: string[]): Scan | null {
  const scan = scanSure(path, lines);
  return scan?.balanced === true ? scan : null;
}

/** The tokens of a JS or TS file whose brackets all have their pair; null for any other file. */
export const scanJs = (path: string, lines: string[]): Scan | null => (languageOf(stripDot(path)) === "js" ? scanFile(path, lines) : null);

/** The index of the first token on a line or below it; the number of tokens when there is none. */
export function firstTokenAt(tokens: Token[], line: number): number {
  let low = 0;
  let high = tokens.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (tokens[mid]!.line < line) low = mid + 1;
    else high = mid;
  }
  return low;
}

export function isMark(token: Token | undefined, text: string): boolean {
  return token !== undefined && token.kind !== "string" && token.kind !== "word" && token.text === text;
}

export function isWord(token: Token | undefined, text?: string): boolean {
  return token?.kind === "word" && (text === undefined || token.text === text);
}

/** The most tokens of type arguments that are read; a `<` that compares would be followed to the end of the file. */
const MAX_TYPES = 500;

/** Signs of an expression: a `<` before one of them compares. */
const NO_TYPE = new Set([";", "?", "&&", "||"]);

/** Index after the type arguments that start at `i` (`<Note, { a: b }>`), or `i` when none do. */
export function afterTypes(tokens: Token[], i: number): number {
  if (!isMark(tokens[i], "<")) return i;
  let depth = 0;
  let brackets = 0;
  const last = Math.min(tokens.length, i + MAX_TYPES);
  for (let j = i; j < last; j++) {
    if (tokens[j]!.kind === "open") brackets++;
    else if (tokens[j]!.kind === "close" && --brackets < 0) return i;
    if (brackets > 0) continue; // `{ a: string; b: string }`
    if (isMark(tokens[j], "<")) depth++;
    else if (isMark(tokens[j], ">") && --depth === 0) return j + 1;
    else if (tokens[j]!.kind === "mark" && NO_TYPE.has(tokens[j]!.text)) return i;
  }
  return i;
}

/** The most tokens of a return type that are read: the `:` may be that of `a ? (b) : c`. */
const MAX_RETURN_TYPE = 500;
/** Words of a type that another type stands behind, and those that stand behind one. */
const BEFORE_TYPE = new Set(["is", "extends", "keyof", "typeof", "readonly", "unique", "infer", "asserts", "new", "abstract", "import"]);
const BEHIND_TYPE = new Set(["is", "extends"]);

/** Whether a type ends in front of `i`: two names in a row are no type, so the next statement begins there. */
function endsType(tokens: Token[], i: number): boolean {
  const before = tokens[i - 1]!;
  const isName = before.kind === "string" || before.kind === "close" || (before.kind === "word" && !BEFORE_TYPE.has(before.text));
  return isName && (tokens[i]!.kind === "word" ? !BEHIND_TYPE.has(tokens[i]!.text) : isMark(tokens[i], "("));
}

/** Index after the return type that starts at `i`, where `end` stands (`{` or `=>`); -1 when it does not come. */
export function afterReturnType({ tokens, pair }: Scan, i: number, end: "{" | "=>"): number {
  if (!isMark(tokens[i], ":")) return isMark(tokens[i], end) ? i : -1;
  const last = Math.min(tokens.length, i + MAX_RETURN_TYPE);
  for (let j = i + 1; j < last; j++) {
    const joins = [":", "|", "&", "=>"].some((m) => isMark(tokens[j - 1], m)) || isWord(tokens[j - 1], "is");
    if (isMark(tokens[j], end) && !(end === "{" && joins)) return j;
    if (endsType(tokens, j)) return -1;
    if (tokens[j]!.kind === "open") {
      if (pair[j] === -1) return -1;
      j = pair[j]!;
    } else if (tokens[j]!.kind === "close" || [",", ";", "?"].some((m) => isMark(tokens[j], m))) return -1;
    else if (isMark(tokens[j], "<")) {
      const after = afterTypes(tokens, j);
      if (after === j) return -1;
      j = after - 1;
    }
  }
  return -1;
}

/** Index after the annotation at `i` (`@a.B("…")`), with its name and its brackets; null when none starts there. */
export function readAnnotation({ tokens, pair }: Scan, i: number): { name: string; open: number; end: number } | null {
  if (!isMark(tokens[i], "@") || tokens[i + 1]?.kind !== "word") return null;
  let j = i + 1;
  while ((isMark(tokens[j + 1], ".") || isMark(tokens[j + 1], ":")) && tokens[j + 1]!.tight && tokens[j + 2]?.kind === "word") j += 2;
  const open = j + 1;
  if (!isMark(tokens[open], "(") || !tokens[open]!.tight) return { name: tokens[j]!.text, open: -1, end: open };
  return pair[open] === -1 ? null : { name: tokens[j]!.text, open, end: pair[open]! + 1 };
}

/** The arguments of the call whose `(` is at `open` (or the entries of an object or a list), as token ranges without their commas. */
export function argumentsOf({ tokens, pair }: Scan, open: number): { start: number; end: number }[] {
  const out: { start: number; end: number }[] = [];
  const close = pair[open]!;
  let start = open + 1;
  for (let i = start; i <= close; i++) {
    if (i !== close && tokens[i]!.kind === "open") i = pair[i]!;
    else if (i === close || isMark(tokens[i], ",")) {
      if (i > start) out.push({ start, end: i });
      start = i + 1;
    }
  }
  return out;
}
