import { containsNeedle } from "../../shared/locator";
import { firstTokenAt, languageOf, scanFile, type Language, type Scan } from "./codeScan";
import { EMPTY_NAMES, isDeclared, OwnerReader, type Owner } from "./owners";
import { stripDot } from "./sanitize";

// R361, R408 (R-1): whether the names in front of a symbol (`OrderService` in `OrderService.pay`) are those of what the code
// of the step stands in: a class, an object, a function. Files with several classes often have the same method in each.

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

/** A file, and what tells whether a name is one that it declares. */
interface File {
  path: string;
  scan: Scan;
  language: Language;
}

/**
 * Whether the names, from the inside to the outside, are those around a step. The first one is that of the nearest thing with
 * a name. What stands in no such thing belongs to the file, unless the file has something else with that name.
 */
function isAround({ path, scan, language }: File, names: string[], around: Iterable<Owner>): boolean {
  let next = 0;
  let isInFile = true;
  for (const owner of around) {
    if (next === names.length) return true;
    // `new Orders({ pay() {} })` is no part of the class `Orders`, and `register(class Orders { pay() {} })` none of `register`.
    const isOther = owner.isCalled === true && (isDeclared(scan, language, owner.name) || !isInFile);
    if (owner.name === names[next] && !isOther) next++;
    else if (next === 0) {
      if (owner.isSoft !== true) return false;
      if (owner.isInner === true) isInFile = false;
    }
  }
  if (next === names.length) return true;
  return next === names.length - 1 && isInFile && isFileName(path, names[next]!) && !isDeclared(scan, language, names[next]!);
}

/** Whether the code that begins on a line belongs to what the symbol says in front of its last name. */
export function belongsToOwner(path: string, lines: string[], symbol: string, lineStart: number): boolean {
  const all = symbol.split(".").filter((n) => n !== "");
  const own = all.at(-1);
  const names = all.slice(0, -1).filter((n) => !EMPTY_NAMES.has(n)).reverse();
  if (own === undefined || names.length === 0) return true;
  const scan = scanFile(path, lines);
  if (scan === null) return namesInFile(path, lines, names);
  const { tokens, parent } = scan;
  const file: File = { path, scan, language: languageOf(stripDot(path))! };
  const reader = new OwnerReader(scan, file.language);
  const first = firstTokenAt(tokens, lineStart);
  let isNamed = false;
  const seen = new Set<number>();
  for (let i = first; tokens[i]?.line === lineStart; i++) {
    if (tokens[i]!.text !== own || (tokens[i]!.kind !== "word" && tokens[i]!.kind !== "string") || !reader.mayDefine(i)) continue;
    isNamed = true;
    const isBare = reader.path(i).names.length === 0;
    if (isBare && seen.has(parent[i]!)) continue;
    if (isBare) seen.add(parent[i]!);
    if (isAround(file, names, reader.ofName(i))) return true;
  }
  // The range of a query may begin above the name of its function, or in the function.
  return !isNamed && (isAround(file, names, reader.around(first)) || isAround(file, [own, ...names], reader.around(first)));
}
