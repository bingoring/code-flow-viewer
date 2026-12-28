import type { NodeKind } from "../../shared/analyzerSchema";
import { containsNeedle, isParam, isUnnamedFilter, parseLocator, registrationStrings, type Needle, type ParsedLocator } from "../../shared/locator";
import type { Verdict } from "../../shared/verdicts";
import { matchesAllRoute } from "./allRoutes";
import type { CodeReader } from "./codeReader";
import { firstTokenAt, isMark, languageOf, scanFile } from "./codeScan";
import { methodCalls, receiverOf } from "./codeText";
import { exportsMethod, handlesMethod } from "./fileMethods";
import { registersStart } from "./registration";
import { stripDot } from "./sanitize";
import { sendsOverLines } from "./sendCalls";
import { sendsOnLine } from "./sendLines";
import { endsAt } from "./statements";
import { endsAnnotation, firstCodeLine, ownLines } from "./stepLines";
import { belongsToOwner, namesInFile } from "./symbolOwner";
import { argumentNames, unnamedFilter } from "./unnamedUses";

// R115, R116: judges where a flow step claims to live against the real code copy.

export interface NodeClaim {
  repo: string;
  kind: NodeKind;
  locator: string;
  path: string;
  lineStart: number;
  lineEnd: number;
}

export interface NodeVerdict {
  verdict: Verdict;
  /** Last line of the registration statement; set for start points once checks 1-5 of R116 pass. */
  registrationEnd: number | null;
}

const MAX_REGISTRATION_LINES = 5;

/** The start of a default export: `export default`, `module.exports =` or `exports.default =`. */
const EXPORT_HEAD = /^\s*(?:export\s+default\s+|(?:module\.exports|exports\.default)\s*=\s*)/;
/** R115 (2-7): a line that default-exports a bare name (`export default handle;`) is a whole statement. */
const EXPORT_NAME_LINE = new RegExp(`${EXPORT_HEAD.source}[A-Za-z_$][\\w$]*\\s*;?$`);

/** Whether a line that ends in `)` ends as one with `);` does: no bracket of the statement is open, it is no annotation, and the next line begins something new. */
function closesWithout(path: string, lines: string[], lineStart: number, line: number): boolean {
  const scan = scanFile(path, lines);
  const language = languageOf(path);
  if (scan === null || language === null) return false;
  const { tokens, pair } = scan;
  const [start, next] = [firstTokenAt(tokens, lineStart), firstTokenAt(tokens, line + 1)];
  if (!isMark(tokens[next - 1], ")") || endsAnnotation(scan, next) || (next < tokens.length && !endsAt(scan, next, language))) return false;
  for (let i = start; i < next; i++) if (tokens[i]!.kind === "open" && pair[i]! >= next) return false;
  return true;
}

/**
 * R115, R118: whether the registration statement that begins at lineStart closes on `line` (1-based): the line ends in
 * `);`, or in `)` where the next line begins something new, or the next line starts with the same `<variable>.`
 * (`this.<variable>.` inside a class), which makes it the next registration. A line that ends in `{` opens a body, so what
 * follows still belongs to the statement's start point.
 */
export function closesStatement(path: string, lines: string[], lineStart: number, line: number): boolean {
  const tail = lines[line - 1]!.trimEnd();
  if (tail.endsWith(");") || EXPORT_NAME_LINE.test(tail) || closesWithout(path, lines, lineStart, line)) return true;
  if (tail.endsWith("{")) return false;
  const receiver = receiverOf(lines[lineStart - 1]!);
  return receiver !== null && (lines[line] ?? "").trimStart().startsWith(`${receiver}.`);
}

/** R115: last line of the registration statement that begins at lineStart (1-based, inclusive range). */
export function findRegistrationEnd(path: string, lines: string[], lineStart: number, lineEnd: number): number {
  let end = lineStart;
  const last = Math.min(lineEnd, lineStart + MAX_REGISTRATION_LINES - 1, lines.length);
  const first = firstCodeLine(lines, lineStart, last);
  for (let i = first; i <= last; i++) {
    end = i;
    const line = lines[i - 1]!;
    if (line.includes("=>") || line.includes("function") || line.trimEnd().endsWith("{") || closesStatement(path, lines, first, i)) break;
  }
  return end;
}

export const START_KINDS: readonly NodeKind[] = ["endpoint", "socket_event", "queue_action", "cron", "screen"];
const FILE_SLOT_KINDS = new Set<NodeKind>(["function", "filter", "send", "db_query", "external_call"]);

/** An empty needle list never passes (R114). */
export function allIn(text: string, needles: Needle[]): boolean {
  return needles.length > 0 && needles.every((n) => containsNeedle(text, n));
}

/** Whether a symbol is the locator of a start point: a send in a handler without a name has it. */
export const isStartPoint = (symbol: string): boolean => START_KINDS.some((k) => parseLocator(k, symbol) !== null);

function fail(reason: Extract<Verdict, { confirmed: false }>["reason"], registrationEnd: number | null = null): NodeVerdict {
  return { verdict: { confirmed: false, reason }, registrationEnd };
}

const OK: Verdict = { confirmed: true };

interface RouteFile {
  /** The routing folder: the last `pages` or `app` of the path. */
  root: string;
  /** The folders below it, without `(group)` folders. */
  dirs: string[];
  /** The file name without its extension. */
  name: string;
}

/** A file below a `pages` or `app` folder, where the path of the file is the route (file-based routing). */
function routeFile(filePath: string): RouteFile | null {
  const segs = stripDot(filePath).split("/").filter((s) => s.length > 0);
  const file = segs.pop() ?? "";
  const root = segs.findLastIndex((s) => s === "pages" || s === "app");
  if (root === -1) return null;
  const dot = file.lastIndexOf(".");
  return { root: segs[root]!, dirs: segs.slice(root + 1).filter((s) => !isGroup(s)), name: dot > 0 ? file.slice(0, dot) : file };
}

function isGroup(segment: string): boolean {
  return /^\(.*\)$/.test(segment);
}

/** R116: the same number of pieces; static ones are equal and a parameter stands against a parameter. */
function sameRoute(fileSegs: string[], route: string): boolean {
  const routeSegs = route.split("/").filter((s) => s.length > 0);
  if (fileSegs.length !== routeSegs.length) return false;
  return fileSegs.every((f, i) => {
    const r = routeSegs[i]!;
    return isParam(f) || isParam(r) ? isParam(f) && isParam(r) : f === r;
  });
}

/** A file that a framework can show as a page. */
const SCREEN_FILE = /^[^.]+\.(?:[jt]sx?|mjs|vue|svelte|astro|mdx?)$/;
const LAYOUTS = ["tsx", "jsx", "ts", "js"].map((e) => `_layout.${e}`);

/**
 * R116, R363: a route screen without a route string in code is matched against its file path. Below `app/` it is the file
 * `page`; any other is one only with a `_layout` in that folder (Expo Router).
 */
async function matchesScreenFile(filePath: string, route: string, exists: (path: string) => Promise<boolean>): Promise<boolean> {
  const file = routeFile(filePath);
  const segs = stripDot(filePath).split("/");
  if (file === null || !SCREEN_FILE.test(segs.at(-1)!)) return false;
  if (file.root === "app" && file.name !== "page") {
    const root = segs.slice(0, segs.lastIndexOf("app") + 1).join("/");
    const isExpo = !file.name.startsWith("_") && (await Promise.all(LAYOUTS.map((l) => exists(`${root}/${l}`)))).includes(true);
    if (!isExpo) return false;
  }
  const named = file.name !== "index" && file.name !== "page" && !isGroup(file.name);
  return sameRoute(named ? [...file.dirs, file.name] : file.dirs, route);
}

type Endpoint = Extract<ParsedLocator, { kind: "endpoint" }>;

/**
 * R116: an endpoint whose statement does not hold its path, because the router or the controller is mounted with it.
 * A root registration (`router.get('/')`, `@Get()`) is confirmed by the method alone when the claimed path has no
 * parameter. A decorator path may leave the leading slash out; a plain call may not: `cache.get('daily')` is no route.
 */
function matchesCallPath(endpoint: Endpoint, statement: string): boolean {
  const piece = registrationStrings(endpoint, "receive").find((n) => n.kind === "path");
  return methodCalls(statement, endpoint.method).some(({ decorator, path }) => {
    if (path === null) return false;
    if (path === "" || path === "/") return !endpoint.path.split("/").some(isParam);
    return decorator && !path.startsWith("/") && piece !== undefined && containsNeedle(`/${path}`, piece);
  });
}

/**
 * R116: an endpoint whose path is its file path: a `route` file below `app/` whose statement exports the method, or a file
 * below `pages/api/` that names the method in the range (GET needs no name there). Next.js has the method in capitals, so
 * `db.draft.delete(` is not DELETE. R419: the name counts where the file handles it, not where it only stands. `lines` are
 * those of the file, `searched` the masked ones of R113.
 */
function matchesEndpointFile(endpoint: Endpoint, node: NodeClaim, registrationEnd: number, lines: string[], searched: string[]): boolean {
  const { path, lineStart, lineEnd } = node;
  const file = routeFile(path);
  if (file === null) return false;
  const method: Needle = { text: endpoint.method, kind: "name" };
  if (file.root === "app") {
    if (file.name !== "route" || !sameRoute(file.dirs, endpoint.path)) return false;
    const statement = searched.slice(lineStart - 1, registrationEnd).join("\n");
    const exported = statement.search(/^[ \t]*export\b/m);
    return exported !== -1 && containsNeedle(statement.slice(exported), method) && exportsMethod(path, lines, lineStart, registrationEnd, endpoint.method) !== false;
  }
  if (file.dirs[0] !== "api") return false;
  if (endpoint.method !== "GET" && !(handlesMethod(path, lines, lineStart, lineEnd, endpoint.method) ?? containsNeedle(searched.slice(lineStart - 1, lineEnd).join("\n"), method))) return false;
  return sameRoute(file.name === "index" ? file.dirs : [...file.dirs, file.name], endpoint.path);
}

/** R116 (2-7): what may follow an export head and makes it a function: `function`, `async function` or `<param> =>`. */
const FUNCTION_VALUE = /^(?:async\s+)?(?:function\b|[A-Za-z_$][\w$]*\s*=>)/;
/** `(` or `async (`: a function only when the parameter list it opens is followed by `=>`. */
const PAREN_VALUE = /^(?:async\s*)?\(/;
const AFTER_PARAMS = /^\s*(?::[^=;{}]*)?=>/;
const BARE_NAME = /^([A-Za-z_$][\w$]*)\s*(?:;\s*)?$/;

/** Whether the `(` at `open` closes into a parameter list followed by `=>` (an optional return type between). */
function opensArrow(text: string, open: number): boolean {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    if (text[i] === "(") depth++;
    else if (text[i] === ")" && --depth === 0) return AFTER_PARAMS.test(text.slice(i + 1));
  }
  return false;
}

/** Whether `value` starts a function: `function`, `<param> =>`, or a parameter list that closes into `=>`. */
function isFunctionValue(value: string): boolean {
  if (FUNCTION_VALUE.test(value)) return true;
  return PAREN_VALUE.test(value) && opensArrow(value, value.indexOf("("));
}

/**
 * Whether the file declares `name` as a function at its top level: a line that starts with `function name(`, or with
 * `const name = ` followed on the same line by a function. The name in a comment, in a string or inside another function
 * is no declaration. A parameter list over several lines is not followed: that misses, the safe side.
 */
function declaresFunction(lines: string[], name: string): boolean {
  const n = name.replace(/\$/g, "\\$");
  const declared = new RegExp(`^(?:export\\s+)?(?:async\\s+)?function\\s*(?:\\*\\s*)?${n}\\s*[(<]`);
  const bound = new RegExp(`^(?:export\\s+)?(?:const|let|var)\\s+${n}\\s*(?::[^=]*)?=\\s*`);
  return lines.some((l) => {
    if (declared.test(l)) return true;
    const m = bound.exec(l);
    return m !== null && isFunctionValue(l.slice(m[0].length));
  });
}

/**
 * R116 (2-7): a queue action that a loader registers by file name. The file name without its last extension is the
 * action name, case included, and the statement default-exports a function: a function or arrow written there, or a
 * bare name that the same file declares as a function. `statement` and `lines` are the masked text (R113).
 */
function matchesActionFile(action: string, filePath: string, statement: string, lines: string[]): boolean {
  const file = stripDot(filePath).split("/").pop() ?? "";
  const dot = file.lastIndexOf(".");
  if ((dot > 0 ? file.slice(0, dot) : file) !== action) return false;
  const head = EXPORT_HEAD.exec(statement);
  if (head === null) return false;
  const value = statement.slice(head[0].length);
  if (isFunctionValue(value)) return true;
  if (PAREN_VALUE.test(value)) return false;
  const bare = BARE_NAME.exec(value.split("\n")[0]!);
  return bare !== null && declaresFunction(lines, bare[1]!);
}

/** R116 (2-7): a `$` right before a closing quote ends a route string as a regular-expression mark (`"/pay$"`). */
const ROUTE_END_MARK = /\$(?=["'`])/g;

/** R116: the location verdict of one node plus the end of its registration statement. */
export async function verifyNode(step: { node: NodeClaim }, reader: CodeReader, pathIssues: Set<string>): Promise<NodeVerdict> {
  const node = step.node;
  const path = stripDot(node.path);
  // 1. locator grammar
  const p = parseLocator(node.kind, node.locator);
  if (p === null) return fail("locator_invalid");
  // 2. the locator's file slot must be the node's file
  if (FILE_SLOT_KINDS.has(node.kind) && "file" in p && stripDot(p.file) !== path) return fail("locator_invalid");
  // 3. path check (R108): nothing is read for a path with an issue; a missing repo still reports repo_missing
  if (!reader.hasRepo(node.repo)) return fail("repo_missing");
  if (pathIssues.has(`${node.repo}\0${path}`)) return fail("path_outside_copy");
  // 4. read
  const read = await reader.read(node.repo, path);
  if (!read.ok) return fail(read.reason);
  const lines = read.lines;
  const { lineStart, lineEnd } = node;
  // 5. range
  if (!(lineStart >= 1 && lineStart <= lineEnd && lineEnd <= lines.length)) return fail("line_out_of_range");
  // R361: the class or the object that the symbol names has to be the one around the step.
  if ((p.kind === "function" || p.kind === "db_query" || p.kind === "external_call") && !belongsToOwner(path, lines, p.symbol, lineStart)) return fail("symbol_missing");
  // R113: import lines are never searched; the original lines still decide counts and the registration end.
  const searched = read.masked;
  const range = searched.slice(lineStart - 1, lineEnd);

  // 6. kind specific search
  switch (p.kind) {
    case "filter": {
      // R333: a filter without a name is known by its place among the others. R337: the names in a function are no filters.
      const found = isUnnamedFilter(p.symbol)
        ? unnamedFilter(path, lines, p.symbol)?.line === lineStart
        : allIn(argumentNames(path, lines, lineStart) ?? range[0]!, registrationStrings(p, "receive"));
      return found ? { verdict: OK, registrationEnd: null } : fail("symbol_missing");
    }
    case "function":
      return allIn(range[0]!, registrationStrings(p, "receive")) ? { verdict: OK, registrationEnd: null } : fail("symbol_missing");
    case "db_query": {
      const table = p.target.startsWith("db:") ? p.target.slice(3) : "";
      const name = registrationStrings(p, "receive");
      const own = ownLines(path, lines, lineStart, lineEnd, name[0]?.text ?? "");
      const text = searched.slice(own.start - 1, own.end).join("\n");
      const needles = [...name, ...(table.length > 0 ? [{ text: table, kind: "name" as const }] : [])];
      return allIn(text, needles) && table.length > 0 ? { verdict: OK, registrationEnd: null } : fail("symbol_missing");
    }
    case "external_call":
      return allIn(range.join("\n"), registrationStrings(p, "receive")) ? { verdict: OK, registrationEnd: null } : fail("symbol_missing");
    case "send": {
      const needles = registrationStrings(p, "send");
      if (needles.length === 0) return fail("string_missing"); // R114: an empty list never passes
      // R414: a line that only compares or logs them sends nothing. R290: the path and the method of one call may stand on two lines.
      const sends = range.some((l, i) => allIn(l, needles) && sendsOnLine(path, lines, lineStart + i, needles)) || sendsOverLines(path, lines, lineStart, lineEnd, needles).length > 0;
      if (!sends) return fail("not_in_registration");
      return isStartPoint(p.symbol) || namesInFile(path, lines, p.symbol.replace(/#\d+$/, "").split(".")) ? { verdict: OK, registrationEnd: null } : fail("symbol_missing");
    }
    case "screen": {
      if (p.component !== null) {
        return allIn(range[0]!, registrationStrings(p, "receive")) ? { verdict: OK, registrationEnd: null } : fail("symbol_missing");
      }
      const registrationEnd = findRegistrationEnd(path, lines, lineStart, lineEnd);
      const statement = searched.slice(lineStart - 1, registrationEnd).join("\n");
      const isWritten = allIn(statement, registrationStrings(p, "receive")) && registersStart({ ...node, path, registrationEnd }, lines, searched) !== false;
      if (isWritten) return { verdict: OK, registrationEnd };
      const exists = async (other: string): Promise<boolean> => (await reader.peek(node.repo, other)).ok;
      return (await matchesScreenFile(path, p.route ?? "", exists)) ? { verdict: OK, registrationEnd: null } : fail("not_in_registration");
    }
    case "endpoint":
    case "socket_event":
    case "queue_action":
    case "cron": {
      const registrationEnd = findRegistrationEnd(path, lines, lineStart, lineEnd);
      const written = searched.slice(lineStart - 1, registrationEnd).join("\n");
      // An endpoint's own statement may end its route with a regular-expression mark; nothing else drops it.
      const statement = p.kind === "endpoint" ? written.replace(ROUTE_END_MARK, "") : written;
      // R405, R406: the tokens tell which place registers it. Where they are not read, the text has to do.
      const registered =
        (registersStart({ ...node, path, registrationEnd }, lines, searched) ?? (allIn(statement, registrationStrings(p, "receive")) || (p.kind === "endpoint" && matchesCallPath(p, statement)))) ||
        (p.kind === "endpoint" && (matchesEndpointFile(p, { ...node, path }, registrationEnd, lines, searched) || matchesAllRoute(path, lines, lineStart, p.path))) ||
        (p.kind === "queue_action" && matchesActionFile(p.action, path, statement, searched));
      return registered ? { verdict: OK, registrationEnd } : fail("not_in_registration", registrationEnd);
    }
  }
}
