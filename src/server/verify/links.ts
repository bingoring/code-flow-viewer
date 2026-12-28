import type { LinkKey, LinkKind, NodeKind } from "../../shared/analyzerSchema";
import { HANDLER_KINDS, usesNoEvidence } from "../../shared/evidence";
import { containsNeedle, isParam, isUnnamedFilter, lastName, normalizeLocator, parseLocator, registrationStrings, stringHolds, type Needle } from "../../shared/locator";
import type { ReasonCode, Verdict } from "../../shared/verdicts";
import { conditionLines, stepEnd } from "./bodyEnd";
import type { CodeReader } from "./codeReader";
import { scanFile, wholeOf, type Token } from "./codeScan";
import { GAP, isOpaquePath, leadingLiteral, receiverOf, skipGap, USE_CALL } from "./codeText";
import { definesFunction, handlesErrors } from "./functions";
import { coversEndpoint, mountedFilters, type MountGoal } from "./mounts";
import { UNKNOWN } from "./joinedTexts";
import { hidesFunction, withoutDefinition, withoutNames } from "./namePlaces";
import { allIn, closesStatement, isStartPoint, START_KINDS } from "./nodes";
import { tokensOfOtherNames, tokensOfOthers } from "./otherMethods";
import { lastRegisteringLine, linesOfName, readRegistration, type Registration } from "./registration";
import { stripDot } from "./sanitize";
import { sendsByAnnotation, sendsOverLines } from "./sendCalls";
import { firstCodeLine, ownLines } from "./stepLines";
import { passesUse } from "./socketEvents";
import type { VerifiedLink, VerifiedNode } from "./types";
import { registersOn, runsBefore, type Later } from "./useOrder";
import { argumentNames, unnamedBody, unnamedFilter, type UnnamedUse } from "./unnamedUses";
import { pointsTo, splitTemplate, usesName } from "./vueTemplate";

// R117, R118: judges one claimed link between two verified nodes against the real code copy.

export interface LinkClaim {
  kind: LinkKind;
  evidence: { repo: string; path: string; line: number }[];
  linkKey?: LinkKey | undefined;
}

export interface LinkVerdict {
  verdict: Verdict;
  /** The line R117 settled on; null when none was found or the kind needs no evidence. */
  evidence: { repoKey: string; path: string; line: number } | null;
  /** The line of the first evidence entry; null when there is none or the kind ignores evidence. */
  claimedLine: number | null;
}

/** Offsets from the claimed line in search order (R117). */
const NEAR_OFFSETS = [0, -1, 1, -2, 2];

/** R117: the nearest line that is in place and holds every needle. Lines are 1-based. */
export function findNearLine(
  lines: string[],
  claimed: number,
  placeOk: (line: number) => boolean,
  textAt: (line: number) => string,
  needles: Needle[] | ((line: number) => Needle[]),
): { line: number } | { fail: "place" | "string" } {
  const placed = NEAR_OFFSETS.map((d) => claimed + d).filter((j) => j >= 1 && j <= lines.length && placeOk(j));
  if (placed.length === 0) return { fail: "place" };
  const line = placed.find((j) => allIn(textAt(j), typeof needles === "function" ? needles(j) : needles));
  return line === undefined ? { fail: "string" } : { line };
}

const LINK_KEY_TARGET: Record<LinkKey["type"], NodeKind> = { action: "queue_action", http: "endpoint", socket: "socket_event" };

/** R362: what a request, an event, an action or a schedule reaches. A call of its function is a link to the function. */
const OVER_BOUNDARY: readonly NodeKind[] = ["endpoint", "socket_event", "queue_action", "cron"];

/** The rows of the R118 link-kind table. */
type Row = "call" | "filter" | "handler" | "contain" | "boundary";

/** Step 1: the table row of a link, or null when the node kinds do not fit the link kind. */
function rowOf(kind: LinkKind, from: NodeKind, to: NodeKind): Row | null {
  switch (kind) {
    case "call":
      return OVER_BOUNDARY.includes(to) ? null : "call"; // R362
    case "register":
      if (!START_KINDS.includes(from)) return null;
      return to === "filter" ? "filter" : HANDLER_KINDS.includes(to) ? "handler" : null;
    case "contain":
      return to === "send" ? "contain" : null;
    case "boundary":
      return from === "send" && START_KINDS.includes(to) ? "boundary" : null;
  }
}

/** The normalized locator of the start point a link key points at (R107). */
function linkKeyTarget(key: LinkKey): string {
  return normalizeLocator(LINK_KEY_TARGET[key.type], key.type === "http" ? key.value : `${key.type}:${key.value.trim()}`);
}

/** An endpoint locator with every path parameter written the same way: two sides may name a parameter differently. */
function withoutParamNames(locator: string): string {
  return locator.split("/").map((seg) => (isParam(seg) ? ":" : seg)).join("/");
}

/** Step 3: the link key against the to kind, the send's own link key and the to locator. */
function linkKeyProblem(key: LinkKey, from: VerifiedNode, to: VerifiedNode): ReasonCode | null {
  if (LINK_KEY_TARGET[key.type] !== to.kind) return "link_kind_mismatch";
  const send = parseLocator(from.kind, from.locator);
  if (send === null || send.kind !== "send") return null; // nothing to compare with: step 4 reports from_unconfirmed
  // Event and action names have no parameters, so they must be equal letter for letter.
  const comparable = key.type === "http" ? withoutParamNames : (locator: string) => locator;
  const target = comparable(linkKeyTarget(key));
  const same = [linkKeyTarget(send.linkKey), normalizeLocator(to.kind, to.locator)].every((other) => comparable(other) === target);
  return same ? null : "not_in_registration";
}

/** The strings of a node's own locator (R114); none when it does not parse. */
function locatorStrings(node: VerifiedNode, side: "receive" | "send"): Needle[] {
  const p = parseLocator(node.kind, node.locator);
  return p === null ? [] : registrationStrings(p, side);
}

/** The last name of a node's symbol; none when the locator does not parse or has no symbol. */
function symbolName(node: VerifiedNode): Needle[] {
  const p = parseLocator(node.kind, node.locator);
  if (p === null || !("symbol" in p)) return [];
  // A send in an unnamed handler has that start point's locator in the symbol slot: there is no name to call.
  if (isStartPoint(p.symbol)) return [];
  return [{ text: lastName(p.symbol), kind: "name" }];
}

/** R329: the symbol of a filter without a name; null for every other node. */
function unnamedSymbol(node: VerifiedNode): string | null {
  const p = parseLocator(node.kind, node.locator);
  return p?.kind === "filter" && isUnnamedFilter(p.symbol) ? p.symbol : null;
}

/** The statement of a filter without a name, in the lines of its file. */
function unnamedStatement(node: VerifiedNode, lines: string[]): UnnamedUse | undefined {
  const symbol = unnamedSymbol(node);
  return symbol === null ? undefined : unnamedFilter(node.path, lines, symbol);
}

function bodyOfUnnamed(node: VerifiedNode, lines: string[]): ReturnType<typeof unnamedBody> {
  const use = unnamedStatement(node, lines);
  return use === undefined ? null : unnamedBody(node.path, lines, use);
}

function sameFile(node: VerifiedNode, repoKey: string, path: string): boolean {
  return node.repoKey === repoKey && stripDot(node.path) === stripDot(path);
}

/** Whether a node begins inside another one: a receiver there is the line that sends, not one that receives. */
function startsInside(node: VerifiedNode, outer: VerifiedNode): boolean {
  return sameFile(outer, node.repoKey, node.path) && node.lineStart >= outer.lineStart && node.lineStart <= outer.lineEnd;
}

/** `router.post(`, `on(`, `@Post(`: a line that registers. */
const REGISTERS = /^\s*(?:@|(?:(?:return|await|void|async)\s+)*(?!(?:import|if|for|while|switch|catch|return|await|void)\b)[\w$.]+\s*(?:<[^(]*>)?\()/;
/** R358: `case "paid":`, `if (action === "paid") {`, `paid: run,`, `"paid" -> run()`, `const worker = new Worker("paid",`, `export function GET(`. */
const NAMES = /^\s*(?:case\b|(?:\}\s*)?(?:else\s+)?if\b|(?:[\w$.-]+|(["'`])(?:(?!\1).)*\1|\[[^\]]*\])\s*(?::|->)|(?:export\s+)?(?:(?:const|let|var)\b|(?:async\s+)?function\b))/;
/** The start of an entry in a list, whose bracket ends it, and a default export, which is the start point of a file. */
const IS_WHOLE = /^\s*(?:\{|export\s+default\b|(?:module\.exports|exports\.default)\s*=)/;

/**
 * R297: whether a node is what begins on its first line. A function is (R116 found its name there). A start point is only
 * when its registration is that line: its range may begin at an import, a constant or a type, and a page has more functions.
 */
function beginsAtCode(from: VerifiedNode, firstLine: string): boolean {
  if (from.kind === "send" || from.kind === "screen") return false; // a send may start at any statement
  if (!START_KINDS.includes(from.kind)) return true;
  // R400: an annotation belongs to what stands below it.
  if (IS_WHOLE.test(firstLine) || /^\s*@/.test(firstLine)) return true;
  if (!REGISTERS.test(firstLine) && !NAMES.test(firstLine)) return false;
  return locatorStrings(from, "receive").some((n) => n.kind !== "path" && containsNeedle(firstLine, n)) || (from.kind === "endpoint" && /\.all\b/.test(firstLine));
}

/** What tells the tokens that are a name of the start point: its method, its path, its action. */
function namesOf(from: VerifiedNode): ((t: Token) => boolean)[] {
  return locatorStrings(from, "receive").map((n) => (t) => (t.kind === "string" ? stringHolds(wholeOf(t), n) : t.kind === "word" && t.text === n.text));
}

/**
 * The from range: the node's range without its registration statement. It is empty (end before start) when that
 * statement closes itself, because the lines after it are not the start point's body. R297: nor are the lines below the
 * end of the function or registration that begins on the first line, or (R358) below the calls of a chain that register the
 * start point. R399: behind a condition it is what runs for the name. R338: of an unnamed filter it is the body of the function.
 */
function fromRange(from: VerifiedNode, originalLines: string[]): { start: number; end: number } {
  const { lineStart, registrationEnd } = from;
  const body = bodyOfUnnamed(from, originalLines);
  if (body !== null) return { start: body.start, end: Math.min(from.lineEnd, body.end) };
  if (from.kind === "db_query" || from.kind === "external_call") return ownLines(from.path, originalLines, lineStart, from.lineEnd, symbolName(from)[0]?.text ?? "");
  const first = firstCodeLine(originalLines, lineStart, from.lineEnd);
  const isAtCode = beginsAtCode(from, originalLines[first - 1] ?? "");
  const branch = isAtCode && registrationEnd !== null ? conditionLines(from.path, originalLines, first, namesOf(from)) : null;
  const end = branch === null ? (isAtCode ? stepEnd(from.path, originalLines, first, registrationEnd !== null) : null) : branch.end;
  if (registrationEnd === null) return { start: lineStart, end: Math.min(from.lineEnd, end ?? from.lineEnd) };
  // What the name leads to may begin in the lines of the statement and goes on below them: `if (a !== "paid") return;`.
  const own = linesOfName({ ...from, lineStart: first }, originalLines);
  if (branch === null && own === null && closesStatement(from.path, originalLines, first, registrationEnd)) return { start: registrationEnd + 1, end: registrationEnd };
  const ends = [from.lineEnd, end, own?.end, branch === null ? lastRegisteringLine(from, originalLines) : null].filter((l) => l != null);
  const starts = [branch?.start, own?.start].filter((l) => l !== undefined);
  return { start: Math.max(starts.length === 0 ? registrationEnd + 1 : first + 1, ...starts), end: Math.min(...ends) };
}

/** R399, R416: the tokens of a start point that run for other methods or names only. */
function ofOthers(from: VerifiedNode, originalLines: string[]): ReadonlySet<Token> {
  const p = parseLocator(from.kind, from.locator);
  if (p?.kind === "endpoint") return tokensOfOthers(from.path, originalLines, from.lineStart, from.lineEnd, p.method);
  const isName = namesOf(from);
  if (from.registrationEnd === null || isName.length === 0) return new Set();
  return tokensOfOtherNames(from.path, originalLines, from.lineStart, from.lineEnd, from.registrationEnd, (t) => isName.every((is) => is(t)));
}

/** The registration statement as one text; `lines` are the masked lines of the node's file. */
function statementOf(node: VerifiedNode, lines: string[]): string | null {
  return node.registrationEnd === null ? null : lines.slice(node.lineStart - 1, node.registrationEnd).join("\n");
}

async function readStatement(node: VerifiedNode, reader: CodeReader): Promise<string | null> {
  const read = await reader.read(node.repoKey, node.path);
  return read.ok ? statementOf(node, read.masked) : null;
}

/** R356: what the registration statement says of the start point; null when the node has none or its language is not read. */
async function registrationIn(from: VerifiedNode, reader: CodeReader): Promise<Registration | null> {
  const read = await reader.read(from.repoKey, from.path);
  return read.ok ? readRegistration(from, read.lines, read.masked) : null;
}

const FIRST_PAREN = /^[^(]*\(/;

function pathSegments(path: string): string[] {
  return path.split("/").filter((seg) => seg.length > 0);
}

/** The paths that a statement registers: those of its calls, or in a language that is not read the first argument. None when they are not known. */
function routePaths(statement: string, registration: Registration | null): string[] {
  if (registration !== null) return registration.paths ?? [];
  const first = leadingLiteral(skipGap(statement.slice(FIRST_PAREN.exec(statement)?.[0].length ?? statement.length)));
  return first === null ? [] : [first.value];
}

/** How many lines below `<router>.use(` the first argument is looked for. */
const MAX_BEFORE_ARGUMENT = 5;

/** The router of a `<router>.use(` line that covers the statement: same router variable, and its path (if any) leads the route paths. */
function usedRouter(lines: string[], line: number, statement: string, registration: Registration | null): string | null {
  const use = USE_CALL.exec(lines[line - 1]!);
  if (use === null || receiverOf(statement.split("\n")[0]!) !== use[1]) return null;
  // The first argument may stand on a line below.
  const firstArg = skipGap([lines[line - 1]!.slice(use[0].length), ...lines.slice(line, line + MAX_BEFORE_ARGUMENT)].join("\n"));
  if (firstArg === "") return null;
  if (isOpaquePath(firstArg)) return null;
  if (!/^["'`]/.test(firstArg)) return use[1]!; // not a string literal: no path to compare
  const mount = leadingLiteral(firstArg);
  const routes = routePaths(statement, registration).map(pathSegments);
  if (mount === null || routes.length === 0) return null;
  if (mount.value.includes(mount.quote === "`" ? "${" : UNKNOWN)) return null;
  return routes.every((route) => pathSegments(mount.value).every((seg, i) => seg === route[i])) ? use[1]! : null;
}

function escapeRegExp(text: string): string {
  return text.replace(/[\\^$.*+?()[\]{}|/-]/g, "\\$&");
}

/** Start points registered by name: in a table, their handler is the value of their own key. */
const NAMED_KINDS: readonly NodeKind[] = ["queue_action", "socket_event", "cron"];
/** A comma and the next object key: plain, quoted or computed. */
const NEXT_KEY = new RegExp(String.raw`,${GAP}(?:[\w$]+|(["'\`])(?:\\.|(?!\1)[^\\\n])*\1|\[[^[\]]{0,200}\]+)${GAP}:`);

/** Handler row: the part of the registration statement that can name the handler, in a language that is not read. */
function handlerText(from: VerifiedNode, statement: string): string {
  const name = NAMED_KINDS.includes(from.kind) ? locatorStrings(from, "receive")[0]?.text : undefined;
  if (name === undefined) return statement;
  const n = escapeRegExp(name);
  const key = new RegExp(String.raw`(?:(?<![\w$./'"\`-])${n}|(["'\`])${n}\1\s*\]?)\s*:`).exec(statement);
  if (key === null) return statement;
  const value = statement.slice(key.index + key[0].length);
  const next = NEXT_KEY.exec(value);
  return next === null ? value : value.slice(0, next.index);
}

/** Contain row: the send sits in the from range of the same file, and its locator names that file and the from node. */
function containsSend(from: VerifiedNode, to: VerifiedNode, originalLines: string[]): boolean {
  const send = parseLocator(to.kind, to.locator);
  const owner = parseLocator(from.kind, from.locator);
  if (send === null || send.kind !== "send" || owner === null) return false;
  const ownerSymbol = "symbol" in owner ? owner.symbol : normalizeLocator(from.kind, from.locator);
  const inFile = sameFile(from, to.repoKey, to.path) && sameFile(from, to.repoKey, send.file);
  const range = fromRange(from, originalLines);
  if (!inFile || send.symbol !== ownerSymbol || to.lineEnd > range.end) return false;
  if (to.lineStart >= range.start) {
    const others = ofOthers(from, originalLines);
    return others.size === 0 || !(scanFile(from.path, originalLines)?.tokens.some((t) => t.line >= to.lineStart && t.line <= to.lineEnd && others.has(t)) ?? false);
  }
  // R293: or it starts above the function, at the annotation that makes the function send.
  const method = registrationStrings(send.linkKey, "receive").find((n) => n.kind === "method");
  const path = registrationStrings(send.linkKey, "send").find((n) => n.kind === "path");
  if (from.registrationEnd !== null || method === undefined || path === undefined) return false;
  return sendsByAnnotation(from.path, originalLines, to.lineStart, from.lineStart, method.text, path);
}

/** Steps 5 and 6: where the evidence line may be and what to look for there. `lines` are the masked lines of the from file. */
interface Search {
  placeOk: (line: number) => boolean;
  textAt: (line: number) => string;
  needles: Needle[] | ((line: number) => Needle[]);
}

function rangeSearch(range: { start: number; end: number }, lines: string[], needles: Needle[]): Search {
  return {
    placeOk: (j) => j >= range.start && j <= range.end,
    textAt: (j) => lines[j - 1]!,
    needles,
  };
}

/**
 * Call row: a line that defines a function is no call of it, nor is one with a key or a parameter of that name (R401). A
 * function of the from node with this name hides one that stands somewhere else.
 */
function callSearch(from: VerifiedNode, to: VerifiedNode, lines: string[], originalLines: string[]): Search {
  const range = fromRange(from, originalLines);
  const called = START_KINDS.includes(to.kind) ? locatorStrings(to, "receive") : symbolName(to);
  const own = rangeSearch(range, lines, called);
  const body = bodyOfUnnamed(from, originalLines);
  const name = called.find((n) => n.kind === "name")?.text;
  if (name === undefined) return own;
  const isInside = sameFile(to, from.repoKey, from.path) && to.lineStart >= range.start && to.lineStart <= range.end;
  const inner = isInside && to.lineStart > range.start && definesFunction(to.path, originalLines, to.lineStart, name) ? fromRange(to, originalLines) : null;
  const isHidden = !isInside && hidesFunction(from.path, originalLines, range.start, range.end, name);
  const isSelf = symbolName(from)[0]?.text === name;
  const others = ofOthers(from, originalLines);
  return {
    ...own,
    textAt: (j) => {
      if (j === body?.start) return body.head;
      const text = own.textAt(j);
      // The calls in a function of the from node are its own. The line that closes its body may go on with a call.
      if (inner !== null && j > inner.start && (j < inner.end || (j === inner.end && !/^\s*[)\]}]/.test(text)))) return "";
      const rest = withoutNames(from.path, originalLines, j, text, name, { isHidden, others });
      return isSelf && j === range.start && rest === text ? withoutDefinition(text, name) : rest;
    },
  };
}

const registrationOf = (from: VerifiedNode, registration: Registration | null): Later => ({ line: from.lineStart, end: from.registrationEnd ?? from.lineStart, opens: registration?.opens ?? null });

/** Filter row: the registration statement itself, or a `.use(` line of the same file that runs before it (R342). */
function filterSearch(from: VerifiedNode, to: VerifiedNode, lines: string[], originalLines: string[]): Search {
  const statement = statementOf(from, lines);
  const registration = readRegistration(from, originalLines, lines);
  const inStatement = (j: number): boolean => from.registrationEnd !== null && j >= from.lineStart && j <= from.registrationEnd;
  const isUse = (j: number): boolean => {
    const receiver = statement === null ? null : usedRouter(lines, j, statement, registration);
    return receiver !== null && passesUse(from.path, originalLines, from.locator, receiver) && runsBefore(from.path, originalLines, { line: j, receiver }, registrationOf(from, registration));
  };
  return {
    placeOk: (j) => inStatement(j) || isUse(j),
    textAt: (j) => (inStatement(j) ? (registration?.filters ?? statement!) : (argumentNames(from.path, originalLines, j) ?? lines[j - 1]!)),
    // The start point's own strings were searched when its place was confirmed (step 4).
    needles: symbolName(to),
  };
}

/** The router that the endpoint `from` is registered on, for a search in another file; null when it names none, or only a part of one (`router.admin.get(…)`). */
async function mountGoal(from: VerifiedNode, reader: CodeReader): Promise<MountGoal | null> {
  const router = receiverOf((await readStatement(from, reader)) ?? "");
  const read = await reader.read(from.repoKey, from.path);
  if (router === null || !read.ok || !registersOn(from.path, read.lines, registrationOf(from, readRegistration(from, read.lines, read.masked)), router)) return null;
  return { repoKey: from.repoKey, path: stripDot(from.path), line: from.lineStart, router };
}

/**
 * R334: the place of a filter without a name. Its number tells which statement it is, so nothing is looked for in the text:
 * the claimed line only has to be near that statement, and a request to the start point has to pass it.
 */
async function unnamedFilterSearch(from: VerifiedNode, to: VerifiedNode, evidence: { repo: string; path: string }, lines: string[], reader: CodeReader): Promise<Search> {
  // R327: of a step whose file changed, the link says so too when the filter still fits.
  const known = to.verdict.confirmed || to.verdict.reason === "file_changed";
  const use = known && sameFile(to, evidence.repo, evidence.path) ? unnamedStatement(to, lines) : undefined;
  const inPlace = async (u: UnnamedUse): Promise<boolean> => {
    if (sameFile(from, evidence.repo, evidence.path)) return passesUse(evidence.path, lines, from.locator, u.receiver) && runsBefore(evidence.path, lines, u, registrationOf(from, await registrationIn(from, reader)));
    const goal = await mountGoal(from, reader);
    return goal !== null && coversEndpoint(reader, goal, evidence.path, u);
  };
  const line = use !== undefined && (await inPlace(use)) ? use.line : null;
  return { placeOk: (j) => j === line, textAt: () => to.locator, needles: [{ text: to.locator, kind: "name" }] };
}

/** R332, R367: whether a filter with a name is a function with four parameters: Express calls it for errors only. */
async function takesErrors(filter: VerifiedNode, reader: CodeReader): Promise<boolean> {
  const name = symbolName(filter)[0];
  const read = await reader.read(filter.repoKey, filter.path);
  return name !== undefined && read.ok && handlesErrors(filter.path, read.lines, filter.lineStart, name.text);
}

/** Filter row (2-7): the `.use(` lines of another file of the repo that run before the endpoint, near the claimed line. */
async function mountedFilterSearch(from: VerifiedNode, to: VerifiedNode, path: string, claimed: number, reader: CodeReader): Promise<Search> {
  const goal = await mountGoal(from, reader);
  const near = NEAR_OFFSETS.map((d) => claimed + d);
  const filters = goal === null ? new Map<number, string>() : await mountedFilters(reader, goal, path, near);
  return { placeOk: (j) => filters.has(j), textAt: (j) => filters.get(j)!, needles: symbolName(to) };
}

/** R292: the nearest line of a call that sends over several lines, for a boundary whose strings are not on one line. */
function sendLineNear(from: VerifiedNode, originalLines: string[], claimed: number): number | undefined {
  const { start, end } = fromRange(from, originalLines);
  const calls = sendsOverLines(from.path, originalLines, start, end, locatorStrings(from, "send"));
  return NEAR_OFFSETS.map((d) => claimed + d).find((j) => calls.some((c) => j >= c.from && j <= c.to));
}

/** R294, R295: the search in the template of a screen whose script is another file; null when the two do not belong together. */
async function templateSearch(from: VerifiedNode, to: VerifiedNode, path: string, reader: CodeReader): Promise<Search | null> {
  if (from.kind !== "screen" || to.kind !== "function" || !path.endsWith(".vue") || !sameFile(to, from.repoKey, from.path)) return null;
  const script = await reader.read(from.repoKey, from.path);
  // Only opened to look: a file that turns out to be no evidence leaves no file state (R112).
  const vue = await reader.peek(from.repoKey, path);
  if (!script.ok || !vue.ok) return null;
  const own = fromRange(from, script.lines);
  if (to.lineStart < own.start || to.lineStart > own.end) return null;
  const template = splitTemplate(vue.lines);
  if (template === null || !pointsTo(path, template.script, from.path)) return null;
  const needles = symbolName(to);
  return {
    placeOk: (j) => j >= template.start && j <= template.end,
    textAt: (j) => needles.map((n) => (usesName(template, j, n.text) ? n.text : "")).join(" "),
    needles,
  };
}

/**
 * R118: the verdict of one link. The first step that fails gives the reason.
 * `pathIssues` holds the "repoKey\0path" keys that failed R108 (from sanitizeFlows).
 */
export async function verifyLink(link: LinkClaim, from: VerifiedNode, to: VerifiedNode, reader: CodeReader, pathIssues: Set<string>): Promise<LinkVerdict> {
  const ignoresEvidence = usesNoEvidence(link.kind, to.kind);
  const claim = ignoresEvidence ? undefined : link.evidence[0];
  const claimedLine = claim?.line ?? null;
  const confirmed = (evidence: LinkVerdict["evidence"]): LinkVerdict => ({ verdict: { confirmed: true }, evidence, claimedLine });
  const fail = (reason: ReasonCode, evidence: LinkVerdict["evidence"] = null): LinkVerdict => ({ verdict: { confirmed: false, reason }, evidence, claimedLine });

  // 1. node kinds
  const row = rowOf(link.kind, from.kind, to.kind);
  if (row === null) return fail("link_kind_mismatch");
  // 2. evidence count
  if (!ignoresEvidence && claim === undefined) return fail("no_evidence");
  // 3. link key
  if (row === "boundary") {
    if (link.linkKey === undefined) return fail("no_evidence"); // still step 2
    const problem = linkKeyProblem(link.linkKey, from, to);
    if (problem !== null) return fail(problem);
  }
  // 4. from node
  if (!from.verdict.confirmed) return fail("from_unconfirmed");

  // Rows without evidence.
  if (row === "contain") {
    const read = await reader.read(from.repoKey, from.path);
    return read.ok && containsSend(from, to, read.lines) ? confirmed(null) : fail("evidence_outside_from");
  }
  if (claim === undefined) {
    // handler registration
    const statement = await readStatement(from, reader);
    if (statement === null) return fail("not_in_registration");
    const handlerName = symbolName(to);
    if (handlerName.length === 0) return fail("string_missing"); // R114: an empty list never passes
    const text = (await registrationIn(from, reader))?.handler ?? handlerText(from, statement);
    return allIn(text, handlerName) ? confirmed(null) : fail("not_in_registration");
  }

  // 5, 6. place and search (R117). Evidence outside the from file is judged without reading it, except for the filters of
  // an endpoint (the app or a parent router may take them in another file of the same repo) and the template of a screen.
  const path = stripDot(claim.path);
  const placeFail: ReasonCode = row === "filter" ? "registration_misplaced" : "evidence_outside_from";
  if (pathIssues.has(`${claim.repo}\0${path}`)) return fail("path_outside_copy");
  const inFromFile = sameFile(from, claim.repo, path);
  const template = !inFromFile && row === "call" && claim.repo === from.repoKey ? await templateSearch(from, to, path, reader) : null;
  if (!inFromFile && template === null && !(row === "filter" && from.kind === "endpoint" && claim.repo === from.repoKey)) return fail(placeFail);
  const read = await reader.read(claim.repo, path);
  if (!read.ok) return fail(read.reason);
  const lines = read.masked;
  const search =
    template ??
    (row === "filter"
      ? unnamedSymbol(to) !== null
        ? await unnamedFilterSearch(from, to, { repo: claim.repo, path }, read.lines, reader)
        : inFromFile
          ? filterSearch(from, to, lines, read.lines)
          : await mountedFilterSearch(from, to, path, claim.line, reader)
      : row === "boundary"
        ? rangeSearch(fromRange(from, read.lines), lines, locatorStrings(from, "send"))
        : callSearch(from, to, lines, read.lines));
  let near = findNearLine(lines, claim.line, search.placeOk, search.textAt, search.needles);
  if ("fail" in near && near.fail === "string" && row === "boundary") {
    const line = sendLineNear(from, read.lines, claim.line);
    if (line !== undefined) near = { line };
  }
  if ("fail" in near) return fail(near.fail === "place" ? placeFail : "string_missing");
  if (row === "filter" && (await takesErrors(to, reader))) return fail(placeFail);
  const evidence = { repoKey: claim.repo, path, line: near.line };

  // 7. receiving side: its strings were searched when its place was confirmed, and step 3 compared them with the key.
  if (row === "boundary" && !to.verdict.confirmed) return fail(to.verdict.reason === "file_changed" ? "file_changed" : "not_in_registration", evidence);
  if (row === "boundary" && startsInside(to, from)) return fail("not_in_registration", evidence);
  return confirmed(evidence);
}

/** R172: the place the analyzer gave as evidence, whatever the verdict. null for a link without evidence, a kind that ignores it (as in verifyLink) and a path that failed R108. */
export function claimedEvidence(link: LinkClaim, to: VerifiedNode, pathIssues: Set<string>): VerifiedLink["claimed"] {
  if (usesNoEvidence(link.kind, to.kind)) return null;
  const claim = link.evidence[0];
  if (claim === undefined) return null;
  const path = stripDot(claim.path);
  return pathIssues.has(`${claim.repo}\0${path}`) ? null : { repoKey: claim.repo, path, line: claim.line };
}
