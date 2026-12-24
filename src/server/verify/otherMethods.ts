import { METHODS } from "../../shared/locator";
import { firstTokenAt, isMark, isWord, languageOf, scanFile, type Language, type Scan, type Token } from "./codeScan";
import { afterWhole, partsBy, subjectOf, truthOf, type Known } from "./conditions";
import { functionAt, methodEnd } from "./functionAt";
import { stripDot } from "./sanitize";
import { afterStatement, closesHead, endsAt } from "./statements";
import { afterValue } from "./statementReader";
import { isDot } from "./useOrder";

// R399 (R-1): in a handler of several methods the code that runs for others: `if (req.method === "POST") return create(req)`
// is none of `GET /orders`.

interface Range {
  start: number;
  end: number;
}

/** `req . method`, `method`, `request . getMethod ( )` */
const IS_METHOD = /(?:^|[ .])(?:get|http)?method(?: \( \))?$/i;
/** The most brackets around a comparison that belong to its condition. With more of them, nothing around it is known to run for one method. */
const MAX_GROUPS = 10;

class OtherMethods {
  readonly out: Range[] = [];
  private readonly known: Known;

  constructor(
    private readonly scan: Scan,
    private readonly language: Language,
    private readonly method: string,
  ) {
    const { tokens } = scan;
    this.known = {
      asks: (i) => METHODS.has(tokens[i]!.text.toUpperCase()) && IS_METHOD.test(subjectOf(scan, i) ?? ""),
      is: (i) => tokens[i]!.text.toUpperCase() === method,
    };
  }

  private add(start: number, end: number): void {
    if (start < end) this.out.push({ start, end });
  }

  read(start: number, end: number): Range[] {
    const { tokens } = this.scan;
    for (let i = start; i < end; i++) {
      const t = tokens[i]!;
      const isHead = isMark(tokens[i + 1], "(") && !isDot(tokens[i - 1]);
      if (isHead && isWord(t, "if")) this.readIf(i);
      else if (isHead && isWord(t, "switch")) this.readSwitch(i + 1);
      else if (t.kind !== "mark" && METHODS.has(t.text)) this.readKey(i);
      if (t.kind === "string" && this.known.asks(i) && !this.isTooDeep(i)) this.readChoice(i);
    }
    return this.out;
  }

  /** Whether more brackets stand around the comparison at `i` than are read; then the block around it is left out. */
  private isTooDeep(i: number): boolean {
    const { tokens, parent } = this.scan;
    let around = i;
    let n = 0;
    while (parent[around] !== -1 && !isMark(tokens[parent[around]!], "{")) {
      around = parent[around]!;
      n++;
    }
    if (n <= MAX_GROUPS) return false;
    this.add(parent[around]! + 1, this.blockEnd(around));
    return true;
  }

  /** Whether the statements between `start` and `end` leave the function, whatever else holds. */
  private leaves(start: number, end: number): boolean {
    const { tokens, parent } = this.scan;
    const from = isMark(tokens[start], "{") ? start + 1 : start;
    const level = parent[from]!;
    for (let i = from; i < end; i++) {
      if (parent[i] !== level || !(isWord(tokens[i], "return") || isWord(tokens[i], "throw")) || isDot(tokens[i - 1])) continue;
      const before = tokens[i - 1];
      if (i === from || isMark(before, "}") || isMark(before, ";") || (before!.line < tokens[i]!.line && !closesHead(this.scan, i - 1) && !isWord(before, "else"))) return true;
    }
    return false;
  }

  /** The end of the block around the token at `i`. */
  private blockEnd(i: number): number {
    const { tokens, pair, parent } = this.scan;
    return parent[i] === -1 ? tokens.length : pair[parent[i]!]!;
  }

  private readIf(i: number): void {
    const { scan, language } = this;
    const { tokens, pair } = scan;
    const close = pair[i + 1]!;
    const truth = truthOf(scan, i + 2, close, this.known);
    if (truth === null) return;
    const after = afterStatement(scan, close + 1, language);
    const end = afterWhole(scan, i, language);
    const behind = isWord(tokens[after], "else") ? after + 1 : after;
    if (truth) this.add(behind, end);
    else this.add(close + 1, after);
    if (truth ? this.leaves(close + 1, after) : behind < end && !isWord(tokens[behind], "if") && this.leaves(behind, end)) this.add(end, this.blockEnd(i));
  }

  private readSwitch(open: number): void {
    const { scan } = this;
    const { tokens, pair } = scan;
    const body = pair[open]! + 1;
    if (!isMark(tokens[body], "{") || !IS_METHOD.test(tokens.slice(open + 1, pair[open]!).map((t) => (t.text === "?." ? "." : t.text)).join(" "))) return;
    const close = pair[body]!;
    const isCase = (j: number): boolean => isWord(tokens[j], "case") || (isWord(tokens[j], "default") && isMark(tokens[j + 1], ":"));
    /** The groups of labels, with what stands below them. */
    const groups: { names: string[]; hasDefault: boolean; start: number; end: number }[] = [];
    for (let j = body + 1; j < close; ) {
      if (!isCase(j)) {
        j = tokens[j]!.kind === "open" ? pair[j]! + 1 : j + 1;
        continue;
      }
      const group = { names: [] as string[], hasDefault: false, start: j, end: close };
      while (j < close && isCase(j)) {
        if (isWord(tokens[j], "default")) group.hasDefault = true;
        while (j < close && !isMark(tokens[j], ":")) {
          if (tokens[j]!.kind === "string") group.names.push(tokens[j]!.text.toUpperCase());
          j = tokens[j]!.kind === "open" ? pair[j]! + 1 : j + 1;
        }
        j++;
      }
      group.start = Math.min(j, close);
      while (j < close && !isCase(j)) j = tokens[j]!.kind === "open" ? pair[j]! + 1 : j + 1;
      group.end = j;
      groups.push(group);
    }
    const isNamed = groups.some((g) => g.names.includes(this.method));
    for (const g of groups) if (!g.names.includes(this.method) && (isNamed || !g.hasDefault)) this.add(g.start, g.end);
  }

  /** `{ GET: list, POST: create }`, `{ POST(req) { … } }` */
  private readKey(i: number): void {
    const { scan, language } = this;
    const { tokens, parent } = scan;
    const before = tokens[i - 1];
    if (tokens[i]!.text === this.method || parent[i] === -1 || !isMark(tokens[parent[i]!], "{") || !(isMark(before, "{") || isMark(before, ",") || isWord(before, "async"))) return;
    if (isMark(tokens[i + 1], ":")) this.add(i + 2, functionAt(scan, i + 2)?.end ?? afterValue(scan, i + 2, language));
    else this.add(i + 1, methodEnd(scan, i) + 1);
  }

  /** `req.method === "POST" ? create(req) : list(req)`, `req.method === "POST" && create(req)` */
  private readChoice(i: number): void {
    const { scan } = this;
    const { tokens, pair, parent } = scan;
    for (let at = i; ; at = parent[at]!) {
      const open = parent[at]!;
      const head = tokens[open - 1];
      const isOpen = open !== -1 && isMark(tokens[open], "(");
      if (isOpen && ["if", "while", "switch", "for"].some((w) => isWord(head, w))) return;
      this.readLevel(at);
      const isCall = isOpen && (isWord(head) || head?.kind === "close") && !["return", "await", "case", "typeof"].some((w) => isWord(head, w));
      if (open === -1 || isMark(tokens[open], "{") || (isCall && !isDot(tokens[pair[open]! + 1]) && !isDot(tokens[open - 2]))) return;
    }
  }

  /** The parts of the expression around `at`, outside of brackets, that run for others. */
  private readLevel(at: number): void {
    const { scan, language } = this;
    const { tokens, pair } = scan;
    const isEdge = (t: Token): boolean => t.kind === "open" || [",", ";", "=", "=>", "->", ":", "?"].some((m) => isMark(t, m)) || isWord(t, "return") || isWord(t, "await");
    let start = at;
    while (start > 0 && !isEdge(tokens[start - 1]!) && !endsAt(scan, start, language)) start = tokens[start - 1]!.kind === "close" ? pair[start - 1]! : start - 1;
    const last = afterStatement(scan, start, language);
    let end = start;
    while (end < last && tokens[end]!.kind !== "close" && ![",", ":", "?"].some((m) => isMark(tokens[end], m))) end = tokens[end]!.kind === "open" ? pair[end]! + 1 : end + 1;
    if (isMark(tokens[end], "?")) {
      const truth = truthOf(scan, start, end, this.known);
      const colon = this.colonOf(end, last);
      if (truth === null || colon === -1) return;
      if (truth) this.add(colon + 1, afterValue(scan, colon + 1, language));
      else this.add(end + 1, colon);
      return;
    }
    for (const group of partsBy(scan, start, end, "||")) {
      const no = partsBy(scan, group.start, group.end, "&&").find((p) => truthOf(scan, p.start, p.end, this.known) === false);
      if (no !== undefined) this.add(no.end, group.end);
      if (truthOf(scan, group.start, group.end, this.known) === true) return this.add(group.end, end);
    }
  }

  private colonOf(sign: number, end: number): number {
    const { tokens, pair } = this.scan;
    let depth = 0;
    for (let j = sign + 1; j < end && tokens[j]!.kind !== "close"; j = tokens[j]!.kind === "open" ? pair[j]! + 1 : j + 1) {
      if (isMark(tokens[j], "?")) depth++;
      else if (isMark(tokens[j], ":") && depth-- === 0) return j;
    }
    return -1;
  }
}

const NONE: ReadonlySet<Token> = new Set();

/** The tokens from `first` to `last` (lines) that run for other methods than this one only. */
export function tokensOfOthers(path: string, lines: string[], first: number, last: number, method: string): ReadonlySet<Token> {
  const scan = scanFile(path, lines);
  const language = languageOf(stripDot(path));
  if (scan === null || language === null) return NONE;
  const { tokens } = scan;
  const ranges = new OtherMethods(scan, language, method).read(firstTokenAt(tokens, first), firstTokenAt(tokens, last + 1));
  if (ranges.length === 0) return NONE;
  const out = new Set<Token>();
  let from = 0;
  for (const r of ranges.sort((a, b) => a.start - b.start)) {
    for (let i = Math.max(from, r.start); i < r.end; i++) out.add(tokens[i]!);
    from = Math.max(from, r.end);
  }
  return out;
}
