import { argumentsOf, isMark, isWord, type Scan } from "./codeScan";
import { firstOf } from "./statements";
import { functionAt } from "./functionAt";
import { calleeOf, entriesOf, wordsOf } from "./sendCalls";
import { isDot } from "./useOrder";

// R414 (R-1): where a name or an address stands in the code that sends it. A name is the first argument of a call that says
// that it sends, or the value of a key for the name of a message; an address is no part of the data. Any other place is none.

/** Calls that only write down what they are given. */
export const WRITES = new Set(["stringify", "String", "format", "encode", "encodeURI", "encodeURIComponent"]);

/** Verbs that say that a call sends: `emit`, `publishEvent`, `safeEmit`. */
const SENDS = new Set(["emit", "publish", "send", "dispatch", "enqueue", "produce", "trigger", "broadcast", "notify", "fire", "raise", "commit", "invoke", "signal"]);
/** Words in front of such a verb with which it does not: `onSend`, `useDispatch`. */
const NO_SEND = new Set(["on", "once", "off", "is", "has", "can", "should", "get", "set", "use", "wait", "before", "after", "handle", "remove", "cancel", "clear", "mock", "expect", "register", "listen", "create", "make", "build", "validate", "assert", "count"]);
/** Verbs that send what they give to a queue: `queue.add("paid", o)`, `addJob("paid")`. */
const PUTS = new Set(["add", "push", "put", "post", "start", "schedule", "queue"]);
const SENT_THINGS = /^(?:job|task|event|message|command|action|workflow|notification)s?$/;
const QUEUES = /queue|bus|jobs?$|tasks?$|producer|publisher|emitter|broker|topic|channel|stream|scheduler|events?$/i;
const RESPONSES = new Set(["res", "response", "reply"]);

/** Keys for the name of a message, and those that say it also in an object that no call takes. */
const NAME_KEYS = /^(?:type|action|event|events?Name|eventType|name|topic|queue|queueName|queueUrl|channel|job|jobName|pattern|subject|routingKey|routing_key|exchange|cmd|command|kind|detailType|DetailType|TopicArn|QueueUrl|key)$/;
const KEPT_KEYS = /^(?:type|action|event|events?Name|eventType|topic|jobName|pattern|subject|routingKey|routing_key|cmd|command|detailType|DetailType)$/;
const ADDRESS_KEYS = /^(?:url|uri|path|pathname|route|endpoint|to|href|src|action|baseURL)$/;
/** Keys for what a message or a request carries, and for what is looked for. */
const DATA_KEYS = /^(?:data|body|json|payload|params|query|headers|form|variables|where|filter|state|meta|metadata|props)$/;
/** Calls that measure. */
const MEASURES = /^(?:start(?:Active)?Span|increment|decrement|gauge|histogram|timing|track|record\w*)$/;

/** Whether the `{` at `open` is an object, and no block of statements. */
export function isObject({ tokens }: Scan, open: number): boolean {
  const before = tokens[open - 1];
  return before === undefined || before.kind === "open" || [",", ":", "=", "?", "&&", "||", "??", "."].some((m) => isMark(before, m)) || isWord(before, "return") || isWord(before, "default");
}

interface Part {
  key: string | null;
  start: number;
  end: number;
}

/** R515: the entries of an object, or the arguments of a call, by its bracket: each is parted once, however many names are in it. */
const files = new WeakMap<Scan, Map<number, Part[]>>();

function partsOf(scan: Scan, open: number): Part[] {
  const known = files.get(scan) ?? new Map<number, Part[]>();
  files.set(scan, known);
  const parts = known.get(open) ?? (isMark(scan.tokens[open], "{") ? entriesOf(scan, open) : argumentsOf(scan, open).map((a) => ({ key: null, ...a })));
  known.set(open, parts);
  return parts;
}

/** The index of the part that holds the token at `at`; -1 for none. */
function partAt(parts: Part[], at: number): number {
  let [low, high] = [0, parts.length];
  while (low < high) {
    const mid = (low + high) >> 1;
    if (parts[mid]!.end <= at) low = mid + 1;
    else high = mid;
  }
  return low < parts.length && at >= parts[low]!.start ? low : -1;
}

/** The key of the entry that holds the token at `at` in the object at `open`; null for one without a key, undefined for none: a key itself. */
function keyOf(scan: Scan, open: number, at: number): string | null | undefined {
  const parts = partsOf(scan, open);
  return parts[partAt(parts, at)]?.key;
}

/** Whether the call at `callee` says that it sends what it is given. */
function isSending(scan: Scan, callee: number, count: number): boolean {
  const { tokens } = scan;
  const name = tokens[callee]!.text;
  const start = firstOf(scan, callee);
  // `new CustomEvent("paid")`
  if (isWord(tokens[start - 1], "new")) return /Event$/.test(name);
  if (start >= 0 && RESPONSES.has(tokens[start]!.text)) return false;
  const words = wordsOf(name);
  const [first = "", second] = words;
  if (SENDS.has(first) || (SENDS.has(words.at(-1) ?? "") && !NO_SEND.has(first))) return true;
  if (!PUTS.has(first) || words.length > 2 || (second !== undefined && !SENT_THINGS.test(second))) return false;
  return count > 1 || second !== undefined || (isDot(tokens[callee - 1]) && QUEUES.test(tokens[callee - 2]?.text ?? ""));
}

/** Whether the argument `own` of the call at `callee` is the name of what it sends. */
function isNameArgument(scan: Scan, callee: number, open: number, own: number): boolean {
  const { tokens } = scan;
  const args = partsOf(scan, open);
  if (!isSending(scan, callee, args.length)) return false;
  if (own === 0) return true;
  if (own !== 1) return false;
  // `channel.publish("orders", "paid", data)`: an exchange and a routing key.
  if (isDot(tokens[callee - 1])) return tokens[callee]!.text === "publish" && args.length > 2;
  // `publishEvent(client, "paid")`, but not `emit("joined", "paid")` or `emit(JOINED, "paid")`.
  return args[0]!.end === args[0]!.start + 1 && isWord(tokens[args[0]!.start]) && !/^[A-Z_\d]+$/.test(tokens[args[0]!.start]!.text);
}

/** Whether the name at `i` stands where the code sends it. */
export function isNameSent(scan: Scan, i: number): boolean {
  const { tokens, parent } = scan;
  // `queues.paid.add(o)`
  if (tokens[i]!.kind === "word" && isDot(tokens[i + 1]) && isWord(tokens[i + 2]) && isMark(tokens[i + 3], "(")) {
    const [verb = ""] = wordsOf(tokens[i + 2]!.text);
    if (SENDS.has(verb) || PUTS.has(verb)) return true;
  }
  let key: string | null = null;
  for (let at = i, open = parent[i]!; open !== -1; at = open, open = parent[open]!) {
    if (isMark(tokens[open], "[")) continue;
    if (isMark(tokens[open], "{")) {
      if (!isObject(scan, open)) break;
      const own = keyOf(scan, open, at);
      if (key === null) {
        if (own == null || !NAME_KEYS.test(own)) return false;
        key = own;
      } else if (own != null && /^(?:where|filter|query|headers|params)$/.test(own)) return false;
      continue;
    }
    const callee = calleeOf(scan, open);
    if (callee === null || WRITES.has(tokens[callee]!.text)) continue;
    const args = partsOf(scan, open);
    const own = partAt(args, at);
    if (own === -1 || functionAt(scan, args[own]!.start) !== null) break;
    return key !== null ? !/Error$/.test(tokens[callee]!.text) : isNameArgument(scan, callee, open, own);
  }
  return key !== null && KEPT_KEYS.test(key);
}

/** Whether the address at `i` may be the one that a request goes to: no part of its data, of an error or of a measure. */
export function isAddressSent(scan: Scan, i: number): boolean {
  const { tokens, parent } = scan;
  let isKeyed = false;
  for (let at = i, open = parent[i]!; open !== -1; at = open, open = parent[open]!) {
    if (isMark(tokens[open], "[")) continue;
    if (isMark(tokens[open], "{")) {
      if (!isObject(scan, open)) return true;
      const own = keyOf(scan, open, at);
      if (own != null && (DATA_KEYS.test(own) || (!isKeyed && !ADDRESS_KEYS.test(own)))) return false;
      isKeyed ||= own != null;
      continue;
    }
    const callee = calleeOf(scan, open);
    if (callee === null || WRITES.has(tokens[callee]!.text)) continue;
    const args = partsOf(scan, open);
    const own = partAt(args, at);
    if (own === -1 || functionAt(scan, args[own]!.start) !== null) return true;
    return !/Error$/.test(tokens[callee]!.text) && !MEASURES.test(tokens[callee]!.text);
  }
  return true;
}

/** Words of a call that takes a request as a text: `octokit.request("POST /orders")`. */
const TAKES_REQUEST = new Set(["fetch", "request", "send", "call", "ajax", "axios", "http", "api"]);

/** Whether the string at `i`, which has a method and an address, is given to a call that sends it. */
export function isRequestText(scan: Scan, i: number, text: string): boolean {
  const { tokens, parent } = scan;
  const callee = parent[i] !== -1 && isMark(tokens[parent[i]!], "(") ? calleeOf(scan, parent[i]!) : null;
  return callee !== null && /^\s*[A-Za-z]+\s+\S+\s*$/.test(text) && wordsOf(tokens[callee]!.text).some((w) => TAKES_REQUEST.has(w));
}
