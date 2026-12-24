import type { Scan, Token } from "./codeScan";

// R403 (R-1): texts that the code puts together: `"/orders/" + id`, `"/orders".concat("/", id)`, `["/orders", id].join("/")`,
// `url("/orders", id, "cancel")`. Each of them gets the whole that they make, with `${}` for what is no text, like a template.

/** The most characters of a whole on either side of one of its texts; `${}` stands for the rest. */
const MAX_SIDE = 200;
/** The most plain brackets of one value that are searched for texts. */
const MAX_GROUPS = 20;
/** The most values that are put together with one text; `${}` stands for more of them. */
const MAX_TIMES = 100;
export const UNKNOWN = "${}";

/** Calls on a text that change it. */
export const CHANGES = new Set(["replace", "replaceAll", "replaceFirst", "padEnd", "padStart", "repeat", "format", "formatted", "slice", "substring", "substr", "toUpperCase", "toLowerCase", "uppercase", "lowercase", "capitalize"]);
export const CONCATS = new Set(["concat", "plus"]);
const LIST_JOINS = new Set(["join", "joinToString"]);
const LISTS = new Set(["listOf", "arrayOf", "listOfNotNull", "mutableListOf", "of", "asList"]);
/** `join("/orders", id)`, `urlJoin(`, `resolvePath(`: all that they take is of the path. */
const PATH_JOIN = /^(?:(?:url|uri|path)_?join|join(?:_?(?:url|uri|path)s?)?|resolve(?:url|uri|path)?|combine(?:urls?|paths?)?)$/i;
/** `url("/orders", id, "cancel")`, `apiPath(`: a text behind the first one is of the path. */
const PATH_NAME = /(?:url|uri|path|href)$/i;
const METHOD = /^(?:get|post|put|patch|delete|head|options)$/i;
/** `fromPath("/orders").pathSegment(id)`, `new StringBuilder("/orders/").append(id)` */
const APPENDS = new Set(["append", "path", "pathSegment", "addPathSegment", "addPathSegments", "appendPath", "appendEncodedPath", "appendingPathComponent"]);
/** Words in front of a `(` that is no call, and in front of a value. */
const NO_CALLEE = new Set(["return", "await", "typeof", "void", "throw", "case", "in", "of", "new", "else", "yield", "delete", "if", "while", "for", "switch", "when", "do", "is", "as"]);
const PREFIXES = new Set(["await", "new", "typeof", "void"]);
const SIGNS = new Set(["-", "!", "+", "~"]);

interface Range {
  start: number;
  end: number;
}

/** Values that are put together, with `between` between each two. A null is a value that stands somewhere else. */
interface Whole extends Range {
  parts: (Range | null)[];
  between: string;
}

const isSign = (t: Token | undefined, text: string): boolean => t !== undefined && t.kind !== "string" && t.kind !== "word" && t.text === text;
const isDotAt = (t: Token | undefined): boolean => isSign(t, ".") || isSign(t, "?.");

class Joins {
  private readonly tokens: Token[];
  private readonly pair: number[];
  private readonly parent: number[];
  private readonly wholes: Whole[] = [];
  private readonly front = new Map<number, string>();
  private readonly back = new Map<number, string>();
  /** Up to where the texts of a whole are known, by the index of its first token. */
  private readonly scanned = new Map<number, number>();
  /** How often a text was found to be a part of a longer one. */
  private readonly times = new Map<number, number>();
  /** The texts of the wholes, by the index of their first token. */
  private readonly members = new Map<number, Set<number>>();
  /** Where the values begin that are known, by the index of their last token: a chain of calls is read once. */
  private readonly starts = new Map<number, number>();

  constructor(scan: Pick<Scan, "tokens" | "pair" | "parent">) {
    this.tokens = scan.tokens;
    this.pair = scan.pair;
    this.parent = scan.parent;
  }

  read(): void {
    const { tokens } = this;
    if (!tokens.some((t) => t.kind === "string")) return;
    const seen = new Set<number>();
    for (let i = 0; i < tokens.length; i++) {
      const t = tokens[i]!;
      if (t.kind === "mark" && t.text === "+" && !seen.has(i)) this.readSum(i, seen);
      else if (t.kind === "word" && isSign(tokens[this.openBehind(i)], "(")) this.readCall(i, this.openBehind(i));
    }
    // What stands inside of another one is put together first.
    this.wholes.sort((a, b) => b.start - a.start || a.end - b.end);
    for (const whole of this.wholes) this.apply(whole);
    for (const i of new Set([...this.front.keys(), ...this.back.keys()])) tokens[i]!.whole = { front: this.front.get(i) ?? "", back: this.back.get(i) ?? "" };
  }

  private openBehind(name: number): number {
    return isSign(this.tokens[name + 1], "?.") ? name + 2 : name + 1;
  }

  /** Whether the `+` at `i` stands between two values: none of `a++`, `+1`. */
  private isSum(i: number): boolean {
    const { tokens } = this;
    if (!isSign(tokens[i], "+")) return false;
    const [before, after] = [tokens[i - 1], tokens[i + 1]];
    if (before === undefined || after === undefined || (isSign(after, "+") && after.tight)) return false;
    return before.kind === "string" || before.kind === "close" || isSign(before, "!") || (before.kind === "word" && !NO_CALLEE.has(before.text));
  }

  /** `a + "b" + c`, and `a += "b"`, whose first value stands somewhere else. */
  private readSum(first: number, seen: Set<number>): void {
    const { tokens } = this;
    if (!this.isSum(first)) return;
    const isAdded = isSign(tokens[first + 1], "=") && tokens[first + 1]!.tight;
    const start = isAdded ? first : this.valueStart(first);
    const parts: Whole["parts"] = [isAdded ? null : { start, end: first }];
    let end = first;
    for (let i = first; i === first || this.isSum(i); i = end) {
      seen.add(i);
      const from = isAdded && i === first ? i + 2 : i + 1;
      end = this.valueEnd(from);
      if (end <= from) {
        parts.push(null); // it is not read: a regular expression, an element
        end = from;
        break;
      }
      parts.push({ start: from, end });
    }
    if (parts.some((p) => p !== null && this.holdsText(p))) this.wholes.push({ start, end, parts, between: "" });
  }

  private holdsText({ start, end }: Range): boolean {
    for (let i = start; i < end; i++) if (this.tokens[i]!.kind === "string") return true;
    return false;
  }

  /** Index after the value that begins at `i`: a name or a text, with its members and calls. */
  private valueEnd(i: number): number {
    const { tokens, pair } = this;
    let j = i;
    while ((tokens[j]?.kind === "mark" && SIGNS.has(tokens[j]!.text)) || (tokens[j]?.kind === "word" && PREFIXES.has(tokens[j]!.text))) j++;
    const t = tokens[j];
    if (t === undefined || t.kind === "close" || t.kind === "mark") return i;
    j = this.closeOf(j) + 1;
    for (;;) {
      const next = tokens[j];
      if (isDotAt(next) && (tokens[j + 1]?.kind === "word" || tokens[j + 1]?.kind === "open")) j = this.closeOf(j + 1) + 1;
      else if (isSign(next, "(") || isSign(next, "[")) j = pair[j] === -1 ? tokens.length : pair[j]! + 1;
      else if (isSign(next, "!") && isDotAt(tokens[j + 1])) j++;
      else if (next?.kind === "string" && next.tight && tokens[j - 1]!.kind === "word") j++; // a tagged template
      else if (["*", "/", "%"].some((m) => isSign(next, m))) return Math.max(this.valueEnd(j + 1), j + 1);
      else return j;
    }
  }

  private closeOf(i: number): number {
    return this.tokens[i]!.kind !== "open" ? i : this.pair[i] === -1 ? this.tokens.length - 1 : this.pair[i]!;
  }

  /** Where the value begins that ends in front of `end`. */
  private valueStart(end: number): number {
    const start = this.findStart(end);
    this.starts.set(end - 1, start);
    return start;
  }

  private findStart(end: number): number {
    const { tokens, pair } = this;
    let i = end - 1;
    if (isSign(tokens[i], "!")) i--;
    for (;;) {
      const known = this.starts.get(i);
      if (known !== undefined) return known;
      const before = tokens[i - 1];
      if (tokens[i]?.kind === "close") {
        if (pair[i] === -1) return i;
        i = pair[i]!;
        const head = tokens[i - 1];
        if (isDotAt(head)) i -= 2;
        else if (!isSign(tokens[i], "{") && (head?.kind === "close" || (head?.kind === "word" && !NO_CALLEE.has(head.text)))) i--;
        else break;
      } else if (isDotAt(before) && i > 1) i = isSign(tokens[i - 2], "!") ? i - 3 : i - 2;
      else break;
      if (i < 0) return 0;
    }
    while (tokens[i - 1]?.kind === "word" && PREFIXES.has(tokens[i - 1]!.text)) i--;
    return i;
  }

  private args(open: number): Range[] {
    const { tokens, pair } = this;
    const close = pair[open]!;
    const out: Range[] = [];
    let start = open + 1;
    for (let i = start; i <= close; i++) {
      if (i !== close && tokens[i]!.kind === "open") i = this.closeOf(i);
      else if (i === close || isSign(tokens[i], ",")) {
        if (i > start) out.push({ start, end: i });
        start = i + 1;
      }
    }
    return out;
  }

  /** The text of a value that is one and nothing else. */
  private textAt({ start, end }: Range): string | null {
    return end === start + 1 && this.tokens[start]!.kind === "string" ? this.tokens[start]!.text : null;
  }

  /** The calls that put texts together. */
  private readCall(name: number, open: number): void {
    const { tokens, pair } = this;
    if (pair[open] === -1) return;
    const { text } = tokens[name]!;
    const end = pair[open]! + 1;
    if (isDotAt(tokens[name - 1]) && this.readMember(name, open, end)) return;
    if (!PATH_JOIN.test(text) && !PATH_NAME.test(text)) return;
    if (["function", "fun", "new"].includes(tokens[name - 1]?.text ?? "")) return; // `new URL("/orders", BASE)`
    const args = this.args(open);
    const first = args.findIndex((a) => this.holdsText(a));
    const rest = first === -1 ? [] : args.slice(first + 1).filter((a) => !isSign(tokens[a.start], "{") && !this.isFunction(a));
    if (!(PATH_JOIN.test(text) ? rest.length > 0 || first > 0 : rest.some((a) => this.isPathText(a)))) return;
    this.wholes.push({ start: name, end, parts: [...args.slice(0, first + 1), ...rest], between: "/" });
  }

  private isPathText(a: Range): boolean {
    const text = this.textAt(a);
    return text !== null && !METHOD.test(text);
  }

  private isFunction({ start, end }: Range): boolean {
    for (let i = start; i < end; i++) if (isSign(this.tokens[i], "=>") || this.tokens[i]!.text === "function") return true;
    return false;
  }

  /** The bracket of the list that a value begins with: `[a, b]`, `listOf(a, b)`, `List.of(a, b)`; -1 when it begins with none. */
  private listAt({ start }: Range): number {
    const { tokens, pair } = this;
    const name = isDotAt(tokens[start + 1]) ? start + 2 : start;
    const open = isSign(tokens[start], "[") ? start : LISTS.has(tokens[name]!.text) && isSign(tokens[name + 1], "(") ? name + 1 : -1;
    return open === -1 || pair[open] === -1 ? -1 : open;
  }

  /** `a.concat(b)`, `[a, b].join(c)`, `a.append(b)`, `a.replace(b, c)`: false for a call of another kind. */
  private readMember(name: number, open: number, end: number): boolean {
    const { tokens, pair } = this;
    const { text } = tokens[name]!;
    const isKnown = CONCATS.has(text) || LIST_JOINS.has(text) || CHANGES.has(text) || APPENDS.has(text);
    if (!isKnown) return false;
    const start = this.valueStart(name - 1);
    const owner = { start, end: name - 1 };
    if (LIST_JOINS.has(text)) {
      const args = this.args(open);
      if (tokens[start]!.text === "String" && args.length > 1) {
        const between = this.textAt(args[0]!) ?? UNKNOWN;
        const list = args.length === 2 ? this.listAt(args[1]!) : -1;
        return this.wholes.push({ start, end, parts: list === -1 ? args.slice(1) : this.args(list), between }), true;
      }
      const list = this.listAt(owner);
      if (list === -1) return false;
      const between = args.length === 0 ? "," : (this.textAt(args[0]!) ?? UNKNOWN);
      return this.wholes.push({ start, end, parts: this.args(list), between }), true;
    }
    if (APPENDS.has(text)) {
      const call = tokens[name - 2]?.kind === "close" ? pair[name - 2]! : -1;
      if (!isSign(tokens[call], "(") || tokens[call - 1]?.kind !== "word" || this.args(call).length !== 1) return false;
      return this.wholes.push({ start, end, parts: [{ start: call + 1, end: name - 2 }, ...this.args(open)], between: text === "append" ? "" : "/" }), true;
    }
    if (isSign(tokens[start], "[")) return true; // a list
    if (CONCATS.has(text)) this.wholes.push({ start, end, parts: [owner, ...this.args(open)], between: "" });
    else if (tokens[start]!.kind === "string" || isSign(tokens[start], "(")) this.wholes.push({ start, end, parts: [text === "padStart" ? null : { start, end: start }, owner, null], between: "" });
    return true;
  }

  /** The texts of a value that are a part of it: itself, those in its plain brackets, and those of a whole that it is. */
  private textsIn({ start, end }: Range): Set<number> {
    const { tokens } = this;
    const known = this.scanned.get(start) ?? start;
    const out = new Set<number>(known > start && known <= end ? this.members.get(start) : []);
    let groups = 0;
    for (let i = known <= end ? known : start; i < end; i++) {
      if (tokens[i]!.kind === "string") out.add(i);
      for (const m of this.members.get(i) ?? []) if (m < end) out.add(m);
      if (tokens[i]!.kind === "open" && (++groups > MAX_GROUPS || !this.isGroup(i))) i = this.closeOf(i);
    }
    return out;
  }

  /** Whether the bracket at `open` only holds a value together: `(a)`, but not `b(a)`. */
  private isGroup(open: number): boolean {
    const before = this.tokens[open - 1];
    if (!isSign(this.tokens[open], "(")) return false;
    return before === undefined || !(before.kind === "close" || isDotAt(before) || isSign(before, ">") || (before.kind === "word" && !NO_CALLEE.has(before.text)));
  }

  private apply({ start, end, parts, between }: Whole): void {
    if (parts.length < 2) return;
    const members = this.members.get(start) ?? new Set();
    this.members.set(start, members);
    const texts = parts.map((p) => (p === null ? UNKNOWN : p.end === p.start ? "" : (this.textAt(p) ?? UNKNOWN)));
    const join = (a: string, b: string): string => {
      if (a === "" && between !== ",") return b;
      return between === "/" && (a.endsWith("/") || b.startsWith("/")) ? a + b : a + between + b;
    };
    // The front of each part, from the left to the right, and what stands behind it, from the right to the left.
    let front = "";
    const fronts = texts.map((text, k) => {
      const own = k === 0 ? "" : join(front, text).slice(0, join(front, text).length - text.length);
      front = k === 0 ? text : own + text;
      if (front.length > 2 * MAX_SIDE) front = UNKNOWN + front.slice(-MAX_SIDE);
      return own.length > MAX_SIDE ? UNKNOWN + own.slice(-MAX_SIDE) : own;
    });
    let back = "";
    for (let k = parts.length - 1; k >= 0; k--) {
      const text = texts[k]!;
      const own = k === parts.length - 1 ? "" : join(text, back).slice(text.length);
      const part = parts[k]!;
      if (part !== null) {
        // `"/orders" + (a === "" ? "/b" : "/c")`: a text that is only a part of the value may be no part of the whole.
        const before = fronts[k] !== "" && this.textAt(part) === null ? UNKNOWN : fronts[k]!;
        for (const i of this.textsIn(part)) {
          if (before === "" && own === "") members.add(i);
          else this.add(i, before, own, members);
        }
      }
      back = text + own;
      if (back.length > 2 * MAX_SIDE) back = back.slice(0, MAX_SIDE) + UNKNOWN;
    }
    this.scanned.set(start, end);
  }

  private add(i: number, front: string, back: string, members: Set<number>): void {
    const fronts = front + (this.front.get(i) ?? "");
    const backs = (this.back.get(i) ?? "") + back;
    const times = (this.times.get(i) ?? 0) + 1;
    this.times.set(i, times);
    this.front.set(i, fronts.length > 2 * MAX_SIDE ? UNKNOWN + fronts.slice(-MAX_SIDE) : fronts);
    const isFull = backs.length > 2 * MAX_SIDE || times >= MAX_TIMES;
    this.back.set(i, isFull ? backs.slice(0, MAX_SIDE) + UNKNOWN : backs);
    // What comes behind a text that is full says nothing more of it.
    if (isFull) members.delete(i);
    else members.add(i);
  }
}

/** Sets the `whole` of every text that is a part of a longer one. */
export function joinTexts(scan: Pick<Scan, "tokens" | "pair" | "parent">): void {
  new Joins(scan).read();
}
