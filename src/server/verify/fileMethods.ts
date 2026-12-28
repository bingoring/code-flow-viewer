import { afterReturnType, firstTokenAt, isMark, isWord, scanFile, type Scan } from "./codeScan";
import { subjectOf } from "./conditions";
import { methodEnd } from "./functionAt";
import { chainStart } from "./ownUnits";
import { isOfExport } from "./exportedValues";
import { calleeOf } from "./sendCalls";
import { isObject } from "./sentPlaces";
import { holdsOnlyTexts } from "./statementReader";
import { callOpen, isDot } from "./useOrder";

// R419 (R-1): which methods a file handles whose path is the route. The name of a method also stands where a request is sent,
// in a header or in a text, and none of those makes the file handle it.

/** The most places of a method that are read. Behind them the file is not said to handle it. */
const MAX_PLACES = 200;
/** The most tokens in front of a place that are read. */
const MAX_FRONT = 300;
/** Calls that write a header: `res.setHeader("Allow", ["GET"])`. */
const HEADERS = /^(?:setHeader|writeHead|header|headers|set|append)$/;
/** Names of the request that a check is given with the method: `assertMethod(req, "POST")`. */
const REQUEST = /^(?:req|request|ctx|context|event)$/;

/** Whether the `{` at `at` begins the body of a function: `) {`, `=> {`, `): Promise<void> {`. */
export function isBody(scan: Scan, at: number): boolean {
  const { tokens, pair, parent } = scan;
  if (isMark(tokens[at - 1], ")") || isMark(tokens[at - 1], "=>")) return true;
  for (let j = at - 1, n = 0; j > parent[at]! && n < MAX_FRONT && !isMark(tokens[j], ";"); n++) {
    if (isMark(tokens[j], ")") && isMark(tokens[j + 1], ":")) return afterReturnType(scan, j + 1, "{") === at;
    j = tokens[j]!.kind === "close" ? pair[j]! - 1 : j - 1;
  }
  return false;
}

/** Whether the token at `i` stands in a function; null when that is not read: in the body of a class. */
export function standsInFunction(scan: Scan, i: number): boolean | null {
  const { tokens, pair, parent } = scan;
  let n = 0;
  let isRead = true;
  for (let at = i; at !== -1; at = parent[at]!) {
    if (isMark(tokens[at], "{")) {
      if (isBody(scan, at)) return true;
      isRead &&= isObject(scan, at);
    }
    // R515: each bracket around it counts, too.
    if (++n > MAX_FRONT) return null;
    for (let j = at - 1; j > parent[at]! && !isMark(tokens[j], ",") && !isMark(tokens[j], ";"); j--) {
      // R507: a comma in the types of a call parts no arguments: `unwrap<Order, ApiError>(`.
      if (isMark(tokens[j], ">") && isMark(tokens[j + 1], "(")) {
        const callee = calleeOf(scan, j + 1);
        if (callee === null) return null;
        j = callee;
      }
      // One that ends in front of it is another statement, in code without `;`.
      if (isMark(tokens[j], "=>") && !(isMark(tokens[j + 1], "{") && pair[j + 1]! < at)) return true;
      if (++n > MAX_FRONT) return null;
      if (tokens[j]!.kind === "close" && pair[j] !== -1) j = pair[j]!;
    }
  }
  return isRead ? false : null;
}

/** R508: whether the code at `i` stands in no function, and is a part of what the file exports. */
const isExportedOutside = (scan: Scan, i: number): boolean => standsInFunction(scan, i) === false && isOfExport(scan, i);

/** Whether the code at `i`, which names the method, makes the handler of the file take it. */
function takesMethod(scan: Scan, i: number, method: string): boolean {
  const { tokens, pair, parent } = scan;
  const t = tokens[i]!;
  // `nc().get(list).post(create)`
  if (t.kind === "word" && t.text === method.toLowerCase()) return isDot(tokens[i - 1]) && callOpen(tokens, i + 1) !== -1 && !holdsOnlyTexts(scan, callOpen(tokens, i + 1) + 1, pair[callOpen(tokens, i + 1)]!) && isExportedOutside(scan, i);
  if (t.text !== method) return false;
  const first = chainStart(tokens, i);
  const open = parent[i]!;
  if (isWord(tokens[first - 1], "case") || subjectOf(scan, i) !== null || (first !== i && subjectOf(scan, first) !== null)) return true;
  const isInObject = open !== -1 && isMark(tokens[open], "{") && first === i && (i === open + 1 || isMark(tokens[i - 1], ",") || isWord(tokens[i - 1], "async"));
  if (isInObject && (isMark(tokens[i + 1], ":") || isMark(tokens[i + 1], ",") || i + 1 === pair[open] || methodEnd(scan, i) !== -1)) return true;
  // `allow(["GET", "POST"], list)`, `assertMethod(req, "POST")`
  const isList = open !== -1 && isMark(tokens[open], "[");
  const call = isList ? parent[open]! : open;
  const callee = call !== -1 && isMark(tokens[call], "(") ? calleeOf(scan, call) : null;
  if (callee === null || HEADERS.test(tokens[callee]!.text)) return false;
  return isExportedOutside(scan, i) || (isWord(tokens[call + 1]) && REQUEST.test(tokens[call + 1]!.text));
}

/** Whether the token at `i` is the name under which a statement of the file exports something: `function POST(`, `create as POST`, `{ post: POST } =`. */
function isExported({ tokens, pair, parent }: Scan, i: number): boolean {
  const open = parent[i]!;
  const exportsIt = (at: number): boolean => {
    let j = at - 1;
    for (let n = 0; j >= 0 && n < MAX_FRONT && !isMark(tokens[j], ";") && !isWord(tokens[j], "export"); n++) j = tokens[j]!.kind === "close" && pair[j] !== -1 ? pair[j]! - 1 : j - 1;
    return isWord(tokens[j], "export") && !isMark(tokens[j + 1], "*");
  };
  if (open === -1) {
    const before = isMark(tokens[i - 1], "*") ? tokens[i - 2] : tokens[i - 1];
    const isBound = ["function", "const", "let", "var"].some((w) => isWord(before, w)) || (isMark(before, ",") && isMark(tokens[i + 1], "="));
    return isBound && exportsIt(i);
  }
  if (!isMark(tokens[open], "{") || parent[open] !== -1) return false;
  const isLast = isMark(tokens[i + 1], ",") || i + 1 === pair[open] || isMark(tokens[i + 1], "=");
  return isLast && (isWord(tokens[open - 1], "export") || (["const", "let", "var"].some((w) => isWord(tokens[open - 1], w)) && isWord(tokens[open - 2], "export")));
}

function hasPlace(path: string, lines: string[], first: number, last: number, isIt: (scan: Scan, i: number) => boolean): boolean | null {
  const scan = scanFile(path, lines);
  if (scan === null) return null;
  const end = firstTokenAt(scan.tokens, last + 1);
  for (let i = firstTokenAt(scan.tokens, first); i < end; i++) if (isIt(scan, i)) return true;
  return false;
}

/** Whether the lines from `first` to `last` of a file make its handler take the method; null when the file is not read. */
export function handlesMethod(path: string, lines: string[], first: number, last: number, method: string): boolean | null {
  let places = 0;
  return hasPlace(path, lines, first, last, (scan, i) => scan.tokens[i]!.text.toUpperCase() === method && ++places <= MAX_PLACES && takesMethod(scan, i, method));
}

/** Whether the lines export the function of the method; null when the file is not read. */
export function exportsMethod(path: string, lines: string[], first: number, last: number, method: string): boolean | null {
  let places = 0;
  return hasPlace(path, lines, first, last, (scan, i) => isWord(scan.tokens[i], method) && ++places <= MAX_PLACES && isExported(scan, i));
}
