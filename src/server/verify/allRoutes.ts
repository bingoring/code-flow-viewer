import { isParam, METHODS } from "../../shared/locator";
import { afterTypes, argumentsOf, firstTokenAt, isMark, languageOf, scanFile, wholeOf, type Scan, type Token } from "./codeScan";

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
export function routePieces(route: string): string[] | null {
  if (!route.startsWith("/") || route.includes("${}")) return null;
  const pieces = route.replace(/\$$/, "").split("/").filter((p) => p.length > 0);
  if (!pieces.every((p) => STATIC.test(p) || PARAM.test(p))) return null;
  return pieces.map((p) => (PARAM.test(p) ? ":" : p));
}

/** The most tokens of a value that is put together in which its first text is looked for. */
const MAX_BEFORE_TEXT = 200;

/** The text of a value: a string, or one that is put together (R403); null for anything else. */
export function textOfValue(tokens: Token[], { start, end }: { start: number; end: number }): string | null {
  if (end === start + 1) return tokens[start]!.kind === "string" ? wholeOf(tokens[start]!) : null;
  for (let i = start; i < Math.min(end, start + MAX_BEFORE_TEXT); i++) if (tokens[i]!.whole !== undefined) return wholeOf(tokens[i]!);
  return null;
}

/**
 * The paths a call registers: strings that are its whole first or second argument (the first may be a name: Koa), the
 * entries of a list that is, or the `url` or `path` of an object (Fastify).
 */
export const pathsOf = (scan: Scan, open: number): string[] => argumentsOf(scan, open).slice(0, 2).flatMap((a) => pathsIn(scan, a));

/** The texts of one argument of those. */
export function pathsIn(scan: Scan, argument: { start: number; end: number }): string[] {
  const { tokens, pair } = scan;
  return [argument]
    .flatMap((a) => {
      if (pair[a.start] !== a.end - 1 || a.end - 1 === a.start) return [a];
      if (isMark(tokens[a.start], "[")) return argumentsOf(scan, a.start);
      if (!isMark(tokens[a.start], "{")) return [];
      return argumentsOf(scan, a.start)
        .filter((e) => (tokens[e.start]!.text === "url" || tokens[e.start]!.text === "path") && isMark(tokens[e.start + 1], ":"))
        .map((e) => ({ start: e.start + 2, end: e.end }));
    })
    .flatMap((e) => textOfValue(tokens, e) ?? []);
}

/** Names of calls that register a route, besides the methods. */
const REGISTERS = new Set(["all", "route", "del", "register", "add", "on"]);

/** Variables that hold an app or a router. */
const ROUTER_NAME = /^(?:app|server|fastify|router|routes?)$|(?:Router|App|Server|Routes?)$/;

/** Whether the arguments below the path hold a handler: a function, or for a variable named like a router any name. */
function hasHandler({ tokens, pair }: Scan, router: string, rest: { start: number; end: number }[]): boolean {
  const isFunction = ({ start, end }: { start: number; end: number }): boolean => {
    for (let i = start; i < end; i++) {
      if (tokens[i]!.kind === "open") i = pair[i]!;
      else if (isMark(tokens[i], "=>") || tokens[i]!.text === "function") return true;
    }
    return false;
  };
  if (rest.some(isFunction)) return true;
  return ROUTER_NAME.test(router.replace("this.", "")) && rest.some((a) => tokens[a.start]!.kind === "word" || isMark(tokens[a.start], "["));
}

/** Whether the pieces of a route are the last ones of a path; a parameter stands against a parameter. */
export function endsPath(pieces: string[], path: string[]): boolean {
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
      if ((METHODS.has(name.toUpperCase()) || REGISTERS.has(name)) && pathsOf(scan, open).some((p) => isBetter(name, p))) return true;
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
  if (call === null || call.name !== "all") return false;
  const args = argumentsOf(scan, call.open);
  const first = args[0];
  // Without a handler it registers nothing, and the string must be the whole argument.
  if (first === undefined || !hasHandler(scan, call.router, args.slice(1)) || first.end !== first.start + 1 || scan.tokens[first.start]!.kind !== "string") return false;
  const pieces = routePieces(scan.tokens[first.start]!.text);
  if (pieces === null || pieces.every((p) => p === ":")) return false;
  const claimed = path.split("/").filter((p) => p.length > 0);
  return endsPath(pieces, claimed) && !hasBetterRoute(scan, call.router, pieces, claimed);
}
