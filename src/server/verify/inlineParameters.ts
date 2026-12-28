import { isMark, isWord, type Language, type Scan } from "./codeScan";
import { functionAt } from "./functionAt";
import { isDot } from "./useOrder";

// R401 (R-1): the parameters of a function that is written into the call of a member. In the body of it they hide a function
// of the same name: `items.map((pay) => pay.id)`.

interface Range {
  start: number;
  end: number;
}

/** The parameters of the function that begins at `i`: `(a, b) =>`, `a ->`, `function (a) {`. */
function parametersAt(scan: Scan, i: number): Range | null {
  const { tokens, pair } = scan;
  const isList = isMark(tokens[i], "(");
  const open = functionAt(scan, i)?.open ?? (isMark(tokens[isList ? pair[i]! + 1 : i + 1], "->") ? i : -1);
  if (open === -1) return null;
  return isMark(tokens[open], "(") ? { start: open + 1, end: pair[open]! } : { start: open, end: open + 1 };
}

/** The parameters of the Kotlin block at `open`: `{ a, (b, c) -> … }`. */
function parametersOfBlock({ tokens, pair }: Scan, open: number): Range | null {
  let i = open + 1;
  while (isWord(tokens[i]) || isMark(tokens[i], "(") || [",", ":", ".", "?", "<", ">"].some((m) => isMark(tokens[i], m))) i = tokens[i]!.kind === "open" ? pair[i]! + 1 : i + 1;
  return i > open + 1 && isMark(tokens[i], "->") ? { start: open + 1, end: i } : null;
}

/** Whether one of the parameters has the name: also in one that is taken apart, but not as a type or a default. */
export function takes({ tokens, pair, parent }: Scan, { start, end }: Range, name: string): boolean {
  for (let i = start; i < end; i++) {
    if (!isWord(tokens[i], name)) continue;
    const isPart = parent[i] !== parent[start];
    const [before, next] = [tokens[i - 1], tokens[i + 1]];
    if (isMark(next, ":") && isPart && !isMark(tokens[parent[i]!], "(")) continue; // `{ pay: paid }`
    if (i === start || before?.kind === "open" || isMark(before, ",") || isMark(before, ".") || (isMark(before, ":") && isPart)) {
      if (!isWord(next)) return true; // `pay a` has a type of that name in Java
    } else if (isWord(before) || isMark(before, ">") || (isMark(before, "]") && pair[i - 1] === i - 2)) return true;
  }
  return false;
}

/** Whether the bracket at `open` holds the arguments of a member, or is a block that one takes: `items.map(`, `items.map {`, `items.fold(0) {`. */
function isOfMember({ tokens, pair }: Scan, open: number): boolean {
  let name = open - 1;
  if (isMark(tokens[open], "{") && isMark(tokens[name], ")")) name = pair[name]! - 1;
  if (isMark(tokens[name], "?.")) name--; // `run?.(`
  if (isMark(tokens[name], ">")) {
    let depth = 0;
    for (; name > 0; name--) {
      if (isMark(tokens[name], ">")) depth++;
      else if (isMark(tokens[name], "<") && --depth === 0) break;
      else if (isMark(tokens[name], ";")) return false;
    }
    name--;
  }
  return isWord(tokens[name]) && isDot(tokens[name - 1]);
}

/** Whether the name at `i` is a parameter of a function around it that the call of a member takes. */
export function isInlineParameter(scan: Scan, language: Language, i: number): boolean {
  const { tokens, pair, parent } = scan;
  const name = tokens[i]!.text;
  for (let at = i, open = parent[i]!; open !== -1; at = open, open = parent[open]!) {
    const isBlock = language === "kotlin" && isMark(tokens[open], "{");
    if (!(isBlock || isMark(tokens[open], "(")) || !isOfMember(scan, open)) continue;
    let first = at;
    if (!isBlock) while (first - 1 > open && !isMark(tokens[first - 1], ",")) first = tokens[first - 1]!.kind === "close" ? pair[first - 1]! : first - 1;
    const own = isBlock ? parametersOfBlock(scan, open) : parametersAt(scan, first);
    if (own !== null && i >= own.end && takes(scan, own, name)) return true;
  }
  return false;
}
