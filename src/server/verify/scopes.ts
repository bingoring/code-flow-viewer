import { afterReturnType, afterTypes, isMark, isWord, readAnnotation, type Scan, type Token } from "./codeScan";

// R346 (2-12): which variable a name means where it stands. A function may have its own one of a name that is used around it.
// A block is named by the index of its bracket, the whole file by -1. Only a place that surely makes a variable counts: a
// name that is just read there (`(a, b = router) =>`) is not one of the block.

/** Whether the word at `i` is a member (`a.b`, `this.#b`); in `...b` it is none. */
export function isMember(tokens: Token[], i: number): boolean {
  return isMark(tokens[i - 1], "?.") || isMark(tokens[i - 1], "#") || (isMark(tokens[i - 1], ".") && !isMark(tokens[i - 2], "."));
}

const DECLARES = ["const", "let", "var"];

/** Whether a declaration begins in front of `i`. The `const` of `[a] as const` and of `<const T>` begins none. */
export function isDeclared(tokens: Token[], i: number): boolean {
  if (!DECLARES.some((w) => isWord(tokens[i - 1], w)) || isMember(tokens, i - 1)) return false;
  return (isWord(tokens[i]) || isMark(tokens[i], "{") || isMark(tokens[i], "[")) && !isWord(tokens[i - 2], "as") && !isMark(tokens[i - 2], "<");
}

/** Words that a value stands behind, so that a `{` there is an object and a `function` is no declaration. */
const BEFORE_VALUE = new Set(["return", "default", "yield", "await", "typeof", "throw", "new", "void", "delete", "in", "of", "case", "instanceof"]);
/** Words that go on with the expression of the line above. */
const GOES_ON = new Set(["in", "instanceof", "as", "satisfies"]);
/** Words that only a type stands behind. */
const IN_TYPE_ONLY = new Set(["is", "keyof", "typeof", "readonly", "unique", "infer", "extends"]);
/** The most tokens that are read back for the `?` of a `:`. */
const MAX_BACK = 500;

/** What the next `:` beside the token `i` belongs to: a condition or a `case` in front of it (`a ? !(b) : c`, `case (a):`), or neither. */
function awaitsColon({ tokens, pair }: Scan, i: number): "?" | "case" | null {
  let colons = 0;
  for (let j = i - 1, n = 0; j >= 0 && n < MAX_BACK; j--, n++) {
    const token = tokens[j]!;
    if (token.kind === "close") j = pair[j]!;
    else if (token.kind === "open" || isMark(token, ";") || isMark(token, ",")) return null;
    else if (isMark(token, ":")) colons++;
    else if (isMark(token, "?") || (isWord(token, "case") && !isMember(tokens, j))) {
      if (colons === 0) return isMark(token, "?") ? "?" : "case";
      colons--;
    }
  }
  return null;
}

/** Reads the names of a file that make a variable, from the top, so that a function is known before what is in it. */
class NameReader {
  /** For the token of each such name the block that sees the variable; null when no block does. */
  readonly made = new Map<number, number | null>();
  /** The `{` of the functions, and of the others that keep a `var` to themselves. */
  private readonly bodies = new Set<number>();
  /** The `{` of the classes and of the objects, where `a() {` is a method. In a block it is a call. */
  private readonly members = new Set<number>();
  /** The `(` behind a `function`. */
  private readonly functions = new Set<number>();
  /** For a bracket the body of the function around it. */
  private readonly around = new Map<number, number>();

  constructor(private readonly scan: Scan) {}

  read(): Map<number, number | null> {
    const { tokens } = this.scan;
    for (let i = 0; i < tokens.length; i++) {
      if (isMark(tokens[i], "(")) this.readParameters(i);
      else if (isMark(tokens[i], "{") && this.beginsObject(i)) this.members.add(i);
      else if (!isWord(tokens[i])) continue;
      else if (isMark(tokens[i + 1], "=>")) {
        if (!this.isReturnType(i)) this.bind(i, this.bodyOfArrow(i + 1));
      }
      else if (isDeclared(tokens, i + 1)) this.readDeclaration(i);
      else if (isMember(tokens, i) || isMark(tokens[i + 1], ":")) continue;
      else if (isWord(tokens[i], "function")) this.readFunction(i);
      else if (isWord(tokens[i], "class")) this.readClass(i);
      else if (isWord(tokens[i], "static") || isWord(tokens[i], "namespace") || isWord(tokens[i], "module")) this.readSpace(i);
      else if (isWord(tokens[i], "enum") && isWord(tokens[i + 1]) && isMark(tokens[i + 2], "{")) this.made.set(i + 1, this.scan.parent[i]!);
    }
    return this.made;
  }

  /** Whether the name at `i` ends the type in `(a): B => {`, `(a): b.C | D => {`, `(a): a is B => {`, and is not the parameter in `a ? (b) : c => {`. */
  private isReturnType(i: number): boolean {
    const { tokens } = this.scan;
    const before = tokens[i - 1];
    if (["|", "&", "."].some((m) => isMark(before, m)) || (isWord(before) && IN_TYPE_ONLY.has(before!.text))) return true;
    return isMark(before, ":") && isMark(tokens[i - 2], ")") && awaitsColon(this.scan, i - 1) === null;
  }

  /** The names in the pattern at `start`: `a`, `...a`, `{ a, b: c = 1, [d]: e }`, `[a, b]`. */
  private bind(start: number, block: number | null): void {
    const { tokens, pair } = this.scan;
    const patterns = [start];
    for (let at = patterns.pop(); at !== undefined; at = patterns.pop()) {
      while (isMark(tokens[at], ".")) at++;
      if (isWord(tokens[at])) this.made.set(at, block);
      else if (isMark(tokens[at], "[")) for (const part of this.partsOf(at)) patterns.push(part);
      else if (isMark(tokens[at], "{")) {
        for (const part of this.partsOf(at)) {
          const key = isMark(tokens[part], "[") ? pair[part]! : part;
          patterns.push(isMark(tokens[key + 1], ":") ? key + 2 : part);
        }
      }
    }
  }

  /** Where the parts of a bracket begin, which its commas divide. */
  private partsOf(open: number): number[] {
    const parts: number[] = [];
    for (let at = open + 1; at < this.scan.pair[open]!; at = this.endOf(at, false) + 1) parts.push(at);
    return parts;
  }

  /** The index of what ends the part at `start`: a comma, a `;`, the bracket around it, or the first token of the next statement. */
  private endOf(start: number, isStatement: boolean): number {
    const { tokens, pair } = this.scan;
    let i = start;
    for (; i < tokens.length; i++) {
      const token = tokens[i]!;
      if (token.kind === "close" || isMark(token, ",") || isMark(token, ";")) break;
      if (isStatement && i > start && (this.beginsLine(i) || isDeclared(tokens, i + 1))) break;
      i = token.kind === "open" ? pair[i]! : Math.max(i, afterTypes(tokens, i) - 1);
    }
    return i;
  }

  /** Whether a statement without a semicolon ends in front of `i`: a line ends there and nothing goes on with it. */
  private beginsLine(i: number): boolean {
    const [before, token] = [this.scan.tokens[i - 1]!, this.scan.tokens[i]!];
    const goesOn = token.kind === "mark" || isMark(token, "(") || isMark(token, "[") || (token.kind === "word" && GOES_ON.has(token.text));
    return token.line > before.line && !goesOn && (before.kind === "word" || before.kind === "string" || before.kind === "close" || isMark(before, ">"));
  }

  /** `const a = 1, { b } = c`. */
  private readDeclaration(i: number): void {
    const { tokens, parent } = this.scan;
    const around = parent[i]!;
    const inHead = isMark(tokens[around], "(");
    const block = isWord(tokens[i], "var") ? this.functionAround(i) : inHead ? this.blockBehind(around) : around;
    for (let at = i + 1; ; ) {
      this.bind(at, block);
      at = this.endOf(at, !inHead) + 1;
      if (!isMark(tokens[at - 1], ",")) return;
    }
  }

  private functionAround(i: number): number {
    const passed: number[] = [];
    let block = this.scan.parent[i]!;
    for (; block !== -1 && !this.bodies.has(block) && !this.around.has(block); block = this.scan.parent[block]!) passed.push(block);
    const found = this.bodies.has(block) ? block : (this.around.get(block) ?? -1);
    for (const b of passed) this.around.set(b, found);
    return found;
  }

  private blockBehind(open: number): number | null {
    const behind = this.scan.pair[open]! + 1;
    return isMark(this.scan.tokens[behind], "{") ? behind : null;
  }

  private bodyOfArrow(arrow: number): number | null {
    return isMark(this.scan.tokens[arrow + 1], "{") ? this.addBody(arrow + 1) : null;
  }

  private addBody(open: number): number {
    this.bodies.add(open);
    return open;
  }

  private readFunction(i: number): void {
    const { tokens, parent } = this.scan;
    const name = isMark(tokens[i + 1], "*") ? i + 2 : i + 1;
    const open = afterTypes(tokens, isWord(tokens[name]) ? name + 1 : name);
    if (!isMark(tokens[open], "(")) return;
    this.functions.add(open);
    if (isWord(tokens[name])) this.made.set(name, this.isValue(isWord(tokens[i - 1], "async") ? i - 1 : i) ? null : parent[i]!);
  }

  private readClass(i: number): void {
    const { tokens, pair, parent } = this.scan;
    if (isWord(tokens[i + 1]) && !isWord(tokens[i + 1], "extends")) this.made.set(i + 1, this.isValue(i) ? null : parent[i]!);
    for (let j = i + 1; j < tokens.length; j++) {
      if (isMark(tokens[j], "{")) return void this.members.add(j);
      if (tokens[j]!.kind === "close" || isMark(tokens[j], ";") || isMark(tokens[j], "=") || isWord(tokens[j], "class")) return;
      j = tokens[j]!.kind === "open" ? pair[j]! : Math.max(j, afterTypes(tokens, j) - 1);
    }
  }

  /** `static {`, `namespace a.b {`: a `var` in it is its own. */
  private readSpace(i: number): void {
    const { tokens } = this.scan;
    let open = i + 1;
    if (!isWord(tokens[i], "static")) {
      if (!isWord(tokens[open]) && tokens[open]?.kind !== "string") return; // `if (module) {`
      for (open++; isMark(tokens[open], "."); ) open += 2;
    }
    if (!isMark(tokens[open], "{")) return;
    this.addBody(open);
    if (open > i + 1 && isWord(tokens[i + 1])) this.made.set(i + 1, this.scan.parent[i]!);
  }

  /** Whether what begins at `i` is a value, and not a statement: its name is not seen around it. */
  private isValue(i: number): boolean {
    const before = this.scan.tokens[i - 1];
    if (before === undefined) return false;
    if (before.kind === "word") return before.text !== "default" && BEFORE_VALUE.has(before.text);
    return before.kind === "open" ? before.text !== "{" : before.kind === "mark" && before.text !== ";" && before.text !== ">";
  }

  /** Whether the `{` at `i` is that of an object. In a block `a: {` may be a label or a `case`. */
  private beginsObject(i: number): boolean {
    const { tokens, parent } = this.scan;
    const before = tokens[i - 1];
    if (before === undefined || this.bodies.has(i)) return false;
    if (before.kind === "word") return BEFORE_VALUE.has(before.text);
    if (isMark(before, ":")) return this.members.has(parent[i]!) || isMark(tokens[parent[i]!], "(") || isMark(tokens[parent[i]!], "[") || awaitsColon(this.scan, i - 1) === "?";
    return before.kind === "open" ? before.text !== "{" : before.kind === "mark" && ![";", "=>", ">"].includes(before.text) && !this.closesValue(i - 1);
  }

  /** Whether the sign at `i` ends the value in front of it: `a!`, `a++`. */
  private closesValue(i: number): boolean {
    const { tokens } = this.scan;
    const [value, sign] = [tokens[i - 1], tokens[i]!];
    if (!sign.tight || value === undefined) return false;
    if (isMark(sign, "!")) return value.kind === "close" || (value.kind === "word" && !BEFORE_VALUE.has(value.text));
    return ["+", "-"].some((m) => isMark(sign, m) && isMark(value, m));
  }

  /** The names in the bracket at `open`, when these are parameters or what a `catch` takes. */
  private readParameters(open: number): void {
    const { tokens } = this.scan;
    const block = this.blockOfParameters(open);
    if (block === undefined) return;
    for (let at of this.partsOf(open)) {
      for (let note = readAnnotation(this.scan, at); note !== null; note = readAnnotation(this.scan, at)) at = note.end;
      while (isWord(tokens[at]) && isWord(tokens[at + 1])) at++; // `private readonly a: A`
      this.bind(at, block);
    }
  }

  /** The block that sees the parameters in the bracket at `open`, null when they have none; undefined when it holds no parameters. */
  private blockOfParameters(open: number): number | null | undefined {
    const { tokens, pair, parent } = this.scan;
    const [before, behind] = [tokens[open - 1], pair[open]! + 1];
    if (isWord(before, "catch") && !isMember(tokens, open - 1)) return this.blockBehind(open);
    // The `:` may be that of `a ? (b) : c => {`, and behind a name `(b)` is a call.
    const mayHaveType = before === undefined || before.kind === "open" || (before.kind === "mark" && before.text !== "?.") || (before.kind === "word" && (before.text === "async" || BEFORE_VALUE.has(before.text)));
    const arrow = isMark(tokens[behind], "=>") ? behind : isMark(tokens[behind], ":") && mayHaveType && awaitsColon(this.scan, open) === null ? afterReturnType(this.scan, behind, "=>") : -1;
    if (arrow !== -1) return this.bodyOfArrow(arrow);
    const isFunction = this.functions.has(open);
    // In a class or an object an `if (a) {` is a method of that name.
    if (!isFunction && !this.members.has(parent[open]!)) return undefined;
    const body = afterReturnType(this.scan, behind, "{");
    return body !== -1 ? this.addBody(body) : isFunction ? null : undefined;
  }
}

/** What is read of a file once (R345). */
interface Names {
  /** Where each word stands, as indexes of the tokens. */
  words: Map<string, number[]>;
  /** The same for each text that is alone in its brackets: `this["app"]`. */
  keys: Map<string, number[]>;
  made: Map<number, number | null>;
  /** For each name the block whose variable it means in a block: first of those that have their own, of the others once they are asked for. */
  meant: Map<string, Map<number, number>>;
  /** For each name that was asked for and each block, where the name means the variable of that block. */
  places: Map<string, Map<number, number[]>>;
}

const files = new WeakMap<Scan, Names>();

function namesOf(scan: Scan): Names {
  const known = files.get(scan);
  if (known !== undefined) return known;
  const names: Names = { words: new Map(), keys: new Map(), made: new NameReader(scan).read(), meant: new Map(), places: new Map() };
  const add = (places: Map<string, number[]>, text: string, i: number): void => {
    const same = places.get(text);
    if (same === undefined) places.set(text, [i]);
    else same.push(i);
  };
  for (const [i, { kind, text }] of scan.tokens.entries()) {
    if (kind === "string" && isMark(scan.tokens[i - 1], "[") && isMark(scan.tokens[i + 1], "]")) add(names.keys, text, i);
    if (kind !== "word") continue;
    add(names.words, text, i);
    const block = names.made.get(i) ?? null;
    if (block === null) continue;
    if (!names.meant.has(text)) names.meant.set(text, new Map());
    names.meant.get(text)!.set(block, block);
  }
  files.set(scan, names);
  return names;
}

/** Where a word stands in a file, as indexes of its tokens. */
export const wordsOf = (scan: Scan, word: string): number[] => namesOf(scan).words.get(word) ?? [];

/** Where a text stands alone in its brackets. */
export const keysOf = (scan: Scan, text: string): number[] => namesOf(scan).keys.get(text) ?? [];

/** The block that sees the variable that the name at `i` makes; null when no block does, undefined when it makes none. */
export const madeIn = (scan: Scan, i: number): number | null | undefined => namesOf(scan).made.get(i);

/** The block whose variable the name means at the token `i`; -1 also when no block is known to have one. */
export function blockOf(scan: Scan, name: string, i: number): number {
  const { meant } = namesOf(scan);
  const known = meant.get(name) ?? new Map<number, number>();
  meant.set(name, known);
  const passed: number[] = [];
  let block = scan.parent[i]!;
  for (; block !== -1 && !known.has(block); block = scan.parent[block]!) passed.push(block);
  const found = known.get(block) ?? -1;
  for (const b of passed) known.set(b, found);
  return found;
}

/** Where a name means the variable of the block, members with that name included: the places that make it, and those that name it below. */
export function placesIn(scan: Scan, name: string, block: number): number[] {
  const { places } = namesOf(scan);
  let known = places.get(name);
  if (known === undefined) {
    known = new Map();
    places.set(name, known);
    for (const i of wordsOf(scan, name)) {
      const own = madeIn(scan, i) === undefined ? blockOf(scan, name, i) : madeIn(scan, i);
      if (own === undefined || own === null) continue;
      const same = known.get(own);
      if (same === undefined) known.set(own, [i]);
      else same.push(i);
    }
  }
  return known.get(block) ?? [];
}
