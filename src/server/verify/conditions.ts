import { isMark, isWord, type Language, type Scan, type Token } from "./codeScan";
import { afterStatement, holdsFor, valueAround } from "./statements";
import { isDot } from "./useOrder";

// R399 (R-1): what a condition says of a value of which it is known what it is: `x.action === "cancel"` does not hold for `paid`.

const EQUALS = ["==", "===", "!=", "!=="];
const isEqual = (t: Token | undefined): boolean => EQUALS.some((m) => isMark(t, m));
/** Calls that ask a list for a value, and those that compare two. */
const ASKS_LIST = /^(?:includes|indexOf|has|contains)$/;
const COMPARES = /^(?:equals|equalsIgnoreCase)$/;
/** Calls that ask for a part of a value. */
const ASKS_PART = new Map<string, (value: string, part: string) => boolean>([
  ["startsWith", (value, part) => value.startsWith(part)],
  ["endsWith", (value, part) => value.endsWith(part)],
  ["includes", (value, part) => value.includes(part)],
  ["contains", (value, part) => value.includes(part)],
]);
/** The most brackets of a list: `new Set(["paid"]).has(a)`. */
const MAX_LISTS = 3;

const textBetween = (tokens: Token[], first: number, last: number): string => tokens.slice(first, last + 1).filter((t) => !isMark(t, "!")).map((t) => (t.text === "?." ? "." : t.text)).join(" ");

/** The name of the method whose arguments are in the bracket at `open`; "" when there is none. */
const nameInFront = ({ tokens }: Scan, open: number): string => (open > 2 && isMark(tokens[open], "(") && isDot(tokens[open - 2]) ? tokens[open - 1]!.text : "");
const inFront = (scan: Scan, open: number): string => textBetween(scan.tokens, valueAround(scan, open - 3).first, open - 3);

/** What the text at `i` is compared with: `x . action` for `x.action === "paid"`; null when it is not compared for the same value, or that is not read. */
export function subjectOf(scan: Scan, i: number): string | null {
  const { tokens, pair, parent } = scan;
  const around = (at: number): string => {
    const { first, last } = valueAround(scan, at);
    return textBetween(tokens, first, last);
  };
  const inside = (open: number): string => textBetween(tokens, open + 1, pair[open]! - 1);
  if (isEqual(tokens[i + 1]) && i + 2 < tokens.length) return around(i + 2);
  if (isEqual(tokens[i - 1]) && i > 1) return around(i - 2);
  if (isDot(tokens[i + 1]) && COMPARES.test(tokens[i + 2]?.text ?? "") && isMark(tokens[i + 3], "(")) return inside(i + 3);
  const open = parent[i]!;
  if (COMPARES.test(nameInFront(scan, open))) return inFront(scan, open);
  for (let at = open, n = 0; at !== -1 && n < MAX_LISTS && !isMark(tokens[at], "{"); at = parent[at]!, n++) {
    const dot = pair[at]! + 1;
    if (isDot(tokens[dot]) && ASKS_LIST.test(tokens[dot + 1]?.text ?? "") && isMark(tokens[dot + 2], "(")) return inside(dot + 2);
    // Kotlin: `x.action in listOf("paid")`
    const sign = isWord(tokens[at - 1]) ? at - 2 : at - 1;
    if (isWord(tokens[sign], "in") && sign > 0) return around(isMark(tokens[sign - 1], "!") ? sign - 2 : sign - 1);
  }
  return null;
}

/** What is known: the texts that are compared with a value, and which of them it is. */
export interface Known {
  asks: (i: number) => boolean;
  is: (i: number) => boolean;
}

/** That the values which the texts at `at` are compared with are those texts. */
export function knownFrom(scan: Scan, at: number[]): Known {
  const { tokens, parent } = scan;
  const values = new Map<string, Set<string>>();
  const asksPart = (i: number): ((value: string, part: string) => boolean) | undefined => (tokens[i]!.kind === "string" ? ASKS_PART.get(nameInFront(scan, parent[i]!)) : undefined);
  const partOf = (i: number): string | null => (asksPart(i) === undefined ? null : inFront(scan, parent[i]!));
  for (const i of at) {
    const subject = subjectOf(scan, i) ?? partOf(i);
    if (subject !== null) values.set(subject, (values.get(subject) ?? new Set()).add(tokens[i]!.text));
  }
  const valueAt = (subject: string | null): Set<string> | undefined => (subject === null ? undefined : values.get(subject));
  const holdsPart = (i: number): boolean => [...(valueAt(partOf(i)) ?? [])].some((v) => asksPart(i)!(v, tokens[i]!.text));
  return { asks: (i) => valueAt(subjectOf(scan, i) ?? partOf(i)) !== undefined, is: (i) => valueAt(subjectOf(scan, i))?.has(tokens[i]!.text) === true || holdsPart(i) };
}

/** The parts between `start` and `end` that a sign outside of brackets parts. */
export function partsBy({ tokens, pair }: Scan, start: number, end: number, sign: string): { start: number; end: number }[] {
  const out: { start: number; end: number }[] = [];
  let from = start;
  for (let i = start; i < end; i = tokens[i]!.kind === "open" ? pair[i]! + 1 : i + 1) {
    if (!isMark(tokens[i], sign)) continue;
    out.push({ start: from, end: i });
    from = i + 1;
  }
  return [...out, { start: from, end }];
}

/** The most brackets of a condition that are read. */
const MAX_DEPTH = 20;

/** Whether the condition between `from` and `to` holds; null when that is not known. */
export function truthOf(scan: Scan, from: number, to: number, known: Known, depth = 0): boolean | null {
  const { tokens, pair, parent } = scan;
  let [start, end] = [from, to];
  const isWhole = (open: number): boolean => isMark(tokens[open], "(") && pair[open] === end - 1;
  while (isWhole(start)) [start, end] = [start + 1, end - 1];
  if (start >= end || depth > MAX_DEPTH) return null;
  if (isMark(tokens[start], "!") && isWhole(start + 1)) {
    const truth = truthOf(scan, start + 2, end - 1, known, depth + 1);
    return truth === null ? null : !truth;
  }
  if (partsBy(scan, start, end, "?").length > 1 || partsBy(scan, start, end, "??").length > 1) return null;
  for (const [sign, decides] of [["||", true], ["&&", false]] as const) {
    const parts = partsBy(scan, start, end, sign);
    if (parts.length === 1) continue;
    const truths = parts.map((p) => truthOf(scan, p.start, p.end, known, depth + 1));
    return truths.includes(decides) ? decides : truths.includes(null) ? null : !decides;
  }
  const asked: number[] = [];
  for (let i = start; i < end; i++) if (tokens[i]!.kind === "string" && known.asks(i)) asked.push(i);
  if (asked.length === 0) return null;
  const own = asked.filter((i) => known.is(i));
  const holds = (own.length > 0 ? own : asked).map((i) => holdsFor(scan, i, parent[start]!));
  if (own.length > 0) return holds.includes(true);
  return holds.every((h) => h === holds[0]) ? !holds[0] : null;
}

/** The index behind an `if` with all of its branches, or behind another statement. */
export function afterWhole(scan: Scan, at: number, language: Language): number {
  const { tokens, pair } = scan;
  let i = at;
  while (isWord(tokens[i], "if") && isMark(tokens[i + 1], "(")) {
    const after = afterStatement(scan, pair[i + 1]! + 1, language);
    if (!isWord(tokens[after], "else")) return after;
    i = after + 1;
  }
  return afterStatement(scan, i, language);
}

/** What runs behind an `else` in front of `at`: where another `if` follows, the branch of it that is taken. */
export function behindElse(scan: Scan, at: number, language: Language, known: Known): { start: number; end: number } {
  const { tokens, pair } = scan;
  let i = at;
  while (isWord(tokens[i], "if") && isMark(tokens[i + 1], "(")) {
    const close = pair[i + 1]!;
    const after = afterStatement(scan, close + 1, language);
    const truth = truthOf(scan, i + 2, close, known);
    if (truth !== false) return { start: truth === null ? i : close + 1, end: after };
    if (!isWord(tokens[after], "else")) return { start: after, end: after };
    i = after + 1;
  }
  return { start: i, end: afterStatement(scan, i, language) };
}

/** Whether a branch in front of the `if` at `at` is taken first: `if (a !== "cancel") { … } else if (…) {`. */
export function isTakenBefore(scan: Scan, at: number, known: Known): boolean {
  const { tokens, pair } = scan;
  for (let i = at - 1; isWord(tokens[i], "else") && isMark(tokens[i - 1], "}"); ) {
    const close = pair[i - 1]! - 1;
    const open = isMark(tokens[close], ")") ? pair[close]! : -1;
    if (open < 1 || !isWord(tokens[open - 1], "if")) return false;
    if (truthOf(scan, open + 1, close, known) === true) return true;
    i = open - 2;
  }
  return false;
}
