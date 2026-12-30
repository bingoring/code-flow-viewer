import { afterTypes, argumentsOf, isMark, isWord, type Scan, type Token } from "./codeScan";
import { functionAt } from "./functionAt";
import { takes } from "./inlineParameters";
import { blockOf, madeIn, placesIn } from "./scopes";
import { calleeOf, wordsOf as partsOf } from "./sendCalls";
import { afterValue } from "./statementReader";
import { closesHead, endsAt } from "./statements";
import { isDot } from "./useOrder";
import { sidesOf, type Range } from "./valueSides";
import { getsValue } from "./variables";

// R502 (2-15): whether a word means what a function gets or loads, and is not a name that the project gives something:
// `(paid) => queue.send(paid)`, `const paid = await load(id); queue.send(paid)`.

const DECLARES = ["const", "let", "var"];
/** What a name is of: `createEvent("paid")`, `new Queue("paid")`. */
const NAMED = ["event", "action", "queue", "topic", "channel", "job", "task", "command", "signal"];
const ONE = new Set(NAMED);
const MANY = new Set(NAMED.map((w) => `${w}s`));
/** Words behind those: `EventType.PAID`, `queueNames.paid`. */
const OF_NAMES = new Set(["type", "name", "key", "types", "names", "keys"]);
/** Calls that look for what a text describes: `findEvent("paid")`. */
const FINDS = new Set(["find", "load", "fetch", "query", "select", "read", "filter", "list", "search", "where", "count", "pick", "is", "has"]);
/** Keys whose value is the name of an object: `new Queue({ name: "paid" })`. */
const IS_NAME = /^(?:name|type|kind|\w*(?:event|action|queue|topic|job|task|command)(?:Name|Type|Url)?)$/i;
/** The most values in one another that are read. */
const MAX_DEPTH = 20;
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
      if (closesHead(scan, j - 1) && ((n += j - pair[j - 1]!) > MAX_TOKENS || holds(pair[j - 1]!, j))) return true;
      j = tokens[j - 1]!.kind === "close" && pair[j - 1] !== -1 ? pair[j - 1]! : j - 1;
      const fn = isMark(tokens[j], "(") || isMark(tokens[j + 1], "=>") ? functionAt(scan, j) : null;
      if (fn === null || fn.body > at || isMark(tokens[fn.body], "{")) continue;
      if ((n += fn.body - fn.open) > MAX_TOKENS) return true;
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

/** What asks for the name of a variable. */
interface Asked {
  name: string;
  /** Whether a token is a text of that name. */
  isName: (t: Token) => boolean;
  /** Whether something is called on the variable: `paid.add(o)`, not `queue.send(paid)`. */
  isOwner: boolean;
}

/** Whether a name is that of an object whose members are names: `this.queues`, `Events`, `queueNames`. */
function holdsNames(name: string): boolean {
  const words = partsOf(name);
  const last = words.at(-1) ?? "";
  return MANY.has(last) || (OF_NAMES.has(last) && last.endsWith("s") && [ONE, MANY].some((s) => s.has(words.at(-2) ?? "")));
}

/** Whether that is a constant of an enum: `EventType.PAID`, `Queue.Paid`, not `event.paid`. */
function isMemberOfNames(owner: string, member: string): boolean {
  const words = partsOf(owner).filter((w) => !OF_NAMES.has(w));
  return holdsNames(owner) || (/^[A-Z]/.test(owner) && /^[A-Z]/.test(member) && ONE.has(words.at(-1) ?? ""));
}

/** Whether a value is a chain of members and calls from its beginning to its end: `this.queues.get("paid")`, `new Queue("paid")`. */
function isChain({ tokens, pair }: Scan, { start, end }: Range): boolean {
  let i = afterTypes(tokens, start);
  if (isWord(tokens[i], "new")) i++;
  // `(await import("./shop")).actions`
  if (!isWord(tokens[i]) && !isMark(tokens[i], "(")) return false;
  for (i = isWord(tokens[i]) ? i + 1 : pair[i]! + 1; i < end; ) {
    // `this.config!.queues`, `useQueues<Shop>()`
    if (isMark(tokens[i], "!") && (i + 1 === end || isDot(tokens[i + 1]) || tokens[i + 1]!.kind === "open")) i++;
    else if (isDot(tokens[i])) i += isMark(tokens[i + 1], "#") ? 3 : isWord(tokens[i + 1]) ? 2 : 1;
    else if (isMark(tokens[i], "(") || (isMark(tokens[i], "[") && tokens[i]!.tight)) i = pair[i]! + 1;
    else if (isMark(tokens[i], "<") && isMark(tokens[afterTypes(tokens, i)], "(")) i = afterTypes(tokens, i);
    else return false;
  }
  return i === end;
}

/** Whether a value says by itself that it is the name, or what the project calls so. Only the places that are known to say it count: a text, a constant, a member of what holds names, and what makes or gives one by its name. */
function saysName(scan: Scan, value: Range, asked: Asked, depth = 0): boolean {
  const { tokens, pair } = scan;
  if (depth > MAX_DEPTH) return false;
  const name = partsOf(asked.name).join("");
  const isSame = (word: string): boolean => partsOf(word).join("") === name;
  return sidesOf(scan, value).some(({ start, end }) => {
    const [first, last] = [tokens[start]!, tokens[end - 1]!];
    if (end === start + 1) {
      if (first.kind === "string") return asked.isName(first);
      // `PAID`, `PAID_EVENT`
      const words = partsOf(first.text);
      return /^[A-Z][A-Z0-9_]*$/.test(first.text) && (isSame(first.text) || (ONE.has(words.at(-1)!) && words.slice(0, -1).join("") === name));
    }
    if (isMark(first, "{")) return pair[start] === end - 1 && argumentsOf(scan, start).some((e) => IS_NAME.test(tokens[e.start]!.text) && isMark(tokens[e.start + 1], ":") && saysName(scan, { start: e.start + 2, end: e.end }, asked, depth + 1));
    if (!isChain(scan, { start, end })) return false;
    if (isWord(last)) return isWord(tokens[end - 3]) && isSame(last.text) && isMemberOfNames(tokens[end - 3]!.text, last.text);
    const open = pair[end - 1]!;
    // `queues["paid"]`
    if (isMark(last, "]")) return isWord(tokens[open - 1]) && holdsNames(tokens[open - 1]!.text) && saysName(scan, { start: open + 1, end: end - 1 }, asked, depth + 1);
    const callee = isMark(last, ")") ? calleeOf(scan, open) : null;
    if (callee === null) return false;
    // `getQueue("paid")`, `queues.get("paid")`, but not `orders.find("paid")`, `events.filter({ type: "paid" })`
    const words = partsOf(tokens[callee]!.text);
    const isMade = ONE.has(words.at(-1) ?? "") && !FINDS.has(words[0]!);
    const isGot = isWord(tokens[callee], "get") && isWord(tokens[callee - 2]) && holdsNames(tokens[callee - 2]!.text);
    return (isMade || isGot) && argumentsOf(scan, open).some((a) => saysName(scan, a, asked, depth + 1));
  });
}

/** Whether what a variable is taken out of holds names: `const { paid } = this.queues`, `= useActions()`, `= require("./events")`. */
function isTakenOfNames(scan: Scan, value: Range): boolean {
  const { tokens, pair } = scan;
  // `this.queues ?? {}`, `isNew ? this.queues : null`, `config && config.queues`
  const isNone = ({ start, end }: Range): boolean => (isMark(tokens[start], "{") && end === start + 2) || (end === start + 1 && (isWord(tokens[start], "null") || isWord(tokens[start], "undefined"))) || isMark(tokens[end], "&&");
  const sides = sidesOf(scan, value).filter((s) => !isNone(s));
  return sides.length > 0 && sides.every(({ start, end }) => {
    if (!isChain(scan, { start, end })) return false;
    const last = isMark(tokens[end - 1], ")") ? calleeOf(scan, pair[end - 1]!) : end - 1;
    if (last === null || !isWord(tokens[last])) return false;
    if (last < end - 1 && (isWord(tokens[last], "require") || isWord(tokens[last], "import"))) return true;
    return holdsNames(tokens[last]!.text) && !isWord(tokens[start - 1], "await");
  });
}

/** Whether the value of the variable at `i` is something else than its name, or than what the project calls so: what is loaded, made or taken out of an object. */
function isLoaded(scan: Scan, at: number, asked: Asked): boolean {
  const { tokens, pair, parent } = scan;
  const { sign, isPart } = signOf(scan, at);
  if (sign === -1) return false;
  const value = { start: sign + 1, end: afterValue(scan, sign + 1, "js") };
  // `{ data: { paid } }` and `[paid]` are none of the names.
  if (isPart) return !(isMark(tokens[parent[at]!], "{") && pair[parent[at]!] === sign - 1 && isTakenOfNames(scan, value));
  const isAwaited = tokens.slice(value.start, value.end).some((t) => isWord(t, "await"));
  return !saysName(scan, value, asked) || (isAwaited && !asked.isOwner);
}

/** Whether a function gets or loads the variable that a name means in a block. */
function isGivenIn(scan: Scan, block: number, asked: Asked): boolean {
  const own = placesIn(scan, asked.name, block).filter((i) => madeIn(scan, i) === block || getsValue(scan, i, i));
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
