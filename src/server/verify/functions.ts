import { afterReturnType, firstTokenAt, isMark, isWord, scanJs, type Scan } from "./codeScan";
import { isDot } from "./useOrder";
import { functionAt, parameterCount } from "./unnamedUses";

// R359, R367 (R-1): what a line says of the function that it names: whether it defines it, and with which parameters.

const escapeName = (name: string): string => name.replace(/[\\^$.*+?()[\]{}|/-]/g, "\\$&");

/** `function a`, `const a`, `def a`; `a: (b) => c`, `this.a = b`; `async a(b) {`, `public void a(B b) throws C {`. */
function looksDefined(line: string, name: string): boolean {
  const n = String.raw`(?<![\p{L}\p{N}_$])${escapeName(name)}(?![\p{L}\p{N}_$])`;
  const declared = String.raw`\b(?:function\s*\*?|(?:const|let|var|val|def|fun|func|fn)\s)\s*${n}`;
  const bound = String.raw`${n}["']?\s*(?::(?!:)|=(?![=>]))`;
  const method = String.raw`^[\s\p{L}\p{N}_$<>\[\],.@?*#]*(?<!\.)${n}\s*\((?:[^()]|\([^()]*\))*\)[^(){};=]*\{`;
  return new RegExp(`${declared}|${bound}|${method}`, "u").test(line);
}

/** The indexes of a name on a line that is no member. */
function namesOn({ tokens }: Scan, line: number, name: string): number[] {
  const out: number[] = [];
  for (let i = firstTokenAt(tokens, line); tokens[i]?.line === line; i++) if (tokens[i]!.text === name && tokens[i]!.kind !== "mark") out.push(i);
  return out;
}

/** Whether a line defines a function: the analyzer may also give the line that calls it as its place. */
export function definesFunction(path: string, lines: string[], line: number, name: string): boolean {
  if (looksDefined(lines[line - 1] ?? "", name)) return true;
  const scan = scanJs(path, lines);
  // `a(` with its parameters on the lines below.
  return scan !== null && namesOn(scan, line, name).some((i) => !isDot(scan.tokens[i - 1]) && isMark(scan.tokens[i + 1], "(") && afterReturnType(scan, scan.pair[i + 1]! + 1, "{") !== -1);
}

/** The `(` of the parameters and the first token of the body of the function that a line gives the name at `i`; null when it gives none. */
function functionOf(scan: Scan, i: number): { open: number; body: number } | null {
  const { tokens, pair } = scan;
  if (isWord(tokens[i - 1], "function")) return functionAt(scan, i - 1);
  if (isMark(tokens[i + 1], "(")) {
    const body = isDot(tokens[i - 1]) ? -1 : afterReturnType(scan, pair[i + 1]! + 1, "{");
    return body === -1 ? null : { open: i + 1, body };
  }
  if (isMark(tokens[i + 1], ":")) {
    const own = functionAt(scan, i + 2);
    if (own !== null) return own;
  }
  // `const a: ErrorRequestHandler = (`
  let value = i + 1;
  while (value < i + 20 && tokens[value] !== undefined && !isMark(tokens[value], "=") && !isMark(tokens[value], ";")) value++;
  return isMark(tokens[value], "=") ? functionAt(scan, value + 1) : null;
}

/** Whether a function gives another one, as `(a, b, c, d) => (req, res, next) => {` does. */
function givesFunction(scan: Scan, body: number): boolean {
  const { tokens, pair, parent } = scan;
  if (!isMark(tokens[body], "{")) return functionAt(scan, body) !== null;
  for (let i = body + 1; i < pair[body]!; i++) if (parent[i] === body && isWord(tokens[i], "return") && functionAt(scan, i + 1) !== null) return true;
  return false;
}

/** Whether a line defines a function with four parameters. */
export function handlesErrors(path: string, lines: string[], line: number, name: string): boolean {
  const scan = scanJs(path, lines);
  if (scan === null) return false;
  return namesOn(scan, line, name).some((i) => {
    const fn = functionOf(scan, i);
    return fn !== null && parameterCount(scan, fn.open) === 4 && !givesFunction(scan, fn.body);
  });
}
