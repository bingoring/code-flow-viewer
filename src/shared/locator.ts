import type { LinkKey, NodeKind } from "./analyzerSchema";

// Locator grammar, node keys and search strings (2-4 domain-entities §2.2, R107, R113, R114).

export type ParsedLocator =
  | { kind: "endpoint"; method: string; path: string }
  | { kind: "socket_event"; event: string }
  | { kind: "queue_action"; action: string }
  | { kind: "cron"; job: string }
  | { kind: "screen"; route: string | null; component: string | null }
  | { kind: "send"; linkKey: LinkKey; file: string; symbol: string }
  | { kind: "function" | "filter"; file: string; symbol: string }
  | { kind: "db_query" | "external_call"; file: string; symbol: string; target: string };

export const METHODS: ReadonlySet<string> = new Set(["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"]);
const HAS_SPACE = /\s/;

function noSpace(s: string): boolean {
  return s.length > 0 && !HAS_SPACE.test(s);
}

// R107 + R108: a file slot is a space-free relative path without `..` segments or NUL characters.
function validFile(file: string): boolean {
  if (!noSpace(file) || file.includes("\0") || file.startsWith("/") || /^[A-Za-z]:/.test(file) || file.includes("\\")) return false;
  return !file.split("/").includes("..");
}

function parseEndpoint(text: string): { method: string; path: string } | null {
  const m = /^(\S+)\s+(\S+)$/.exec(text.trim());
  if (m === null) return null;
  const method = m[1]!.toUpperCase();
  const path = m[2]!;
  if (!METHODS.has(method) || !path.startsWith("/")) return null;
  return { method, path };
}

function parseLinkKey(text: string): LinkKey | null {
  if (text.startsWith("action:")) {
    const value = text.slice(7);
    return noSpace(value) ? { type: "action", value } : null;
  }
  if (text.startsWith("socket:")) {
    const value = text.slice(7);
    return noSpace(value) ? { type: "socket", value } : null;
  }
  if (text.startsWith("http:")) {
    const ep = parseEndpoint(text.slice(5));
    return ep === null ? null : { type: "http", value: `${ep.method} ${ep.path}` };
  }
  return null;
}

function parseSend(text: string): ParsedLocator | null {
  if (!text.startsWith("send:")) return null;
  const rest = text.slice(5);
  for (let at = rest.lastIndexOf("@"); at > 0; at = rest.lastIndexOf("@", at - 1)) {
    const tail = rest.slice(at + 1);
    const hash = tail.indexOf("#");
    if (hash <= 0) continue;
    const file = tail.slice(0, hash);
    const symbol = tail.slice(hash + 1);
    if (!noSpace(file) || symbol.length === 0) continue;
    // The symbol is a plain name or a start-point locator such as "POST /orders/:id/pay".
    let normSymbol = symbol;
    if (HAS_SPACE.test(symbol)) {
      const ep = parseEndpoint(symbol);
      if (ep === null) continue;
      normSymbol = `${ep.method} ${ep.path}`;
    }
    const linkKey = parseLinkKey(rest.slice(0, at));
    if (linkKey === null || !validFile(file)) return null;
    return { kind: "send", linkKey, file, symbol: normSymbol };
  }
  return null;
}

function splitFileSymbol(text: string): { file: string; symbol: string } | null {
  const hash = text.indexOf("#");
  if (hash <= 0) return null;
  const file = text.slice(0, hash);
  const symbol = text.slice(hash + 1);
  if (!validFile(file) || !noSpace(symbol)) return null;
  return { file, symbol };
}

export function parseLocator(kind: NodeKind, locator: string): ParsedLocator | null {
  const text = locator.trim();
  switch (kind) {
    case "endpoint": {
      const ep = parseEndpoint(text);
      return ep === null ? null : { kind, ...ep };
    }
    case "socket_event":
      return text.startsWith("socket:") && noSpace(text.slice(7)) ? { kind, event: text.slice(7) } : null;
    case "queue_action":
      return text.startsWith("action:") && noSpace(text.slice(7)) ? { kind, action: text.slice(7) } : null;
    case "cron":
      return text.startsWith("cron:") && noSpace(text.slice(5)) ? { kind, job: text.slice(5) } : null;
    case "screen": {
      if (!text.startsWith("screen:")) return null;
      const name = text.slice(7);
      if (!noSpace(name)) return null;
      return name.startsWith("/") ? { kind, route: name, component: null } : { kind, route: null, component: name };
    }
    case "send":
      return parseSend(text);
    case "function":
    case "filter": {
      const fs = splitFileSymbol(text);
      return fs === null ? null : { kind, ...fs };
    }
    case "db_query":
    case "external_call": {
      const at = text.lastIndexOf("@");
      if (at <= 0) return null;
      const target = text.slice(at + 1);
      if (!(/^db:\S/.test(target) || /^http:\S/.test(target)) || HAS_SPACE.test(target)) return null;
      const fs = splitFileSymbol(text.slice(0, at));
      return fs === null ? null : { kind, ...fs, target };
    }
  }
}

function format(p: ParsedLocator): string {
  switch (p.kind) {
    case "endpoint":
      return `${p.method} ${p.path}`;
    case "socket_event":
      return `socket:${p.event}`;
    case "queue_action":
      return `action:${p.action}`;
    case "cron":
      return `cron:${p.job}`;
    case "screen":
      return `screen:${p.route ?? p.component ?? ""}`;
    case "send":
      return `send:${p.linkKey.type}:${p.linkKey.value}@${p.file}#${p.symbol}`;
    case "function":
    case "filter":
      return `${p.file}#${p.symbol}`;
    case "db_query":
    case "external_call":
      return `${p.file}#${p.symbol}@${p.target}`;
  }
}

// R107: the normalized locator on success (method upper-cased, single space), the trimmed original otherwise.
export function normalizeLocator(kind: NodeKind, locator: string): string {
  const p = parseLocator(kind, locator);
  return p === null ? locator.trim() : format(p);
}

export function nodeKey(repoKey: string, kind: NodeKind, locator: string): string {
  return `${repoKey}\u0000${kind}\u0000${normalizeLocator(kind, locator)}`;
}

const UNNAMED_FILTER = /^(?:this\.)?[A-Za-z_$][\w$]*\.use#[1-9]\d*$/;

/** R329 (2-11): the symbol of a filter without a name, the n-th unnamed function that a variable takes: `router.use#2`. */
export function isUnnamedFilter(symbol: string): boolean {
  return UNNAMED_FILTER.test(symbol);
}

export function lastName(symbol: string): string {
  const i = symbol.lastIndexOf(".");
  const name = symbol.slice(i + 1);
  return name.length > 0 ? name : symbol;
}

export interface Needle {
  text: string;
  kind: "name" | "method" | "path";
  /** A path piece with a parameter right after it in the locator: in code a `/` and another piece may follow it. */
  beforeParam?: true;
}

export function isParam(segment: string): boolean {
  return /^:./.test(segment) || /^\{.*\}$/.test(segment) || /^\$\{.*\}$/.test(segment) || /^\[.*\]$/.test(segment);
}

function pathPiece(segments: string[], beforeParam: boolean): Needle | null {
  if (segments.length === 0) return null;
  return { text: `/${segments.join("/")}`, kind: "path", ...(beforeParam ? { beforeParam } : {}) };
}

// R114: the path piece of a route pattern, or null when nothing static is left to look for.
function routePiece(path: string, side: "receive" | "send"): Needle | null {
  const segs = path.split("/").filter((s) => s.length > 0);
  const lastParam = segs.findLastIndex(isParam);
  if (lastParam === -1) return pathPiece(segs.slice(-1), false);
  if (lastParam < segs.length - 1) return pathPiece(segs.slice(lastParam + 1), false);
  if (side === "receive") return null;
  // The last static segment before the parameters at the end ("/orders" in "/api/orders/:id"): the method alone would
  // also pass on a line like `selected.delete(id)`. Code often keeps the front part in a base address, like a path
  // without parameters, so only that one segment is looked for.
  const last = segs.findLastIndex((s) => !isParam(s));
  return last === -1 ? null : pathPiece([segs[last]!], true);
}

function routeStrings(method: string, path: string, side: "receive" | "send"): Needle[] {
  const out: Needle[] = [];
  const m = method.toUpperCase();
  // On the sending side GET has no text in the code (fetch(url)), so it is not searched.
  if (!(side === "send" && m === "GET")) out.push({ text: m.toLowerCase(), kind: "method" });
  const piece = routePiece(path, side);
  if (piece !== null) out.push(piece);
  return out;
}

// R114: the strings that identify a start point or a link key in code. An empty list never passes a check.
export function registrationStrings(p: ParsedLocator | LinkKey, side: "receive" | "send"): Needle[] {
  if (!("kind" in p)) {
    if (p.type === "http") {
      const ep = parseEndpoint(p.value);
      return ep === null ? [] : routeStrings(ep.method, ep.path, side);
    }
    return p.value.length > 0 ? [{ text: p.value, kind: "name" }] : [];
  }
  switch (p.kind) {
    case "endpoint":
      return routeStrings(p.method, p.path, side);
    case "socket_event":
      return [{ text: p.event, kind: "name" }];
    case "queue_action":
      return [{ text: p.action, kind: "name" }];
    case "cron":
      return [{ text: p.job, kind: "name" }];
    case "screen": {
      if (p.component !== null) return [{ text: p.component, kind: "name" }];
      const segs = (p.route ?? "").split("/").filter((s) => s.length > 0);
      const last = segs.findLastIndex((s) => !isParam(s));
      const piece = last === -1 ? null : pathPiece([segs[last]!], last < segs.length - 1);
      return piece === null ? [] : [piece];
    }
    case "send":
      return registrationStrings(p.linkKey, side);
    case "function":
    case "filter":
    case "db_query":
    case "external_call":
      return [{ text: lastName(p.symbol), kind: "name" }];
  }
}

const IDENT = /[A-Za-z0-9_$]/;
/** What may stand after the `/` that ends a path; anything else is another piece of it. */
const AFTER_PATH = /[\s"'`?#),;<>}\]|&]/;

/** R113: whether the path piece that ends at `end` is a whole piece there. */
function endsPiece(text: string, end: number, n: Needle): boolean {
  const next = text.charAt(end);
  if (next !== "/") return next === "" || !(IDENT.test(next) || next === "-");
  const after = text.charAt(end + 1);
  return n.beforeParam === true || after === "" || AFTER_PATH.test(after);
}

// R113: identifier-boundary search; the index of the first match or -1. Names and methods need non-identifier chars on
// both sides and no `/` right before (that is a path piece); methods ignore case. Path pieces need a char after that is
// neither an identifier char nor `-`, and no `/` with another piece unless a parameter follows them in the locator.
export function needleIndex(text: string, n: Needle): number {
  if (n.text.length === 0) return -1;
  const hay = n.kind === "method" ? text.toLowerCase() : text;
  const needle = n.kind === "method" ? n.text.toLowerCase() : n.text;
  for (let i = hay.indexOf(needle); i !== -1; i = hay.indexOf(needle, i + 1)) {
    const end = i + needle.length;
    if (n.kind === "path") {
      if (endsPiece(hay, end, n)) return i;
    } else {
      const next = hay.charAt(end);
      const prev = i > 0 ? hay[i - 1]! : "";
      if ((prev === "" || !(IDENT.test(prev) || prev === "/")) && (next === "" || !IDENT.test(next))) return i;
    }
  }
  return -1;
}

export function containsNeedle(text: string, n: Needle): boolean {
  return needleIndex(text, n) !== -1;
}

const IMPORT_SCAN_LIMIT = 100;
const STATIC_IMPORT = /^import(?:\s+(?!\()|(?=["'{*]))/;
const MODULE_STRING = /\bfrom\s*["']/;
const EXPORT_FROM_START = /^export\s*(?:type\s*)?[{*]/;
const REQUIRE_LINE = /^(?:const|let|var)\s.*=\s*require\(/;

// R113: lines of module-import statements are never searched. Returns an array of the same length with those lines
// replaced by "": static imports (through the line holding the module string, or only the first line when none is
// found within 100 lines), `export ... from '...'`, and `const|let|var ... = require(` lines.
export function maskImports(lines: string[]): string[] {
  const out = lines.slice();
  const mask = (from: number, to: number): void => {
    for (let k = from; k <= to; k++) out[k] = "";
  };
  for (let i = 0; i < lines.length; i++) {
    const t = lines[i]!.trimStart();
    if (STATIC_IMPORT.test(t)) {
      let end = -1;
      const last = Math.min(lines.length - 1, i + IMPORT_SCAN_LIMIT - 1);
      for (let j = i; j <= last; j++) {
        const lt = lines[j]!.trimStart();
        if (MODULE_STRING.test(lt) || (j === i && /^import\s*["']/.test(lt))) {
          end = j;
          break;
        }
      }
      if (end === -1) end = i;
      mask(i, end);
      i = end;
    } else if (EXPORT_FROM_START.test(t)) {
      const last = Math.min(lines.length - 1, i + IMPORT_SCAN_LIMIT - 1);
      for (let j = i; j <= last; j++) {
        const lt = lines[j]!;
        if (MODULE_STRING.test(lt)) {
          mask(i, j);
          i = j;
          break;
        }
        // The export list ended without a module string: a plain `export { a };`.
        if (lt.includes("}") || lt.includes(";")) break;
      }
    } else if (REQUIRE_LINE.test(t)) {
      out[i] = "";
    }
  }
  return out;
}
