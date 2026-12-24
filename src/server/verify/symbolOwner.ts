import { containsNeedle } from "../../shared/locator";
import { firstTokenAt, isMark, isWord, scanFile, type Scan } from "./codeScan";
import { stripDot } from "./sanitize";

// R361 (R-1): whether the names in front of a symbol (`OrderService` in `OrderService.pay`) are those of what the code of
// the step stands in: a class, an object, a function. Files with several classes often have the same method in each.

/** Words that a name stands behind in front of a `{`. */
const NAMES_BLOCK = new Set(["class", "interface", "object", "enum", "record", "namespace", "module", "const", "let", "var", "val", "function", "fun"]);
const TYPES = new Set(["class", "interface", "object", "enum", "record"]);
/** Names in a symbol that say nothing of the code. */
const EMPTY_NAMES = new Set(["default", "exports", "module"]);

/** The names that what is written in front of the bracket at `open` gives it, and whether it is a value without one: `export default {`. */
function ownerAt({ tokens, pair }: Scan, open: number): { names: string[]; isUnnamed: boolean } {
  let start = open;
  let comma = -1;
  while (start > 0) {
    const before = tokens[start - 1]!;
    if (before.kind === "open" || isMark(before, ";")) break;
    if (before.kind === "close") {
      // `} b() {`: the end of what stands above.
      if (isMark(before, "}") && isWord(tokens[start]) && !["extends", "implements", "as"].some((w) => isWord(tokens[start], w))) break;
      if (pair[start - 1] === -1) break;
      start = pair[start - 1]!;
      continue;
    }
    if (isMark(before, ",") && comma === -1) comma = start;
    start--;
  }
  let first = -1;
  for (let i = open - 1; i >= start; i--) {
    if (tokens[i]!.kind === "close") i = pair[i]!;
    else if (tokens[i]!.kind === "word" && NAMES_BLOCK.has(tokens[i]!.text) && !isMark(tokens[i - 1], ".")) {
      first = i;
      // `const Orders = class {`
      if (!TYPES.has(tokens[i]!.text) || !isMark(tokens[i - 1], "=")) break;
    }
  }
  if (first === -1) first = comma === -1 ? start : comma;
  const names: string[] = [];
  let isType = false;
  for (let i = first; i < open; i++) {
    const t = tokens[i]!;
    if (t.kind === "open") i = pair[i]!;
    else if (isWord(t, "extends") || isWord(t, "implements") || (isMark(t, ":") && i < open - 1)) isType = true;
    else if (isMark(t, "=")) isType = false;
    else if (!isType && (t.kind === "word" || t.kind === "string") && !NAMES_BLOCK.has(t.text)) names.push(t.text);
  }
  const isExport = tokens.slice(start, open).some((t) => isWord(t, "default") || isWord(t, "exports"));
  return { names, isUnnamed: isExport };
}

const plain = (name: string): string => name.replace(/[^\p{L}\p{N}]+/gu, "").toLowerCase();

/** Whether a name is that of the file: `OrderController` for `order.controller.ts`, `Orders` for `orders/index.ts`. */
function isFileName(path: string, name: string): boolean {
  const parts = stripDot(path).split("/");
  const file = parts.pop()!;
  const base = plain(file.replace(/\.[^.]+$/, ""));
  return base === plain(name) || (base === "index" && plain(parts.pop() ?? "") === plain(name));
}

/** Whether all names of a symbol stand somewhere in the file, or are its own name. */
export function namesInFile(path: string, lines: string[], names: string[]): boolean {
  return names.every((n) => EMPTY_NAMES.has(n) || isFileName(path, n) || lines.some((l) => l.includes(n) && containsNeedle(l, { text: n, kind: "name" })));
}

/** Whether the code that begins on a line belongs to what the symbol says in front of its last name. */
export function belongsToOwner(path: string, lines: string[], symbol: string, lineStart: number): boolean {
  const owners = symbol.split(".").slice(0, -1).filter((n) => n !== "" && !EMPTY_NAMES.has(n));
  // `Orders.pay = (id) => {`
  if (owners.length === 0 || containsNeedle(lines[lineStart - 1] ?? "", { text: symbol, kind: "name" })) return true;
  const scan = scanFile(path, lines);
  if (scan === null) return namesInFile(path, lines, owners);
  const around: ReturnType<typeof ownerAt>[] = [];
  for (let open = scan.parent[firstTokenAt(scan.tokens, lineStart)] ?? -1; open !== -1; open = scan.parent[open]!) around.push(ownerAt(scan, open));
  const mayBeFile = around.length === 0 || around.some((o) => o.isUnnamed);
  return owners.every((name) => around.some((o) => o.names.includes(name)) || (mayBeFile && isFileName(path, name)));
}
