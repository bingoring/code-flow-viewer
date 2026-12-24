import { isMark, isWord, scanText, type Scan, type Token } from "./codeScan";
import { blockOf, isDeclared, isMember, keysOf, madeIn, wordsOf } from "./scopes";
import { endsBefore } from "./statements";

// R335, R344, R346 (2-12): where a file declares a variable, and where the variable gets a value. Both are read from the tokens.

/** What a file does with a variable, as places in its tokens. */
interface Places {
  /** Its name behind a `const`, a `let` or a `var`. */
  declared: number[];
  /**
   * Its name where it gets a value, by the block whose variable that is, from the top. A `const` and a `let` do not count, as
   * they make another variable; a `var` may make the same one again.
   */
  given: Map<number, number[]>;
  /** What `variableOf` answers, once it is asked for. */
  variable?: Variable | null;
}

/** R345: each variable of a file is read once. */
const files = new WeakMap<Scan, Map<string, Places>>();

/** Whether an assignment stands at `i`: `=`, or a sign in front of it as in `a &&= b` and `a! = b`. */
function assigns({ tokens }: Scan, i: number): boolean {
  return isMark(tokens[i], "=") || (tokens[i]?.kind === "mark" && isMark(tokens[i + 1], "="));
}

/** Words that a pattern may stand behind; behind any other `a[b]` is a member and `a(b)` a call. */
const BEFORE_PATTERN = new Set(["var", "of", "in", "return", "else", "do", "case", "yield", "throw"]);

/** Whether names in the bracket at `open` may get a value: `(a)`, `{ a }`, `[a]`. */
function isPattern({ tokens }: Scan, open: number): boolean {
  const before = tokens[open - 1];
  return open !== -1 && !isMark(before, "]") && (before?.kind !== "word" || BEFORE_PATTERN.has(before.text));
}

/** R345: for each bracket whether what is in it gets a value. */
const patterns = new WeakMap<Scan, Map<number, boolean>>();

/**
 * Whether what stands from `first` to `last` gets a value: `a =`, `(a) =`, `[...a] =`, `{ b: [a] } =`, `for (a of`. A
 * `const` or a `let` makes another variable, and in `{ a: b = c } =` neither the key nor the value behind the `=` gets one.
 */
export function getsValue(scan: Scan, first: number, last: number): boolean {
  const { tokens, pair, parent } = scan;
  const known = patterns.get(scan) ?? new Map<number, boolean>();
  patterns.set(scan, known);
  const passed: number[] = [];
  let answer: boolean | undefined;
  while (answer === undefined) {
    const open = parent[first]!;
    if (assigns(scan, last + 1) || isWord(tokens[last + 1], "of")) answer = !isWord(tokens[first - 1], "const") && !isWord(tokens[first - 1], "let");
    else if (!isPattern(scan, open) || isMark(tokens[last + 1], ":") || isMark(tokens[first - 1], "=")) answer = false;
    else {
      answer = known.get(open);
      passed.push(open);
      first = open;
      last = pair[open]!;
    }
  }
  for (const open of passed) known.set(open, answer);
  return answer;
}

/** R364: the code in the `${…}` of a template as tokens. */
const insides = new WeakMap<Token, Scan>();
/** The templates of a file that hold code. */
const templates = new WeakMap<Scan, number[]>();

/** Whether the code in a template gives a value to the variable: `log(`${(router = Router())}`)`. It does too when that code is not read. */
function setsInside(token: Token, variable: string): boolean {
  const name = variable.split(".").pop()!;
  if (token.inside === undefined || !token.inside.includes(name)) return false;
  const scan = insides.get(token) ?? scanText(token.inside, "js");
  insides.set(token, scan);
  return !scan.sure || !scan.balanced || (placesOf(scan, variable).given.get(-1) ?? []).length > 0;
}

function templatesOf(scan: Scan): number[] {
  const found = templates.get(scan) ?? scan.tokens.flatMap((t, i) => (t.inside === undefined ? [] : [i]));
  templates.set(scan, found);
  return found;
}

/** Whether what is in front of a member may be `this`: `(this as A).app`, `this!["app"]`, `self.app` with `const self = this`. A name that is something else is not. */
function mayBeThis(scan: Scan, before: number): boolean {
  const { tokens } = scan;
  const receiver = tokens[before];
  if (!isWord(receiver) || isWord(receiver, "this")) return true;
  return wordsOf(scan, "this").some((i) => isMark(tokens[i - 1], "=") && isWord(tokens[i - 2], receiver!.text));
}

/** The places of a variable: `router`, or `this.router` for the member of a class. */
function placesOf(scan: Scan, variable: string): Places {
  const places = files.get(scan) ?? new Map<string, Places>();
  files.set(scan, places);
  const known = places.get(variable);
  if (known !== undefined) return known;
  const { tokens } = scan;
  const name = variable.split(".").pop()!;
  const ofThis = name !== variable;
  const own = wordsOf(scan, name).filter((i) => (isMember(tokens, i) ? ofThis && mayBeThis(scan, i - 2) : !ofThis));
  const given = new Map<number, number[]>();
  const give = (i: number, block: number): void => {
    const same = given.get(block);
    if (same === undefined) given.set(block, [i]);
    else same.push(i);
  };
  for (const i of own) {
    const made = madeIn(scan, i);
    // `(a = 1) => b(a)`: nothing else sees that variable.
    if (made === null || !(isWord(tokens[i - 1], "var") || getsValue(scan, i, i))) continue;
    give(i, made ?? blockOf(scan, variable, i));
  }
  if (ofThis) for (const i of keysOf(scan, name)) if (mayBeThis(scan, isMark(tokens[i - 2], "?.") ? i - 3 : i - 2) && getsValue(scan, i - 1, i + 1)) give(i, -1);
  for (const i of templatesOf(scan)) if (setsInside(tokens[i]!, variable)) give(i, blockOf(scan, variable, i));
  for (const places of given.values()) places.sort((a, b) => a - b);
  const found: Places = { declared: own.filter((i) => isDeclared(tokens, i)), given };
  places.set(variable, found);
  return found;
}

/** Whether the variable that the name means at the token `from` gets another value before the token `to`. */
export function isReplaced(scan: Scan, variable: string, from: number, to: number): boolean {
  const given = placesOf(scan, variable).given.get(blockOf(scan, variable, from)) ?? [];
  let low = 0;
  let high = given.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (given[mid]! < from) low = mid + 1;
    else high = mid;
  }
  return low < given.length && given[low]! < to;
}

/** Whether the variable of a block gets no other value than the one at `at`, where it is declared. */
function keepsValue(scan: Scan, name: string, block: number, at: number): boolean {
  const given = placesOf(scan, name).given.get(block) ?? [];
  return given.length === 0 || (given.length === 1 && given[0] === at);
}

/** A variable that keeps the value of its declaration. */
export interface Variable {
  /** The bracket of the block that declares it, as an index of the tokens; that of a file is none of them. */
  block: number;
  /** `b` for `const a = b;`. Without a `;` only where the next line does not go on, as in `express` / `.Router()`. */
  other: string | undefined;
}

/** The variable of that name; null unless the file declares it exactly once and gives it no other value. */
export function variableOf(scan: Scan, name: string): Variable | null {
  const places = placesOf(scan, name);
  if (places.variable === undefined) places.variable = readVariable(scan, name, places.declared);
  return places.variable;
}

function readVariable(scan: Scan, name: string, declared: number[]): Variable | null {
  const at = declared[0];
  if (at === undefined || declared.length > 1 || !keepsValue(scan, name, blockOf(scan, name, at), at)) return null;
  const { tokens, parent } = scan;
  let value = at + 1;
  while (tokens[value]?.line === tokens[at]!.line && !isMark(tokens[value], "=") && !isMark(tokens[value], ";")) value++;
  const behind = tokens[value + 2];
  const named = isMark(tokens[value], "=") && isWord(tokens[value + 1]) && (behind === undefined || isMark(behind, ";") || endsBefore(tokens, value + 2, "js"));
  return { block: parent[at]!, other: named ? tokens[value + 1]!.text : undefined };
}

/**
 * Whether the name at the token `use` means what the statement at `at` binds to it: an import, or a `const a = require("…")`.
 * An import never gets a value: when the name does, a variable is made that is not known here.
 */
export function means(scan: Scan, name: string, at: number, use: number): boolean {
  const block = scan.parent[at]!;
  return blockOf(scan, name, use) === block && keepsValue(scan, name, block, at + 1);
}
