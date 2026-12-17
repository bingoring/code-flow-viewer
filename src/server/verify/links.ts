import type { LinkKey, LinkKind, NodeKind } from "../../shared/analyzerSchema";
import { isParam, lastName, needleIndex, normalizeLocator, parseLocator, registrationStrings, type Needle } from "../../shared/locator";
import type { ReasonCode, Verdict } from "../../shared/verdicts";
import type { CodeReader } from "./codeReader";
import { GAP, leadingLiteral, receiverOf, skipBlockGap, skipGap } from "./codeText";
import { allIn, closesStatement } from "./nodes";
import { stripDot } from "./sanitize";
import type { VerifiedLink, VerifiedNode } from "./types";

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

const START_KINDS: readonly NodeKind[] = ["endpoint", "socket_event", "queue_action", "cron", "screen"];
/** What a start point can register by name as its handler; a filter is the other thing it registers. */
const HANDLER_KINDS: readonly NodeKind[] = ["function", "db_query", "external_call"];
const LINK_KEY_TARGET: Record<LinkKey["type"], NodeKind> = { action: "queue_action", http: "endpoint", socket: "socket_event" };

/** The rows of the R118 link-kind table. */
type Row = "call" | "filter" | "handler" | "contain" | "boundary";

/** Step 1: the table row of a link, or null when the node kinds do not fit the link kind. */
function rowOf(kind: LinkKind, from: NodeKind, to: NodeKind): Row | null {
  switch (kind) {
    case "call":
      return "call";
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
  if (START_KINDS.some((k) => parseLocator(k, p.symbol) !== null)) return [];
  return [{ text: lastName(p.symbol), kind: "name" }];
}

function sameFile(node: VerifiedNode, repoKey: string, path: string): boolean {
  return node.repoKey === repoKey && stripDot(node.path) === stripDot(path);
}

/** Whether a node begins inside another one: a receiver there is the line that sends, not one that receives. */
function startsInside(node: VerifiedNode, outer: VerifiedNode): boolean {
  return sameFile(outer, node.repoKey, node.path) && node.lineStart >= outer.lineStart && node.lineStart <= outer.lineEnd;
}

/**
 * The from range: the node's range without its registration statement. It is empty (end before start) when that
 * statement closes itself, because the lines after it are not the start point's body.
 */
function fromRange(from: VerifiedNode, originalLines: string[]): { start: number; end: number } {
  const { lineStart, lineEnd, registrationEnd } = from;
  if (registrationEnd === null) return { start: lineStart, end: lineEnd };
  return { start: registrationEnd + 1, end: closesStatement(originalLines, lineStart, registrationEnd) ? registrationEnd : lineEnd };
}

/** The registration statement as one text; `lines` are the masked lines of the node's file. */
function statementOf(node: VerifiedNode, lines: string[]): string | null {
  return node.registrationEnd === null ? null : lines.slice(node.lineStart - 1, node.registrationEnd).join("\n");
}

async function readStatement(node: VerifiedNode, reader: CodeReader): Promise<string | null> {
  const read = await reader.read(node.repoKey, node.path);
  return read.ok ? statementOf(node, read.masked) : null;
}

/** Group 1: the router variable. The arguments follow the match. */
const USE_CALL = /^\s*((?:this\.)?[A-Za-z_$][\w$]*)\.use\(/;
const FIRST_PAREN = /^[^(]*\(/;

/** A regex, or an array whose first element is a string or a regex: a path that cannot be compared. */
function isOpaquePath(firstArg: string): boolean {
  return firstArg.startsWith("/") || (firstArg.startsWith("[") && /^["'`/]/.test(skipBlockGap(firstArg.slice(1))));
}

function pathSegments(path: string): string[] {
  return path.split("/").filter((seg) => seg.length > 0);
}

/** A `<router>.use(` line that covers the statement: same router variable, and its path (if any) leads the route path. */
function isRouterUse(line: string, statement: string): boolean {
  const use = USE_CALL.exec(line);
  if (use === null || receiverOf(statement.split("\n")[0]!) !== use[1]) return false;
  const firstArg = skipBlockGap(line.slice(use[0].length));
  if (isOpaquePath(firstArg)) return false;
  if (!/^["'`]/.test(firstArg)) return true; // not a string literal: no path to compare
  const mount = leadingLiteral(firstArg);
  const route = leadingLiteral(skipGap(statement.slice(FIRST_PAREN.exec(statement)?.[0].length ?? statement.length)));
  if (mount === null || route === null) return false;
  if (mount.quote === "`" && mount.value.includes("${")) return false;
  const routeSegs = pathSegments(route.value);
  return pathSegments(mount.value).every((seg, i) => seg === routeSegs[i]);
}

function indentOf(line: string): number {
  return line.length - line.trimStart().length;
}

/** No line between the `.use(` line and the statement leaves its block: another function may reuse the variable name. */
function staysInBlock(originalLines: string[], useLine: number, statementStart: number): boolean {
  const depth = indentOf(originalLines[useLine - 1]!);
  return originalLines.slice(useLine, statementStart - 1).every((l) => l.trim() === "" || indentOf(l) >= depth);
}

function escapeRegExp(text: string): string {
  return text.replace(/[\\^$.*+?()[\]{}|/-]/g, "\\$&");
}

/** Start points registered by name: in a table, their handler is the value of their own key. */
const NAMED_KINDS: readonly NodeKind[] = ["queue_action", "socket_event", "cron"];
/** A comma and the next object key: plain, quoted or computed. */
const NEXT_KEY = new RegExp(String.raw`,${GAP}(?:[\w$]+|(["'\`])(?:\\.|(?!\1)[^\\\n])*\1|\[[^\]]*\]+)${GAP}:`);

/** Handler row: the part of the registration statement that can name the handler. */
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
  return inFile && send.symbol === ownerSymbol && to.lineStart >= range.start && to.lineEnd <= range.end;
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

/** The text without the from node's definition of itself: its first own name, and one right after `function`. */
function withoutDefinition(text: string, own: Needle): string {
  const i = needleIndex(text, own);
  const rest = i === -1 ? text : text.slice(0, i) + text.slice(i + own.text.length);
  return rest.replace(new RegExp(String.raw`(?<![\w$])function(?:\s*\*\s*|\s+)${escapeRegExp(own.text)}(?![\w$])`), "function ");
}

/** Call row: on the first line of the range the from node's own name is its definition, not a call. */
function callSearch(from: VerifiedNode, to: VerifiedNode, lines: string[], originalLines: string[]): Search {
  const range = fromRange(from, originalLines);
  const search = rangeSearch(range, lines, START_KINDS.includes(to.kind) ? locatorStrings(to, "receive") : symbolName(to));
  const own = symbolName(from)[0];
  if (own === undefined) return search;
  return { ...search, textAt: (j) => (j === range.start ? withoutDefinition(search.textAt(j), own) : search.textAt(j)) };
}

function filterSearch(from: VerifiedNode, to: VerifiedNode, lines: string[], originalLines: string[]): Search {
  const statement = statementOf(from, lines);
  const inStatement = (j: number): boolean => from.registrationEnd !== null && j >= from.lineStart && j <= from.registrationEnd;
  const isUse = (j: number): boolean =>
    statement !== null && j < from.lineStart && isRouterUse(lines[j - 1]!, statement) && staysInBlock(originalLines, j, from.lineStart);
  return {
    placeOk: (j) => inStatement(j) || isUse(j),
    textAt: (j) => (inStatement(j) ? statement! : lines[j - 1]!),
    // The start point's own strings were searched when its place was confirmed (step 4).
    needles: symbolName(to),
  };
}

/**
 * R118: the verdict of one link. The first step that fails gives the reason.
 * `pathIssues` holds the "repoKey\0path" keys that failed R108 (from sanitizeFlows).
 */
export async function verifyLink(link: LinkClaim, from: VerifiedNode, to: VerifiedNode, reader: CodeReader, pathIssues: Set<string>): Promise<LinkVerdict> {
  const ignoresEvidence = link.kind === "contain" || (link.kind === "register" && HANDLER_KINDS.includes(to.kind));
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
    return allIn(handlerText(from, statement), handlerName) ? confirmed(null) : fail("not_in_registration");
  }

  // 5, 6. place and search (R117). Evidence outside the from file is judged without reading it.
  const path = stripDot(claim.path);
  const placeFail: ReasonCode = row === "filter" ? "registration_misplaced" : "evidence_outside_from";
  if (pathIssues.has(`${claim.repo}\0${path}`)) return fail("path_outside_copy");
  if (!sameFile(from, claim.repo, path)) return fail(placeFail);
  const read = await reader.read(claim.repo, path);
  if (!read.ok) return fail(read.reason);
  const lines = read.masked;
  const search =
    row === "filter"
      ? filterSearch(from, to, lines, read.lines)
      : row === "boundary"
        ? rangeSearch(fromRange(from, read.lines), lines, locatorStrings(from, "send"))
        : callSearch(from, to, lines, read.lines);
  const near = findNearLine(lines, claim.line, search.placeOk, search.textAt, search.needles);
  if ("fail" in near) return fail(near.fail === "place" ? placeFail : "string_missing");
  const evidence = { repoKey: claim.repo, path, line: near.line };

  // 7. receiving side: its strings were searched when its place was confirmed, and step 3 compared them with the key.
  if (row === "boundary" && (!to.verdict.confirmed || startsInside(to, from))) return fail("not_in_registration", evidence);
  return confirmed(evidence);
}

/** R172: the place the analyzer gave as evidence, whatever the verdict. null for a link without evidence, a kind that ignores it (as in verifyLink) and a path that failed R108. */
export function claimedEvidence(link: LinkClaim, to: VerifiedNode, pathIssues: Set<string>): VerifiedLink["claimed"] {
  if (link.kind === "contain" || (link.kind === "register" && HANDLER_KINDS.includes(to.kind))) return null;
  const claim = link.evidence[0];
  if (claim === undefined) return null;
  const path = stripDot(claim.path);
  return pathIssues.has(`${claim.repo}\0${path}`) ? null : { repoKey: claim.repo, path, line: claim.line };
}
