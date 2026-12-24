import { afterTypes, isMark, isWord, type Scan, type Token } from "./codeScan";
import { isMember } from "./scopes";
import { getsValue } from "./variables";

// R344 (2-12): what a JS or TS file exports, read from its tokens: a line of a text may look like an export, and a second
// export below may be the one that counts.

/** What stands behind an export: the name of a variable, or null for anything else, and the block of the statement. */
export interface Exported {
  variable: string | null;
  block: number;
}

/** Whether a value ends in front of `i`, or behind a cast there (`as Router`). The next statement may begin on the line below. */
function endsValue(tokens: Token[], i: number): boolean {
  let end = i;
  while (isWord(tokens[end], "as") || isWord(tokens[end], "satisfies")) {
    end += 2;
    while (isMark(tokens[end], ".")) end += 2;
    end = afterTypes(tokens, end);
  }
  const next = tokens[end];
  return next === undefined || isMark(next, ";") || isMark(next, "}") || (isWord(next) && !isWord(next, "in") && !isWord(next, "instanceof"));
}

/** The variable at `i` when the value is nothing more than that, or null. */
const onlyName = (tokens: Token[], i: number): string | null => (tokens[i]?.kind === "word" && endsValue(tokens, i + 1) ? tokens[i]!.text : null);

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

/** Index after the member `name` of what ends in front of `i`: `.name` or `["name"]`; -1 when another one or none is there. */
function afterMember(tokens: Token[], i: number, name: string): number {
  if (isMark(tokens[i], ".") && isWord(tokens[i + 1], name)) return i + 2;
  return isMark(tokens[i], "[") && tokens[i + 1]?.kind === "string" && tokens[i + 1]!.text === name && isMark(tokens[i + 2], "]") ? i + 3 : -1;
}

/** Index after what CommonJS exports as a whole when that begins at `i`: `module.exports`, `exports`; -1 when it does not. */
function afterExports(tokens: Token[], i: number): number {
  if (isMember(tokens, i)) return -1;
  if (isWord(tokens[i], "exports")) return i + 1;
  if (!isWord(tokens[i], "module")) return -1;
  return afterMember(tokens, i + 1, "exports");
}

const files = new WeakMap<Scan, Map<string, Exported[]>>();

function readExports(scan: Scan): Map<string, Exported[]> {
  const { tokens, parent } = scan;
  const found = new Map<string, Exported[]>();
  const add = (as: string, variable: string | null, i: number): void => {
    if (!found.has(as)) found.set(as, []);
    found.get(as)!.push({ variable, block: parent[i]! });
  };
  for (let i = 0; i < tokens.length; i++) {
    const next = tokens[i + 1];
    if (isWord(tokens[i], "export") && parent[i] === -1 && !isMember(tokens, i)) {
      if (isWord(next, "default") || isMark(next, "=")) add("default", onlyName(tokens, i + 2), i);
      else if (isMark(next, "{")) for (const [variable, as] of listed(scan, i + 1)) add(as, variable, i);
      else if (["const", "let", "var"].some((w) => isWord(next, w)) && isWord(tokens[i + 2])) add(tokens[i + 2]!.text, tokens[i + 2]!.text, i);
      continue;
    }
    const whole = afterExports(tokens, i);
    if (whole === -1) {
      // `(module as any).exports = a`, and `m.exports = a` when `m` is the module: what is exported is not known.
      const isOther = isWord(tokens[i], "exports") && isMember(tokens, i) && afterExports(tokens, i - 2) === -1;
      if (isOther && getsValue(scan, i, i)) add("default", null, i);
      continue;
    }
    const named = isMark(tokens[whole], ".") ? (tokens[whole + 1]?.text ?? "") : "default";
    if (named !== "default" && isMark(tokens[whole + 2], "=")) add(named, null, i);
    const ofDefault = afterMember(tokens, whole, "default");
    const end = ofDefault === -1 ? whole : ofDefault;
    // `exports = a` alone exports nothing: the variable of the module gets another value.
    if (ofDefault === -1 && isWord(tokens[i], "exports")) continue;
    const value = afterExports(tokens, end + 1);
    // `module.exports.default = module.exports` says no more than what that one is.
    const isSame = ofDefault !== -1 && value !== -1 && endsValue(tokens, value);
    if (isMark(tokens[end], "=")) isSame || add("default", onlyName(tokens, end + 1), i);
    else if (getsValue(scan, i, end - 1)) add("default", null, i);
  }
  return found;
}

/** All that a file exports under a name, `default` for the main export. */
export function exportsAs(scan: Scan, name: string): Exported[] {
  const known = files.get(scan) ?? readExports(scan);
  files.set(scan, known);
  return known.get(name) ?? [];
}
