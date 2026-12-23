import { isMark, isWord, type Scan, type Token } from "./codeScan";

// R335, R344 (2-12): which variable a name means where it stands. A function may have its own one of a name that is used
// around it. A block is named by the index of its bracket, the whole file by -1.

/** R345: the words of a file are sorted once. */
const words = new WeakMap<Scan, Map<string, number[]>>();

/** Where a word stands in a file, as indexes of its tokens. */
export function wordsOf(scan: Scan, word: string): number[] {
  let known = words.get(scan);
  if (known === undefined) {
    known = new Map();
    for (const [i, { kind, text }] of scan.tokens.entries()) {
      if (kind !== "word") continue;
      const same = known.get(text);
      if (same === undefined) known.set(text, [i]);
      else same.push(i);
    }
    words.set(scan, known);
  }
  return known.get(word) ?? [];
}

/** Whether the word at `i` is a member (`a.b`); in `...b` it is none. */
export function isMember(tokens: Token[], i: number): boolean {
  return isMark(tokens[i - 1], ".") && !isMark(tokens[i - 2], ".");
}

const DECLARES = ["const", "let", "var"];
/** Whether a declaration begins in front of `i`. */
export const isDeclared = (tokens: Token[], i: number): boolean => DECLARES.some((w) => isWord(tokens[i - 1], w));

/** The bracket behind one of these holds no parameters. */
const HEADS = new Set(["if", "while", "switch", "with", "for"]);
/** How far behind a bracket the body of a function is looked for: its return type stands between them. */
const MAX_TYPE = 200;
/** Signs that go on with a type, or with the body, behind a `{ … }` of the type. */
const GOES_ON = ["{", "=>", "|", "&", "["];

/** The `{` behind the bracket at `open`: of a function whose parameters it holds, of a `catch` or of a loop. -1 when there is none. */
function bodyBehind({ tokens, pair }: Scan, open: number): number {
  const begin = pair[open]! + 1;
  if (isMark(tokens[begin], "=>")) return isMark(tokens[begin + 1], "{") ? begin + 1 : -1;
  if (!isMark(tokens[begin], ":")) return isMark(tokens[begin], "{") ? begin : -1;
  const last = Math.min(tokens.length, begin + MAX_TYPE);
  for (let i = begin; i < last && tokens[i]!.kind !== "close" && !isMark(tokens[i], ";"); i++) {
    if (tokens[i]!.kind !== "open") continue;
    const behind = pair[i]! + 1;
    if (isMark(tokens[i], "{") && !GOES_ON.some((m) => isMark(tokens[behind], m))) return i;
    i = behind - 1;
  }
  return -1;
}

/** The outermost block around a token: a `var` is seen in its whole function. */
export function outermost({ parent }: Scan, i: number): number {
  let block = parent[i]!;
  while (block !== -1 && parent[block] !== -1) block = parent[block]!;
  return block;
}

/** The block that sees the variable that the name at `i` makes; null when it makes none, or none that is seen in a block. */
export function madeIn(scan: Scan, i: number): number | null {
  const { tokens, parent } = scan;
  if (isMember(tokens, i)) return null;
  if (isMark(tokens[i + 1], "=>")) return isMark(tokens[i + 2], "{") ? i + 2 : null;
  const word = isMark(tokens[i - 1], "*") ? i - 2 : i - 1;
  if (isWord(tokens[word], "function") || isWord(tokens[word], "class")) return parent[i]!;
  // From the name out of the patterns around it: `const { a: [orders] } =`, `({ orders }) => {`.
  let at = i;
  while (!isDeclared(tokens, at) && (isMark(tokens[parent[at]!], "{") || isMark(tokens[parent[at]!], "["))) {
    if (at === i && isMark(tokens[i + 1], ":")) return null; // `{ orders: a }` makes `a`
    at = parent[at]!;
  }
  const open = parent[at]!;
  const inBracket = isMark(tokens[open], "(");
  if (isDeclared(tokens, at) && !inBracket) return isWord(tokens[at - 1], "var") ? outermost(scan, at) : open;
  const holdsNames = inBracket && (isDeclared(tokens, at) || !HEADS.has(tokens[open - 1]?.text ?? ""));
  const body = holdsNames ? bodyBehind(scan, open) : -1;
  return body === -1 ? null : body;
}

/** For each name of a file the blocks that have a variable of that name of their own. */
const files = new WeakMap<Scan, Map<string, Set<number>>>();

function blocksWith(scan: Scan, name: string): Set<number> {
  const known = files.get(scan) ?? new Map<string, Set<number>>();
  files.set(scan, known);
  const blocks = known.get(name) ?? new Set(wordsOf(scan, name).flatMap((i) => madeIn(scan, i) ?? []));
  known.set(name, blocks);
  return blocks;
}

/** The block whose variable the name means at the token `i`; -1 also when no block is known to have one. */
export function blockOf(scan: Scan, name: string, i: number): number {
  const blocks = blocksWith(scan, name);
  let block = scan.parent[i]!;
  while (block !== -1 && !blocks.has(block)) block = scan.parent[block]!;
  return block;
}
