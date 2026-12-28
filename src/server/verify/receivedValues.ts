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
/** Names of what holds names, or of one: `Events`, `this.queues`, `eventTypes`, `getQueue`. */
const NAMES = /(?:event|action|queue|topic|type|name|channel|job|task|kind|command|subject|routing|message|signal|stream|key)s?$/i;
const isOfNames = (name: string): boolean => /^[A-Z]/.test(name) || NAMES.test(name);
/** Calls that look for what a text describes: `findByStatus("paid")`, `orders.filter({ status: "paid" })`. */
const FINDS = /^(?:find|get|load|fetch|query|select|read|filter|list|search|where|count|pick)(?![a-z])/;
/** Keys whose value is the name of an object: `new Queue({ name: "paid" })`. */
const IS_NAME = /^(?:name|type|kind|id|key|url|subject|channel|\w*(?:event|action|queue|topic|job|task|command)(?:Name|Type|Url)?)$/i;
/** What may stand around the name in that of a constant or a call: `PAID_EVENT`, `createPaidEvent`. */
const MAKES = /^(?:create|make|build|new)/;
const SUFFIX = /(?:event|action|queue|topic|type|name|channel|job|task|command|url)$/;
/** The most tokens around a word that are read for where it comes from. */
const MAX_TOKENS = 500;

/** Whether a function or a loop without a block, which stands around the word at `i` in the block at `block`, has a variable of that name: `(paid) => send(paid)`. */
export function isMadeAround(scan: Scan, i: number, block: number): boolean {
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

/** The index of the `=` that gives the variable at `i` a value, and whether it is taken out of that; -1 for none. */
function signOf(scan: Scan, i: number): { sign: number; isPart: boolean } {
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
  return { sign: isMark(tokens[j], "=") ? j : -1, isPart: at !== i };
}

const plain = (name: string): string => name.replaceAll("_", "").toLowerCase();

/** What asks for the name of a variable. */
interface Asked {
  name: string;
  /** Whether a token is a text of that name. */
  isName: (t: Token) => boolean;
  /** Whether something is called on the variable: `paid.add(o)`, not `queue.send(paid)`. */
  isOwner: boolean;
}

/** Whether the text or the word at `i`, in the value that begins at `start`, says that the value is that name, or what the project calls so. */
function saysName(scan: Scan, i: number, start: number, { name, isName }: Asked): boolean {
  const { tokens, parent } = scan;
  const [t, before] = [tokens[i]!, tokens[i - 1]];
  if (t.kind === "word") {
    const text = plain(t.text);
    const isMore = text !== plain(name);
    const bare = text.replace(SUFFIX, "");
    if (isMore && (bare === text || (bare !== plain(name) && bare.replace(MAKES, "") !== plain(name)))) return false;
    const next = tokens[i + 1];
    // `QUEUES.PAID`, `this.queues.paid`, `actions.paid(o)`, but not `order.paid`
    if (isDot(before)) return isOfNames(tokens[i - 2]!.text) || isMark(next, "(");
    // `PAID`, `new PaidEvent(o)`, but not `new Order(o)`, which may be an order
    return isMore ? /^[A-Z]/.test(t.text) || isMark(next, "(") : /^[A-Z]/.test(t.text) && (!/[a-z]/.test(t.text) || !(isMark(next, "(") || isDot(next)));
  }
  if (!isName(t)) return false;
  if (i === start) return true;
  const isEntry = isMark(before, ":") && parent[i] !== -1 && isMark(tokens[parent[i]!], "{");
  if (isEntry ? !IS_NAME.test(tokens[i - 2]!.text) : !["(", ",", "[", "?", ":", "||", "??"].some((m) => isMark(before, m))) return false;
  let open = parent[i]!;
  // `queues["paid"]`, but not `order["paid"]`
  if (isMark(before, "[") && open > start && tokens[open]!.tight && isWord(tokens[open - 1])) return isOfNames(tokens[open - 1]!.text);
  while (open >= start && (!isMark(tokens[open], "(") || calleeOf(scan, open) === null)) open = parent[open]!;
  const callee = open >= start ? calleeOf(scan, open)! : -1;
  // `getQueue("paid")`, `queues.get("paid")`, but not `orders.find("paid")`
  return callee === -1 || !FINDS.test(tokens[callee]!.text) || isOfNames(tokens[callee]!.text) || (isDot(tokens[callee - 1]) && isOfNames(tokens[callee - 2]!.text));
}

/** Whether the value of the variable at `i` is something else than its name, or than what the project calls so: what is loaded, made or taken out of an object. */
function isLoaded(scan: Scan, at: number, asked: Asked): boolean {
  const { tokens, pair } = scan;
  const { sign, isPart } = signOf(scan, at);
  if (sign === -1) return false;
  const start = sign + 1;
  const end = afterValue(scan, start, "js");
  if (isPart) {
    // `const { paid } = this.queues`, `= useActions()`, `= require("./events")`, but not `= order`
    let last = start;
    for (let i = start; i < end; i = tokens[i]!.kind === "open" ? pair[i]! + 1 : i + 1) if (isWord(tokens[i])) last = i;
    return !isOfNames(tokens[last]!.text) && !isWord(tokens[last], "require") && !isWord(tokens[last], "import");
  }
  let isAwaited = false;
  let isSaid = false;
  for (let i = start; i < end; i++) {
    isAwaited ||= isWord(tokens[i], "await");
    isSaid ||= saysName(scan, i, start, asked);
  }
  return !isSaid || (isAwaited && !asked.isOwner);
}

/** Whether a function gets or loads the variable that a name means in a block. */
function isGivenIn(scan: Scan, block: number, asked: Asked): boolean {
  const own = wordsOf(scan, asked.name).filter((i) => madeIn(scan, i) === block || (blockOf(scan, asked.name, i) === block && getsValue(scan, i, i)));
  // The parameters of a function, what a `catch` takes and what a loop gives stand in front of the block.
  return own.some((i) => i < block || isLoaded(scan, i, asked));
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
  const isOwner = isDot(tokens[i + 1]);
  const key = `${block} ${name} ${isOwner}`;
  if (!known.has(key)) known.set(key, isGivenIn(scan, block, { name, isName, isOwner }));
  return known.get(key)!;
}
