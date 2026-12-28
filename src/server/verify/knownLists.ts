import { afterTypes, isMark, isWord, type Scan } from "./codeScan";
import { blockOf, isMember, madeIn, wordsOf } from "./scopes";
import { isMadeAround } from "./receivedValues";
import { calleeOf } from "./sendCalls";
import { endsAt } from "./statements";
import { isDot } from "./useOrder";

// R510 (2-15): the lists of texts that a JS or TS file keeps in a `const`: `const WRITES = ["POST", "PUT"]`. A list that holds
// anything else, or that the file may change, is not known.

/** The members of a list or a set that leave it as it is. */
const READS = new Set(["includes", "has", "indexOf", "lastIndexOf", "join", "map", "filter", "some", "every", "find", "findIndex", "forEach", "reduce", "slice", "concat", "flatMap", "at", "keys", "values", "entries", "toString", "length", "size"]);

/** Calls that only read a list that they are given: `res.setHeader("Allow", WRITES)`, `new Set(WRITES)`. */
const ONLY_READ = /^(?:setHeader|writeHead|header|set|append|json|send|Set|from|freeze|stringify|String|log|info|warn|error|debug)$/;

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
function valueOf({ tokens, pair }: Scan, i: number): number {
  let j = i + 1;
  if (isMark(tokens[j], ":")) while (j < tokens.length && !isMark(tokens[j], "=") && !isMark(tokens[j], ";") && tokens[j]!.kind !== "close") j = tokens[j]!.kind === "open" ? pair[j]! + 1 : j + 1;
  return isMark(tokens[j], "=") ? j + 1 : -1;
}

/** Whether the list stays as it is where the file names it at `i`. What gives it another name, or gives it away, may change it. */
function isRead(scan: Scan, i: number): boolean {
  const { tokens, pair, parent } = scan;
  let [first, last] = [i, i];
  // `(WRITES as readonly string[]).includes(`, `WRITES!`
  for (;;) {
    if (isMark(tokens[last + 1], "!") && tokens[last + 1]!.tight) last++;
    else if (isMark(tokens[first - 1], "(") && calleeOf(scan, first - 1) === null && (pair[first - 1] === last + 1 || isWord(tokens[last + 1], "as"))) [first, last] = [first - 1, pair[first - 1]!];
    else break;
  }
  const [before, next] = [tokens[first - 1], tokens[last + 1]];
  if (isWord(before, "delete")) return false;
  if (isDot(next)) return READS.has(tokens[last + 2]?.text ?? "") && !isMark(tokens[last + 3], "=");
  if (isMark(next, "[") && next!.tight) return !["=", "+", "-", "."].some((m) => isMark(tokens[pair[last + 1]! + 1], m));
  // `[...WRITES]`, `typeof WRITES`
  if (isMark(before, "...") || (isMark(before, ".") && isMark(tokens[first - 2], ".")) || isWord(before, "typeof") || isWord(before, "of")) return true;
  const open = parent[first]!;
  if (open === -1 || !(isMark(before, "(") || isMark(before, ",") || isMark(before, "{"))) return false;
  if (isMark(tokens[open], "{")) return isWord(tokens[open - 1], "export");
  const callee = isMark(tokens[open], "(") ? calleeOf(scan, open) : null;
  return callee !== null && ONLY_READ.test(tokens[callee]!.text);
}

function readVariable(scan: Scan, name: string, block: number): string[] | null {
  const { tokens } = scan;
  const own = wordsOf(scan, name).filter((j) => !isMember(tokens, j) && (madeIn(scan, j) === undefined ? blockOf(scan, name, j) : madeIn(scan, j)) === block);
  const [at, other] = own.filter((j) => madeIn(scan, j) === block);
  if (at === undefined || other !== undefined || !isWord(tokens[at - 1], "const") || !own.every((j) => j === at || isRead(scan, j))) return null;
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
