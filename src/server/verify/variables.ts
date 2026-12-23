import { isMark, isWord, type Scan } from "./codeScan";
import { blockOf, isDeclared, isMember, madeIn, outermost, wordsOf } from "./scopes";

// R335, R344 (2-12): where a file declares a variable, and where the variable gets a value. Both are read from the tokens.

/** What a file does with a variable, as places in its tokens. */
interface Places {
  /** Its name behind a `const`, a `let` or a `var`. */
  declared: number[];
  /** Its name where it gets a value, but for a `const` or a `let`, which make another variable. A `var` may make the same one again. */
  given: number[];
  /** For each block whose own variable of the name gets a value the first place, and whether there are more; once they are asked for. */
  givenIn?: Map<number, { first: number; more: boolean }>;
  /** The outermost blocks around the places that give a value to a variable that is declared elsewhere. */
  loose?: Set<number>;
}

/** R345: each variable of a file is read once. */
const files = new WeakMap<Scan, Map<string, Places>>();

/** Whether an assignment stands at `i`: `=`, or a sign in front of it as in `a &&= b` and `a! = b`. */
function assigns({ tokens }: Scan, i: number): boolean {
  return isMark(tokens[i], "=") || (tokens[i]?.kind === "mark" && isMark(tokens[i + 1], "="));
}

/** Words that a pattern may stand behind; behind any other `a[b]` is a member and `a(b)` a call. */
const BEFORE_PATTERN = new Set(["const", "let", "var", "of", "in", "return", "else", "do", "case", "await", "yield", "typeof", "void", "throw"]);

/** Whether names in the bracket at `open` may get a value: `(a)`, `{ a }`, `[a]`. */
function isPattern({ tokens }: Scan, open: number): boolean {
  const before = tokens[open - 1];
  return open !== -1 && !isMark(before, "]") && (before?.kind !== "word" || BEFORE_PATTERN.has(before.text));
}

/** Whether the word at `i` gets a value there: `a =`, `(a) =`, `[...a] =`, `{ b: [a] } =`, `for (a of`. A `const` or a `let` makes another variable. */
function getsValue(scan: Scan, i: number): boolean {
  const { tokens, pair, parent } = scan;
  let first = i;
  let last = i;
  while (!assigns(scan, last + 1) && !isWord(tokens[last + 1], "of")) {
    const open = parent[first]!;
    if (!isPattern(scan, open)) break;
    first = open;
    last = pair[open]!;
  }
  if (isWord(tokens[first - 1], "const") || isWord(tokens[first - 1], "let")) return false;
  return assigns(scan, last + 1) || isWord(tokens[last + 1], "of");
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
  const own = wordsOf(scan, name).filter((i) => (isMember(tokens, i) ? ofThis && isWord(tokens[i - 2], "this") : !ofThis));
  const found: Places = {
    declared: own.filter((i) => isDeclared(tokens, i)),
    given: own.filter((i) => isWord(tokens[i - 1], "var") || getsValue(scan, i)),
  };
  places.set(variable, found);
  return found;
}

/** The block whose variable gets the value at the place `i`. */
const givenIn = (scan: Scan, name: string, i: number): number => madeIn(scan, i) ?? blockOf(scan, name, i);

/** Whether the variable that the name means at the token `from` gets another value before the token `to`. */
export function isReplaced(scan: Scan, variable: string, from: number, to: number): boolean {
  const own = blockOf(scan, variable, from);
  return placesOf(scan, variable).given.some((i) => i >= from && i < to && givenIn(scan, variable, i) === own);
}

/** Whether the variable whose declaration has its name at `at` keeps the value that it gets there. */
function keepsValue(scan: Scan, name: string, at: number): boolean {
  const places = placesOf(scan, name);
  if (places.givenIn === undefined) {
    places.givenIn = new Map();
    for (const i of places.given) {
      const block = givenIn(scan, name, i);
      places.givenIn.set(block, { first: places.givenIn.get(block)?.first ?? i, more: places.givenIn.has(block) });
    }
  }
  const given = places.givenIn.get(blockOf(scan, name, at));
  return given === undefined || (given.first === at && !given.more);
}

/** A variable that keeps the value of its declaration. */
export interface Variable {
  /** The bracket of the block that declares it, as an index of the tokens; that of a file is none of them. */
  block: number;
  /** `b` for `const a = b;`. Only with its `;`: without it the next line may go on (`express` / `.Router()`). */
  other: string | undefined;
}

/** The variable of that name; null unless the file declares it exactly once and gives it no other value. */
export function variableOf(scan: Scan, name: string): Variable | null {
  const { declared } = placesOf(scan, name);
  const at = declared[0];
  if (at === undefined || declared.length > 1 || !keepsValue(scan, name, at)) return null;
  const { tokens, parent } = scan;
  let value = at + 1;
  while (tokens[value]?.line === tokens[at]!.line && !isMark(tokens[value], "=") && !isMark(tokens[value], ";")) value++;
  const named = isMark(tokens[value], "=") && isWord(tokens[value + 1]) && isMark(tokens[value + 2], ";");
  return { block: parent[at]!, other: named ? tokens[value + 1]!.text : undefined };
}

/** Whether the name at the token `use` means what the statement at `at` binds to it: an import, or a `const a = require("…")`. */
export function means(scan: Scan, name: string, at: number, use: number): boolean {
  const { tokens, parent } = scan;
  if ((isWord(tokens[at], "let") || isWord(tokens[at], "var")) && !keepsValue(scan, name, at + 1)) return false;
  const places = placesOf(scan, name);
  // An import never gets a value: a name that does is another variable, wherever it is declared (`let a, orders;`).
  places.loose ??= new Set(places.given.filter((i) => madeIn(scan, i) === null).map((i) => outermost(scan, i)));
  const nearest = blockOf(scan, name, use);
  for (let block = parent[use]!; block !== parent[at]; block = parent[block]!) if (block === nearest || places.loose.has(block)) return false;
  return true;
}
