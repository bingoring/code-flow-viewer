import { isMark, isWord, type Scan, type Token } from "./codeScan";

// R344 (2-12): what a JS or TS file exports, read from its tokens: a line of a text may look like an export, and a second
// export below may be the one that counts.

/** What stands behind an export: the name of a variable, or null for anything else, and the block of the statement. */
export interface Exported {
  variable: string | null;
  block: number;
}

/** The variable at `i` when the value is nothing more than that, or null. A word behind it begins a statement or names a type (`as Router`). */
function onlyName(tokens: Token[], i: number): string | null {
  const [value, next] = [tokens[i], tokens[i + 1]];
  if (value?.kind !== "word") return null;
  const ends = next === undefined || isMark(next, ";") || isMark(next, "}") || isWord(next);
  return ends ? value.text : null;
}

/** The entries of an `export { a, b as c }` as the name inside and the one outside; null for the inside one when it is of another module. */
function listed({ tokens, pair }: Scan, open: number): [string | null, string][] {
  const close = pair[open]!;
  const ofModule = isWord(tokens[close + 1], "from");
  const entries: [string | null, string][] = [];
  for (let i = open + 1; i < close; i++) {
    const as = isWord(tokens[i + 1], "as") ? 2 : 0;
    const [name, last] = [tokens[i], tokens[i + as]];
    if (name?.kind === "word" && last?.kind === "word") entries.push([ofModule ? null : name.text, last.text]);
    while (i < close && !isMark(tokens[i], ",")) i++;
  }
  return entries;
}

const files = new WeakMap<Scan, Map<string, Exported[]>>();

function readExports(scan: Scan): Map<string, Exported[]> {
  const { tokens, parent } = scan;
  const found = new Map<string, Exported[]>();
  const add = (as: string, variable: string | null, i: number): void => void found.set(as, [...(found.get(as) ?? []), { variable, block: parent[i]! }]);
  for (let i = 0; i < tokens.length; i++) {
    const member = isMark(tokens[i - 1], ".");
    const next = tokens[i + 1];
    if (isWord(tokens[i], "export") && parent[i] === -1 && !member) {
      if (isWord(next, "default") || isMark(next, "=")) add("default", onlyName(tokens, i + 2), i);
      else if (isMark(next, "{")) for (const [variable, as] of listed(scan, i + 1)) add(as, variable, i);
      else if (["const", "let", "var"].some((w) => isWord(next, w)) && isWord(tokens[i + 2])) add(tokens[i + 2]!.text, tokens[i + 2]!.text, i);
    } else if (isWord(tokens[i], "exports")) {
      const ofModule = member && isWord(tokens[i - 2], "module") && !isMark(tokens[i - 3], ".");
      if (ofModule && isMark(next, "=")) add("default", onlyName(tokens, i + 2), i);
      if ((ofModule || !member) && isMark(next, ".") && isWord(tokens[i + 2], "default") && isMark(tokens[i + 3], "=")) add("default", onlyName(tokens, i + 4), i);
    }
  }
  return found;
}

/** All that a file exports under a name, `default` for the main export. */
export function exportsAs(scan: Scan, name: string): Exported[] {
  const known = files.get(scan) ?? readExports(scan);
  files.set(scan, known);
  return known.get(name) ?? [];
}
