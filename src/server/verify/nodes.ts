import type { NodeKind } from "../../shared/analyzerSchema";
import { containsNeedle, isParam, maskImports, parseLocator, registrationStrings, type Needle } from "../../shared/locator";
import type { Verdict } from "../../shared/verdicts";
import type { CodeReader } from "./codeReader";
import { stripDot } from "./sanitize";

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

/**
 * R115, R118: whether the registration statement that begins at lineStart closes on `line` (1-based): the line ends in
 * `);`, or the next line starts with the same `<variable>.`, which makes it the next registration. A line that ends in
 * `{` opens a body, so what follows still belongs to the statement's start point.
 */
export function closesStatement(lines: string[], lineStart: number, line: number): boolean {
  const tail = lines[line - 1]!.trimEnd();
  if (tail.endsWith(");")) return true;
  if (tail.endsWith("{")) return false;
  const receiver = /^\s*([A-Za-z_$][\w$]*\.)/.exec(lines[lineStart - 1]!)?.[1];
  return receiver !== undefined && (lines[line] ?? "").trimStart().startsWith(receiver);
}

/** R115: last line of the registration statement that begins at lineStart (1-based, inclusive range). */
export function findRegistrationEnd(lines: string[], lineStart: number, lineEnd: number): number {
  let end = lineStart;
  const last = Math.min(lineEnd, lineStart + MAX_REGISTRATION_LINES - 1, lines.length);
  for (let i = lineStart; i <= last; i++) {
    end = i;
    const line = lines[i - 1]!;
    if (line.includes("=>") || line.includes("function") || line.trimEnd().endsWith("{") || closesStatement(lines, lineStart, i)) break;
  }
  return end;
}

const FILE_SLOT_KINDS = new Set<NodeKind>(["function", "filter", "send", "db_query", "external_call"]);

/** An empty needle list never passes (R114). */
export function allIn(text: string, needles: Needle[]): boolean {
  return needles.length > 0 && needles.every((n) => containsNeedle(text, n));
}

function fail(reason: Extract<Verdict, { confirmed: false }>["reason"], registrationEnd: number | null = null): NodeVerdict {
  return { verdict: { confirmed: false, reason }, registrationEnd };
}

const OK: Verdict = { confirmed: true };

/** R116: a route screen without a route string in code is matched against its file path (file-based routing). */
function matchesFileRoute(filePath: string, route: string): boolean {
  const segs = stripDot(filePath).split("/").filter((s) => s.length > 0);
  const dirs = segs.slice(0, -1);
  let root = -1;
  dirs.forEach((s, i) => {
    if (s === "pages" || s === "app") root = i;
  });
  if (root === -1) return false;
  const rest = segs.slice(root + 1);
  const name = rest[rest.length - 1]!;
  const dot = name.lastIndexOf(".");
  rest[rest.length - 1] = dot > 0 ? name.slice(0, dot) : name;
  const last = rest.length - 1;
  const fileSegs = rest.filter((s, i) => !(i === last && (s === "index" || s === "page")) && !/^\(.*\)$/.test(s));
  const routeSegs = route.split("/").filter((s) => s.length > 0);
  if (fileSegs.length !== routeSegs.length) return false;
  return fileSegs.every((f, i) => {
    const r = routeSegs[i]!;
    return isParam(f) || isParam(r) ? isParam(f) && isParam(r) : f === r;
  });
}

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
  // R113: import lines are never searched; the original lines still decide counts and the registration end.
  const searched = maskImports(lines);
  const range = searched.slice(lineStart - 1, lineEnd);

  // 6. kind specific search
  switch (p.kind) {
    case "function":
    case "filter":
      return allIn(range[0]!, registrationStrings(p, "receive")) ? { verdict: OK, registrationEnd: null } : fail("symbol_missing");
    case "db_query": {
      const table = p.target.startsWith("db:") ? p.target.slice(3) : "";
      const text = range.join("\n");
      const needles = [...registrationStrings(p, "receive"), ...(table.length > 0 ? [{ text: table, kind: "name" as const }] : [])];
      return allIn(text, needles) && table.length > 0 ? { verdict: OK, registrationEnd: null } : fail("symbol_missing");
    }
    case "external_call":
      return allIn(range.join("\n"), registrationStrings(p, "receive")) ? { verdict: OK, registrationEnd: null } : fail("symbol_missing");
    case "send": {
      const needles = registrationStrings(p, "send");
      if (needles.length === 0) return fail("string_missing"); // R114: an empty list never passes
      return range.some((l) => allIn(l, needles)) ? { verdict: OK, registrationEnd: null } : fail("not_in_registration");
    }
    case "screen": {
      if (p.component !== null) {
        return allIn(range[0]!, registrationStrings(p, "receive")) ? { verdict: OK, registrationEnd: null } : fail("symbol_missing");
      }
      const registrationEnd = findRegistrationEnd(lines, lineStart, lineEnd);
      const statement = searched.slice(lineStart - 1, registrationEnd).join("\n");
      if (allIn(statement, registrationStrings(p, "receive"))) return { verdict: OK, registrationEnd };
      return matchesFileRoute(path, p.route ?? "") ? { verdict: OK, registrationEnd: null } : fail("not_in_registration");
    }
    case "endpoint":
    case "socket_event":
    case "queue_action":
    case "cron": {
      const registrationEnd = findRegistrationEnd(lines, lineStart, lineEnd);
      const statement = searched.slice(lineStart - 1, registrationEnd).join("\n");
      return allIn(statement, registrationStrings(p, "receive")) ? { verdict: OK, registrationEnd } : fail("not_in_registration", registrationEnd);
    }
  }
}
