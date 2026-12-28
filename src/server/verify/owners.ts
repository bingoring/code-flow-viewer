import { afterReturnType, afterTypes, isMark, isWord, type Language, type Scan } from "./codeScan";
import { endsBefore, goesOn } from "./statements";
import { isDot } from "./useOrder";

// R408 (R-1): what the brackets around a token give a name: a class, an object, a function.

/** What stands around a step. */
export interface Owner {
  /** Its name; "" for one that has none and still owns what is in it. */
  name: string;
  /** A name that may be left out: that of the function a value is handed to, of a part of a store. */
  isSoft?: true;
  /** A name inside a value, which has another one outside: `const Orders = class OrdersImpl {`. */
  isInner?: true;
  /** The name of what is called or made there, which is something else when the file declares it: `new Order() {`. */
  isCalled?: true;
  /** A method: `this` in it is what stands around it. */
  isMethod?: true;
}

const DECLARES: Record<Language, Set<string>> = {
  js: new Set(["class", "interface", "enum", "namespace", "module", "function"]),
  java: new Set(["class", "interface", "enum", "record"]),
  kotlin: new Set(["class", "interface", "object", "fun"]),
};
const VARIABLES = new Set(["const", "let", "var", "val"]);
/** Words in front of a bracket that is neither a call nor a method. */
const CONTROL = new Set(["if", "else", "for", "while", "do", "switch", "when", "try", "catch", "finally", "with", "synchronized", "static", "return", "throw", "yield", "await", "typeof", "case", "in", "of", "default", "export", "import"]);
/** Words that go on with a statement behind a `}`. */
const JOINS = new Set(["extends", "implements", "as", "satisfies", "in", "of", "instanceof", "throws", "where", "from"]);
/** Keys of a component or a store, which its functions are not called by. */
const PARTS = new Set(["methods", "computed", "watch", "filters", "actions", "getters", "mutations", "reducers", "extraReducers", "effects", "statics", "virtuals", "setup", "endpoints"]);
/** Names in a symbol that say nothing of the code. */
export const EMPTY_NAMES = new Set(["default", "exports", "module", "prototype"]);
const THIS = new Set(["this", "self", "that", "_this", "vm", "me"]);
/** Calls that put the members of their other arguments into the first one. */
const PUTS_INTO = new Map([["assign", ["Object"]], ["extend", ["$", "_", "jQuery", "angular"]]]);
/** The most tokens in front of a bracket, outside of others, that are read for its names: a list on one line may have thousands. */
const MAX_FRONT = 1000;

/** Signs in front of a function or a class that is a value. */
const BEFORE_VALUE = ["=", ":", "(", ",", "?", "&&", "||", "??"];

const says = (name: string): boolean => !EMPTY_NAMES.has(name) && !THIS.has(name);

export class OwnerReader {
  private readonly known = new Map<number, Owner[]>();

  constructor(
    private readonly scan: Scan,
    private readonly language: Language,
  ) {}

  /** What stands around the token at `i`, from the inside to the outside. */
  *around(i: number): Generator<Owner> {
    for (let open = this.scan.parent[i] ?? -1; open !== -1; open = this.scan.parent[open]!) {
      let own = this.known.get(open);
      if (own === undefined) this.known.set(open, (own = this.at(open)));
      yield* own;
    }
  }

  /**
   * What stands around the function whose name is the token at `i`.
   * `Orders.pay = (id) => {` has the names in front of it, `this.pay =` those around the method.
   */
  *ofName(i: number): Generator<Owner> {
    const { names, start } = this.path(i);
    yield* names.filter(says).map((name) => ({ name }));
    let isThis = names.length > 0 && THIS.has(names.at(-1)!);
    for (const owner of this.around(start)) {
      if (isThis && owner.isSoft !== true) {
        isThis = false;
        if (owner.isMethod === true) continue;
      }
      yield owner;
    }
  }

  /** Whether the name at `i` may be defined there: `a.pay(id)` only uses it. */
  mayDefine(i: number): boolean {
    const { tokens } = this.scan;
    const { names, start } = this.path(i);
    return names.length === 0 || isMark(tokens[i + 1], "=") || isWord(tokens[start - 1], "fun") || (this.language === "kotlin" && isMark(tokens[start - 1], ">"));
  }

  /** The names in front of the one at `i`, from the inside to the outside (`prototype`, `Orders` for `Orders.prototype.pay`), and where they begin. */
  path(i: number): { names: string[]; start: number } {
    const { tokens } = this.scan;
    const names: string[] = [];
    let start = isMark(tokens[i - 1], "#") ? i - 1 : i;
    while (isDot(tokens[start - 1]) && isWord(tokens[start - 2])) names.push(tokens[(start -= 2)]!.text);
    // `make().pay`
    if (isDot(tokens[start - 1])) names.push("");
    return { names, start };
  }

  /** The names that the bracket at `open` has from what stands in front of it. */
  private at(open: number): Owner[] {
    const { tokens, pair, parent } = this.scan;
    const start = this.statementStart(open);
    const word = this.declarationOf(open, start);
    if (word !== null) {
      const { names, at } = word;
      const isValue = BEFORE_VALUE.some((m) => tokens[at - 1]?.text === m) && tokens[at - 1]!.kind !== "string";
      const own = names.map((name): Owner => ({ name, ...(isValue && { isSoft: true, isInner: true }) }));
      // `companion object Factory {`
      if (isWord(tokens[at - 1], "companion")) return own.map((o) => ({ ...o, isSoft: true }));
      if (own.length > 0 && !isValue) return own;
      const outer = this.assigned(start, at);
      if (outer.length > 0 || this.language === "js") return [...own, ...outer];
      // `run(object : Task {`: what is in it belongs to no other name.
      return own.length > 0 ? own : [{ name: isWord(tokens[at + 2]) ? tokens[at + 2]!.text : "", isCalled: true }];
    }
    if (isMark(tokens[open], "{")) {
      const name = this.methodName(open, start);
      if (name === -1) return [];
      if (name !== null) {
        const text = tokens[name]!.text;
        if (this.language === "kotlin") return this.isInEnum(open) ? [{ name: text }] : [{ name: text, isSoft: true, isCalled: true }, ...this.assigned(start, name)];
        // `new Task() {`
        const { start: first } = this.path(name);
        if (!isWord(tokens[first - 1], "new")) return [{ name: text, isMethod: true }];
        const outer = this.assigned(start, first);
        return outer.length > 0 ? [{ name: text, isSoft: true, isInner: true, isCalled: true }, ...outer] : [{ name: text, isCalled: true }];
      }
      // `this` in an arrow is that of what stands around it.
      return this.assigned(start, open).map((o) => (isMark(tokens[open - 1], "=>") ? { ...o, isMethod: true } : o));
    }
    const before = open - 1;
    if (isMark(tokens[open], "(") && isWord(tokens[before]) && CONTROL.has(tokens[before]!.text) && !isDot(tokens[before - 1])) return [];
    const isCall = before >= start && isWord(tokens[before]) && parent[before] === parent[open] && !CONTROL.has(tokens[before]!.text);
    const called = isCall ? [tokens[before]!.text, ...this.path(before).names].filter((n) => n !== "" && says(n)) : [];
    const outer = this.assigned(start, open);
    const target = isCall ? this.target(open, before) : [];
    return [...called.map((name): Owner => ({ name, isSoft: true, isCalled: true })), ...target.map((name): Owner => ({ name, ...(outer.length > 0 && { isSoft: true }) })), ...outer];
  }

  /** The names of what the call at `open` puts the members of an object into: `Orders` for `Object.assign(Orders.prototype, {`. */
  private target(open: number, callee: number): string[] {
    const { tokens } = this.scan;
    const { names } = this.path(callee);
    if (names.length !== 1 || PUTS_INTO.get(tokens[callee]!.text)?.includes(names[0]!) !== true) return [];
    let last = open + 1;
    if (!isWord(tokens[last])) return [];
    while (isDot(tokens[last + 1]) && isWord(tokens[last + 2])) last += 2;
    return isMark(tokens[last + 1], ",") ? [tokens[last]!.text, ...this.path(last).names].filter(says) : [];
  }

  /** Whether the block at `open` stands right in an enum: `PAID(1) {` is one of its constants. */
  private isInEnum(open: number): boolean {
    const { tokens, parent } = this.scan;
    const outer = parent[open]!;
    const word = outer === -1 ? null : this.declarationOf(outer, this.statementStart(outer));
    return word !== null && isWord(tokens[word.at - 1], "enum");
  }

  /** Where the statement that the bracket at `open` stands in begins. */
  private statementStart(open: number): number {
    const { tokens, pair } = this.scan;
    let i = open;
    for (let n = 0; i > 0 && n < MAX_FRONT; n++) {
      const [before, next] = [tokens[i - 1]!, tokens[i]!];
      if (before.kind === "open" || isMark(before, ";")) break;
      if (before.kind !== "close") {
        if (i < open && endsBefore(tokens, i, this.language)) break;
        i--;
        continue;
      }
      if (i < open) {
        const begins = next.kind === "string" || (next.kind === "word" ? !JOINS.has(next.text) : ["@", "#", "*"].some((m) => isMark(next, m)));
        if (before.text === "}" ? begins : begins && next.line !== before.line && !goesOn(next, this.language)) break;
      }
      i = pair[i - 1]!;
    }
    return i;
  }

  /** The names of the class or the function whose body begins at `open`, and the word that declares it (with the `async` and the like in front of it). */
  private declarationOf(open: number, start: number): { names: string[]; at: number } | null {
    const { tokens, pair } = this.scan;
    for (let i = open - 1; i >= start; i--) {
      if (tokens[i]!.kind === "close") i = pair[i]!;
      else if (isWord(tokens[i]) && DECLARES[this.language].has(tokens[i]!.text) && !isDot(tokens[i - 1]) && !(this.language === "js" && isMark(tokens[i + 1], ":"))) {
        const names = this.declared(i, open);
        if (names !== null) return { names, at: isWord(tokens[i - 1], "async") || isWord(tokens[i - 1], "abstract") ? i - 1 : i };
      }
    }
    return null;
  }

  /** The names behind the word at `i`, from the inside to the outside, when the body that they have begins at `open`. */
  private declared(i: number, open: number): string[] | null {
    const { tokens, pair } = this.scan;
    const names: string[] = [];
    let j = i + 1;
    if (isMark(tokens[j], "*")) j++;
    j = afterTypes(tokens, j);
    if (isWord(tokens[j]) && tokens[j]!.text !== "extends" && tokens[j]!.text !== "implements") {
      names.unshift(tokens[j++]!.text);
      while (isMark(tokens[j], ".") && isWord(tokens[j + 1])) {
        names.unshift(tokens[j + 1]!.text);
        j += 2;
      }
    }
    for (; j <= open; j++) {
      const t = tokens[j]!;
      if (j === open) return names;
      if (isMark(t, "<")) j = Math.max(j, afterTypes(tokens, j) - 1);
      else if (isMark(t, "=") && this.language === "kotlin") return names; // `fun pay() = run {`
      else if (isMark(t, ";") || isMark(t, "=") || isMark(t, "=>")) return null;
      else if (isMark(t, ":") && isMark(tokens[j - 1], ")") && this.language === "js") return afterReturnType(this.scan, j, "{") === open ? names : null;
      else if (t.kind === "open") {
        if (isMark(t, "{")) return null;
        j = pair[j]!;
      }
    }
    return null;
  }

  /** The name of the method or the call whose block begins at `open`: null when there is none, -1 for the block of a condition and the like. */
  private methodName(open: number, start: number): number | null {
    const { tokens, pair } = this.scan;
    if (open === start) return -1;
    const before = tokens[open - 1]!;
    if (before.kind === "word") {
      if (CONTROL.has(before.text) || this.language === "js") return CONTROL.has(before.text) ? -1 : null;
      if (!this.isInThrows(open - 1, start)) return open - 1; // `PAID {`, `launch {`
    }
    for (let i = open - 1; i >= start; i--) {
      if (tokens[i]!.kind !== "close") continue;
      const isParameters = isMark(tokens[i], ")") && (i + 1 === open || isWord(tokens[i + 1], "throws") || (this.language === "js" && isMark(tokens[i + 1], ":") && afterReturnType(this.scan, i + 1, "{") === open));
      i = pair[i]!;
      if (!isParameters) continue;
      let name = i - 1;
      // `pay<T>(`
      for (let depth = 0; isMark(tokens[i - 1], ">") && name >= start; name--) {
        if (isMark(tokens[name], ">")) depth++;
        else if (isMark(tokens[name], "<") && --depth === 0) {
          name--;
          break;
        }
      }
      if (name < start || (tokens[name]!.kind !== "word" && tokens[name]!.kind !== "string")) return null;
      return isWord(tokens[name]) && CONTROL.has(tokens[name]!.text) && !isDot(tokens[name - 1]) ? -1 : name;
    }
    return null;
  }

  private isInThrows(i: number, start: number): boolean {
    const { tokens } = this.scan;
    let j = i;
    while (j > start && (isWord(tokens[j]) || isMark(tokens[j], ",") || isMark(tokens[j], ".")) && !isWord(tokens[j], "throws")) j--;
    return isWord(tokens[j], "throws");
  }

  /** The names of what the value in front of `end` is given to: a variable, a member, a key. */
  private assigned(start: number, end: number): Owner[] {
    const { tokens, pair } = this.scan;
    let first = start;
    let equals = -1;
    for (let i = end - 1; i >= start; i--) {
      if (tokens[i]!.kind === "close") i = pair[i]!;
      else if (isMark(tokens[i], ",")) {
        first = i + 1;
        break;
      } else if (equals === -1 && (isMark(tokens[i], "=") || (this.language === "kotlin" && isWord(tokens[i], "by")))) equals = i;
    }
    const out: Owner[] = [];
    if (equals !== -1) {
      const name = this.givenName(first, equals);
      if (name === -1) out.push({ name: "" });
      else out.push(...[tokens[name]!.text, ...this.path(name).names].filter(says).map((n) => ({ name: n })));
    }
    // `admin: {`, `"admin": {`, `[ADMIN]: {`
    const key = isMark(tokens[first], "[") ? pair[first]! - 1 : first;
    const colon = key === first ? first + 1 : key + 2;
    if (this.language === "js" && colon < end && isMark(tokens[colon], ":") && (tokens[key]!.kind === "word" || tokens[key]!.kind === "string") && says(tokens[key]!.text)) {
      out.push({ name: tokens[key]!.text, ...(PARTS.has(tokens[key]!.text) && { isSoft: true }) });
    }
    return out;
  }

  /** The name in front of the `=` at `equals`: `a` for `const a: B<C> =`; -1 when there is none. */
  private givenName(first: number, equals: number): number {
    const { tokens, pair } = this.scan;
    let colon = -1;
    for (let i = equals - 1; i >= first; i--) {
      if (tokens[i]!.kind === "close") i = pair[i]!;
      else if (isMark(tokens[i], ":")) colon = i;
      else if (isWord(tokens[i]) && VARIABLES.has(tokens[i]!.text)) break;
    }
    let name = (colon === -1 || this.language === "java" ? equals : colon) - 1;
    if (isMark(tokens[name], "?") || isMark(tokens[name], "!")) name--;
    return name >= first && isWord(tokens[name]) ? name : -1;
  }
}

/** The names that a file gives to its classes, functions and variables. */
const declaredIn = new WeakMap<Scan, Set<string>>();

export function isDeclared(scan: Scan, language: Language, name: string): boolean {
  let names = declaredIn.get(scan);
  if (names === undefined) {
    names = new Set();
    for (const [i, t] of scan.tokens.entries()) {
      if (t.kind !== "word" || (!DECLARES[language].has(t.text) && !VARIABLES.has(t.text)) || isDot(scan.tokens[i - 1])) continue;
      const next = scan.tokens[isMark(scan.tokens[i + 1], "*") ? i + 2 : i + 1];
      if (isWord(next)) names.add(next!.text);
    }
    declaredIn.set(scan, names);
  }
  return names.has(name);
}
