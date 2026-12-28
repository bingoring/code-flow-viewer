import { maskImports } from "../../shared/locator";
import { isMark, isWord, scanSure, type Scan, type Token } from "./codeScan";
import { CHANGES, CONCATS, UNKNOWN } from "./joinedTexts";
import { endsAt } from "./statements";

// The lines of a file as they are searched (R113): without what only gets a module (R360, R404), and with every text that is
// put together with others written as the whole that they make (R403).

/** A text that a line gets at a column of the file's own line. */
interface Insert {
  col: number;
  text: string;
}

/** The most tokens of the names that a statement gives to a module. */
const MAX_NAMES = 500;

/** The statement around an `import(` or a `require(` at `i` that gives the module, or a member of it, to a name; null for any other use. */
function moduleStatement(scan: Scan, i: number): { start: number; end: number } | null {
  const { tokens, pair, parent } = scan;
  if (!isMark(tokens[i + 1], "(") || pair[i + 1] === -1) return null;
  let start = i;
  let end = pair[i + 1]! + 1;
  for (;;) {
    if (isWord(tokens[start - 1], "await")) start--;
    else if (isMark(tokens[start - 1], "(") && pair[start - 1] === end && !isWord(tokens[start - 2])) {
      start--;
      end++;
    } else if ((isMark(tokens[end], ".") || isMark(tokens[end], "?.")) && isWord(tokens[end + 1])) end += 2;
    else if (isMark(tokens[end], "!")) end++;
    else break;
  }
  if (isMark(tokens[end], "(") || !isMark(tokens[start - 1], "=")) return null; // `(await import("./a")).pay(b)`
  let first = start - 2;
  if (first < 0) return null;
  if (tokens[first]!.kind === "close") first = pair[first]!;
  while (isMark(tokens[first - 1], ".") && first > 1) first -= 2;
  // `const pay: Pay = …`
  for (let j = start - 2; j >= 0 && j > start - MAX_NAMES && parent[j] === parent[start - 1]; j--) {
    if (endsAt(scan, j + 1, "js")) break;
    if (["const", "let", "var"].some((w) => isWord(tokens[j], w))) return { start: j, end };
    if (tokens[j]!.kind === "close") j = pair[j]!;
    else if (isMark(tokens[j], ";")) break;
    if (j < 0) break;
  }
  return first < 0 ? null : { start: first, end };
}

/** Takes the statements that get a module out of `out`; what stands beside them stays where it is. */
function maskModules(scan: Scan, out: string[]): void {
  const { tokens } = scan;
  /** The columns that are taken out of each line. */
  const taken = new Map<number, { from: number; to: number }[]>();
  for (let i = 0; i < tokens.length; i++) {
    if (!(isWord(tokens[i], "import") || isWord(tokens[i], "require")) || isMark(tokens[i - 1], ".")) continue;
    const found = moduleStatement(scan, i);
    if (found === null) continue;
    const [first, last] = [tokens[found.start]!, tokens[found.end - 1]!];
    for (let line = first.line; line <= last.line; line++) {
      const part = { from: line === first.line ? first.col : 0, to: line === last.line ? last.col + last.text.length : Infinity };
      const parts = taken.get(line);
      if (parts === undefined) taken.set(line, [part]);
      else parts.push(part);
    }
  }
  for (const [line, parts] of taken) {
    const text = out[line - 1]!;
    let rest = "";
    let done = 0;
    for (const { from, to } of parts.sort((x, y) => x.from - y.from)) {
      const end = Math.min(to, text.length);
      if (end <= done) continue;
      const start = Math.max(from, done);
      rest += text.slice(done, start) + " ".repeat(end - start);
      done = end;
    }
    rest += text.slice(done);
    out[line - 1] = /[^\s;)]/.test(rest) ? rest : "";
  }
}

const METHODS_OF = [...CHANGES, ...CONCATS].join("|");
/** Calls on a text that leave it as it is, or that are read by what comes behind them. */
const CALLS = String.raw`(?:\.\w+\([^()]*\)\s*)*`;
/** What puts a text together with the next one: `+`, `.` in PHP, `<>`, `%` in Python, `.concat(`. A query behind a path is none of it. */
const JOINS = String.raw`(?:\+(?![+=])(?!\s*["'\x60][?#])|\.\s*(?=[$"'])|\s\.\s|<>|\.\.(?!\.)|%|\.(?:${METHODS_OF})\()`;
const JOINED_BEHIND = new RegExp(String.raw`^\s*${CALLS}\)*\s*${JOINS}`);
const JOINED_FRONT = /(?:\+=?|[\w$)\]"'`]\s*\.=?|<>|%)\s*\(*\s*$/;
/** `(a ? "/b" : "/c") + d` */
const GROUP_FRONT = /(?:^|[=(,:?+&|{;[!]|\breturn|\bawait)\s*\([^()]*$/;
const GROUP_BEHIND = new RegExp(String.raw`^[^()]*\)\s*${JOINS}`);
/** `"/".join(["/orders", id])`, `path.join("/orders", id)`, `a.concat("/orders", id)`, `[a, "/orders"].join("/")` */
const LIST_FRONT = /(?:join\w*|concat)\((?:\s*[[(])?([^()[\]]*)$/i;
const LIST_BEHIND = /^\s*(?:,[^[\]]*)?\]\s*(?:\.\w+\([^()]*\)\s*)*\.join\(/;
const IN_LIST = /\[([^[\]]*)$/;
/** `url("/orders", id, "cancel")` */
const PATH_FRONT = /(?:url|uri|path|href)\([^()]*$/i;
const PATH_BEHIND = /^\s*,(?:[^()]*,)?\s*(["'`])(?!(?:get|post|put|patch|delete|head|options)\1)/i;
const TEXT = /(["'`])(?:\\.|(?!\1)[^\\\n])*\1/g;
/** The most characters on either side of a text that are read. */
const MAX_AROUND = 300;

/** The inserts of a line in a file whose tokens are not read. It is not known there what the whole is, but only that there is one. */
function insertsOf(lines: string[], i: number): Insert[] {
  const line = lines[i]!;
  if (!/["'`]/.test(line)) return [];
  return [...line.matchAll(TEXT)].flatMap((m) => {
    const end = m.index + m[0].length;
    const front = line.slice(Math.max(0, m.index - MAX_AROUND), m.index);
    const behind = line.slice(end, end + MAX_AROUND);
    const above = front.trim() === "" ? (lines[i - 1] ?? "").slice(-MAX_AROUND) : front;
    const below = behind.trim() === "" ? (lines[i + 1] ?? "").slice(0, MAX_AROUND) : behind;
    const list = LIST_FRONT.exec(front)?.[1] ?? (LIST_BEHIND.test(behind) ? IN_LIST.exec(front)?.[1] : undefined);
    const isNext = /^\s*,/.test(behind);
    const isFront = JOINED_FRONT.test(above) || /\.concat\([^()]*$/.test(front) || list?.includes(",") === true;
    const isBehind = JOINED_BEHIND.test(below) || (GROUP_FRONT.test(front) && GROUP_BEHIND.test(behind)) || (list !== undefined && isNext) || (PATH_FRONT.test(front) && PATH_BEHIND.test(behind));
    return [...(isFront ? [{ col: m.index + 1, text: UNKNOWN }] : []), ...(isBehind ? [{ col: end - 1, text: UNKNOWN }] : [])];
  });
}

/** The inserts of the lines of a file, by their 1-based number. */
function insertsIn(tokens: Token[], lines: string[]): Map<number, Insert[]> {
  const out = new Map<number, Insert[]>();
  const add = (line: number, insert: Insert): void => {
    const list = out.get(line);
    if (list === undefined) out.set(line, [insert]);
    else list.push(insert);
  };
  for (const t of tokens) {
    if (t.whole === undefined || t.close === undefined) continue;
    const quote = lines[t.line - 1]!.startsWith('"""', t.col) ? 3 : 1;
    if (t.whole.front !== "") add(t.line, { col: t.col + quote, text: t.whole.front });
    if (t.whole.back !== "") add(t.close.line, { col: t.close.col, text: t.whole.back });
  }
  return out;
}

/** The inserts of whole files by their array of lines, which a CodeReader makes once per file. */
const files = new WeakMap<string[], Map<number, Insert[]>>();

/** R113: the lines to search, as many as the file has. */
export function searchedLines(path: string, lines: string[]): string[] {
  const out = maskImports(lines);
  const scan = scanSure(path, lines);
  if (scan !== null) maskModules(scan, out);
  const inserts = scan === null ? new Map(lines.map((_, i): [number, Insert[]] => [i + 1, out[i] === "" ? [] : insertsOf(lines, i)])) : insertsIn(scan.tokens, lines);
  files.set(lines, inserts);
  for (const [line, list] of inserts) {
    const text = out[line - 1]!;
    if (list.length === 0 || text === "") continue;
    let next = "";
    let from = 0;
    for (const { col, text: more } of list) {
      next += text.slice(from, col) + more;
      from = col;
    }
    out[line - 1] = next + text.slice(from);
  }
  return out;
}

/** Tells for columns of the file's own line, asked for from the left to the right, where they are in the line that is searched. */
export function searchedColumns(lines: string[], line: number): (col: number) => number {
  const inserts = files.get(lines)?.get(line) ?? [];
  let next = 0;
  let more = 0;
  return (col) => {
    for (; next < inserts.length && inserts[next]!.col <= col; next++) more += inserts[next]!.text.length;
    return col + more;
  };
}
