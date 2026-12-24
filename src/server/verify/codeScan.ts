import { joinTexts } from "./joinedTexts";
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
  /** 0-based, where the token starts on its line. */
  col: number;
  /** Of a string, where its closing quote is. */
  close?: { line: number; col: number };
  /** R403: what the code puts in front of a string and behind it. */
  whole?: { front: string; back: string };
  /** Nothing stands between this token and the one before. */
  tight: boolean;
  /** R364: of a template the code of its `${…}`, which gives no tokens. */
  inside?: string;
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
/** In a `.ts` file `<a>b` casts. A `.tsx` file has types, which may look like an element. */
const JSX_FILE = /\.(?:[jt]sx|[mc]?js)$/i;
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
const isMemberAt = (tokens: Token[], i: number): boolean => tokens[i - 1]?.kind === "mark" && MEMBER.has(tokens[i - 1]!.text);

/** R364: whether a value may start behind the last token: a `/` there starts a regular expression, and a `<` an element. */
function mayStartValue(tokens: Token[], pair: number[]): boolean {
  const last = tokens.length - 1;
  const before = tokens[last];
  if (before === undefined) return true;
  if (before.kind === "string") return false;
  if (before.kind === "word") return WORD_BEFORE_REGEX.has(before.text) && !isMemberAt(tokens, last);
  if (before.kind === "close") {
    const head = before.text === ")" ? pair[last]! - 1 : -1;
    return tokens[head]?.kind === "word" && HEAD_BEFORE_REGEX.has(tokens[head]!.text) && !isMemberAt(tokens, head);
  }
  if (!BEFORE_REGEX.has(before.text)) return false;
  if (!before.tight) return true;
  const value = tokens[last - 1]!;
  // `n++ / 2`, `total! / 2`
  if (before.text === "+" || before.text === "-") return value.text !== before.text || value.kind !== "mark";
  return before.text !== "!" || value.kind === "open" || value.kind === "mark" || (value.kind === "word" && WORD_BEFORE_REGEX.has(value.text) && !isMemberAt(tokens, last - 1));
}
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
 * The string with `${…}` in it that starts at `i`, a template or one of Kotlin: the index after it, or -1, its text
 * without what `${…}` holds, and what that is.
 */
function readTemplate(text: string, i: number, language: Language, depth = 0): { end: number; value: string; inside: string } {
  const none = { end: -1, value: "", inside: "" };
  if (depth > MAX_TEMPLATE_DEPTH) return none;
  const quote = text[i]!;
  let value = "";
  let inside = "";
  let j = i + 1;
  while (j < text.length) {
    const c = text[j]!;
    if (c === quote) return { end: j + 1, value, inside };
    if (c === "\n" && quote !== "`") return none;
    if (c === "\\") {
      value += text.slice(j, j + 2);
      j += 2;
    } else if (c === "$" && text[j + 1] === "{") {
      value += "${}";
      const start = j + 2;
      j = closeExpression(text, start, language, depth);
      if (j === -1) return none;
      inside += `${text.slice(start, j - 1)}\n`;
    } else {
      value += c;
      j++;
    }
  }
  return none;
}

/** The signs in front of a regular expression in a template, where no tokens tell what stands before a `/`. */
const REGEX_BEHIND = /[(,=:[!&|?{;]\s*$/;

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
      else if (language === "js" && ((j - i < 20 && text.slice(i, j).trim() === "") || REGEX_BEHIND.test(text.slice(Math.max(i, j - 20), j)))) next = Math.max(next, closeRegex(text, j));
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

/** An element of JSX that is open. */
interface Element {
  name: string;
  /** Where its `<` is. */
  at: number;
  /** How many brackets are open around it. */
  depth: number;
  /** Whether it stands in the text or in a tag of another one, and not in code. */
  inOther: boolean;
  /** Whether the tokens are those of its tags, or its text is read, which gives none. */
  state: "tag" | "text" | "closing";
}

/** The `<` of an element or of a fragment. */
const TAG = /<\s*(?:([\p{L}_$][\p{L}\p{N}_$.:-]*)|(?=>))/uy;
/** `<T,>(a: T) => b`, `<T = A>(`, `<const T extends A>(`: TypeScript tells them from an element by the same signs. */
const TYPE_PARAMETERS = /<\s*(?:const\s+)?[\p{L}_$][\p{L}\p{N}_$]*(?:\s*[,=]|\s+extends\b(?!\s*[=>/]))/uy;
/** `type F = <T>(a: T) => b` looks like an element up to the first sign that no text of an element may have. A `=>` or a `:` stands behind its bracket. */
const LIKE_TYPES = /<\s*(?:const\s+)?[\p{L}_$][\p{L}\p{N}_$]*\s*>\s*\(/uy;
const CLOSING_TAG = /<\s*\/\s*([\p{L}\p{N}_$.:-]*)\s*>/uy;
const CLOSING_START = /<\s*\//y;
const TEXT_END = /[<{}>]/g;
/** What else a tag may hold: `a-b:c={d}`. */
const IN_TAG = new Set(["-", ":", ".", "="]);
/** How many times a `<` may turn out to begin a type before the file is not read for sure. */
const MAX_NO_ELEMENTS = 20;
const testAt = (pattern: RegExp, text: string, i: number): boolean => {
  pattern.lastIndex = i;
  return pattern.test(text);
};

const RESULT = /\s*(?:=>|:)/y;

/** Index after what closes the `<` of types (`<Field<{ a: b }>`) or the `(` of parameters at `i`, or -1. */
function closeTypes(text: string, i: number): number {
  const closer = text[i] === "<" ? ">" : ")";
  let open = 0;
  const last = Math.min(text.length, i + MAX_REGEX);
  for (let j = i; j < last; j++) {
    const c = text[j]!;
    if (c === '"' || c === "'" || c === "`") {
      j = closeQuote(text, j) - 1;
      if (j < 0) return -1;
    } else if ("<({[".includes(c)) open++;
    else if (")}]".includes(c) || (c === ">" && text[j - 1] !== "=")) {
      if (--open === 0) return c === closer ? j + 1 : -1;
    }
  }
  return -1;
}

/** Whether the `<` at `i` begins the types of a function type: `<T>(a: T) => b`. */
function isFunctionType(text: string, i: number): boolean {
  if (!testAt(LIKE_TYPES, text, i)) return false;
  const end = closeTypes(text, LIKE_TYPES.lastIndex - 1);
  return end !== -1 && testAt(RESULT, text, end);
}

/** Whether a file has elements, and whether it has types that look like one. */
type Jsx = "none" | "jsx" | "tsx";

/** The tokens of a text; `firstLine` is the number of its first line. R364: the text of an element is no code. */
export function scanText(text: string, language: Language, firstLine = 1, jsx: Jsx = "none"): Scan {
  const noElement = new Set<number>();
  while (noElement.size <= MAX_NO_ELEMENTS) {
    const scan = readTokens(text, language, firstLine, jsx, noElement);
    if (typeof scan !== "number") return scan;
    noElement.add(scan);
  }
  return UNSURE;
}

/** The tokens, or the index of a `<` that begins a type after all. `noElement` are those that are known to. */
function readTokens(text: string, language: Language, firstLine: number, jsx: Jsx, noElement: Set<number>): Scan | number {
  const tokens: Token[] = [];
  const pair: number[] = [];
  const parent: number[] = [];
  const open: number[] = [];
  let balanced = true;
  let line = firstLine;
  let end = -1;
  let regex = false;
  const elements: Element[] = [];
  let lineStart = 0;
  const push = (kind: Token["kind"], value: string, at: number, next: number, inside = ""): void => {
    tokens.push({ kind, text: value, line, col: at - lineStart, tight: at === end, ...(regex && { behindRegex: true }), ...(inside !== "" && { inside }) });
    regex = false;
    pair.push(-1);
    parent.push(open.at(-1) ?? -1);
    end = next;
  };
  const lineEndFrom = (from: number): number => {
    const found = text.indexOf("\n", from);
    return found === -1 ? text.length : found;
  };
  let lineEnd = -1;
  /** Moves to `next` and counts the lines on the way. R366: the end of a line is looked for once. */
  const skip = (from: number, next: number): number => {
    if (lineEnd < from) lineEnd = lineEndFrom(from);
    for (; lineEnd < next; lineEnd = lineEndFrom(lineEnd + 1)) {
      line++;
      lineStart = lineEnd + 1;
    }
    return next;
  };
  const begin = (at: number, name: string | undefined, inOther: boolean): number => {
    push("mark", "<", at, at + 1);
    elements.push({ name: name ?? "", at, depth: open.length, inOther, state: "tag" });
    return at + 1;
  };
  /** An element holds what none may: the one that the code begins is a type, or it is not known what this is. */
  const noText = (): Scan | number => {
    const first = elements.findLast((e) => !e.inOther)!.at;
    return jsx === "tsx" && isFunctionType(text, first) ? first : UNSURE;
  };
  /** Reads what a tag holds at `i`: the index after it, `i` when it is read like code, null when it is none of a tag, -1 when it is not read. */
  const readTag = (at: number, c: string, element: Element): number | null => {
    if (c === ">" || (c === "/" && text[at + 1] === ">" && element.state === "tag")) {
      if (c === "/") push("mark", "/", at, at + 1);
      const next = c === "/" ? at + 2 : at + 1;
      push("mark", ">", next - 1, next);
      if (c === "/" || element.state === "closing") elements.pop();
      else element.state = "text";
      return next;
    }
    if (c === "/" && element.state === "closing") return push("mark", "/", at, at + 1), at + 1;
    if (c === '"' || c === "'") {
      const close = text.indexOf(c, at + 1); // no `\\` there, and it may go on for lines
      if (close === -1) return -1;
      push("string", text.slice(at + 1, close), at, close + 1);
      const next = skip(at, close + 1);
      tokens.at(-1)!.close = { line, col: close - lineStart };
      return next;
    }
    if (c === "<") {
      TAG.lastIndex = at;
      const value = isMark(tokens.at(-1), "=") ? TAG.exec(text) : null; // `a=<b />`
      if (value !== null) return begin(at, value[1], true);
      const next = closeTypes(text, at);
      return next === -1 ? -1 : skip(at, next);
    }
    if (IN_TAG.has(c)) return push("mark", c, at, at + 1), at + 1;
    return c === "{" || testAt(WORD, text, at) ? at : null;
  };
  let i = text.startsWith("#!") ? Math.max(text.indexOf("\n"), 0) : 0;
  while (i < text.length) {
    const c = text[i]!;
    const element = elements.at(-1)?.depth === open.length ? elements.at(-1) : undefined;
    if (element?.state === "text" && c !== "{") {
      if (c === "}" || c === ">") return noText();
      if (c !== "<") {
        TEXT_END.lastIndex = i;
        i = skip(i, TEXT_END.exec(text)?.index ?? text.length);
        continue;
      }
      CLOSING_TAG.lastIndex = i;
      TAG.lastIndex = i;
      const closing = CLOSING_TAG.exec(text);
      if (closing !== null) {
        if (closing[1] !== element.name) return UNSURE;
        push("mark", "<", i, i + 1);
        element.state = "closing";
        i++;
        continue;
      }
      const child = testAt(TYPE_PARAMETERS, text, i) ? null : TAG.exec(text);
      if (child === null) return testAt(CLOSING_START, text, i) ? UNSURE : noText();
      i = begin(i, child[1], true);
      continue;
    }
    if (SPACE.test(c)) {
      i = skip(i, i + 1);
      continue;
    }
    const afterComment = element?.state === "closing" ? i : closeComment(text, i, language);
    if (afterComment === -1) return UNSURE;
    if (afterComment !== i) {
      i = skip(i, afterComment);
      continue;
    }
    if (element !== undefined && element.state !== "text") {
      const next = readTag(i, c, element);
      if (next === null) return noText();
      if (next === -1) return UNSURE;
      if (next !== i) {
        i = next;
        continue;
      }
    }
    if (c === '"' || c === "'" || c === "`") {
      let next: number;
      let value: string;
      let inside = "";
      if (c === "`" && language === "js") ({ end: next, value, inside } = readTemplate(text, i, language));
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
      push(c === "`" && language !== "js" ? "word" : "string", value, i, next, inside);
      const quote = language !== "js" && text.startsWith('"""', i) ? 3 : 1;
      i = skip(i, next);
      tokens.at(-1)!.close = { line, col: next - quote - lineStart };
      continue;
    }
    WORD.lastIndex = i;
    if (WORD.test(text)) {
      const next = WORD.lastIndex;
      push("word", text.slice(i, next), i, next);
      i = next;
      continue;
    }
    if (c === "<" && jsx !== "none" && !noElement.has(i) && (mayStartValue(tokens, pair) || isWord(tokens.at(-1), "default"))) {
      TAG.lastIndex = i;
      const tag = testAt(TYPE_PARAMETERS, text, i) ? null : TAG.exec(text);
      if (tag !== null) {
        i = begin(i, tag[1], false);
        continue;
      }
    }
    if (c === "/" && language === "js") {
      const next = mayStartValue(tokens, pair) ? closeRegex(text, i) : i;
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
  if (elements.length > 0) return UNSURE;
  joinTexts({ tokens, pair, parent });
  return { tokens, pair, parent, sure: true, balanced: balanced && open.length === 0 };
}

/** The tokens of a file with this text, or of its lines from `firstLine` on. */
export const scanSource = (path: string, language: Language, text: string, firstLine = 1): Scan => scanText(text, language, firstLine, /\.tsx$/i.test(path) ? "tsx" : JSX_FILE.test(path) ? "jsx" : "none");

/** The tokens of some lines of a file that is not read for sure. They may end within an element: its text is read as code then. */
export function scanPart(path: string, language: Language, lines: string[], first: number, last: number): Scan | null {
  const text = lines.slice(first - 1, last).join("\n");
  const scan = scanSource(path, language, text, first);
  const part = scan.sure ? scan : scanText(text, language, first);
  return part.sure ? part : null;
}

/** The scripts of a `.vue` file and the like: the file is not read, but its lines are JS. */
const SCRIPT_FILE = /\.(?:vue|svelte|astro)$/i;

/** The language of some lines of a file. */
export function languageOfPart(path: string): Language | null {
  const bare = stripDot(path);
  return SCRIPT_FILE.test(bare) ? "js" : languageOf(bare);
}

const CLOSES: Record<string, string> = { "(": ")", "[": "]", "{": "}" };

/** The tokens from `from` up to `to` as a scan of their own. A bracket that closes behind them is closed at their end. */
export function partOf(all: Token[], from: number, to: number): Scan {
  const tokens = all.slice(from, to);
  const pair: number[] = [];
  const parent: number[] = [];
  const open: number[] = [];
  for (let i = 0; i < tokens.length || open.length > 0; i++) {
    const last = open.at(-1) ?? -1;
    if (i === tokens.length) tokens.push({ kind: "close", text: CLOSES[tokens[last]!.text]!, line: tokens[i - 1]!.line, col: 0, tight: true });
    const token = tokens[i]!;
    pair.push(-1);
    parent.push(last);
    if (token.kind === "open") open.push(i);
    else if (token.kind === "close" && last !== -1 && CLOSES[tokens[last]!.text] === token.text) {
      open.pop();
      parent[i] = parent[last]!;
      pair[i] = last;
      pair[last] = i;
    }
  }
  return { tokens, pair, parent, sure: true, balanced: true };
}

/** The tokens of whole files by their array of lines, which a CodeReader makes once per file. */
const files = new WeakMap<string[], Scan>();

/** The tokens of a file, or null when its language is not read or the tokens are not sure. Its brackets may not all pair. */
export function scanSure(path: string, lines: string[]): Scan | null {
  const language = languageOf(stripDot(path));
  if (language === null) return null;
  let scan = files.get(lines);
  if (scan === undefined) {
    scan = scanSource(path, language, lines.join("\n"));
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

/** The line of the token at `i`, or the one above when more of the code than its closing signs stands behind it: `}).post(`. */
export function lineUpTo(tokens: Token[], i: number): number {
  const { line } = tokens[i]!;
  let j = i + 1;
  while (tokens[j]?.line === line && (tokens[j]!.kind === "close" || isMark(tokens[j], ";") || isMark(tokens[j], ","))) j++;
  return tokens[j]?.line === line ? line - 1 : line;
}

/** R403: a string with what the code puts together with it, `${}` for what is no text. */
export const wholeOf = ({ text, whole }: Token): string => (whole === undefined ? text : whole.front + text + whole.back);

export function isMark(token: Token | undefined, text: string): boolean {
  return token !== undefined && token.kind !== "string" && token.kind !== "word" && token.text === text;
}

export function isWord(token: Token | undefined, text?: string): boolean {
  return token?.kind === "word" && (text === undefined || token.text === text);
}

/** The most tokens of type arguments that are read; a `<` that compares would be followed to the end of the file. */
const MAX_TYPES = 500;

/** Signs of an expression: a `<` before one of them compares. A `?` is one of a type behind an `extends`: `A extends B ? C : D`. */
const NO_TYPE = new Set([";", "?", "&&", "||"]);

/** Index after the type arguments that start at `i` (`<Note, { a: b }>`), or `i` when none do. */
export function afterTypes(tokens: Token[], i: number): number {
  if (!isMark(tokens[i], "<")) return i;
  let depth = 0;
  let brackets = 0;
  let extended = false;
  const last = Math.min(tokens.length, i + MAX_TYPES);
  for (let j = i; j < last; j++) {
    if (tokens[j]!.kind === "open") brackets++;
    else if (tokens[j]!.kind === "close" && --brackets < 0) return i;
    if (brackets > 0) continue; // `{ a: string; b: string }`
    if (isWord(tokens[j], "extends")) extended = true;
    else if (isMark(tokens[j], "<")) depth++;
    else if (isMark(tokens[j], ">") && --depth === 0) return j + 1;
    else if (tokens[j]!.kind === "mark" && NO_TYPE.has(tokens[j]!.text) && !(extended && tokens[j]!.text === "?")) return i;
  }
  return i;
}

/** The most tokens of a return type that are read: the `:` may be that of `a ? (b) : c`. */
const MAX_RETURN_TYPE = 500;
/** Words that a type goes on behind: `a is B`, `keyof T`, `abstract new () => A`. */
const IN_TYPE = new Set(["is", "keyof", "typeof", "readonly", "unique", "asserts", "new", "abstract", "import", "extends", "infer"]);
/** Words between two names of a type. */
const JOINS_TYPE = ["is", "extends"];

/** Whether a type ends in front of `i`: two names in a row are no type, so the next statement begins there. */
function endsType(tokens: Token[], i: number): boolean {
  const before = tokens[i - 1]!;
  const isName = before.kind === "string" || before.kind === "close" || (before.kind === "word" && !IN_TYPE.has(before.text));
  return isName && ((isWord(tokens[i]) && !JOINS_TYPE.includes(tokens[i]!.text)) || isMark(tokens[i], "("));
}

/** Index after the return type that starts at `i`, where `end` stands (`{` or `=>`); -1 when it does not come. */
export function afterReturnType({ tokens, pair }: Scan, i: number, end: "{" | "=>"): number {
  if (!isMark(tokens[i], ":")) return isMark(tokens[i], end) ? i : -1;
  const last = Math.min(tokens.length, i + MAX_RETURN_TYPE);
  let extended = false;
  for (let j = i + 1; j < last; j++) {
    const joins = [":", "|", "&", "=>"].some((m) => isMark(tokens[j - 1], m)) || isWord(tokens[j - 1], "is");
    if (isMark(tokens[j], end) && !(end === "{" && joins)) return j;
    if (endsType(tokens, j) || isWord(tokens[j], "class")) return -1;
    if (isWord(tokens[j], "extends")) extended = true;
    if (tokens[j]!.kind === "open") {
      if (pair[j] === -1) return -1;
      j = pair[j]!;
    } else if (tokens[j]!.kind === "close" || [",", ";"].some((m) => isMark(tokens[j], m)) || (isMark(tokens[j], "?") && !extended)) return -1;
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
