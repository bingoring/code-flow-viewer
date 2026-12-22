// Small readers of code text for the node and link checks (R115, R116, R118). They work on characters, not on a syntax
// tree, and every pattern here is linear in the text it reads.

const BLOCK_COMMENT = /\/\*(?:[^*]|\*(?!\/))*\*\//.source;
/** Spaces and comments between two tokens. */
export const GAP = String.raw`(?:\s|${BLOCK_COMMENT}|\/\/[^\n]*(?:\n|$))*`;
const LEADING_GAP = new RegExp(`^${GAP}`);
const LEADING_BLOCK_GAP = new RegExp(String.raw`^(?:\s|${BLOCK_COMMENT})*`);

/** The text without leading spaces and comments. */
export function skipGap(text: string): string {
  return text.slice(LEADING_GAP.exec(text)![0].length);
}

/** The same without reading a line comment, which hides the rest of a single line. */
export function skipBlockGap(text: string): string {
  return text.slice(LEADING_BLOCK_GAP.exec(text)![0].length);
}

const LEADING_LITERAL = /^(["'`])((?:\\.|(?!\1)[^\\\n])*)\1/;

/** The string literal a text starts with; `rest` is what follows it. */
export function leadingLiteral(text: string): { quote: string; value: string; rest: string } | null {
  const m = LEADING_LITERAL.exec(text);
  return m === null ? null : { quote: m[1]!, value: m[2]!, rest: text.slice(m[0].length) };
}

/** R115, R118: the variable a line calls a method of: `router`, or `this.router` inside a class. */
export function receiverOf(line: string): string | null {
  return /^\s*((?:this\.)?[A-Za-z_$][\w$]*)\./.exec(line)?.[1] ?? null;
}

/** R118: a `<variable>.use(` line. Group 1: the router variable. The arguments follow the match. */
export const USE_CALL = /^\s*((?:this\.)?[A-Za-z_$][\w$]*)\.use\(/;

/** R118: a regex, or an array whose first element is a string or a regex: a `.use(` path that cannot be compared. */
export function isOpaquePath(firstArg: string): boolean {
  return firstArg.startsWith("/") || (firstArg.startsWith("[") && /^["'`/]/.test(skipBlockGap(firstArg.slice(1))));
}

/** The number of white-space characters a line starts with. */
export function indentOf(line: string): number {
  return line.length - line.trimStart().length;
}

/**
 * R118: no line from the `.use(` line to a later statement leaves its block, the statement's first line included: another
 * function may reuse the variable name, and a `.use(` that is deeper than the statement hangs on a condition.
 */
export function staysInBlock(originalLines: string[], useLine: number, statementStart: number): boolean {
  const depth = indentOf(originalLines[useLine - 1]!);
  return originalLines.slice(useLine, statementStart).every((l) => l.trim() === "" || indentOf(l) >= depth);
}

/** Index after the string that starts at `i`; an unclosed quote ends with its line. */
function afterString(text: string, i: number): number {
  const quote = text[i]!;
  let j = i + 1;
  while (j < text.length && text[j] !== quote && (quote === "`" || text[j] !== "\n")) j += text[j] === "\\" ? 2 : 1;
  return j + 1;
}

/** Index after the comment that starts at `i`, or `i` when none does. */
function afterComment(text: string, i: number): number {
  const end = text.startsWith("//", i) ? text.indexOf("\n", i) : text.startsWith("/*", i) ? text.indexOf("*/", i + 2) : i;
  if (end === i) return i;
  return end === -1 ? text.length : text[end] === "*" ? end + 2 : end;
}

/**
 * R118: the arguments of a call, from the text after its `(`, without comments, and the index after its `)`; null when the
 * text ends before that. A regular expression that holds a quote, a bracket or `//` is not told apart and may give null.
 */
export function callArguments(text: string): { args: string[]; end: number } | null {
  const args: string[] = [];
  let depth = 0;
  let current = "";
  for (let i = 0; i < text.length; ) {
    const c = text[i]!;
    const quoted = c === '"' || c === "'" || c === "`";
    const next = quoted ? afterString(text, i) : afterComment(text, i);
    if (next !== i) {
      if (quoted) current += text.slice(i, next);
      i = next;
      continue;
    }
    i++;
    if (depth === 0 && (c === "," || c === ")")) {
      if (current.trim() !== "") args.push(current.trim());
      if (c === ")") return { args, end: i };
      current = "";
      continue;
    }
    if (c === "(" || c === "[" || c === "{") depth++;
    else if (c === ")" || c === "]" || c === "}") depth--;
    current += c;
  }
  return null;
}

/** Index after the type arguments that start at `i`, or `i` when none do. */
function afterTypeArguments(text: string, i: number): number {
  if (text[i] !== "<") return i;
  let depth = 0;
  for (let j = i; j < text.length; j++) {
    if (text[j] === "<") depth++;
    else if (text[j] === ">" && text[j - 1] !== "=" && --depth === 0) return j + 1;
  }
  return text.length;
}

/**
 * R116: the calls in a registration statement that are named like the HTTP method, `.get(` or `@Get(`, with the path each
 * one registers: the string literal that is its whole first argument, "" for a decorator without arguments, else null.
 * Calls inside the arguments of another call register nothing, and strings and comments are no code.
 */
export function methodCalls(statement: string, method: string): { decorator: boolean; path: string | null }[] {
  const name = method.toLowerCase();
  const calls: { decorator: boolean; path: string | null }[] = [];
  let depth = 0;
  for (let i = 0; i < statement.length; ) {
    const c = statement[i]!;
    const next = c === '"' || c === "'" || c === "`" ? afterString(statement, i) : afterComment(statement, i);
    if (next !== i) {
      i = next;
      continue;
    }
    i++;
    if (c === "(") depth++;
    else if (c === ")") depth = Math.max(0, depth - 1);
    else if (depth === 0 && (c === "." || c === "@") && statement.slice(i, i + name.length).toLowerCase() === name) {
      i = afterTypeArguments(statement, i + name.length);
      if (statement[i] === "(") calls.push({ decorator: c === "@", path: pathArgument(statement.slice(i + 1), c === "@") });
    }
  }
  return calls;
}

function pathArgument(args: string, decorator: boolean): string | null {
  const first = skipGap(args);
  if (first.startsWith(")")) return decorator ? "" : null;
  const literal = leadingLiteral(first);
  // The literal must be the whole argument: `'/' + NAME` is not the root.
  return literal !== null && /^[,)]/.test(skipGap(literal.rest)) ? literal.value : null;
}
