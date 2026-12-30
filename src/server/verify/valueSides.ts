import { argumentsOf, isMark, isWord, type Scan } from "./codeScan";

export interface Range {
  start: number;
  end: number;
}

/** The most brackets and choices in one another that are read. */
const MAX_DEPTH = 20;

/** Marks between two values of which either may be the one: `a || b`. */
const CHOOSES = ["||", "&&", "??"];

/** The most tokens in a bracket that are read for a choice. */
const MAX_CHOICE = 200;

/** The sides of the choice in a bracket that hold the token at `i`: `raw.method` for `((override || raw.method) === READ)`. Only the brackets behind `from` count. "unread" when a bracket is too long to tell. */
export function chosenAt(scan: Scan, i: number, from: number): Range | "unread" | null {
  const { pair, parent } = scan;
  for (let open = parent[i]!; open >= from; open = parent[open]!) {
    if (pair[open]! - open > MAX_CHOICE) return "unread";
    // `verify(sig || request.sig, raw.method)`: each argument is a value of its own.
    const sides = sidesOf(scan, argumentsOf(scan, open).find((a) => i >= a.start && i < a.end) ?? { start: open + 1, end: pair[open]! });
    if (sides.length > 1) return sides.find((s) => i >= s.start && i < s.end) ?? null;
  }
  return null;
}

/** What a value may be: without the brackets around it, what waits for it and what casts it, and each side of a choice: `a` and `b` for `(isOpen ? a : b) as T`. */
export function sidesOf(scan: Scan, { start, end }: Range, depth = 0): Range[] {
  const { tokens, pair } = scan;
  if (depth > MAX_DEPTH) return [];
  while (start < end) {
    if (isMark(tokens[start], "(") && pair[start] === end - 1) [start, end] = [start + 1, end - 1];
    else if (isWord(tokens[start], "await")) start++;
    else if (isMark(tokens[end - 1], "!")) end--;
    else break;
  }
  if (start >= end) return [];
  const parts: Range[] = [];
  let from = start;
  /** How many of the parts are the values of a choice in front: `a` of `isOpen ? a : b || c ? d : e`. */
  let chosen = 0;
  /** Where the type behind the part begins: `as` in `a as string || b`; -1 for none. */
  let typed = -1;
  for (let i = start; i < end; i = tokens[i]!.kind === "open" ? pair[i]! + 1 : i + 1) {
    // `(a) => a.b ?? c` is a function, but not `a as () => void`.
    if (isMark(tokens[i], "=>") && typed === -1) return [{ start, end }];
    if (i > from && typed === -1 && (isWord(tokens[i], "as") || isWord(tokens[i], "satisfies"))) typed = i;
    // `a ?: b` in Kotlin, between whose marks nothing stands
    const isElvis = isMark(tokens[i], "?") && isMark(tokens[i + 1], ":");
    const isCondition = isMark(tokens[i], "?") && !isElvis;
    if (!isCondition && !isElvis && !(isMark(tokens[i], ":") && from > start) && !CHOOSES.some((m) => isMark(tokens[i], m))) continue;
    // What the `?` asks for is none of them.
    if (isCondition) parts.length = chosen;
    else parts.push({ start: from, end: typed === -1 ? i : typed });
    if (isMark(tokens[i], ":")) chosen = parts.length;
    typed = -1;
    from = i + 1;
  }
  const last = { start: from, end: typed === -1 ? end : typed };
  if (from === start) return typed === -1 ? [last] : sidesOf(scan, last, depth + 1);
  return [...parts, last].flatMap((p) => sidesOf(scan, p, depth + 1));
}
