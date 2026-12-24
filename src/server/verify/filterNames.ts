import { argumentsOf, isMark, isWord, type Scan, type Token } from "./codeScan";
import { functionAt, methodEnd, textOf } from "./functionAt";
import { holdsOnlyTexts } from "./statementReader";
import { isDot } from "./useOrder";

// R337, R407 (R-1): which names of a registration can be filters. A key of an option names none, nor does a setting of the
// file, and the handler is no filter of its own route.

interface Range {
  start: number;
  end: number;
}

/** Whether the token at `i` is the key of an object or the name of an argument: `{ guard: false }`, `get("/a", guard = x)`. */
export function isKeyAt({ tokens, parent }: Scan, i: number): boolean {
  const before = tokens[i - 1];
  const open = tokens[parent[i]!];
  const begins = before === undefined || before.kind === "open" || isMark(before, ",");
  if (!begins) return false;
  if (isMark(tokens[i + 1], ":")) return open === undefined || isMark(open, "{") || isMark(open, "(");
  return isMark(tokens[i + 1], "=") && isMark(open, "(");
}

/** The keys of the objects of a file whose value is a text, a number or the like, as `cfg.guard`. */
const settings = new WeakMap<Scan, Set<string>>();

function settingsOf(scan: Scan): Set<string> {
  let known = settings.get(scan);
  if (known === undefined) {
    known = new Set();
    const { tokens, pair } = scan;
    for (let i = 0; i < tokens.length; i++) {
      if (!isWord(tokens[i]) || isDot(tokens[i - 1]) || !isMark(tokens[i + 1], "=") || !isMark(tokens[i + 2], "{") || pair[i + 2] === -1) continue;
      for (const { start, end } of argumentsOf(scan, i + 2)) if (isMark(tokens[start + 1], ":") && holdsOnlyTexts(scan, start + 2, end)) known.add(`${tokens[i]!.text}.${tokens[start]!.text}`);
    }
    settings.set(scan, known);
  }
  return known;
}

/** Whether the name at `i` is a member of an object of the file that holds a setting there. */
const isSetting = (file: Scan, tokens: Token[], i: number): boolean => isDot(tokens[i - 1]) && isWord(tokens[i - 2]) && !isDot(tokens[i - 3]) && settingsOf(file).has(`${tokens[i - 2]!.text}.${tokens[i]!.text}`);

/** What the tokens say but for the keys and the settings among them. */
export function textWithoutKeys(scan: Scan, { start, end }: Range, file: Scan, isCode: (token: Token) => boolean): string {
  let text = "";
  for (let i = start; i < end; i++) text += isKeyAt(scan, i) || isSetting(file, scan.tokens, i) ? " " : textOf(scan.tokens, i, i + 1, isCode);
  return text;
}

/**
 * What the tokens name but for the parameters and the body of each function among them; the name of one stays. `file` is the
 * file around them, or what is read of it.
 */
export function namesOutside(scan: Scan, { start, end }: Range, file: Scan, isCode: (token: Token) => boolean = () => true, isOut: (i: number) => boolean = () => false): string {
  let names = "";
  for (let i = start; i < end; i++) {
    const fn = functionAt(scan, i);
    const method = fn === null ? methodEnd(scan, i) : -1;
    if (fn?.name != null) names += textOf(scan.tokens, fn.name, fn.name + 1, isCode);
    if (fn !== null || method !== -1) i = fn === null ? method : fn.end - 1;
    else if (isKeyAt(scan, i) || isOut(i) || isSetting(file, scan.tokens, i)) names += " ";
    else names += textOf(scan.tokens, i, i + 1, isCode);
  }
  return names.trim();
}

/** The entries between two tokens, parted by commas. */
function entriesOf({ tokens, pair }: Scan, { start, end }: Range): Range[] {
  const out: Range[] = [];
  let from = start;
  for (let i = start; i <= end; i++) {
    if (i < end && tokens[i]!.kind === "open") i = pair[i]!;
    else if (i === end || isMark(tokens[i], ",")) {
      if (i > from) out.push({ start: from, end: i });
      from = i + 1;
    }
  }
  return out;
}

/** Whether a value is one name: `list`, `orders.list`, `orders.list.bind(orders)`. */
function isName({ tokens, pair }: Scan, { start, end }: Range): boolean {
  let i = start;
  while (i < end && isWord(tokens[i]) && isDot(tokens[i + 1]) && !(isWord(tokens[i + 2], "bind") && isMark(tokens[i + 3], "("))) i += 2;
  if (isWord(tokens[i]) && isWord(tokens[i + 2], "bind") && pair[i + 3] === end - 1) return true;
  return isWord(tokens[i]) && (i === end - 1 || (i === end - 2 && isMark(tokens[end - 1], "!")));
}

/** Keys that hold the handler of a registration. */
const HANDLER_KEYS = new Set(["handler", "handle", "controller", "run", "action", "callback", "fn", "execute", "process", "component", "element"]);

/** The last value of an entry that holds several: of a list, or of the arguments of a call around the handler. */
function lastIn(scan: Scan, { start, end }: Range): Range | undefined {
  const { tokens, pair } = scan;
  const open = end > start && tokens[end - 1]!.kind === "close" ? pair[end - 1]! : -1;
  const holds = open >= start && ((isMark(tokens[open], "[") && open === start) || (isMark(tokens[open], "(") && open > start && functionAt(scan, start) === null));
  return holds ? argumentsOf(scan, open).at(-1) : undefined;
}

/** The names in a registration that are its handler: the last argument, the last of a list or of a call there, the value of `handler`. */
export function handlersIn(scan: Scan, range: Range): Range[] {
  const { tokens, pair } = scan;
  const out: Range[] = [];
  let last = entriesOf(scan, range).at(-1);
  while (last !== undefined && !isName(scan, last)) last = lastIn(scan, last);
  if (last !== undefined) out.push(last);
  for (let i = range.start; i < range.end; i++) {
    if (!isWord(tokens[i]) || !HANDLER_KEYS.has(tokens[i]!.text) || !isKeyAt(scan, i)) continue;
    const value = { start: i + 2, end: i + 2 };
    while (value.end < range.end && tokens[value.end]!.kind !== "close" && !isMark(tokens[value.end], ",")) value.end = tokens[value.end]!.kind === "open" ? pair[value.end]! + 1 : value.end + 1;
    if (isName(scan, value)) out.push(value);
  }
  return out;
}
