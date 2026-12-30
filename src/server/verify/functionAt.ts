import { afterReturnType, afterTypes, isMark, isWord, type Scan, type Token } from "./codeScan";

// R330 (2-11): the functions that are written into the tokens of a statement.

/** A function in the tokens: its parameters are at `open` (a bracket, or the one name before `=>`), `end` is the index after it. */
export interface FunctionAt {
  name: number | null;
  open: number;
  body: number;
  end: number;
}

/** Index after an expression: at the comma, the `;` or the bracket that ends it. */
function afterExpression({ tokens, pair }: Scan, i: number): number {
  let j = i;
  while (j < tokens.length && tokens[j]!.kind !== "close" && !isMark(tokens[j], ",") && !isMark(tokens[j], ";")) j = tokens[j]!.kind === "open" ? pair[j]! + 1 : j + 1;
  return j;
}

/** R330: the function that starts at `i`, or null. Every bracket of the scan has its pair. */
export function functionAt(scan: Scan, i: number): FunctionAt | null {
  const { tokens, pair } = scan;
  const start = isWord(tokens[i], "async") && !isMark(tokens[i + 1], "=>") ? i + 1 : i;
  if (isWord(tokens[start], "function")) {
    let open = isMark(tokens[start + 1], "*") ? start + 2 : start + 1;
    const name = isWord(tokens[open]) ? open++ : null;
    if (!isMark(tokens[open], "(")) return null;
    const body = afterReturnType(scan, pair[open]! + 1, "{");
    return body === -1 ? null : { name, open, body, end: pair[body]! + 1 };
  }
  const bare = isWord(tokens[start]) && isMark(tokens[start + 1], "=>");
  if (!bare && !isMark(tokens[start], "(")) return null;
  const arrow = bare ? start + 1 : afterReturnType(scan, pair[start]! + 1, "=>");
  if (arrow === -1) return null;
  return { name: null, open: start, body: arrow + 1, end: isMark(tokens[arrow + 1], "{") ? pair[arrow + 1]! + 1 : afterExpression(scan, arrow + 1) };
}

/** The parameters of the function whose parameters begin at `open`; a comma in a type (`Request<A, B>`) parts none, and `this: Server` is no parameter. */
export function parametersOf(scan: Scan, open: number): { start: number; end: number }[] {
  const { tokens, pair } = scan;
  if (!isMark(tokens[open], "(")) return [{ start: open, end: open + 1 }];
  const out: { start: number; end: number }[] = [];
  const close = pair[open]!;
  let start = open + 1;
  for (let i = start; i <= close; i++) {
    if (i === close || isMark(tokens[i], ",")) {
      if (i > start && !(out.length === 0 && isWord(tokens[start], "this"))) out.push({ start, end: i });
      start = i + 1;
    } else i = tokens[i]!.kind === "open" ? pair[i]! : Math.max(i, afterTypes(tokens, i) - 1);
  }
  return out;
}

/** The number of those. */
export const parameterCount = (scan: Scan, open: number): number => parametersOf(scan, open).length;

/** The index of the bracket that closes the method of an object at `i` (`handle(req, next) { … }`); -1 when none starts there. */
export function methodEnd(scan: Scan, i: number): number {
  if (!isWord(scan.tokens[i]) || !isMark(scan.tokens[i + 1], "(")) return -1;
  const body = afterReturnType(scan, scan.pair[i + 1]! + 1, "{");
  return body === -1 ? -1 : scan.pair[body]!;
}

/** What the tokens from `start` up to `end` say, but for those that `isCode` leaves out. */
export function textOf(tokens: Token[], start: number, end: number, isCode: (token: Token) => boolean = () => true): string {
  return tokens.slice(start, end).filter(isCode).map((t) => `${t.tight ? "" : " "}${t.kind === "string" ? `"${t.text}"` : t.text}`).join("");
}
