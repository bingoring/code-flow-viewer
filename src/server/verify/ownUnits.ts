import { afterReturnType, argumentsOf, isMark, isWord, type Scan, type Token } from "./codeScan";
import { behindElse, knownFrom } from "./conditions";
import { afterStatement, endsBefore, holdsFor, valueAround } from "./statements";
import { afterValue, holdsOnlyTexts, type StatementReader, type Unit } from "./statementReader";
import { isInTypes } from "./typeSpans";
import { isDot } from "./useOrder";

// R406 (R-1): what a name in the code leads to: the value of its key, the arguments of its call, its object, its branch, its
// element. Nothing when that is not known: what stands beside it is of another name.

/** The most brackets that are read around a name. */
const MAX_UNITS = 10;
/** The most tokens in front of a name that are read to tell what it is. */
const MAX_FRONT = 300;

/** The first token of the members that end at `i`: `Actions.paid`. */
export function chainStart(tokens: Token[], i: number): number {
  let first = i;
  while (isDot(tokens[first - 1]) && isWord(tokens[first - 2])) first -= 2;
  return first;
}

/** The first token in front of `i` in the same bracket for which `isIt` holds, or -1; `isEnd` tells where to stop. */
function lookBack({ tokens, pair }: Scan, i: number, isIt: (j: number) => boolean, isEnd: (j: number) => boolean): number {
  for (let j = i - 1, n = 0; j >= 0 && n < MAX_FRONT; n++) {
    if (isIt(j)) return j;
    if (tokens[j]!.kind === "open" || isEnd(j)) return -1;
    if (tokens[j]!.kind === "close") {
      if (pair[j] === -1) return -1;
      j = pair[j]! - 1;
    } else j--;
  }
  return -1;
}

const isOneOf = (t: Token | undefined, marks: readonly string[]): boolean => marks.some((m) => isMark(t, m));

/** Whether the `:` behind the value that starts at `first` parts the two sides of a choice: `a ? "paid" : "old"`. */
export function isChoice(scan: Scan, first: number): boolean {
  let colons = 0;
  const isIt = (j: number): boolean => {
    if (isMark(scan.tokens[j], ":")) colons++;
    return isMark(scan.tokens[j], "?") && colons-- === 0;
  };
  return lookBack(scan, first, isIt, (j) => isOneOf(scan.tokens[j], [",", ";"])) !== -1;
}

/** Whether the token at `i` is a part of what a `case` asks for. */
export const isInCase = (scan: Scan, i: number): boolean => lookBack(scan, i, (j) => isWord(scan.tokens[j], "case") && !isDot(scan.tokens[j - 1]), (j) => isOneOf(scan.tokens[j], [";", ":", "->"])) !== -1;

/** What a `case` leads to whose `:` is in front of `i`: up to the next one, or the bracket around it. A `case` right behind it is the same. */
function caseUnit({ tokens, pair }: Scan, i: number): Unit {
  const isCase = (j: number): boolean => (isWord(tokens[j], "case") && !isDot(tokens[j - 1])) || (isWord(tokens[j], "default") && isMark(tokens[j + 1], ":"));
  let start = i;
  while (isCase(start)) {
    while (start < tokens.length && !isMark(tokens[start], ":") && tokens[start]!.kind !== "close") start = tokens[start]!.kind === "open" ? pair[start]! + 1 : start + 1;
    start++;
  }
  let end = start;
  while (end < tokens.length && tokens[end]!.kind !== "close" && !isCase(end)) end = tokens[end]!.kind === "open" ? pair[end]! + 1 : end + 1;
  return { start, end: Math.max(start, Math.min(end, tokens.length)), call: null, runs: true };
}

/** Behind the names of a branch the `->`: `"paid", "settled" -> run()`; -1 when none comes. */
export function arrowBehind({ tokens, pair }: Scan, i: number): number {
  for (let j = i; j < tokens.length && tokens[j]!.kind !== "close" && !isOneOf(tokens[j], [";", "=", ":", "{"]); j = tokens[j]!.kind === "open" ? pair[j]! + 1 : j + 1) if (isMark(tokens[j], "->")) return j;
  return -1;
}

/** The body of the method that has its name in front of `open`: the `{`, or the first token of the value that it gives; -1 for a call. */
export function methodBody({ scan, language }: StatementReader, open: number): number {
  const { tokens, pair } = scan;
  const after = pair[open]! + 1;
  if (language === "js") return afterReturnType(scan, after, "{");
  let i = after;
  while (i < tokens.length && (tokens[i]!.kind === "word" || isOneOf(tokens[i], [":", ".", ",", "<", ">", "?"]))) i++;
  if (isMark(tokens[i], "{")) return i;
  return language === "kotlin" && isMark(tokens[i], "=") ? i + 1 : -1;
}

const EQUALS = ["==", "===", "!=", "!=="] as const;
/** Calls that ask whether a value is one of some. */
const IS_CHECK = /^(?:not|is|isNot|(?:not_?)?equals?|equalsIgnoreCase|n?eq|neq?|includes?|contains?|has|some|any|every|none|noneMatch|anyMatch|excludes?|without|indexOf|startsWith|endsWith|test|matches)$/i;
/** `isAction(msg, "paid")` */
const ASKS = /^(?:is|has|matches|equals)[A-Z]/;
const CHECKS = { test: (name: string): boolean => IS_CHECK.test(name) || ASKS.test(name) };

/** Whether the call at `open` makes a list of what it is given: `listOf("paid")`, `Set.of("paid")`. */
const makesList = (tokens: Token[], open: number): boolean => /^(?:listOf|setOf|arrayOf|asList)$/.test(tokens[open - 1]?.text ?? "") || (isWord(tokens[open - 1], "of") && /(?:List|Set)$/.test(tokens[open - 3]?.text ?? ""));

/** The index of the `:` of the choice whose `?` is at `i`; -1 when it is not found. */
function colonOf({ tokens, pair }: Scan, i: number): number {
  let depth = 0;
  for (let j = i + 1; j < tokens.length && tokens[j]!.kind !== "close"; j = tokens[j]!.kind === "open" ? pair[j]! + 1 : j + 1) {
    if (isMark(tokens[j], "?")) depth++;
    else if (isMark(tokens[j], ":") && depth-- === 0) return j;
    else if (isOneOf(tokens[j], [",", ";"])) return -1;
  }
  return -1;
}

/**
 * What a condition leads to that stands on its own: `a === "paid" ? run() : other()`, `a === "paid" && run()`. `i` is behind the
 * comparison, and `holds` tells whether it holds for the name. undefined where nothing follows, null when it is not known what.
 * `isLast` is false for a part of a condition that goes on around it.
 */
function choiceAt(scan: Scan, i: number, holds: boolean, isLast: boolean, language: StatementReader["language"]): Unit | null | undefined {
  const { tokens, pair } = scan;
  let value: boolean | null = holds;
  let operand = -1;
  let isPart = false;
  for (let j = i; ; j = tokens[j]!.kind === "open" ? pair[j]! + 1 : j + 1) {
    const t = tokens[j];
    if (t === undefined || t.kind === "close" || isOneOf(t, [",", ";", ":", "=>"]) || (j > i && endsBefore(tokens, j, language))) {
      if (!isLast || !isPart) return undefined;
      return operand === -1 ? null : { start: operand, end: j, call: null, runs: true };
    }
    if (isMark(t, "?")) {
      const colon = value === null ? -1 : colonOf(scan, j);
      if (colon === -1) return null;
      return value === true ? { start: j + 1, end: colon, call: null, runs: true } : { start: colon + 1, end: afterValue(scan, colon + 1, language), call: null, runs: true };
    }
    const isAnd = isMark(t, "&&");
    if (!isAnd && !isMark(t, "||")) continue;
    isPart = true;
    if (operand !== -1) {
      if (!isAnd && isLast && value === true) return { start: operand, end: j, call: null, runs: true };
    } else if (value === isAnd) {
      operand = j + 1;
      if (!isAnd) value = null;
    }
  }
}

/** What an `if` whose condition is in the bracket at `open` leads to for the name at `i`: its branch, or where it does not hold its `else` and else what is behind it. */
function branchUnit({ scan, language }: StatementReader, open: number, holds: boolean, i: number): Unit {
  const { tokens, pair, parent } = scan;
  const start = pair[open]! + 1;
  const after = Math.min(afterStatement(scan, start, language), tokens.length);
  if (holds) return { start: Math.min(start, after), end: after, call: null, runs: true };
  if (isWord(tokens[after], "else")) {
    const rest = behindElse(scan, after + 1, language, knownFrom(scan, [i]));
    return { start: Math.min(rest.start, tokens.length), end: Math.min(rest.end, tokens.length), call: null, runs: true };
  }
  return { start: after, end: Math.max(after, parent[open] === -1 ? tokens.length : pair[parent[open]!]!), call: null, runs: true };
}

/** R399, R406: what the condition leads to that asks for the name at `i`; undefined when it is in none, null when that is not known. */
export function conditionUnit(reader: StatementReader, i: number): Unit | null | undefined {
  const { scan, language } = reader;
  const { tokens, pair, parent } = scan;
  let isAsked = false;
  for (let at = i, n = 0; at !== -1 && n < MAX_UNITS; at = parent[at]!, n++) {
    const level = parent[at]!;
    const { first, last } = valueAround(scan, at);
    for (let j = tokens[at]!.kind === "open" ? pair[at]! + 1 : at + 1; j < last && j < at + MAX_FRONT; j++) isAsked ||= isDot(tokens[j - 1]) && CHECKS.test(tokens[j]!.text) && isMark(tokens[j + 1], "(");
    isAsked ||= isOneOf(tokens[last + 1], EQUALS) || isOneOf(tokens[first - 1], EQUALS) || (language === "kotlin" && isWord(tokens[first - 1], "in"));
    const head = tokens[level - 1];
    const isOpen = level !== -1 && isMark(tokens[level], "(");
    const isIf = isOpen && isWord(head, "if");
    const isCheck = isOpen && isWord(head) && CHECKS.test(head!.text);
    const isGroup = isOpen && !isIf && !isCheck && (makesList(tokens, level) || (reader.callOf(level) === undefined && !["while", "for", "switch"].some((w) => isWord(head, w))));
    if (isAsked) {
      let after = last + 1;
      if (isOneOf(tokens[after], EQUALS)) after = Math.min(tokens.length, valueAround(scan, Math.min(after + 1, tokens.length - 1)).last + 1);
      const unit = choiceAt(scan, after, holdsFor(scan, i, level), !isIf && !isCheck && !isGroup, language);
      if (unit !== undefined) return unit;
    }
    if (isIf) return branchUnit(reader, level, holdsFor(scan, i, level), i);
    isAsked ||= isCheck;
    if (!isCheck && !isGroup && !(level !== -1 && isMark(tokens[level], "["))) return undefined;
  }
  return undefined;
}

/** The element of JSX with an attribute at `i`, up to its end or to the next element of the same name in it; null when none is around it. */
export function elementAround(scan: Scan, i: number): Unit | null {
  const { tokens, pair } = scan;
  const start = lookBack(scan, i, (j) => isMark(tokens[j], "<") && isWord(tokens[j + 1]) && tokens[j + 1]!.tight, (j) => isOneOf(tokens[j], [">", ";", ","]));
  if (start === -1) return null;
  let isOpen = true;
  let j = i;
  for (; j < tokens.length && tokens[j]!.kind !== "close"; j = tokens[j]!.kind === "open" ? pair[j]! + 1 : j + 1) {
    if (isOpen && isMark(tokens[j], ">")) {
      if (isMark(tokens[j - 1], "/")) break;
      isOpen = false;
    } else if (!isOpen && isMark(tokens[j], "<") && (isMark(tokens[j + 1], "/") || tokens[j + 1]?.text === tokens[start + 1]!.text)) break;
  }
  return { start, end: j, call: null };
}

/** The entries around the token at `i` of an object whose brackets the statement does not hold. */
function entriesAround(scan: Scan, i: number): Unit {
  const { tokens, pair } = scan;
  const isEnd = (j: number): boolean => isMark(tokens[j], ";") || (tokens[j]!.kind === "close" && pair[j] === -1);
  let start = i;
  while (start > 0 && !isEnd(start - 1) && tokens[start - 1]!.kind !== "open") start = tokens[start - 1]!.kind === "close" ? pair[start - 1]! : start - 1;
  let end = i;
  while (end < tokens.length && !isEnd(end)) end = tokens[end]!.kind === "open" ? pair[end]! + 1 : end + 1;
  return { start, end: Math.min(end, tokens.length), call: null };
}

/** Whether the `{` at `open` is the body of what one of the words declares, with its types and what it extends between them. */
function isBodyOf(scan: Scan, open: number, words: string[]): boolean {
  const { tokens } = scan;
  const isDeclared = (j: number): boolean => words.some((w) => isWord(tokens[j], w)) && !isDot(tokens[j - 1]) && !(isMark(tokens[j - 1], ":") && isMark(tokens[j - 2], ":")); // `Order::class`
  return lookBack(scan, open, isDeclared, (j) => isOneOf(tokens[j], [";", "=", "=>", "}"]) && !isInTypes(scan, j)) !== -1;
}

/** Whether the `{` at `open` is the body of a class. */
export const isClassBody = (scan: Scan, open: number): boolean => isBodyOf(scan, open, ["class", "object", "interface"]);
/** Whether the `{` at `open` is the body of an enum. */
export const isEnumBody = (scan: Scan, open: number): boolean => isBodyOf(scan, open, ["enum"]);

/** What follows the members behind a name: `queues.paid.process(run)`, `handlers.paid.run = pay`; undefined for nothing that it leads to. */
function memberUnit(reader: StatementReader, dot: number): Unit | undefined {
  const { scan, language } = reader;
  const { tokens } = scan;
  for (let j = dot + 1; isWord(tokens[j]); j += 2) {
    const call = reader.callAt(j);
    if (call !== undefined) return CHECKS.test(tokens[j]!.text) ? undefined : { start: call.open + 1, end: call.close, call };
    if (isMark(tokens[j + 1], "=")) return { start: j + 2, end: afterValue(scan, j + 2, language), call: null };
    if (!isDot(tokens[j + 1])) return undefined;
  }
  return undefined;
}

/** `Map.of("paid", run, "refunded", undo)`: the value behind the name; undefined for another call. */
function mapUnit({ scan, language }: StatementReader, { name, open }: { name: number; open: number }, i: number): Unit | undefined {
  if (language === "js" || !/^(?:of|entry)$/.test(scan.tokens[name]!.text) || !/Map$/.test(scan.tokens[name - 2]?.text ?? "")) return undefined;
  const args = argumentsOf(scan, open);
  const at = args.findIndex((a) => a.start <= i && i < a.end);
  const value = at % 2 === 0 ? args[at + 1] : undefined;
  return value === undefined ? undefined : { ...value, call: null };
}

/** What the name at `i` (a text, a word or the bracket around it) leads to; null when it is not known. */
export function unitAt(reader: StatementReader, i: number, depth = 0): Unit | null {
  const { scan, language } = reader;
  const { tokens, pair, parent } = scan;
  if (depth > MAX_UNITS) return null;
  const last = tokens[i]!.kind === "open" ? pair[i]! : i;
  const first = chainStart(tokens, i);
  const [before, next] = [tokens[first - 1], tokens[last + 1]];
  const open = parent[i]!;
  const inBlock = open === -1 || isMark(tokens[open], "{");
  const value = (start: number): Unit => ({ start, end: afterValue(scan, start, language), call: null });

  // Its own branch, key, method or value.
  if (isMark(next, ":") && !isChoice(scan, first)) {
    if (!isInCase(scan, i)) return value(last + 2);
    return holdsFor(scan, i, open) ? caseUnit(scan, last + 2) : null;
  }
  if (language !== "js" && inBlock) {
    const arrow = arrowBehind(scan, last + 1);
    if (arrow !== -1) return { ...value(arrow + 1), runs: true };
  }
  if (language === "kotlin" && isWord(next, "to")) return value(last + 2);
  const isIndex = isMark(tokens[i], "[") && tokens[i]!.tight && (isWord(tokens[i - 1]) || tokens[i - 1]?.kind === "close");
  if (isMark(next, "=")) return value(last + 2);
  if (isMark(next, "(")) {
    const body = methodBody(reader, last + 1);
    if (body !== -1) return isMark(tokens[body], "{") ? { start: last + 1, end: pair[body]! + 1, call: null, runs: true } : { ...value(body), runs: true };
    const call = reader.callAt(i);
    if (call !== undefined) return { start: call.open + 1, end: call.close, call };
  }
  if (isDot(next) && (isWord(tokens[i]) || isIndex)) {
    const unit = memberUnit(reader, last + 1);
    if (unit !== undefined) return unit;
  }
  const condition = conditionUnit(reader, i);
  if (condition !== undefined) return condition;
  const isAlone = isWord(tokens[i]) && first === i;
  // `{ paid, refunded }`
  if (isAlone && inBlock && (before === undefined || isMark(before, "{") || isMark(before, ",")) && (next === undefined || isMark(next, ",") || next.kind === "close")) return { start: i, end: i + 1, call: null };
  if (isMark(before, "=") && isWord(tokens[first - 2])) {
    const element = elementAround(scan, first);
    if (element !== null) return element;
  }

  // What the brackets around it hold.
  const behindIt = { start: last + 1, end: Math.min(tokens.length, Math.max(last + 1, afterStatement(scan, last + 1, language))), call: null };
  if (open === -1) return isMark(before, ":") ? entriesAround(scan, first) : behindIt;
  const inside = { start: open + 1, end: pair[open]!, call: reader.callAround(i) };
  if (isMark(tokens[open], "(")) {
    const call = reader.callOf(open);
    if (call !== undefined) return mapUnit(reader, call, i) ?? inside;
    return isWord(tokens[open - 1]) ? null : unitAt(reader, open, depth + 1);
  }
  // `[Actions.paid]: run`, `handlers["paid"] = run`, `on(["paid", "refunded"], run)`, `add({ name: "paid" }, run)`: the names are not here.
  const isKey = isMark(tokens[open], "[") && ((tokens[open]!.tight && (isWord(tokens[open - 1]) || tokens[open - 1]?.kind === "close")) || isOneOf(tokens[inside.end + 1], [":", "("]));
  if (isKey || holdsOnlyTexts(scan, inside.start, inside.end)) return unitAt(reader, open, depth + 1);
  if (isMark(tokens[open], "[")) {
    // `[paid, refunded]`: each is its own handler.
    const isPlain = isAlone && argumentsOf(scan, open).every((a) => a.end === a.start + 1 && isWord(tokens[a.start]));
    return isPlain ? { start: i, end: i + 1, call: null } : inside;
  }
  if (isMark(before, ":") || (isMark(before, "=") && isClassBody(scan, open))) return inside;
  return behindIt;
}

/** Keys of what stands below a screen or a route: `children: [{ path: "/a", … }]`. */
const CHILDREN = new Set(["children", "routes", "childRoutes"]);

/** The parts of a unit without the values of the keys that lead to others. */
export function withoutChildren(scan: Scan, { start, end }: Unit): { start: number; end: number }[] {
  const { tokens, pair } = scan;
  const out: { start: number; end: number }[] = [];
  let from = start;
  for (let i = start; i < end; i++) {
    if (!isWord(tokens[i]) || !CHILDREN.has(tokens[i]!.text) || !isMark(tokens[i + 1], ":") || tokens[i + 2]?.kind !== "open") continue;
    out.push({ start: from, end: i });
    i = pair[i + 2]!;
    from = i + 1;
  }
  return [...out, { start: from, end }];
}
