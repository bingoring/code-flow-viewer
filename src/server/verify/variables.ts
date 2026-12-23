import { isMark, isWord, type Scan } from "./codeScan";

// R335, R344 (2-12): where a file declares a variable, and where the variable gets a value. Both are read from the tokens.

/** What a file does with a variable, as places in its tokens. */
interface Places {
  /** Its name behind a `const`, a `let` or a `var`. */
  declared: number[];
  /** Its name where it gets a value, but for a `const` or a `let`. */
  given: number[];
}

/** R345: the words of a file are sorted once, and each variable is read once. */
interface Index {
  words: Map<string, number[]>;
  places: Map<string, Places>;
}
const indexes = new WeakMap<Scan, Index>();

function indexOf(scan: Scan): Index {
  const known = indexes.get(scan);
  if (known !== undefined) return known;
  const words: Index["words"] = new Map();
  for (const [i, { kind, text }] of scan.tokens.entries()) {
    if (kind !== "word") continue;
    const same = words.get(text);
    if (same === undefined) words.set(text, [i]);
    else same.push(i);
  }
  const index: Index = { words, places: new Map() };
  indexes.set(scan, index);
  return index;
}

/** Whether the word at `i` gets a value there: `a =`, `[a] =`, `{ b: [a] } =`, `for (a of`. A `const` or a `let` makes another variable. */
function getsValue({ tokens, pair, parent }: Scan, i: number): boolean {
  let first = i;
  let last = i;
  while (!isMark(tokens[last + 1], "=")) {
    const open = parent[first]!;
    if (!isMark(tokens[open], "[") && !isMark(tokens[open], "{")) break;
    first = open;
    last = pair[open]!;
  }
  if (isWord(tokens[first - 1], "const") || isWord(tokens[first - 1], "let")) return false;
  return isMark(tokens[last + 1], "=") || isWord(tokens[last + 1], "of");
}

/** The places of a variable: `router`, or `this.router` for the member of a class. */
function placesOf(scan: Scan, variable: string): Places {
  const { words, places } = indexOf(scan);
  const known = places.get(variable);
  if (known !== undefined) return known;
  const { tokens } = scan;
  const name = variable.split(".").pop()!;
  const ofThis = name !== variable;
  const own = (words.get(name) ?? []).filter((i) => (isMark(tokens[i - 1], ".") ? ofThis && isWord(tokens[i - 2], "this") : !ofThis));
  const found: Places = {
    declared: own.filter((i) => ["const", "let", "var"].some((w) => isWord(tokens[i - 1], w))),
    given: own.filter((i) => getsValue(scan, i)),
  };
  places.set(variable, found);
  return found;
}

/** Whether the variable gets another value between the two tokens. */
export function isReplaced(scan: Scan, variable: string, from: number, to: number): boolean {
  return placesOf(scan, variable).given.some((i) => i >= from && i < to);
}

/** A variable that keeps the value of its declaration. */
export interface Variable {
  /** The bracket of the block that declares it, as an index of the tokens; that of a file is none of them. */
  block: number;
  exported: boolean;
  /** `b` for `const a = b;`. Only with its `;`: without it the next line may go on (`express` / `.Router()`). */
  other: string | undefined;
}

/** The variable of that name; null unless the file declares it exactly once and gives it no other value. */
export function variableOf(scan: Scan, name: string): Variable | null {
  const { declared, given } = placesOf(scan, name);
  const at = declared[0];
  if (at === undefined || declared.length > 1 || given.some((i) => i !== at)) return null;
  const { tokens, parent } = scan;
  let value = at + 1;
  while (tokens[value]?.line === tokens[at]!.line && !["=", ";", "{"].some((m) => isMark(tokens[value], m))) value++;
  const named = isMark(tokens[value], "=") && isWord(tokens[value + 1]) && isMark(tokens[value + 2], ";") && tokens[value + 2]!.line === tokens[at]!.line;
  return { block: parent[at]!, exported: isWord(tokens[at - 2], "export"), other: named ? tokens[value + 1]!.text : undefined };
}
