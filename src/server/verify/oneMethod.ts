import { METHODS } from "../../shared/locator";
import { argumentsOf, isMark, isWord, readAnnotation, wholeOf, type Scan } from "./codeScan";
import { valueRanges } from "./exportedValues";
import { isBody } from "./fileMethods";
import { functionAt, methodEnd } from "./functionAt";
import { wordsOf } from "./scopes";
import { calleeOf, wordsOf as partsOf } from "./sendCalls";
import { isObject } from "./sentPlaces";
import { closesHead, endsAt, firstOf } from "./statements";
import { isDot } from "./useOrder";

// R510 (2-15): whether a function handles the requests of one method only. A condition about the method that is not read then
// stops none of them on its way: `app.post("/orders", (req) => { if (!csrf.verify(req.method)) return deny(); create(req) })`.

/** The most brackets around a condition, and tokens of a head, that are read. */
const MAX_AROUND = 50;
const MAX_HEAD = 300;

/** Calls that register for more than one method, or keep what they are given for later: `routes.push({ method: "GET", … })`. */
const FOR_MORE = /^(?:all|any|use|on|match|methods|add|map|push|unshift|concat|splice|set|append|assign|freeze|define\w*)$/;
/** Names of what keeps things or asks for them, which is given a function for another reason: `cache.get("/orders", load)`. */
const NO_ROUTER = /(?:cache|client|store|storage|repository|service)$/i;
/** Calls that make a router, which every call of a method on it gives back: `nc().get(run)`. */
const MAKES_ROUTER = /^(?:nc|nextconnect|express|hono|fastify|elysia|koa|\w*router)$/i;
/** Annotations that name a method, and those that hold some, or are for all of them without. */
const OF_METHOD = /^(get|post|put|patch|delete|head|options)(?:mapping)?$/i;
const OF_METHODS = /^(?:all|any|requestmapping|\w*route|\w*methods?|\w*endpoint)$/i;

/** Those with another name: `@HttpPost("/orders")`. */
const LIKE_METHOD = /[a-z_](Get|Post|Put|Patch|Delete|Head|Options)(?:Mapping)?$/;

/** The methods that the tokens name. */
const namedIn = ({ tokens }: Scan, start: number, end: number): string[] => tokens.slice(start, end).filter((t) => t.kind !== "mark" && METHODS.has(t.text.toUpperCase())).map((t) => t.text.toUpperCase());

/** The methods of the entry `method: "GET"` of the object at `open`; none without one. */
function methodsOf(scan: Scan, open: number): string[] {
  const { tokens, pair } = scan;
  for (let i = open + 1; i < pair[open]!; i = tokens[i]!.kind === "open" ? pair[i]! + 1 : i + 1) {
    if (!(isMark(tokens[i - 1], ",") || i === open + 1) || !/^methods?$/i.test(tokens[i]!.text)) continue;
    let end = i + 1;
    while (end < pair[open]! && !isMark(tokens[end], ",")) end = tokens[end]!.kind === "open" ? pair[end]! + 1 : end + 1;
    const named = namedIn(scan, i + 2, end);
    // `Method.GET`, but no `isOpen ? "GET" : OTHER`
    const isPlain = isMark(tokens[i + 1], ":") && tokens.slice(i + 2, end).every((t) => t.kind === "word" || t.kind === "string" || isMark(t, "."));
    return isPlain && named.length === 1 ? named : ["", ""];
  }
  return [];
}

/** The methods that what an annotation with another name is given may be: `"post"`, `"GET,POST"`, `{ post: true }`, `HttpMethod.Post`, `METHOD_POST`, `httpPost("/orders")`, but not the `Post` of a blog. One that is not known is `""`: `WRITE_METHODS`. */
function methodsAmong({ tokens }: Scan, start: number, end: number): string[] {
  const out: string[] = [];
  for (let i = start; i < end; i++) {
    const t = tokens[i]!;
    if (t.kind === "string") {
      // `"GET, POST"` and `"POST /orders"` tell methods, `"same as POST"` tells none.
      const words = t.text.trim().replace(/\s+\/.*$/, "").split(/[\s,|]+/).map((w) => w.toUpperCase());
      if (words.every((w) => METHODS.has(w))) out.push(...words);
      continue;
    }
    if (t.kind !== "word") continue;
    if (/(?:methods?|verbs?)$/i.test(t.text) && t.text === t.text.toUpperCase()) out.push("");
    const isCalled = isMark(tokens[i + 1], "(");
    const isName = /^[A-Z]/.test(t.text) && (t.text === t.text.toUpperCase() || isDot(tokens[i - 1]) || isCalled);
    const own = isName ? (partsOf(t.text).at(-1) ?? "") : isMark(tokens[i + 1], ":") && t.text !== "options" ? t.text : "";
    const like = isCalled ? (OF_METHOD.exec(t.text) ?? LIKE_METHOD.exec(t.text))?.[1] : undefined;
    const last = (like ?? own).toUpperCase();
    if (METHODS.has(last)) out.push(last);
  }
  return out;
}

/** The methods of the annotations of the method of a class whose name is at `i`, in the class at `open`. */
function annotatedWith(scan: Scan, i: number, open: number): string[] {
  const { tokens, pair } = scan;
  let start = i;
  while (start > open + 1 && i - start < MAX_HEAD && !isMark(tokens[start - 1], ";") && !isMark(tokens[start - 1], "}")) start = tokens[start - 1]!.kind === "close" ? pair[start - 1]! : start - 1;
  const out: string[] = [];
  for (let j = start; j < i; j++) {
    const annotation = readAnnotation(scan, j);
    if (annotation === null) continue;
    const own = (OF_METHOD.exec(annotation.name) ?? LIKE_METHOD.exec(annotation.name))?.[1];
    if (own !== undefined) out.push(own.toUpperCase());
    else if (OF_METHODS.test(annotation.name)) {
      const named = annotation.open === -1 ? [] : namedIn(scan, annotation.open + 1, annotation.end - 1);
      out.push(...(named.length === 0 ? [""] : named));
    } else if (annotation.open !== -1) out.push(...methodsAmong(scan, annotation.open + 1, annotation.end - 1));
    j = annotation.end - 1;
  }
  return out;
}

/** The index of the name of the method whose body is at `body`; -1 when it is none. */
function nameOf(scan: Scan, body: number): number {
  const { tokens, pair, parent } = scan;
  for (let i = body - 1, n = 0; i > parent[body]! && n < MAX_HEAD && !isMark(tokens[i], ";"); i--, n++) {
    if (tokens[i]!.kind === "close") i = pair[i]!;
    else if (methodEnd(scan, i) === pair[body]) return i;
  }
  return -1;
}

/** Whether the function around the token at `i` is the one that the file exports for the method, and is used for nothing else. */
function isExportedFor(scan: Scan, i: number, method: string): boolean {
  const { tokens, parent } = scan;
  const [name, other] = wordsOf(scan, method);
  if (name === undefined || other !== undefined || parent[name] !== -1) return false;
  if (isWord(tokens[name - 1], "const") && isWord(tokens[name - 2], "export")) return valueRanges(scan, method).some((v) => i >= v.start && i < v.end);
  if (!isWord(tokens[name - 1], "function")) return false;
  const first = isWord(tokens[name - 2], "async") ? name - 3 : name - 2;
  return isWord(tokens[first], "export") && functionAt(scan, name - 1)?.body === i;
}

/** Whether what holds the function at `i`, in the bracket around it, gives it a name, too: `app.get("/orders", h = (req) => …)`. */
function isAlsoNamed({ tokens, pair, parent }: Scan, i: number): boolean {
  for (let j = i - 1, n = 0; j > parent[i]! && !isMark(tokens[j], ","); j = (tokens[j]!.kind === "close" ? pair[j]! : j) - 1) if (isMark(tokens[j], "=") || ++n > MAX_HEAD) return true;
  return false;
}

/** Whether a call with the name of a method, whose arguments are in the bracket at `open`, may register the function that `at` stands in: `get("/orders", run)`, `get(run)`, not `cache.get("orders", run)`. */
function isRoute(scan: Scan, open: number, at: number): boolean {
  const first = argumentsOf(scan, open)[0]!;
  const token = scan.tokens[first.start]!;
  return at < first.end || (token.kind === "string" && /^(?:\/|\*|\$\{)/.test(wholeOf(token)));
}

/**
 * Whether the call of the name at `callee` is a statement by itself, so that nothing keeps what it gives: not `const run = app.get(…)`,
 * `routes = [route({ … })]`. Of `new Hono().get(…)`, `nc().get(…)` what is kept is the router, but not of `route("/orders").get(…)`.
 */
function standsAlone(scan: Scan, callee: number): boolean {
  const { tokens } = scan;
  let start = firstOf(scan, callee);
  if (start !== callee && METHODS.has(tokens[callee]!.text.toUpperCase()) && isMark(tokens[start + 1], "(") && (isWord(tokens[start - 1], "new") || MAKES_ROUTER.test(tokens[start]!.text))) return true;
  if (isWord(tokens[start - 1], "await")) start--;
  return start === 0 || isMark(tokens[start - 1], ";") || isMark(tokens[start - 1], "{") || endsAt(scan, start, "js") || closesHead(scan, start - 1);
}

/** The answers of a file by the method and the body of the function. */
const files = new WeakMap<Scan, Map<string, boolean>>();

/** Whether the code at `i` stands in a function that is written where it is registered for this method only. `start` is the first token of the start point. */
export function isForOne(scan: Scan, i: number, start: number, method: string): boolean {
  const { tokens, parent } = scan;
  /** The outermost body of a function around it. */
  let body = -1;
  let n = 0;
  for (let open = parent[i]!; open >= start && open !== -1; open = parent[open]!) {
    if (++n > MAX_AROUND) return false;
    if (isMark(tokens[open], "{") && isBody(scan, open) && !closesHead(scan, open - 1)) body = open;
  }
  if (body === -1) return false;
  const known = files.get(scan) ?? new Map<string, boolean>();
  files.set(scan, known);
  const key = `${body} ${method}`;
  if (!known.has(key)) known.set(key, isBodyForOne(scan, body, method));
  return known.get(key)!;
}

/** The same for the function whose body is at `body`. */
function isBodyForOne(scan: Scan, body: number, method: string): boolean {
  const { tokens, parent } = scan;
  const methods: string[] = [];
  /** Whether a call takes what holds it, and nothing is kept that may be registered again: `const route = { method: "GET", … }`, `const run = app.get(…)`. */
  let isTaken = false;
  let at = body;
  let n = 0;
  for (; parent[at] !== -1; at = parent[at]!) {
    const open = parent[at]!;
    // What stands in a block, or in a class, is a statement of it.
    if (isMark(tokens[open], "{") && (isBody(scan, open) || !isObject(scan, open))) break;
    if (++n > MAX_AROUND || isAlsoNamed(scan, at)) return false;
    if (isMark(tokens[open], "(")) {
      const callee = calleeOf(scan, open);
      if (callee !== null) isTaken = standsAlone(scan, callee);
      if (callee === null || !isDot(tokens[callee - 1])) continue;
      const name = tokens[callee]!.text;
      if (FOR_MORE.test(name) || NO_ROUTER.test(tokens[callee - 2]!.text)) return false;
      if (METHODS.has(name.toUpperCase())) methods.push(isRoute(scan, open, at) ? name.toUpperCase() : "");
    } else if (isMark(tokens[open], "{")) methods.push(...methodsOf(scan, open));
  }
  if (methods.length > 0) return isTaken && methods.every((m) => m === method);
  if (parent[at] === -1) return isExportedFor(scan, at, method);
  const name = at === body ? nameOf(scan, body) : -1;
  // `this["handle"](req)`, `call(this, "handle", req)`
  if (name === -1 || wordsOf(scan, tokens[name]!.text).length !== 1 || tokens.some((t) => t.kind === "string" && t.text === tokens[name]!.text)) return false;
  const annotated = annotatedWith(scan, name, parent[body]!);
  return annotated.length > 0 && annotated.every((m) => m === method);
}
