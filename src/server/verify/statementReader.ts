import { firstTokenAt, isMark, isWord, languageOfPart, partOf, scanFile, scanPart, type Language, type Scan, type Token } from "./codeScan";
import { afterStatement, goesOn } from "./statements";
import { callOpen, isDot } from "./useOrder";

// R356 (R-1): the calls of a registration statement, and how they stand to each other.

/** A call: its name is at `name`, its arguments are between `open` and `close`. */
export interface Call {
  name: number;
  open: number;
  close: number;
}

/** The tokens that say what a start point leads to. */
export interface Unit {
  start: number;
  end: number;
  /** The call around them, or null. */
  call: Call | null;
  /** Whether they are statements that run, and not what is handed over: they call the handler, and take no filter. */
  runs?: true;
}

/** The tokens of a statement, and the index of its first one in the tokens of the file (null when the file is not read for sure). */
export interface Statement {
  scan: Scan;
  language: Language;
  offset: number | null;
}

export function readStatement(path: string, lines: string[], first: number, last: number): Statement | null {
  const language = languageOfPart(path);
  if (language === null) return null;
  const file = scanFile(path, lines);
  if (file !== null) {
    const from = firstTokenAt(file.tokens, first);
    return { scan: partOf(file.tokens, from, firstTokenAt(file.tokens, last + 1)), language, offset: from };
  }
  const own = scanPart(path, language, lines, first, last);
  return own === null ? null : { scan: partOf(own.tokens, 0, own.tokens.length), language, offset: null };
}

/** Words in front of a `(` that is no call. */
const NO_CALL = new Set(["if", "for", "while", "switch", "catch", "return", "function", "await", "typeof", "with", "in", "of", "case", "when"]);

function callsOf({ tokens, pair }: Scan): Call[] {
  return tokens.flatMap((_, name): Call[] => {
    const isKey = tokens[name]!.kind === "string" && isMark(tokens[name - 1], "[") && isMark(tokens[name + 1], "]"); // `router["get"](`
    if (!isKey && !isWord(tokens[name])) return [];
    if (isWord(tokens[name - 1], "function") || (!isKey && NO_CALL.has(tokens[name]!.text) && !isDot(tokens[name - 1]))) return [];
    const open = callOpen(tokens, isKey ? name + 2 : name + 1);
    return open === -1 ? [] : [{ name, open, close: pair[open]! }];
  });
}

/** Reads the places of one statement. */
export class StatementReader {
  readonly calls: Call[];
  readonly scan: Scan;
  readonly language: Language;
  private readonly byClose: Map<number, Call>;
  private readonly byOpen: Map<number, Call>;
  private readonly byName: Map<number, Call>;

  constructor({ scan, language }: Statement) {
    this.scan = scan;
    this.language = language;
    this.calls = callsOf(scan);
    this.byClose = new Map(this.calls.map((c) => [c.close, c]));
    this.byOpen = new Map(this.calls.map((c) => [c.open, c]));
    this.byName = new Map(this.calls.map((c) => [c.name, c]));
  }

  nameOf(call: Call): string {
    return this.scan.tokens[call.name]!.text;
  }

  isDecorator({ name }: Call): boolean {
    let i = name;
    while (isMark(this.scan.tokens[i - 1], ".")) i -= 2;
    return isMark(this.scan.tokens[i - 1], "@");
  }

  /** The call whose result this one is made on: `a.b(c)` for the `d` of `a.b(c).d(e)`. */
  before({ name }: Call): Call | undefined {
    const { tokens } = this.scan;
    if (!isDot(tokens[name - 1])) return undefined;
    return this.byClose.get(isMark(tokens[name - 2], "!") ? name - 3 : name - 2);
  }

  /** The call that is made on the result of this one. */
  behind({ close }: Call): Call | undefined {
    const { tokens } = this.scan;
    const dot = isMark(tokens[close + 1], "!") ? close + 2 : close + 1;
    return isDot(tokens[dot]) ? this.byName.get(dot + 1) : undefined;
  }

  /** The call whose name is the token `i`. */
  callAt(i: number): Call | undefined {
    return this.byName.get(i);
  }

  /** The call whose `(` is at `open`. */
  callOf(open: number): Call | undefined {
    return this.byOpen.get(open);
  }

  /** Where the first call of a chain is: two calls of one chain have the same. */
  rootOf(call: Call): number {
    let first = call;
    for (let c: Call | undefined = call; c !== undefined; c = this.before(c)) first = c;
    return first.open;
  }

  /** The nearest call around the token `i`, or null. */
  callAround(i: number): Call | null {
    const { tokens, parent } = this.scan;
    let open = parent[i]!;
    while (open !== -1 && !isMark(tokens[open], "(")) open = parent[open]!;
    return this.byOpen.get(open) ?? null;
  }

  /** The end of the statement that starts at `i`. */
  statementEnd(i: number): number {
    return Math.min(this.scan.tokens.length, Math.max(i, afterStatement(this.scan, i, this.language)));
  }

  /** The calls around the token `i`, from the inside to the outside, and whether a function stands between the two. */
  callsAround(i: number): { call: Call; isInFunction: boolean }[] {
    const { tokens, parent } = this.scan;
    const out: { call: Call; isInFunction: boolean }[] = [];
    let isInFunction = false;
    for (let at = i; at !== -1; at = parent[at]!) {
      isInFunction ||= this.isBehindArrow(at) || (isMark(tokens[at], "{") && at !== i && (isMark(tokens[at - 1], ")") || isMark(tokens[at - 1], "=>")));
      const call = this.byOpen.get(parent[at]!);
      if (call !== undefined) out.push({ call, isInFunction });
    }
    return out;
  }

  /** Whether the token at `i` is a part of what an arrow gives: `(m) => run(m)`. */
  private isBehindArrow(i: number): boolean {
    const { tokens, pair } = this.scan;
    for (let j = i - 1, n = 0; j >= 0 && n < MAX_AROUND; j = tokens[j]!.kind === "close" ? pair[j]! - 1 : j - 1, n++) {
      if (tokens[j]!.kind === "open" || (pair[j] === -1 && tokens[j]!.kind === "close") || isMark(tokens[j], ",") || isMark(tokens[j], ";")) return false;
      if (isMark(tokens[j], "=>") || isMark(tokens[j], "->")) return true;
    }
    return false;
  }
}

/** The most tokens in front of another one in which an arrow is looked for. */
const MAX_AROUND = 200;

/** Whether what stands between two tokens is made of texts and numbers only, with their keys. */
export function holdsOnlyTexts({ tokens }: Scan, start: number, end: number): boolean {
  for (let i = start; i < end; i++) {
    const t = tokens[i]!;
    const isKey = isMark(tokens[i + 1], ":");
    if ((t.kind === "word" && !isKey && !/^(?:\d.*|true|false|null)$/.test(t.text)) || isMark(t, "=>")) return false;
  }
  return true;
}

/** Whether a value is over in front of the token at `i`, which stands on another line than the one before. */
function endsLine(tokens: Token[], i: number, language: Language): boolean {
  const [before, next] = [tokens[i - 1]!, tokens[i]!];
  return next.line !== before.line && before.kind !== "mark" && before.kind !== "open" && !goesOn(next, language);
}

/**
 * The end of a value that starts at `i`: a comma, a `;`, the bracket around it, or the end of a line that asks for no more. One
 * that is longer than `most` tokens is not read to its end: the index is one in it, behind that many.
 */
export function afterValue({ tokens, pair }: Scan, i: number, language: Language, most = Infinity): number {
  let j = i;
  while (j < tokens.length && j - i <= most && tokens[j]!.kind !== "close" && !isMark(tokens[j], ",") && !isMark(tokens[j], ";") && !(j > i && endsLine(tokens, j, language))) j = tokens[j]!.kind === "open" ? pair[j]! + 1 : j + 1;
  return Math.min(j, tokens.length);
}
