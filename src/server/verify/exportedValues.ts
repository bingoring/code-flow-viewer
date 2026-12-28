import { afterTypes, isMark, isWord, type Scan } from "./codeScan";
import { functionAt, methodEnd } from "./functionAt";
import { madeIn, wordsOf } from "./scopes";
import { afterValue } from "./statementReader";
import { closesHead, endsAt, firstOf } from "./statements";
import { isDot } from "./useOrder";

// R508 (2-15): what the main export of a JS or TS file is made of: its value, and those of the variables that it is made
// from. What else stands in the file outside of a function (`cache.delete("orders")`) runs when the file is read.

export interface Range {
  start: number;
  end: number;
}

interface Made {
  values: Range[];
  /** The names in them, but for those in a function. */
  names: Set<string>;
}

/** Classes whose objects have methods with such names, and are no router: `cache.delete(key)`. */
const NO_ROUTER = /^(?:Map|Set|WeakMap|WeakSet|URLSearchParams|Headers|FormData|\w*(?:Cache|Client|Store|Storage|Repository|Service))$/;

/** The most values that are read from one export. */
const MAX_VALUES = 200;

const files = new WeakMap<Scan, Made>();

/** Where the values of the main export begin, and the names that `export { a as default }` gives it. */
function exportsOf({ tokens, pair, parent }: Scan): { starts: number[]; names: string[] } {
  const starts: number[] = [];
  const names: string[] = [];
  for (let i = 0; i < tokens.length; i = tokens[i]!.kind === "open" && pair[i] !== -1 ? pair[i]! + 1 : i + 1) {
    if (parent[i] !== -1 || isDot(tokens[i - 1])) continue;
    if (isWord(tokens[i], "export")) {
      if (isWord(tokens[i + 1], "default") || isMark(tokens[i + 1], "=")) starts.push(i + 2);
      else if (isMark(tokens[i + 1], "{") && !isWord(tokens[pair[i + 1]! + 1], "from")) for (let j = i + 2; j < pair[i + 1]!; j++) if (isWord(tokens[j], "default") && isWord(tokens[j - 1], "as")) names.push(tokens[j - 2]!.text);
      continue;
    }
    // `module.exports = a`, `exports.default = a`
    if (!isWord(tokens[i], "module") && !isWord(tokens[i], "exports")) continue;
    let end = i + 1;
    while (isMark(tokens[end], ".") && (isWord(tokens[end + 1], "exports") || isWord(tokens[end + 1], "default"))) end += 2;
    if (end > i + 1 && isMark(tokens[end], "=")) starts.push(end + 1);
  }
  return { starts, names };
}

/** Where the values begin that the file gives to a variable outside of every block: `const a: A = b`, `a = b`. */
function valuesOf(scan: Scan, name: string): number[] {
  const { tokens, pair, parent } = scan;
  return wordsOf(scan, name).flatMap((i) => {
    if (parent[i] !== -1 || isDot(tokens[i - 1])) return [];
    let sign = i + 1;
    if (isMark(tokens[sign], ":") && madeIn(scan, i) === -1) while (sign < tokens.length && !isMark(tokens[sign], "=") && !isMark(tokens[sign], ";")) sign = tokens[sign]!.kind === "open" && pair[sign] !== -1 ? pair[sign]! + 1 : sign + 1;
    return isMark(tokens[sign], "=") ? [sign + 1] : [];
  });
}

/** The end of the value at `start`. A comma in the types of a call does not end it: `nc<Req, Res>().get(list)`. */
function endOf(scan: Scan, start: number): number {
  const { tokens } = scan;
  let end = afterValue(scan, start, "js");
  for (let from = start; isMark(tokens[end], ","); ) {
    let i = end - 1;
    while (i > from && !isMark(tokens[i], "<")) i--;
    const after = i > from ? afterTypes(tokens, i) : i;
    if (after <= end) break;
    from = after;
    end = afterValue(scan, after, "js");
  }
  return end;
}

/** The names in a value, but for members, keys and what stands in a function, in its parameters or in a class. */
function namesIn(scan: Scan, { start, end }: Range): string[] {
  const { tokens, pair } = scan;
  const out: string[] = [];
  for (let i = start; i < end; ) {
    const inside = functionAt(scan, i)?.end ?? methodEnd(scan, i) + 1;
    if (inside > i) i = inside;
    else if (isWord(tokens[i], "class") && !isDot(tokens[i - 1])) {
      while (i < end && !isMark(tokens[i], "{")) i++;
      i = i < end ? pair[i]! + 1 : end;
    } else {
      if (isWord(tokens[i]) && !isDot(tokens[i - 1]) && !isMark(tokens[i + 1], ":")) out.push(tokens[i]!.text);
      i++;
    }
  }
  return out;
}

/** The values that the file gives to a variable outside of every block. */
export const valueRanges = (scan: Scan, name: string): Range[] => valuesOf(scan, name).map((start) => ({ start, end: endOf(scan, start) }));

function madeOf(scan: Scan): Made {
  const known = files.get(scan);
  if (known !== undefined) return known;
  const { starts, names } = exportsOf(scan);
  const made: Made = { values: [], names: new Set() };
  files.set(scan, made);
  const add = (name: string): void => {
    if (made.names.has(name)) return;
    const values = valuesOf(scan, name);
    if (values.some((v) => isWord(scan.tokens[v], "new") && isWord(scan.tokens[v + 1]) && NO_ROUTER.test(scan.tokens[v + 1]!.text))) return;
    made.names.add(name);
    // What is waited for is made elsewhere: `const orders = await api.post("/search", body)`.
    starts.push(...values.filter((v) => !isWord(scan.tokens[v], "await")));
  };
  names.forEach(add);
  // A value that is read adds those of its names behind it.
  for (let n = 0; n < starts.length && n < MAX_VALUES; n++) {
    const value = { start: starts[n]!, end: endOf(scan, starts[n]!) };
    made.values.push(value);
    namesIn(scan, value).forEach(add);
  }
  return made;
}

/** Whether the token at `i`, which stands in no function, is a part of the main export, or of a statement of a variable that it is made from: `app.post("/", create)`. */
export function isOfExport(scan: Scan, i: number): boolean {
  const { tokens, parent } = scan;
  const { values, names } = madeOf(scan);
  if (values.some((v) => i >= v.start && i < v.end)) return true;
  let at = i;
  while (parent[at] !== -1) at = parent[at]!;
  const first = firstOf(scan, at);
  if (first < 0 || !isWord(tokens[first]) || !names.has(tokens[first]!.text)) return false;
  // Not the `nc` of another value: `const mock = nc().post(create)`.
  // `if (isOpen) handler.post(create)`
  return first === 0 || isMark(tokens[first - 1], ";") || isWord(tokens[first - 1], "else") || closesHead(scan, first - 1) || endsAt(scan, first, "js");
}
