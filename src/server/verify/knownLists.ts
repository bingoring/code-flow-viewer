import { afterTypes, isMark, isWord, type Scan } from "./codeScan";
import { functionAt, parameterCount } from "./functionAt";
import { blockOf, isMember, madeIn, placesIn, wordsOf } from "./scopes";
import { isMadeAround } from "./receivedValues";
import { calleeOf } from "./sendCalls";
import { endsAt, firstOf } from "./statements";
import { isDot } from "./useOrder";

// R510 (2-15): the lists of texts that a JS or TS file keeps in a `const`: `const WRITES = ["POST", "PUT"]`. A list that holds
// anything else, or that the file may change, is not known.

/** The members of a list or a set that leave it as it is. */
const READS = new Set(["includes", "has", "indexOf", "lastIndexOf", "join", "map", "filter", "some", "every", "find", "findIndex", "forEach", "reduce", "slice", "concat", "flatMap", "at", "keys", "values", "entries", "toString", "length", "size"]);

/** Of those the ones that give the list to the function that they are given, and as which of its parameters: `WRITES.forEach((w, i, all) => all.push("GET"))`. */
const GIVES_LIST: Record<string, number | undefined> = { map: 3, filter: 3, some: 3, every: 3, find: 3, findIndex: 3, forEach: 3, flatMap: 3, reduce: 4 };

/** Calls that only read a list that they are given: `res.setHeader("Allow", WRITES)`, and those of them that are none of an object: `new Set(WRITES)`, `log(WRITES)`. */
const ONLY_READ = /^(?:setHeader|writeHead|header|set|append|json|send|Set|from|freeze|stringify|String|log|info|warn|error|debug)$/;
const READS_ALONE = /^(?:Set|String|log|info|warn|error|debug)$/;
/** What those are of: `res.json(WRITES)`, `console.log(WRITES)`. Of another object, as `registry.set(WRITES)`, they may keep the list. */
const READERS = /^(?:_?(?:res|resp|response|reply|ctx|context|c)|headers|console|log|logger|JSON|Object|Array)$/;
/** Signs that change a value with a `=` behind them: `WRITES.length *= 0`. */
const CHANGES = ["+", "-", "*", "/", "%", "&", "|", "^", "<", ">", "&&", "||", "??"];

/** The most brackets around a member that are read. */
const MAX_AROUND = 20;

/** The lists of a file by the name and the block of the variable; null for one that is none. */
const files = new WeakMap<Scan, Map<string, string[] | null>>();

/** The texts of the list that begins at `i`, and the index behind it: `["a"]`, `new Set(["a"])`, `Object.freeze(["a"] as const)`. */
function readList(scan: Scan, i: number): { texts: string[]; end: number } | null {
  const { tokens, pair } = scan;
  const isFrozen = isWord(tokens[i], "Object") && isMark(tokens[i + 1], ".") && isWord(tokens[i + 2], "freeze");
  if (isFrozen || (isWord(tokens[i], "new") && isWord(tokens[i + 1], "Set"))) {
    const open = isFrozen ? i + 3 : afterTypes(tokens, i + 2);
    const inner = isMark(tokens[open], "(") ? readList(scan, open + 1) : null;
    return inner !== null && inner.end === pair[open] ? { texts: inner.texts, end: inner.end + 1 } : null;
  }
  if (!isMark(tokens[i], "[")) return null;
  const texts: string[] = [];
  for (let j = i + 1; j < pair[i]!; j++) {
    const t = tokens[j]!;
    if (t.kind !== "string" || t.inside !== undefined || !(isMark(tokens[j + 1], ",") || j + 1 === pair[i])) return null;
    texts.push(t.text);
    if (isMark(tokens[j + 1], ",")) j++;
  }
  let end = pair[i]! + 1;
  // `as const satisfies Method[]`
  if (isWord(tokens[end], "as") || isWord(tokens[end], "satisfies")) while (end < tokens.length && tokens[end]!.kind !== "close" && !isMark(tokens[end], ",") && !isMark(tokens[end], ";") && !endsAt(scan, end, "js")) end = tokens[end]!.kind === "open" ? pair[end]! + 1 : end + 1;
  return { texts, end };
}

/** The index of the value of the variable that is declared at `i`: behind the `=` of `const a: A = b`; -1 for none. */
export function valueOf({ tokens, pair }: Scan, i: number): number {
  let j = i + 1;
  if (isMark(tokens[j], ":")) while (j < tokens.length && !isMark(tokens[j], "=") && !isMark(tokens[j], ";") && tokens[j]!.kind !== "close") j = tokens[j]!.kind === "open" ? pair[j]! + 1 : j + 1;
  return isMark(tokens[j], "=") ? j + 1 : -1;
}

/** What a file says of a name wherever it stands, which is asked for again at each list that it is given. */
const said = new WeakMap<Scan, Map<string, boolean>>();
function saysOnce(scan: Scan, key: string, read: () => boolean): boolean {
  const known = said.get(scan) ?? new Map<string, boolean>();
  said.set(scan, known);
  const own = known.get(key) ?? read();
  known.set(key, own);
  return own;
}

/** Whether the member of the list from `first` to in front of `end` gets a value: `WRITES.length = 0`, `--WRITES.length`, `[WRITES[0]] = ["GET"]`, `for (WRITES[0] of all)`. */
function isSet(scan: Scan, first: number, end: number): boolean {
  const { tokens, pair, parent } = scan;
  const isTwice = (i: number): boolean => ["+", "-"].some((m) => isMark(tokens[i], m) && isMark(tokens[i + 1], m));
  if (isMark(tokens[end], "=") || isTwice(end) || isTwice(first - 2) || isWord(tokens[end], "of") || isWord(tokens[end], "in")) return true;
  let i = end;
  while (i < end + 3 && CHANGES.some((m) => isMark(tokens[i], m))) i++;
  if (i > end && ["=", ">=", "<="].some((m) => isMark(tokens[i], m))) return true;
  for (let open = parent[first]!, n = 0; open !== -1 && !isMark(tokens[open], "("); open = parent[open]!) if (isMark(tokens[pair[open]! + 1], "=") || isWord(tokens[pair[open]! + 1], "of") || ++n > MAX_AROUND) return true;
  return false;
}

/** Whether the list stays as it is where the file names it at `i`. What gives it another name, or gives it away, may change it. */
function isRead(scan: Scan, i: number): boolean {
  const { tokens, pair, parent } = scan;
  let [first, last] = [i, i];
  // `(WRITES as readonly string[]).includes(`
  while (isMark(tokens[first - 1], "(") && calleeOf(scan, first - 1) === null && (pair[first - 1] === last + 1 || isWord(tokens[last + 1], "as"))) [first, last] = [first - 1, pair[first - 1]!];
  const [before, next] = [tokens[first - 1], tokens[last + 1]];
  if (isWord(before, "delete")) return false;
  if (isDot(next)) {
    const member = tokens[last + 2]?.text ?? "";
    if (!READS.has(member) || isSet(scan, first, last + 3)) return false;
    const most = GIVES_LIST[member];
    if (most === undefined) return true;
    // `WRITES.forEach(add)`, `WRITES.forEach?.(`, `WRITES.find<string>(`
    const given = isMark(tokens[last + 3], "(") ? functionAt(scan, last + 4) : null;
    return given !== null && parameterCount(scan, given.open) < most && !tokens.slice(given.open, pair[last + 3]!).some((t, n, all) => (isMark(t, ".") && isMark(all[n + 1], ".")) || isWord(t, "arguments"));
  }
  // `WRITES["push"]("GET")`
  if (isMark(next, "[") && next!.tight) return !isSet(scan, first, pair[last + 1]! + 1) && !["?.", ".", "("].some((m) => isMark(tokens[pair[last + 1]! + 1], m));
  // `[...WRITES]`, `typeof WRITES`
  if ((isMark(before, ".") && isMark(tokens[first - 2], ".")) || isWord(before, "typeof") || isWord(before, "of")) return true;
  const open = parent[first]!;
  if (open === -1 || !(isMark(before, "(") || isMark(before, ",") || isMark(before, "{"))) return false;
  if (isMark(tokens[open], "{")) return isWord(tokens[open - 1], "export");
  const callee = isMark(tokens[open], "(") ? calleeOf(scan, open) : null;
  if (callee === null || !ONLY_READ.test(tokens[callee]!.text)) return false;
  // `log(WRITES)`, but not that of `function log(list) { list.push("GET"); }`
  if (isDot(tokens[callee - 1])) {
    // `res.status(405).set("Allow", WRITES)`
    const owner = tokens[callee - 2]!.kind === "close" ? tokens[firstOf(scan, callee)] : tokens[callee - 2];
    return isWord(owner) && READERS.test(owner!.text) && !saysOnce(scan, `${owner!.text} = {`, () => wordsOf(scan, owner!.text).some((j) => isMark(tokens[j + 1], "=") && isMark(tokens[j + 2], "{")));
  }
  const name = tokens[callee]!.text;
  return READS_ALONE.test(name) && !saysOnce(scan, name, () => wordsOf(scan, name).some((j) => madeIn(scan, j) !== undefined));
}

function readVariable(scan: Scan, name: string, block: number): string[] | null {
  const { tokens } = scan;
  const own = placesIn(scan, name, block).filter((j) => !isMember(tokens, j));
  const at = own.find((j) => madeIn(scan, j) === block);
  if (at === undefined || !isWord(tokens[at - 1], "const") || !own.every((j) => j === at || isRead(scan, j))) return null;
  const start = valueOf(scan, at);
  const list = start === -1 ? null : readList(scan, start);
  if (list === null) return null;
  const next = tokens[list.end];
  return next === undefined || isMark(next, ";") || isMark(next, ",") || endsAt(scan, list.end, "js") ? list.texts : null;
}

/** The texts of the list that the name at `i` means there; null when it is not known. */
export function listAt(scan: Scan, i: number): string[] | null {
  const name = scan.tokens[i]!.text;
  const block = blockOf(scan, name, i);
  // `for (const WRITES of all) if (WRITES.includes(`
  if (isMadeAround(scan, i, block)) return null;
  const known = files.get(scan) ?? new Map<string, string[] | null>();
  files.set(scan, known);
  const key = `${block} ${name}`;
  const before = known.get(key);
  const list = before === undefined ? readVariable(scan, name, block) : before;
  known.set(key, list);
  return list;
}
