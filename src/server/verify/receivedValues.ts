import { isMark, isWord, type Scan, type Token } from "./codeScan";
import { functionAt } from "./functionAt";
import { takes } from "./inlineParameters";
import { blockOf, madeIn, wordsOf } from "./scopes";
import { calleeOf } from "./sendCalls";
import { afterValue } from "./statementReader";
import { closesHead, endsAt } from "./statements";
import { isDot } from "./useOrder";
import { getsValue } from "./variables";

// R502 (2-15): whether a word means what a function gets or loads, and is not a name that the project gives something:
// `(paid) => queue.send(paid)`, `const paid = await load(id); queue.send(paid)`.

const DECLARES = ["const", "let", "var"];
/** The most tokens around a word that are read for where it comes from. */
const MAX_TOKENS = 500;

/** Whether a function or a loop without a block, which stands around the word at `i` in the block at `block`, has a variable of that name: `(paid) => send(paid)`. */
function isMadeAround(scan: Scan, i: number, block: number): boolean {
  const { tokens, pair, parent } = scan;
  const name = tokens[i]!.text;
  const holds = (start: number, end: number): boolean => tokens.slice(start, end).some((t, n) => isWord(t, name) && madeIn(scan, start + n) === null);
  let n = 0;
  for (let at = i; at !== -1 && at !== block; at = parent[at]!) {
    for (let j = at; j > parent[at]! + 1 && !isMark(tokens[j - 1], ",") && !isMark(tokens[j - 1], ";") && !endsAt(scan, j, "js"); ) {
      // What is not read to its beginning may be one.
      if (++n > MAX_TOKENS) return true;
      if (closesHead(scan, j - 1) && holds(pair[j - 1]!, j)) return true;
      j = tokens[j - 1]!.kind === "close" && pair[j - 1] !== -1 ? pair[j - 1]! : j - 1;
      const fn = isMark(tokens[j], "(") || isMark(tokens[j + 1], "=>") ? functionAt(scan, j) : null;
      if (fn === null || fn.body > at || isMark(tokens[fn.body], "{")) continue;
      if (takes(scan, isMark(tokens[fn.open], "(") ? { start: fn.open + 1, end: pair[fn.open]! } : { start: fn.open, end: fn.open + 1 }, name)) return true;
    }
  }
  return false;
}

/** The index of the `=` that gives the variable at `i` a value, also when it is taken out of that; -1 for none. */
function signOf(scan: Scan, i: number): number {
  const { tokens, pair, parent } = scan;
  /** The variable, or the pattern around it: `paid`, `{ data: { paid } }`. */
  let at = i;
  let n = 0;
  const isDeclaredAt = (from: number): boolean => {
    for (let j = from; j > parent[from]! + 1 && !isMark(tokens[j - 1], ";") && n < MAX_TOKENS; n++) {
      if (DECLARES.some((w) => isWord(tokens[j - 1], w))) return true;
      j = tokens[j - 1]!.kind === "close" && pair[j - 1] !== -1 ? pair[j - 1]! : j - 1;
    }
    return false;
  };
  while (!isDeclaredAt(at) && !(at === i && isMark(tokens[i + 1], "=")) && ["{", "["].some((m) => isMark(tokens[parent[at]!], m)) && n < MAX_TOKENS) at = parent[at]!;
  let j = tokens[at]!.kind === "open" ? pair[at]! + 1 : at + 1;
  // `let paid: Order = `
  if (isMark(tokens[j], ":")) for (; n < MAX_TOKENS && j < tokens.length && tokens[j]!.kind !== "close" && !["=", ",", ";"].some((m) => isMark(tokens[j], m)); n++) j = tokens[j]!.kind === "open" ? pair[j]! + 1 : j + 1;
  return isMark(tokens[j], "=") ? j : -1;
}

/** Whether the value behind the `=` at `sign` is loaded or made by a call, and does not say the name. */
function isLoaded(scan: Scan, sign: number, isName: (t: Token) => boolean): boolean {
  const { tokens } = scan;
  if (sign === -1) return false;
  const end = afterValue(scan, sign + 1, "js");
  let isCalled = false;
  for (let i = sign + 1; i < end; i++) {
    if (isName(tokens[i]!)) return false;
    isCalled ||= isWord(tokens[i], "await") || (isMark(tokens[i], "(") && calleeOf(scan, i) !== null);
  }
  return isCalled;
}

/** Whether a function gets or loads the variable that a name means in a block. */
function isGivenIn(scan: Scan, name: string, block: number, isName: (t: Token) => boolean): boolean {
  const own = wordsOf(scan, name).filter((i) => madeIn(scan, i) === block || (blockOf(scan, name, i) === block && getsValue(scan, i, i)));
  // The parameters of a function, what a `catch` takes and what a loop gives stand in front of the block.
  return own.some((i) => i < block || isLoaded(scan, signOf(scan, i), isName));
}

/** The answers of a file by the name and the block. */
const files = new WeakMap<Scan, Map<string, boolean>>();

/** R502: whether the word at `i` means what a function gets or loads. `isName` tells which tokens are a text of that word. */
export function isReceived(scan: Scan, i: number, isName: (t: Token) => boolean): boolean {
  const { tokens } = scan;
  // `Events.paid`, `paid(o)`
  if (!isWord(tokens[i]) || isDot(tokens[i - 1]) || isMark(tokens[i + 1], "(")) return false;
  const name = tokens[i]!.text;
  const block = blockOf(scan, name, i);
  if (isMadeAround(scan, i, block)) return true;
  if (block === -1) return false;
  const known = files.get(scan) ?? new Map<string, boolean>();
  files.set(scan, known);
  const key = `${block} ${name}`;
  if (!known.has(key)) known.set(key, isGivenIn(scan, name, block, isName));
  return known.get(key)!;
}
