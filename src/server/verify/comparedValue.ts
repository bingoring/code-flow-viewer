import { METHODS } from "../../shared/locator";
import { isMark, isWord, type Language, type Scan, type Token } from "./codeScan";
import { asksList, chainTo, headOf, knownFrom, subjectOf, textBetween, type Known } from "./conditions";
import { afterValue } from "./statementReader";
import { isDot } from "./useOrder";

// R416 (R-1): the value whose name decides what runs: the method of a request, the action of a message. The conditions of a
// step are read for it, and one that says something of it without being read is known as such.

interface Range {
  start: number;
  end: number;
}

/** `req . method`, `method`, `request . getMethod` */
const IS_METHOD = /(?:^|[ .])(?:get|http)?method$/i;
/** The method of a request, and not that of a payment: `req.method`, `ctx.request.method`. */
const IS_OF_REQUEST = /(?:^| )_?(?:req|request|ctx|context|c|r|e|event|evt|http|this) \. (?:get|http)?method$/i;
const IS_BARE = /^(?:http)?method$/i;
/** Names that hold whether something is so. */
const SAYS_WHETHER = /^(?:is|has|can|should|needs?|was)[A-Z_]/;
/** The most tokens of a value that are read for a name. */
const MAX_VALUE = 200;

const withoutCall = (text: string): string => text.replace(/ \( \)$/, "");
/** Whether a text is the method of something, which a request can be under any name: `request.raw.method`, `payment.method`. */
export const isSomeMethod = (text: string): boolean => IS_METHOD.test(withoutCall(text));
const lastOf = (text: string): string => text.slice(text.lastIndexOf(" ") + 1);

/** A name that a file gives the value, or in `isAbout` something that it says of it. */
interface Given {
  name: string;
  isAbout: boolean;
  /** The bracket of the block that it stands in. */
  block: number;
}

/** The names of a file by the value that they are for. */
const files = new WeakMap<Scan, Map<string, Given[]>>();

/** The name in front of the `=` at `i`: `verb` in `const verb: string = `. */
function nameBefore({ tokens, parent }: Scan, i: number): Token | undefined {
  for (let j = i - 1; j > i - 20 && parent[j] === parent[i] && ![";", ",", "=", "=>"].some((m) => isMark(tokens[j], m)); j--) if (["const", "let", "var", "val"].some((w) => isWord(tokens[j], w))) return tokens[j + 1];
  return tokens[i - 1];
}

/** Whether a value says something of the one that `isIt` finds in it: a comparison, but not what a call makes of it. */
function saysOf({ tokens, pair, parent }: Scan, { start, end }: Range, name: string, isIt: (i: number) => boolean): boolean {
  const at: number[] = [];
  for (let i = start; i < end; i++) {
    if (isMark(tokens[i], "{") || isMark(tokens[i], "=>") || (isMark(tokens[i], "?") && parent[i] === parent[start])) return false;
    if (isIt(i)) at.push(i);
  }
  return at.some((i) => SAYS_WHETHER.test(name) || parent[i] === parent[start] || (parent[i] !== -1 && asksList(tokens, parent[i]!)) || pair[start] === end - 1);
}

/**
 * The names that hold the value: `const verb = req.method`, `const { method: verb } = req`, and those that say something
 * of it: `const isPost = req.method === "POST"`. `isValue` takes the text of a value, and `key` stands for what it asks.
 */
function givenIn(scan: Scan, language: Language, key: string, isValue: (text: string) => boolean): Given[] {
  const known = files.get(scan) ?? new Map<string, Given[]>();
  files.set(scan, known);
  const before = known.get(key);
  if (before !== undefined) return before;
  const { tokens, pair, parent } = scan;
  const out: Given[] = [];
  const same = new Set<string>();
  const about = new Set<string>();
  const add = (name: string, isAbout: boolean, i: number): void => {
    (isAbout ? about : same).add(name);
    out.push({ name, isAbout, block: parent[i]! });
  };
  const isIt = (text: string): boolean => same.has(text) || isValue(text);
  const isSaid = (i: number): boolean => tokens[i]!.kind === "word" && (isIt(chainTo(scan, i)) || (!isDot(tokens[i - 1]) && about.has(tokens[i]!.text)));
  for (let i = 1; i < tokens.length; i++) {
    if (!isMark(tokens[i], "=") || isMark(tokens[i + 1], "{")) continue;
    const start = isWord(tokens[i + 1], "await") ? i + 2 : i + 1;
    const end = afterValue(scan, start, language);
    if (end <= start || end - start > MAX_VALUE) continue;
    const text = withoutCall(textBetween(tokens, start, end - 1));
    if (isMark(tokens[i - 1], "}")) {
      for (let j = pair[i - 1]! + 1; j < i - 1; j++) if (isMark(tokens[j + 1], ":") && isWord(tokens[j + 2]) && isIt(`${text} . ${tokens[j]!.text}`)) add(tokens[j + 2]!.text, false, i);
      continue;
    }
    const name = nameBefore(scan, i);
    if (!isWord(name)) continue;
    if (isIt(text)) add(name!.text, false, i);
    else if (saysOf(scan, { start, end }, name!.text, isSaid)) add(name!.text, true, i);
  }
  known.set(key, out);
  return out;
}

/** What a name is at a token: the value itself, or something about it. A name counts in the block that gives it. */
type Names = (name: string, at: number) => "same" | "about" | null;

function namesFrom({ parent }: Scan, given: Given[]): Names {
  const byName = new Map<string, Map<number, "same" | "about">>();
  for (const { name, isAbout, block } of given) {
    const blocks = byName.get(name) ?? new Map<number, "same" | "about">();
    byName.set(name, blocks);
    if (!isAbout || !blocks.has(block)) blocks.set(block, isAbout ? "about" : "same");
  }
  return (name, at) => {
    const blocks = byName.get(name);
    if (blocks === undefined) return null;
    let block = parent[at]!;
    while (block !== -1 && !blocks.has(block)) block = parent[block]!;
    return blocks.get(block) ?? null;
  };
}

/** What is known of the method of a request. */
export function knownMethod(scan: Scan, language: Language, method: string): Known {
  const { tokens } = scan;
  const isRequest = (text: string): boolean => IS_OF_REQUEST.test(text) || IS_BARE.test(text);
  const names = namesFrom(scan, givenIn(scan, language, "method", isRequest));
  const isNamed = (i: number): boolean => tokens[i]!.kind === "string" && METHODS.has(tokens[i]!.text.toUpperCase());
  const saysAt = (i: number): "value" | "name" | "member" | null => {
    const t = tokens[i]!;
    if (t.kind !== "word") return null;
    const named = isDot(tokens[i - 1]) ? null : names(t.text, i);
    if (named !== null) return named === "about" ? "value" : "name";
    if (!/method$/i.test(t.text)) return null;
    const text = chainTo(scan, i);
    return IS_OF_REQUEST.test(text) ? "value" : IS_BARE.test(text) ? "name" : IS_METHOD.test(text) ? "member" : null;
  };
  return {
    asks: (i) => {
      const subject = isNamed(i) ? withoutCall(subjectOf(scan, i) ?? "") : "";
      return names(subject, i) === "same" || IS_METHOD.test(subject);
    },
    is: (i) => tokens[i]!.text.toUpperCase() === method,
    isOwn: (i) => isWord(tokens[i], method),
    isValue: (text, at) => names(withoutCall(text), at) === "same" || isRequest(withoutCall(text)),
    says: (start, end) => {
      let [hasText, hasMethod] = [false, false];
      const found = new Set<string | null>();
      for (let i = start; i < end; i++) {
        hasText ||= tokens[i]!.kind === "string";
        hasMethod ||= isNamed(i);
        found.add(saysAt(i));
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
  const names = namesFrom(scan, givenIn(scan, language, [...own].sort().join("\n"), isIt));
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
