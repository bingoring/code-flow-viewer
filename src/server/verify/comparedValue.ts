import { METHODS } from "../../shared/locator";
import { isMark, isWord, type Language, type Scan, type Token } from "./codeScan";
import { asksList, chainTo, headOf, knownFrom, subjectOf, textBetween, type Known } from "./conditions";
import { listAt, valueOf } from "./knownLists";
import { blockOf, isMember, madeIn, placesIn } from "./scopes";
import { calleeOf, wordsOf } from "./sendCalls";
import { afterValue } from "./statementReader";
import { firstOf } from "./statements";
import { isDot } from "./useOrder";
import { chosenAt, sidesOf, type Range } from "./valueSides";

// R416 (R-1): the value whose name decides what runs: the method of a request, the action of a message. The conditions of a
// step are read for it, and one that says something of it without being read is known as such.

/** `req . method`, `method`, `request . getMethod`, `body . _method` */
const IS_METHOD = /(?:^|[ .])(?:get|http|_)?method$/i;
/** One of several values: `override || req.method`. */
const IS_CHOICE = / (?:\|\||&&|\?\??) /;
/** The method of a request, and not that of a payment: `req.method`, `ctx.request.method`. */
const IS_OF_REQUEST = /(?:^| )_?(?:req|request|ctx|context|c|r|e|event|evt|http|this) \. (?:get|http)?method$/i;
const IS_BARE = /^(?:http)?method$/i;
/** Names that hold whether something is so. */
const SAYS_WHETHER = /^(?:is|has|can|should|needs?|was)[A-Z_]/;
/** The most tokens of a value that are read for a name. */
const MAX_VALUE = 200;
/** The most members of a type, or of a chain, that are read. */
const MAX_MEMBERS = 20;

const withoutCall = (text: string): string => text.replace(/ \( \)$/, "");
const lastOf = (text: string): string => text.slice(text.lastIndexOf(" ") + 1);

/** The last call of a text that changes its case. */
const CASE = / to(Lower|Upper)Case \( \)(?!.* to(?:Lower|Upper)Case \( \))/;
/** The most names in a row whose values are read for that: `a` in `const b = a`. */
const MAX_NAMES = 5;
/** Calls that only change how a text is written. */
const CHANGES = / \. (?:toUpperCase|toLowerCase|trim) \( \)$/;

/** Whether one of several values is chosen behind the word at `i`, outside of brackets. */
function choosesBehind(words: string[], i: number): boolean {
  let depth = 0;
  for (const word of words.slice(i)) {
    if (word === "(" || word === "[" || word === "{") depth++;
    else if (word === ")" || word === "]" || word === "}") depth--;
    else if (depth === 0 && ["||", "&&", "??", "?"].includes(word)) return true;
  }
  return false;
}

/**
 * R503: the value that a text reads, without what casts it or changes how it is written: `req . method` for
 * `String((await req.method) as string).toUpperCase()`.
 */
function plainValue(text: string): string {
  let words = text.split(" ");
  // A longer one is none that is read.
  if (words.length > MAX_VALUE) return text;
  for (let before = Infinity; words.length < before; ) {
    before = words.length;
    words = words.join(" ").replace(CHANGES, "").split(" ");
    let depth = 0;
    /** Where the bracket ends that the text begins with. */
    let end = -1;
    for (const [i, word] of words.entries()) {
      if (word === "(" || word === "[" || word === "{") depth++;
      else if ((word === ")" || word === "]" || word === "}") && --depth === 0 && end === -1) end = i;
      if (depth > 0 || i === 0 || (word !== "as" && word !== "satisfies")) continue;
      // `a as string || b` is one of two.
      if (!choosesBehind(words, i)) words = words.slice(0, i);
      break;
    }
    const open = words[0] === "String" && words[1] === "(" ? 1 : words[0] === "(" ? 0 : -1;
    if (open !== -1 && end === words.length - 1 && end > open + 1) words = words.slice(open + 1, -1);
  }
  return withoutCall(words.join(" "));
}

/** Whether a word of a constant is the name of a method, or of the one that is given: `METHOD_POST`, `HttpPost`, `Post`. */
export const namesMethod = (name: string, method?: string): boolean => wordsOf(name).some((w) => (method === undefined ? METHODS.has(w.toUpperCase()) : w.toUpperCase() === method));

/** What a name holds: the value itself, one that may be it (`request.raw.method`, R503), that of something else (`order.method`), one of several of which one may be it (`override || req.method`), or something that it says of it. */
type Held = "same" | "maybe" | "other" | "chosen" | "about";
/** Of two that a block gives a name, the one that counts is the one further behind. */
const COUNTS: Held[] = ["other", "maybe", "chosen", "about", "same"];
/** Whether it may be the value, as something that has one of its own may be. */
const mayBeIt = (held: Held | null): boolean => held === "maybe" || held === "other";

/** A name that a file gives one of these. */
interface Given {
  name: string;
  as: Held;
  /** The bracket of the block that it stands in. */
  block: number;
}

/** What is asked of the names of a file. */
interface Asked {
  /** Stands for it. */
  key: string;
  /** The text of a value without what does not count. */
  plain: (text: string) => string;
  /** What such a text is. */
  heldIn: (plain: string) => "same" | "maybe" | "other" | null;
  /** Whether a token names one: beside it, what may be the value is it. */
  isNamed?: (t: Token) => boolean;
  /** R503: whether something is compared with the token at an index that is one, whatever it is. With it, a value that is chosen says something of the ones that it may be. */
  isCompared?: (i: number) => boolean;
}

/** The names of a file by the value that they are for. */
const files = new WeakMap<Scan, Map<string, Given[]>>();

/** The name in front of the `=` at `i`: `verb` in `const verb: string = `. */
function nameBefore({ tokens, parent }: Scan, i: number): Token | undefined {
  for (let j = i - 1; j > i - 20 && parent[j] === parent[i] && ![";", ",", "=", "=>"].some((m) => isMark(tokens[j], m)); j--) if (["const", "let", "var", "val"].some((w) => isWord(tokens[j], w))) return tokens[j + 1];
  return tokens[i - 1];
}

/** What `plainValue` leaves of the value: `req.method || "GET"` in `(req.method || "GET").toUpperCase()`. */
function plainRange({ tokens, pair }: Scan, { start, end }: Range): Range {
  for (;;) {
    if (isMark(tokens[end - 1], ")") && pair[end - 1] === end - 2 && isDot(tokens[end - 4]) && end - 4 > start && CHANGES.test(` . ${tokens[end - 3]!.text} ( )`)) end -= 4;
    else if (isMark(tokens[start], "(") && pair[start] === end - 1 && end - start > 2) [start, end] = [start + 1, end - 1];
    else if ((isWord(tokens[start], "String") || isWord(tokens[start], "Boolean")) && isMark(tokens[start + 1], "(") && pair[start + 1] === end - 1 && end - start > 3) [start, end] = [start + 2, end - 1];
    else return { start, end };
  }
}

/** Whether the token at `i` is compared with a text that names no method: `method === "email"`. */
function isAskedForOther({ tokens }: Scan, i: number): boolean {
  const isSign = (t: Token | undefined): boolean => ["===", "==", "!==", "!="].some((m) => isMark(t, m));
  const other = isSign(tokens[i + 1]) ? tokens[i + 2] : isSign(tokens[i - 1]) ? tokens[i - 2] : undefined;
  return other?.kind === "string" && /\w/.test(other.text) && !METHODS.has(other.text.toUpperCase());
}

/** Whether a value says something of the one that `isIt` finds in it: a comparison, but not what a call makes of it. */
function saysOf(scan: Scan, { start, end }: Range, name: string, isIt: (i: number) => boolean): boolean {
  const { tokens, pair, parent } = scan;
  /** The bracket around a token, without those that only group: `(override || raw.method) === WRITE`. */
  const around = (i: number): number => {
    let open = parent[i]!;
    while (open >= start && isMark(tokens[open], "(") && calleeOf(scan, open) === null) open = parent[open]!;
    return open;
  };
  const at: number[] = [];
  for (let i = start; i < end; i++) {
    if (isMark(tokens[i], "{") || isMark(tokens[i], "=>") || (isMark(tokens[i], "?") && parent[i] === parent[start])) return false;
    if (isIt(i)) at.push(i);
  }
  return at.some((i) => SAYS_WHETHER.test(name) || around(i) === parent[start] || (parent[i] !== -1 && asksList(tokens, parent[i]!)) || pair[start] === end - 1);
}

/**
 * The names that hold the value: `const verb = req.method`, `const { method: verb } = req`, and those that say something
 * of it: `const isPost = req.method === "POST"`.
 */
function givenIn(scan: Scan, language: Language, { key, plain, heldIn, isNamed, isCompared }: Asked): Given[] {
  const known = files.get(scan) ?? new Map<string, Given[]>();
  files.set(scan, known);
  const before = known.get(key);
  if (before !== undefined) return before;
  const { tokens, pair, parent } = scan;
  const out: Given[] = [];
  const names: Record<Held, Set<string>> = { same: new Set(), maybe: new Set(), other: new Set(), chosen: new Set(), about: new Set() };
  const add = (name: string, as: Held, i: number): void => {
    names[as].add(name);
    out.push({ name, as, block: parent[i]! });
  };
  const held = (text: string): "same" | "maybe" | "other" | null => {
    const value = plain(text);
    return names.same.has(value) ? "same" : (heldIn(value) ?? (names.maybe.has(value) ? "maybe" : names.other.has(value) ? "other" : null));
  };
  /** What `override || req.method` is, or the member of `override ? form : req`: nobody knows which one is chosen. */
  const heldOfSides = (value: Range, member = ""): Held | null => {
    const sides = isCompared === undefined ? [] : sidesOf(scan, value);
    const all = sides.length < 2 ? [] : sides.map((s) => held(textBetween(tokens, s.start, s.end - 1) + member));
    return all.includes("same") ? "about" : all.includes("maybe") ? "chosen" : all.includes("other") ? "other" : null;
  };
  for (let i = 1; i < tokens.length; i++) {
    if (!isMark(tokens[i], "=") || isMark(tokens[i + 1], "{")) continue;
    const start = isWord(tokens[i + 1], "await") ? i + 2 : i + 1;
    const end = afterValue(scan, start, language, MAX_VALUE);
    if (end <= start || end - start > MAX_VALUE) continue;
    const text = textBetween(tokens, start, end - 1);
    if (isMark(tokens[i - 1], "}")) {
      for (let j = pair[i - 1]! + 1; j < i - 1; j++) {
        if (!isMark(tokens[j + 1], ":") || !isWord(tokens[j + 2])) continue;
        const as = heldOfSides({ start, end }, ` . ${tokens[j]!.text}`) ?? held(`${withoutCall(text)} . ${tokens[j]!.text}`);
        if (as !== null) add(tokens[j + 2]!.text, as, i);
      }
      continue;
    }
    const name = nameBefore(scan, i);
    if (!isWord(name)) continue;
    const as = held(text) ?? heldOfSides(plainRange(scan, { start, end }));
    const isSaid = (j: number): boolean => {
      if (tokens[j]!.kind !== "word") return isCompared?.(j) === true;
      const chain = chainTo(scan, j);
      const said = held(chain);
      if (said === "same" || (mayBeIt(said) && isNamed !== undefined && tokens.slice(start, end).some(isNamed))) return true;
      // `(override || raw.method) === WRITE`, `(raw ?? order).method === WRITE`
      if (isCompared !== undefined && ((said === "maybe" && chosenAt(scan, j, start) !== null) || (IS_CHOICE.test(chain) && IS_METHOD.test(chain)))) return true;
      return !isDot(tokens[j - 1]) && (names.about.has(tokens[j]!.text) || (names.chosen.has(tokens[j]!.text) && !isAskedForOther(scan, j)));
    };
    if (as !== null) add(name!.text, as, i);
    else if (saysOf(scan, { start, end }, name!.text, isSaid) || (isCompared !== undefined && saysOf(scan, plainRange(scan, { start, end }), name!.text, isSaid))) add(name!.text, "about", i);
  }
  known.set(key, out);
  return out;
}

/** What a name is at a token. A name counts in the block that gives it. */
type Names = (name: string, at: number) => Held | null;

function namesFrom({ parent }: Scan, given: Given[]): Names {
  const byName = new Map<string, Map<number, Held>>();
  for (const { name, as, block } of given) {
    const blocks = byName.get(name) ?? new Map<number, Held>();
    byName.set(name, blocks);
    const before = blocks.get(block);
    if (before === undefined || COUNTS.indexOf(as) > COUNTS.indexOf(before)) blocks.set(block, as);
  }
  return (name, at) => {
    const blocks = byName.get(name);
    if (blocks === undefined) return null;
    let block = parent[at]!;
    while (block !== -1 && !blocks.has(block)) block = parent[block]!;
    return blocks.get(block) ?? null;
  };
}

/** R511: the last words of the names of things that have a method of their own: `payment.method`, `order.shipping.method`. */
const HAVE_METHODS = new Set(["payment", "shipping", "shipment", "delivery", "refund", "checkout", "order", "charge", "invoice", "contact", "auth", "login", "transfer", "billing", "payout", "donation", "subscription", "transaction", "purchase"]);
/** The name in front of the member: `payment` in `order . payment . method`, but none in `( req as Auth ) . method`. */
const OWNS_METHOD = /(?:^| \. )([\w$]+)(?: \( \))? \. (?:get)?method$/i;
/** Whether a value is the method of such a thing, and not that of a request. */
export function isOfAnother(text: string): boolean {
  const plain = withoutCall(text);
  const words = wordsOf(OWNS_METHOD.exec(plain)?.[1] ?? "");
  return HAVE_METHODS.has(words.at(-1) ?? "") && !words.some((w) => /^(?:req|request|http)$/i.test(w));
}

/** Whether a text is that of a member that says it is something else than a method: `req . query . kind`. A variable by itself, or what a call gives, may be one. */
export const isOtherMember = (text: string): boolean => /^[\w$]+(?: \. [\w$]+)+$/.test(text) && !/(?:method|verb)$/i.test(text);

/** For each token the index of the first sign that chooses, from it on: `||`. */
function choicesOf(tokens: Token[]): number[] {
  const out = new Array<number>(tokens.length);
  for (let i = tokens.length - 1, next = Infinity; i >= 0; i--) out[i] = next = ["||", "&&", "??"].some((m) => isMark(tokens[i], m)) ? i : next;
  return out;
}

/** What is known of the method of a request. */
export function knownMethod(scan: Scan, language: Language, method: string): Known {
  const { tokens, pair } = scan;
  let last = { at: -1, text: "" };
  let nextChoice: number[] | undefined;
  /** The value up to the name at `i`, which is asked for some times in a row. Of a long one that is its end, behind a sign that chooses when there is one in it. */
  const chainOf = (i: number): string => {
    if (last.at === i) return last.text;
    const start = firstOf(scan, i, MAX_MEMBERS);
    const isLong = i - start > MAX_VALUE;
    const isChoice = isLong && (nextChoice ??= choicesOf(tokens))[start]! < i;
    last = { at: i, text: isLong ? `${isChoice ? "a || " : ""}${textBetween(tokens, i - MAX_VALUE, i)}` : chainTo(scan, i) };
    return last.text;
  };
  const isRequest = (text: string): boolean => IS_OF_REQUEST.test(text) || IS_BARE.test(text);
  const heldIn = (plain: string): "same" | "maybe" | "other" | null => (IS_CHOICE.test(plain) || !IS_METHOD.test(plain) ? null : isRequest(plain) ? "same" : isOfAnother(plain) ? "other" : "maybe");
  /** `"POST"`, `Method.POST`, `METHOD_POST` */
  const isMethodName = (t: Token): boolean => (t.kind === "string" ? METHODS.has(t.text.toUpperCase()) : t.kind === "word" && /^[A-Z]/.test(t.text) && namesMethod(t.text));
  /** What is compared with `"POST"` may be the method, wherever it comes from: `const verb = (req.method || "GET").toUpperCase()`. */
  const isCompared = (i: number): boolean => {
    const subject = tokens[i]!.kind === "string" && METHODS.has(tokens[i]!.text) ? subjectOf(scan, i, true) : null;
    return subject !== null && !isOtherMember(subject);
  };
  const names = namesFrom(scan, givenIn(scan, language, { key: "method", plain: plainValue, heldIn, isNamed: isMethodName, isCompared }));
  /** What a text at a token is: the method, or that of something which may be the request. */
  const heldAt = (text: string, at: number): Held | null => {
    const plain = plainValue(text);
    return names(plain, at) ?? heldIn(plain);
  };
  const textOf = ({ start, end }: Range): string => textBetween(tokens, start, end - 1);
  const cases = new Map<string, string[]>();
  /** The cases that a value may be written in, as far as the file tells: `Lower` for `verb` of `const verb = req.method.toLowerCase()`, `Upper` for `req.method`. */
  const casesOf = (text: string, at: number, depth = 0): string[] => {
    const changed = CASE.exec(text)?.[1];
    if (changed !== undefined) return [changed];
    const plain = plainValue(text);
    if (IS_OF_REQUEST.test(plain)) return ["Upper"];
    if (!/^[\w$]+$/.test(plain) || depth === MAX_NAMES) return [];
    const block = blockOf(scan, plain, at);
    const key = `${block} ${plain}`;
    let own = cases.get(key);
    if (own === undefined) {
      // `a = b; b = a`
      cases.set(key, []);
      const values = placesIn(scan, plain, block).map((j) => (isMember(tokens, j) ? -1 : madeIn(scan, j) === block ? valueOf(scan, j) : isMark(tokens[j + 1], "=") ? j + 2 : -1));
      own = values.filter((j) => j !== -1).flatMap((j) => casesOf(textBetween(tokens, j, afterValue(scan, j, language, MAX_VALUE) - 1), j, depth + 1));
      cases.set(key, own);
    }
    return own;
  };
  const isNamed = (i: number): boolean => tokens[i]!.kind === "string" && isMethodName(tokens[i]!);
  const isType = (i: number): boolean => {
    const before = tokens[firstOf(scan, i, MAX_MEMBERS) - 1];
    return isWord(before, "as") || isWord(before, "satisfies");
  };
  const saysAt = (i: number): "value" | "name" | "member" | null => {
    const t = tokens[i]!;
    if (t.kind !== "word") return null;
    const named = isDot(tokens[i - 1]) ? null : names(t.text, i);
    // `method` is asked for by its name, whatever the file gives it: `const method = req.raw.method`.
    if (named === "chosen") return isAskedForOther(scan, i) ? null : "value";
    if (named !== null) return named === "about" ? "value" : named === "same" || (named === "maybe" && IS_BARE.test(t.text)) ? "name" : "member";
    if (!/method$/i.test(t.text) || isType(i)) return null;
    const text = chainOf(i);
    return IS_OF_REQUEST.test(text) ? "value" : IS_BARE.test(text) ? "name" : IS_METHOD.test(text) ? "member" : null;
  };
  /** Whether the token at `i` is that of one of several values, which may be the method: `(override || raw.method) === READ`, `(raw ?? order).method`. */
  const isChosenMethod = (i: number, from: number): boolean => {
    if (saysAt(i) !== "member") return false;
    if (IS_CHOICE.test(chainOf(i))) return true;
    const side = chosenAt(scan, i, from);
    return side !== null && heldAt(side === "unread" ? chainOf(i) : textOf(side), i) !== "other";
  };
  return {
    asks: (i) => {
      const held = isNamed(i) ? heldAt(subjectOf(scan, i, true) ?? "", i) : null;
      return held === "same" || mayBeIt(held);
    },
    names: (i) => saysAt(i) !== null,
    is: (i) => tokens[i]!.text.toUpperCase() === method,
    isOwn: (i) => isWord(tokens[i], method),
    isValue: (text, at) => heldAt(text, at) === "same",
    mayBe: (text, at) => mayBeIt(heldAt(text, at)),
    chooses: (start, end) => {
      const sides = sidesOf(scan, { start, end });
      // `(raw ?? order).method`
      const whole = plainValue(textBetween(tokens, start, end - 1));
      if (sides.length < 2) return IS_CHOICE.test(whole) && IS_METHOD.test(whole) ? "value" : null;
      const all = sides.map((s) => heldAt(textOf(s), s.start));
      return all.some((h) => h !== null && h !== "other") ? "value" : all.includes("other") ? "other" : null;
    },
    isListed: (start, end) => {
      let first = start;
      while (isMark(tokens[first], "!")) first++;
      const open = isMark(tokens[end - 1], ")") ? pair[end - 1]! : -1;
      if (language !== "js" || open < first + 3 || !/^(?:includes|has)$/.test(tokens[open - 1]!.text) || !isDot(tokens[open - 2])) return null;
      // `(WRITES as readonly string[]).includes(`
      const isCast = isMark(tokens[first], "(") && pair[first] === open - 3 && isWord(tokens[first + 2], "as");
      const name = isCast ? first + 1 : first;
      if (!isWord(tokens[name]) || (!isCast && name !== open - 3)) return null;
      const asked = textBetween(tokens, open + 1, end - 2);
      const held = heldAt(asked, open);
      const list = held === "same" || mayBeIt(held) ? listAt(scan, name) : null;
      if (list === null || (held !== "same" && !list.some((t) => METHODS.has(t.toUpperCase())))) return null;
      // `["post"].includes(req.method)` never holds, whatever was meant, nor does `["POST"].includes(req.method.toLowerCase())`.
      const written = casesOf(asked, open);
      if (list.some((t) => METHODS.has(t.toUpperCase()) && (METHODS.has(t) ? written.includes("Lower") : written.includes("Upper") || !written.includes("Lower")))) return "unread";
      return list.some((t) => t.toUpperCase() === method) === ((first - start) % 2 === 0);
    },
    says: (start, end) => {
      let [hasText, hasMethod] = [false, false];
      const found = new Set<string | null>();
      for (let i = start; i < end; i++) {
        hasText ||= tokens[i]!.kind === "string";
        hasMethod ||= isMethodName(tokens[i]!);
        if (isCompared(i)) return true;
        found.add(isChosenMethod(i, start) ? "value" : saysAt(i));
      }
      // `method === "card"` and `payment.method` are those of something else.
      return found.has("value") || (found.has("name") && (hasMethod || !hasText)) || (found.has("member") && hasMethod);
    },
  };
}

/**
 * What is known of the value that names a start point, from the places `at` of the name: `x.action === "paid"`, `case "paid":`.
 * null when the first one stands in no condition: a call registers it. `isName` tells which tokens are the name.
 */
export function knownName(scan: Scan, language: Language, at: number[], isName: (t: Token) => boolean): Known | null {
  const { tokens } = scan;
  const places = at.filter((i) => (subjectOf(scan, i) ?? headOf(scan, i)) !== null);
  if (places.length === 0 || places[0] !== at[0]) return null;
  const own = new Set(places.map((i) => withoutCall(subjectOf(scan, i) ?? headOf(scan, i)!)));
  // `action` out of `msg.action`
  const isSame = (a: string, b: string): boolean => a === b || (lastOf(a) === lastOf(b) && a.includes(" ") !== b.includes(" ") && /[\w$]$/.test(a));
  const isIt = (text: string): boolean => [...own].some((s) => isSame(s, withoutCall(text)));
  const names = namesFrom(scan, givenIn(scan, language, { key: [...own].sort().join("\n"), plain: withoutCall, heldIn: (text) => (isIt(text) ? "same" : null) }));
  const words = new Set([...own].map(lastOf));
  const isValue = (text: string, i: number): boolean => names(withoutCall(text), i) === "same" || isIt(text);
  return {
    ...knownFrom(scan, places, isValue),
    isOwn: (i) => isName(tokens[i]!),
    isValue,
    says: (start, end) => {
      for (let i = start; i < end; i++) {
        const t = tokens[i]!;
        if (t.kind !== "word") continue;
        if ((!isDot(tokens[i - 1]) && names(t.text, i) !== null) || (words.has(t.text) && isIt(chainTo(scan, i)))) return true;
      }
      return false;
    },
  };
}
