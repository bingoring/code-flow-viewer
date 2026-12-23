import { isParam, METHODS } from "../../shared/locator";
import { afterTypes, argumentsOf, firstTokenAt, isMark, languageOf, scanFile, type Scan } from "./codeScan";

// R288, R289 (2-10): `router.all("/orders/:id", handler)` takes every method, so its statement holds none to look for.

/** A call on a router variable: `router.get(`, `this.router.all<T>(`. `open` is the index of its `(`. */
interface RouterCall {
  router: string;
  name: string;
  open: number;
}

function routerCallAt({ tokens, pair }: Scan, i: number): RouterCall | null {
  const own = tokens[i]?.text === "this" && isMark(tokens[i + 1], ".") ? 2 : 0;
  const [router, dot, name] = [tokens[i + own], tokens[i + own + 1], tokens[i + own + 2]];
  if (router?.kind !== "word" || !isMark(dot, ".") || name?.kind !== "word") return null;
  const open = afterTypes(tokens, i + own + 3);
  if (!isMark(tokens[open], "(") || pair[open] === -1) return null;
  return { router: own === 0 ? router.text : `this.${router.text}`, name: name.text, open };
}

const STATIC = /^[\p{L}\p{N}_.~%@&=,'!-]+$/u;
const PARAM = /^:[A-Za-z_]\w*(?:\(.+\))?\??$/;

/** The pieces of a route string, `:` for a parameter; null for one that cannot be compared piece by piece. */
function routePieces(route: string): string[] | null {
  if (!route.startsWith("/") || route.includes("${}")) return null;
  const pieces = route.replace(/\$$/, "").split("/").filter((p) => p.length > 0);
  if (!pieces.every((p) => STATIC.test(p) || PARAM.test(p))) return null;
  return pieces.map((p) => (PARAM.test(p) ? ":" : p));
}

/** The strings that are the whole first argument of a call, or the entries of a list that is. */
function firstPaths(scan: Scan, open: number): string[] {
  const first = argumentsOf(scan, open)[0];
  if (first === undefined) return [];
  const entries = isMark(scan.tokens[first.start], "[") && scan.pair[first.start] === first.end - 1 ? argumentsOf(scan, first.start) : [first];
  return entries.filter((e) => e.end === e.start + 1 && scan.tokens[e.start]!.kind === "string").map((e) => scan.tokens[e.start]!.text);
}

/** Whether the pieces of a route are the last ones of a path; a parameter stands against a parameter. */
function endsPath(pieces: string[], path: string[]): boolean {
  if (path.length < pieces.length) return false;
  const tail = path.slice(path.length - pieces.length);
  return pieces.every((p, i) => (p === ":" ? isParam(tail[i]!) : p === tail[i]));
}

/**
 * R289: whether another registration of the router in the file is the one for `path`: the same route for one method, or a
 * route that fits more of the path.
 */
function hasBetterRoute(scan: Scan, router: string, pieces: string[], path: string[]): boolean {
  const key = pieces.join("/");
  const isBetter = (name: string, route: string): boolean => {
    const other = routePieces(route);
    if (other === null) return false;
    return (name !== "all" && other.join("/") === key) || (other.length > pieces.length && endsPath(other, path));
  };
  for (let i = 0; i < scan.tokens.length; i++) {
    if (scan.tokens[i]!.kind !== "word" || isMark(scan.tokens[i - 1], ".")) continue;
    const call = routerCallAt(scan, i);
    if (call === null || call.router !== router) continue;
    // `router.get(…).post(…)`: every call of the chain is one of the router.
    for (let { name, open } = call; ; ) {
      if ((METHODS.has(name.toUpperCase()) || name === "route" || name === "all") && firstPaths(scan, open).some((p) => isBetter(name, p))) return true;
      const close = scan.pair[open]!;
      const next = scan.tokens[close + 2];
      const nextOpen = afterTypes(scan.tokens, close + 3);
      if (!isMark(scan.tokens[close + 1], ".") || next?.kind !== "word" || !isMark(scan.tokens[nextOpen], "(")) break;
      name = next.text;
      open = nextOpen;
    }
  }
  return false;
}

/** R288: whether the statement that begins at `lineStart` registers `path` for every method. `lines` are the file's own lines. */
export function matchesAllRoute(file: string, lines: string[], lineStart: number, path: string): boolean {
  if (languageOf(file) !== "js" || !/\.all\b/.test(lines[lineStart - 1]!)) return false;
  const scan = scanFile(file, lines);
  if (scan === null) return false;
  const start = firstTokenAt(scan.tokens, lineStart);
  if (scan.tokens[start]?.line !== lineStart) return false;
  const call = routerCallAt(scan, start);
  if (call === null || call.name !== "all" || call.router === "Promise") return false;
  const args = argumentsOf(scan, call.open);
  const first = args[0];
  // Without a handler it registers nothing, and the string must be the whole argument.
  if (args.length < 2 || first === undefined || first.end !== first.start + 1 || scan.tokens[first.start]!.kind !== "string") return false;
  const pieces = routePieces(scan.tokens[first.start]!.text);
  if (pieces === null || pieces.every((p) => p === ":")) return false;
  const claimed = path.split("/").filter((p) => p.length > 0);
  return endsPath(pieces, claimed) && !hasBetterRoute(scan, call.router, pieces, claimed);
}
