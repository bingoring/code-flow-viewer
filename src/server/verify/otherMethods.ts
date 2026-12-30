import { METHODS } from "../../shared/locator";
import { firstTokenAt, isMark, isWord, languageOf, scanFile, type Language, type Scan, type Token } from "./codeScan";
import { isOfAnother, isOtherMember, knownMethod, knownName, namesMethod } from "./comparedValue";
import { afterWhole, partsBy, textBetween, truthOf, type Known, type Truth } from "./conditions";
import { standsInFunction } from "./fileMethods";
import { functionAt, methodEnd } from "./functionAt";
import { isForOne } from "./oneMethod";
import { stripDot } from "./sanitize";
import { afterStatement, closesHead, endsAt } from "./statements";
import { afterValue } from "./statementReader";
import { isDot } from "./useOrder";

// R399 (R-1): in a handler of several methods the code that runs for others: `if (req.method === "POST") return create(req)`
// is none of `GET /orders`. R416: nor is in a step of one action what runs for another. Where a condition says something of
// the value and is not read, nothing that it decides is known to run.

interface Range {
  start: number;
  end: number;
}

/** The most brackets around a comparison that belong to its condition. With more of them, nothing around it is known to run for one method. */
const MAX_GROUPS = 10;

/** The most brackets around a call that are read (R515). With more of them it is taken for one of a router: what it is given is not known to run for the method. */
const MAX_WRAPS = 100;

/** The most tokens of the head of a `when` that are read (R515). What a longer one asks for is not known. */
const MAX_HEAD = 300;

class OtherRuns {
  readonly out: Range[] = [];
  /** The levels of expressions that are read, by the bracket around them. */
  private readonly levels = new Map<number, Range>();
  /** The statements that those stand in. */
  private readonly statements = new Map<number, Range>();
  /** Where an `else if` ends, and the last value of a choice, by the first token: those in a chain end where the first one does (R515). */
  private readonly ends = new Map<number, number>();
  /** The first token that is read. */
  private first = 0;

  /** `method` is that of an endpoint, whose handlers may stand in a table or a chain. */
  constructor(
    private readonly scan: Scan,
    private readonly language: Language,
    private readonly known: Known,
    private readonly method: string | null,
  ) {}

  private add(start: number, end: number): void {
    if (start < end) this.out.push({ start, end });
  }

  read(start: number, end: number): Range[] {
    const { tokens } = this.scan;
    this.first = start;
    for (let i = start; i < end; i++) {
      const t = tokens[i]!;
      const isHead = isMark(tokens[i + 1], "(") && !isDot(tokens[i - 1]);
      if (this.language === "kotlin" && isWord(t, "when") && !isDot(tokens[i - 1])) this.readWhen(i + 1);
      if (isHead && isWord(t, "if")) this.readIf(i);
      else if (isHead && isWord(t, "switch")) this.readSwitch(i + 1);
      else if (t.kind !== "mark" && this.method !== null && METHODS.has(t.text)) this.readKey(i, this.method);
      if (this.method !== null && t.kind === "word") this.readCall(i, this.method);
      // What a name is given may ask; the name in front of it does not: `const isOpen = allow && (x.action === "paid") && pay(x)`.
      // One that is `method` itself stays unread, as nobody knows what it holds then: `const method = raw.method === WRITE && create(raw)`.
      if (isMark(tokens[i + 1], "=") && !/method$/i.test(t.text)) continue;
      const mayAsk = t.kind === "string" ? this.known.asks(i) : t.kind === "word" && this.known.names?.(i) === true;
      if ((mayAsk || (t.kind !== "mark" && this.known.says?.(i, i + 1) === true)) && !this.isTooDeep(i)) this.readChoice(i);
    }
    return this.out;
  }

  /** Whether more brackets stand around the comparison at `i` than are read; then the block around it is left out. An `if` is read by itself: what is left out there is what it asks. */
  private isTooDeep(i: number): boolean {
    const { tokens, pair, parent } = this.scan;
    let around = i;
    let n = 0;
    while (parent[around] !== -1 && !isMark(tokens[parent[around]!], "{")) {
      around = parent[around]!;
      n++;
    }
    const isInIf = isWord(tokens[around - 1], "if");
    if (n <= MAX_GROUPS || (isInIf && tokens[i]!.kind === "string")) return false;
    if (isInIf) this.add(around + 1, pair[around]!);
    else this.add(parent[around]! + 1, this.blockEnd(around));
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
    const end = this.ends.get(i) ?? afterWhole(scan, i, language);
    const behind = isWord(tokens[after], "else") ? after + 1 : after;
    if (behind !== after && isWord(tokens[behind], "if")) this.ends.set(behind, end);
    if (truth !== false) this.add(behind, end);
    if (truth !== true) this.add(close + 1, after);
    const isLeft = (truth !== false && this.leaves(close + 1, after)) || (truth !== true && behind < end && !isWord(tokens[behind], "if") && this.leaves(behind, end));
    // R510: where only requests of the method come in, one that is not read lets some of them pass.
    if (isLeft && !(truth === "unread" && this.method !== null && isForOne(scan, i, this.first, this.method))) this.add(end, this.blockEnd(i));
  }

  /** A `when` of Kotlin that asks for the value: which of its branches runs is not read, so none of them is known to. */
  private readWhen(at: number): void {
    const { scan, known } = this;
    const { tokens, pair } = scan;
    const body = isMark(tokens[at], "(") ? pair[at]! + 1 : at;
    if (!isMark(tokens[body], "{")) return;
    const close = pair[body]!;
    if (body - at > MAX_HEAD) return this.add(body + 1, close);
    // `when (val method = payment.method)`
    const from = isWord(tokens[at + 1], "val") && isMark(tokens[at + 3], "=") ? at + 4 : at + 1;
    const head = textBetween(tokens, from, body - 2);
    const chosen = body > at ? (known.chooses?.(from, body - 1) ?? null) : null;
    // R511: that of a payment is none, unless a branch names a method.
    const isAnother = chosen === null ? isOfAnother(head) : chosen === "other";
    let asks = body > at && ((!isAnother && (known.isValue?.(head, at) === true || known.mayBe?.(head, at) === true || chosen !== null)) || known.says?.(at + 1, body - 1) === true);
    for (let j = body + 1, start = j; j < close && !asks; j = tokens[j]!.kind === "open" ? pair[j]! + 1 : j + 1) {
      if (tokens[j]!.line > tokens[j - 1]!.line && !isMark(tokens[j - 1], ",")) start = j;
      if (!isMark(tokens[j], "->")) continue;
      asks = truthOf(scan, start, j, known) !== null || (this.method !== null && tokens.slice(start, j).some((t) => (t.kind === "string" && METHODS.has(t.text)) || (isAnother && t.kind === "word" && namesMethod(t.text))));
      start = j + 1;
    }
    if (asks) this.add(body + 1, close);
  }

  private readSwitch(open: number): void {
    const { scan } = this;
    const { tokens, pair } = scan;
    const body = pair[open]! + 1;
    if (!isMark(tokens[body], "{")) return;
    const close = pair[body]!;
    const asks = this.switchAsks(open, body);
    if (asks !== true) {
      if (asks === "unread") this.add(body + 1, close);
      return;
    }
    /** The groups of labels, with what stands below them. */
    const groups: { isOwn: boolean; hasDefault: boolean; isOpen: boolean; start: number; end: number }[] = [];
    for (let j = body + 1; j < close; ) {
      if (!this.isLabel(j)) {
        j = tokens[j]!.kind === "open" ? pair[j]! + 1 : j + 1;
        continue;
      }
      const group = { isOwn: false, hasDefault: false, isOpen: false, start: j, end: close };
      while (j < close && this.isLabel(j)) {
        const end = this.labelEnd(j, close);
        if (isWord(tokens[j], "default")) group.hasDefault = true;
        else for (const part of partsBy(scan, j + 1, end, ",")) group.isOpen ||= this.isOpenLabel(tokens.slice(part.start, part.end));
        for (; j < end; j = tokens[j]!.kind === "open" ? pair[j]! + 1 : j + 1) if (this.known.isOwn?.(j) === true || (tokens[j]!.kind === "string" && this.method === tokens[j]!.text.toUpperCase())) group.isOwn = true;
        j = end + 1;
      }
      group.start = Math.min(j, close);
      while (j < close && !this.isLabel(j)) j = tokens[j]!.kind === "open" ? pair[j]! + 1 : j + 1;
      group.end = j;
      groups.push(group);
    }
    const isNamed = groups.some((g) => g.isOwn);
    // R509: a label that is not read may be the method, and then its group runs and not the `default`.
    const isOpen = !isNamed && groups.some((g) => g.isOpen);
    for (const g of groups) {
      const mayRun = isNamed ? g.isOwn : g.hasDefault || (isOpen && g.isOpen);
      if (!mayRun || isOpen) this.add(g.start, g.end);
      if (mayRun && this.leaves(g.start, g.end)) this.add(close + 1, this.blockEnd(open));
    }
  }

  /** Whether a label begins at `j`: `case "GET":`, `default:`, and in Java `case "GET" ->` (R504). */
  private isLabel(j: number): boolean {
    const { tokens } = this.scan;
    return isWord(tokens[j], "case") || (isWord(tokens[j], "default") && this.endsLabel(j + 1));
  }

  private endsLabel(j: number): boolean {
    const { tokens } = this.scan;
    return isMark(tokens[j], ":") || isMark(tokens[j], "->");
  }

  /** The index of the sign that ends the label at `start`, or `end` when none does. */
  private labelEnd(start: number, end: number): number {
    const { tokens, pair } = this.scan;
    let j = start;
    while (j < end && !this.endsLabel(j)) j = tokens[j]!.kind === "open" ? pair[j]! + 1 : j + 1;
    return Math.min(j, end);
  }

  /** R509: whether a label may be the method, as it is made of words that name no other one: `CREATE_METHOD`, not `Http.Put`. */
  private isOpenLabel(label: Token[]): boolean {
    const last = label.filter((t) => t.kind === "word").at(-1);
    // `"GET"`, `"GET" as Method`
    if (this.method === null || last === undefined || (label[0]!.kind === "string" && isWord(label[1], "as"))) return false;
    // `VERBS["create"]`, `Options.write`
    return label.some((t) => t.kind === "open") || !namesMethod(last.text) || namesMethod(last.text, this.method);
  }

  /**
   * R416: whether a `switch` asks for the value, and `unread` when it or a label of it asks for something about the value:
   * `switch (true) { case isPost: … }`. The method of something is that of a request where a label is one, and may be it
   * where a label is no text: `switch (request.raw.method) { case METHOD_GET: … }`. R511: that of a payment is none.
   */
  private switchAsks(open: number, body: number): Truth {
    const { tokens, pair } = this.scan;
    const head = textBetween(tokens, open + 1, body - 2);
    if (this.known.isValue?.(head, open) === true) return true;
    const mayBe = this.known.mayBe?.(head, open) === true;
    // R503: which one of several values it is, is not known: `switch (override || raw.method) { … }`.
    const chosen = this.known.chooses?.(open + 1, body - 1) ?? null;
    const isAnother = chosen === null ? isOfAnother(head) : chosen === "other";
    /** Whether a label may be a method: a text of one, or a word where the head may be the method. */
    const mayName = (t: Token): boolean => (t.kind === "string" ? METHODS.has(chosen === null ? t.text : t.text.toUpperCase()) && !isOtherMember(head) : (mayBe || chosen !== null) && t.kind === "word" && (namesMethod(t.text) || !isAnother));
    const close = pair[body]!;
    let isUnread = this.known.says?.(open + 1, body - 1) === true;
    for (let j = body + 1; j < close; j = tokens[j]!.kind === "open" ? pair[j]! + 1 : j + 1) {
      if (!isWord(tokens[j], "case")) continue;
      const from = j;
      j = this.labelEnd(j, close);
      const label = tokens.slice(from + 1, j);
      if (mayBe && label.some((t) => METHODS.has(t.kind === "string" ? t.text.toUpperCase() : t.text))) return true;
      isUnread ||= this.known.says?.(from + 1, j) === true || label.some(mayName);
    }
    return isUnread ? "unread" : false;
  }

  /** `{ GET: list, POST: create }`, `{ POST(req) { … } }` */
  private readKey(i: number, method: string): void {
    const { scan, language } = this;
    const { tokens, parent } = scan;
    const before = tokens[i - 1];
    if (tokens[i]!.text === method || parent[i] === -1 || !isMark(tokens[parent[i]!], "{") || !(isMark(before, "{") || isMark(before, ",") || isWord(before, "async"))) return;
    if (isMark(tokens[i + 1], ":")) this.add(i + 2, functionAt(scan, i + 2)?.end ?? afterValue(scan, i + 2, language));
    else this.add(i + 1, methodEnd(scan, i) + 1);
  }

  /** R416: what a router that a file exports takes for another method: `handler.post(create)`, `withSession(nc().get(list).post(create))`. */
  private readCall(i: number, method: string): void {
    const { tokens, pair, parent } = this.scan;
    const name = tokens[i]!.text.toUpperCase();
    if (name === method || !METHODS.has(name) || !isDot(tokens[i - 1]) || !isMark(tokens[i + 1], "(")) return;
    if (parent[i] === -1 || (this.language === "js" && this.isWrappedRouter(i, method))) this.add(i + 2, pair[i + 1]!);
  }

  /** Whether the call at `i`, which stands in brackets, can be one of a router: it is in no function, and not what the method itself is given: `app.post("/orders", cache.delete(create))`. */
  private isWrappedRouter(i: number, method: string): boolean {
    const { tokens, parent } = this.scan;
    let n = 0;
    for (let at = parent[i]!; at !== -1; at = parent[at]!) {
      if (++n > MAX_WRAPS) return true;
      if (isMark(tokens[at], "(") && isDot(tokens[at - 2]) && tokens[at - 1]!.text.toUpperCase() === method) return false;
    }
    return standsInFunction(this.scan, i) !== true;
  }

  /** `req.method === "POST" ? create(req) : list(req)`, `req.method === "POST" && create(req)` */
  private readChoice(i: number): void {
    const { tokens, parent } = this.scan;
    for (let at = i; ; at = parent[at]!) {
      const open = parent[at]!;
      const head = tokens[open - 1];
      const isOpen = open !== -1 && isMark(tokens[open], "(");
      if (isOpen && ["if", "while", "switch", "for"].some((w) => isWord(head, w))) return;
      this.readLevel(at);
      if (open === -1 || isMark(tokens[open], "{")) return;
    }
  }

  /** The parts of the expression around `at`, outside of brackets, that run for others. */
  private readLevel(at: number): void {
    const { scan, language } = this;
    const { tokens, pair, parent } = scan;
    const around = parent[at]!;
    const level = this.levels.get(around);
    if (level !== undefined && at >= level.start && at < level.end) return;
    const isEdge = (t: Token): boolean => t.kind === "open" || [",", ";", "=", "=>", "->", ":", "?"].some((m) => isMark(t, m)) || isWord(t, "return") || isWord(t, "await");
    let start = at;
    while (start > 0 && !isEdge(tokens[start - 1]!) && !endsAt(scan, start, language)) start = tokens[start - 1]!.kind === "close" ? pair[start - 1]! : start - 1;
    const known = this.statements.get(around);
    const last = known !== undefined && start >= known.start && start < known.end ? known.end : afterStatement(scan, start, language);
    this.statements.set(around, { start, end: last });
    let end = start;
    while (end < last && tokens[end]!.kind !== "close" && ![",", ":", "?"].some((m) => isMark(tokens[end], m))) end = tokens[end]!.kind === "open" ? pair[end]! + 1 : end + 1;
    this.levels.set(around, { start, end: Math.max(end, at + 1) });
    if (isMark(tokens[end], "?")) {
      const truth = truthOf(scan, start, end, this.known);
      const colon = this.colonOf(end, last);
      if (truth === null || colon === -1) return;
      if (truth !== false) {
        const after = this.ends.get(start) ?? afterValue(scan, colon + 1, language);
        this.ends.set(colon + 1, after);
        this.add(colon + 1, after);
      }
      if (truth !== true) this.add(end + 1, colon);
      return;
    }
    for (const group of partsBy(scan, start, end, "||")) {
      const isNot = (truth: Truth): boolean => truth === false || truth === "unread";
      const no = partsBy(scan, group.start, group.end, "&&").find((p) => isNot(truthOf(scan, p.start, p.end, this.known)));
      if (no !== undefined) this.add(no.end, group.end);
      const truth = truthOf(scan, group.start, group.end, this.known);
      if (truth === true || truth === "unread") return this.add(group.end, end);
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

/** The tokens of a part of a file that run for others, by what `knownOf` says of the value that decides it; none where it says null. */
function runsOf(path: string, lines: string[], first: number, last: number, method: string | null, knownOf: (scan: Scan, language: Language, start: number) => Known | null): ReadonlySet<Token> {
  const scan = scanFile(path, lines);
  const language = languageOf(stripDot(path));
  if (scan === null || language === null) return NONE;
  const { tokens } = scan;
  const range = { start: firstTokenAt(tokens, first), end: firstTokenAt(tokens, last + 1) };
  const known = knownOf(scan, language, range.start);
  const ranges = known === null ? [] : new OtherRuns(scan, language, known, method).read(range.start, range.end);
  if (ranges.length === 0) return NONE;
  const out = new Set<Token>();
  let from = 0;
  for (const r of ranges.sort((a, b) => a.start - b.start)) {
    for (let i = Math.max(from, r.start); i < r.end; i++) out.add(tokens[i]!);
    from = Math.max(from, r.end);
  }
  return out;
}

/** The tokens from `first` to `last` (lines) that run for other methods than this one only. */
export const tokensOfOthers = (path: string, lines: string[], first: number, last: number, method: string): ReadonlySet<Token> =>
  runsOf(path, lines, first, last, method, (scan, language) => knownMethod(scan, language, method));

/**
 * R416: the tokens from `first` to `last` (lines) that run for other names than the one of the start point only. A condition or
 * a `case` in its registration, which ends on the line `statementEnd`, tells which value has that name.
 */
export function tokensOfOtherNames(path: string, lines: string[], first: number, last: number, statementEnd: number, isName: (t: Token) => boolean): ReadonlySet<Token> {
  return runsOf(path, lines, first, last, null, (scan, language, start) => {
    const at: number[] = [];
    for (let i = start; i < scan.tokens.length && scan.tokens[i]!.line <= statementEnd; i++) if (isName(scan.tokens[i]!)) at.push(i);
    return knownName(scan, language, at, isName);
  });
}
