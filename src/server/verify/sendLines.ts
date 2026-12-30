import { containsNeedle, METHODS, stringHolds, type Needle } from "../../shared/locator";
import { argumentsOf, firstTokenAt, isMark, isWord, languageOf, scanFile, wholeOf, type Scan } from "./codeScan";
import { subjectOf } from "./conditions";
import { functionAt } from "./functionAt";
import { isReceived } from "./receivedValues";
import { stripDot } from "./sanitize";
import { calleeOf, entriesOf, ownersOf, SENDS, URL_KEYS } from "./sendCalls";
import { isAddressSent, isNameSent, isObject, isRequestText, WRITES } from "./sentPlaces";
import { isDot } from "./useOrder";

// R414 (R-1): whether a line that holds the strings of a send is one that sends, as far as its code tells.

/** Calls that ask a value for a text. */
const ASKS = /^(?:startsWith|endsWith|includes|contains|has|indexOf|lastIndexOf|equals\w*|match|test)$/;
/** Calls that listen for a name, or stop to. */
const LISTENS = /^(?:on|once|off|(?:add|remove|prepend)\w*Listener|(?:un)?subscribe|consume|process|handle)$/;
const LOGS = /^(?:log|info|warn|error|debug|trace|verbose|fatal|print|println|printf)$/;
const LOG_ALONE = /^(?:log|debug|trace|print|println|printf)$/;
const LOGGER = /(?:log|logger|console)$/i;
/** Words in front of a bracket of a condition or a loop. */
const HEADS = ["if", "while", "switch", "for"];
const METHOD_KEYS = new Set(["method", "verb", "httpMethod"]);
/** Attributes of an element that hold an address. */
const ADDRESS_ATTRIBUTES = new Set(["action", "href", "src", "url", "formAction"]);
/** The most tokens on either side of an attribute in which the others of its element are read. */
const MAX_ATTRIBUTES = 200;
/** The most places of a name or an address on a line that are read (R366). */
const MAX_PLACES = 200;

/** Whether the name at `i` is only compared, asked for, written to a log or listened for. */
function isOnlyNamed(scan: Scan, i: number): boolean {
  const { tokens, parent } = scan;
  if (subjectOf(scan, i) !== null || isWord(tokens[i - 1], "case")) return true;
  for (let open = parent[i]!; open !== -1; open = parent[open]!) {
    if (isMark(tokens[open], "{") && !isObject(scan, open)) return false;
    const callee = isMark(tokens[open], "(") ? calleeOf(scan, open) : null;
    if (callee === null) continue;
    const name = tokens[callee]!.text;
    if (WRITES.has(name)) continue;
    const owner = isDot(tokens[callee - 1]) ? (tokens[callee - 2]?.text ?? "") : null;
    if (owner === null ? LOG_ALONE.test(name) : LOGS.test(name) && LOGGER.test(owner)) return true;
    return owner !== null && (ASKS.test(name) || LISTENS.test(name));
  }
  return false;
}

/** The methods that the tokens between `start` and `end` name: `"POST"`, `Method.POST`, `a ? "PUT" : "POST"`. */
function methodsIn({ tokens }: Scan, start: number, end: number): string[] {
  const out: string[] = [];
  for (let i = start; i < end; i++) if ((tokens[i]!.kind === "string" || isDot(tokens[i - 1])) && METHODS.has(tokens[i]!.text.toUpperCase())) out.push(tokens[i]!.text.toUpperCase());
  return out;
}

/** Whether the options at `open` say that it is this method; null when it is not known, undefined when they say nothing of it. */
function saysOf(scan: Scan, open: number, method: string, isRequest: boolean): boolean | null | undefined {
  for (const e of entriesOf(scan, open)) {
    const key = e.key ?? (e.end === e.start + 1 ? scan.tokens[e.start]!.text : "");
    // `type` is the method only beside an address: `$.ajax({ type: "POST", url: "/orders" })`.
    if (!METHOD_KEYS.has(key) && !(isRequest && key === "type")) continue;
    const given = e.key === null ? [] : methodsIn(scan, e.start, e.end);
    if (given.length === 0 && key === "type") continue;
    return given.length === 0 ? null : given.includes(method);
  }
  return undefined;
}

/** The method that the other attributes of an element say: `<form method="post" action="/orders">`; undefined when the string at `i` is the address of none. */
function saysOfAttributes(scan: Scan, i: number, method: string): boolean | undefined {
  const { tokens, parent } = scan;
  if (!isMark(tokens[i - 1], "=") || !isWord(tokens[i - 2]) || !ADDRESS_ATTRIBUTES.has(tokens[i - 2]!.text) || ["const", "let", "var"].some((w) => isWord(tokens[i - 3], w)) || isDot(tokens[i - 3])) return undefined;
  for (const step of [-1, 1]) {
    for (let j = i + step, n = 0; tokens[j] !== undefined && !isMark(tokens[j], "<") && !isMark(tokens[j], ">") && !isMark(tokens[j], ";"); j += step, n++) {
      if (parent[j] === parent[i] && /^(?:form)?method$/i.test(tokens[j]!.text) && isMark(tokens[j + 1], "=") && tokens[j + 2]?.kind === "string") return tokens[j + 2]!.text.toUpperCase() === method;
      // Behind them the method may still be said.
      if (n === MAX_ATTRIBUTES) return false;
    }
  }
  return method === "GET";
}

/** Whether the calls behind the one that closes at `close` say the method: `wretch("/orders").post(o)`. */
function saysBehind(scan: Scan, close: number, method: string): boolean | undefined {
  const { tokens, pair } = scan;
  for (let i = close + 1; isDot(tokens[i]) && isWord(tokens[i + 1]) && isMark(tokens[i + 2], "("); i = pair[i + 2]! + 1) {
    const name = tokens[i + 1]!.text;
    if (METHODS.has(name.toUpperCase())) return name.toUpperCase() === method;
    const given = METHOD_KEYS.has(name) ? methodsIn(scan, i + 3, pair[i + 2]!) : [];
    if (given.length > 0) return given.includes(method);
  }
  return undefined;
}

/** The name of the call at `open`, also for `api["post"](`. */
function nameOf(scan: Scan, open: number): { name: string; isMember: boolean } | null {
  const { tokens } = scan;
  if (isMark(tokens[open - 1], "]") && tokens[open - 2]?.kind === "string" && isMark(tokens[open - 3], "[")) return { name: tokens[open - 2]!.text, isMember: true };
  const callee = calleeOf(scan, open);
  return callee === null ? null : { name: tokens[callee]!.text, isMember: ownersOf(scan, callee)?.owners.length !== 0 };
}

/** Whether the code around the address at `i` sends with the method; null when it does not tell. */
function sendsWith(scan: Scan, i: number, method: string): boolean | null {
  const { tokens, pair, parent } = scan;
  if (containsNeedle(`"${wholeOf(tokens[i]!).replaceAll('"', " ")}"`, { text: method, kind: "method" })) return isRequestText(scan, i, wholeOf(tokens[i]!));
  const attributes = saysOfAttributes(scan, i, method);
  if (attributes !== undefined) return attributes;
  /** The key of the object in the arguments that holds the address. */
  let key: string | null = null;
  for (let at = i, open = parent[i]!; open !== -1; at = open, open = parent[open]!) {
    if (isMark(tokens[open], "[")) continue;
    if (isMark(tokens[open], "{")) {
      if (!isObject(scan, open)) return null;
      const said = saysOf(scan, open, method, true);
      if (said !== undefined) return said;
      key = entriesOf(scan, open).find((e) => at >= e.start && at < e.end)?.key ?? null;
      continue;
    }
    const call = nameOf(scan, open);
    if (call === null) {
      if (HEADS.some((w) => isWord(tokens[open - 1], w))) return null;
      continue;
    }
    const args = argumentsOf(scan, open);
    const own = args.findIndex((a) => at >= a.start && at < a.end);
    if (own === -1 || functionAt(scan, args[own]!.start) !== null) return null;
    const name = call.name.toUpperCase();
    // `api.post("/log", { path: "/orders" })`: behind the address there is only data.
    if (METHODS.has(name)) return name === method && (key === null || URL_KEYS.has(key) || key === "path") && (own === 0 || (!call.isMember && key === null));
    const given = args.flatMap((a, n) => (n === own || a.end - a.start > 3 ? [] : methodsIn(scan, a.start, a.end)));
    if (given.length > 0) return given.includes(method);
    for (const [n, a] of args.entries()) {
      const said = n !== own && isMark(tokens[a.start], "{") ? saysOf(scan, a.start, method, false) : undefined;
      if (said !== undefined) return said;
    }
    const behind = saysBehind(scan, pair[open]!, method);
    if (behind !== undefined) return behind;
    if (SENDS.has(call.name)) return method === "GET";
    key = null;
  }
  return null;
}

/** Whether the word at `i` is a name of one or more words: `paid`, `Events.order.paid`. */
function isNameAt({ tokens }: Scan, i: number, name: string): boolean {
  const words = name.split(".");
  return words.every((w, n) => isWord(tokens[i - 2 * (words.length - 1 - n)], w) && (n === 0 || isDot(tokens[i - 2 * (words.length - n) + 1])));
}

/** R414: whether a line that holds the needles of a send (R114) may be the one that sends. Only what the code says for sure is left out where it is not read, and for GET, which a call need not name. */
export function sendsOnLine(path: string, lines: string[], line: number, needles: Needle[]): boolean {
  const own = needles.find((n) => n.kind !== "method");
  const scan = languageOf(stripDot(path)) === "js" ? scanFile(path, lines) : null;
  if (own === undefined || scan === null) return true;
  const { tokens } = scan;
  const at: number[] = [];
  const collect = (isIt: (i: number) => boolean): void => {
    for (let i = firstTokenAt(tokens, line); tokens[i]?.line === line && at.length < MAX_PLACES; i++) if (isIt(i)) at.push(i);
  };
  collect((i) => tokens[i]!.kind === "string" && stringHolds(wholeOf(tokens[i]!), own));
  // Beside a text of the name, a word of it is what the code gives the data: `socket.on("paid", (paid) => queue.send(paid))`.
  // R502: also what a function gets or loads by itself is none.
  if (at.length === 0 && own.kind === "key") collect((i) => isNameAt(scan, i, own.text) && !isReceived(scan, i, (t) => t.kind === "string" && stringHolds(wholeOf(t), own)));
  const method = needles.find((n) => n.kind === "method")?.text.toUpperCase();
  return at.some((i) => {
    if (isOnlyNamed(scan, i)) return false;
    if (own.kind !== "path") return isNameSent(scan, i);
    if (!isAddressSent(scan, i)) return false;
    const said = sendsWith(scan, i, method ?? "GET");
    return method === undefined ? said !== false : said === true;
  });
}
