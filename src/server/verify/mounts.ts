import { posix } from "node:path";
import type { CodeReader } from "./codeReader";
import { callArguments, indentOf, isOpaquePath, staysInBlock, USE_CALL } from "./codeText";

// R118 (2-7): the filters that the app or a parent router takes in another file than the endpoint. A `.use(` line there
// counts only when every place of that file that names the endpoint's router is a mount below it, on the same variable and
// in the same block. The router is found by following the modules that the code imports by a relative path. What cannot be
// followed is not confirmed.

/** The router that registers the endpoint: `router` is the variable of its registration statement, which begins at `line`. */
export interface MountGoal {
  repoKey: string;
  path: string;
  line: number;
  router: string;
}

/** How many modules one search may look up. */
const MAX_MODULES = 300;
const MAX_IMPORT_LINES = 100;
const MAX_USE_LINES = 10;

const NAME = String.raw`[A-Za-z_$][\w$]*`;

/** An imported module: `name` is the export it takes, null for the default one (or the whole `module.exports`). */
interface ModuleRef {
  spec: string;
  name: string | null;
}

/** A `<receiver>.use(` statement and its first and last line. */
interface UseStatement {
  line: number;
  lastLine: number;
  receiver: string;
  args: string[];
}

/** A variable of a file: `other` is `b` for `const a = b;`. */
interface Variable {
  declarations: number;
  indent: number;
  exported: boolean;
  other: string | undefined;
}

interface RouterFile {
  path: string;
  lines: string[];
  masked: string[];
  /** Local name -> module; null for a name that is bound more than once. */
  imports: Map<string, ModuleRef | null>;
  uses: UseStatement[];
  variables: Map<string, Variable>;
}

const REQUIRE_BINDING = new RegExp(String.raw`^\s*(?:const|let|var|import)\s+(${NAME})\s*(?::[^=\n]*)?=\s*require\(\s*(["'\`])([^"'\`\n]+)\2\s*\)(?:\.default)?\s*(?:;|\/\/|$)`);
const REQUIRE_ARGUMENT = /^require\(\s*(["'`])([^"'`\n]+)\1\s*\)(?:\.default)?$/;
const IMPORT_START = /^\s*import(?=[\s{*])/;
const FROM_MODULE = /\bfrom\s*["']/;
const IMPORT_FROM = /^\s*import([\w$\s{},*]*?)\bfrom\s*(["'])([^"'\n]+)\2/;
const BARE_NAME = new RegExp(`^${NAME}$`);
const WHOLE_BINDING = new RegExp(String.raw`^(?:\*\s*as\s+)?(${NAME})$`);
const NAMED_BINDING = new RegExp(String.raw`^(${NAME})(?:\s+as\s+(${NAME}))?$`);

/** The entries of an `{ a, b as c }` list: the name before `as` and the one after it, equal without `as`. */
function namedList(list: string): [string, string][] {
  return list.split(",").flatMap((part): [string, string][] => {
    const m = NAMED_BINDING.exec(part.trim());
    return m === null ? [] : [[m[1]!, m[2] ?? m[1]!]];
  });
}

/** The names an import clause binds, each with the export it takes: `a, { b as c }` gives a -> default and c -> b. */
function clauseBindings(clause: string): [string, string | null][] {
  const open = clause.indexOf("{");
  const head = open === -1 ? clause : clause.slice(0, open);
  const whole = head.split(",").flatMap((part): [string, string | null][] => {
    const m = WHOLE_BINDING.exec(part.trim());
    return m === null ? [] : [[m[1]!, null]];
  });
  const named = open === -1 ? [] : namedList(clause.slice(open + 1).split("}")[0]!);
  return [...whole, ...named.map(([name, local]): [string, string | null] => [local, name === "default" ? null : name])];
}

/** The modules a file binds to a name: static imports and `const x = require("…")`. */
function readImports(lines: string[]): RouterFile["imports"] {
  const imports: RouterFile["imports"] = new Map();
  const bind = (local: string, ref: ModuleRef): void => void imports.set(local, imports.has(local) ? null : ref);
  for (let i = 0; i < lines.length; i++) {
    const required = REQUIRE_BINDING.exec(lines[i]!);
    if (required !== null) {
      bind(required[1]!, { spec: required[3]!, name: null });
      continue;
    }
    if (!IMPORT_START.test(lines[i]!)) continue;
    const last = Math.min(lines.length, i + MAX_IMPORT_LINES);
    let end = i;
    while (end < last && !FROM_MODULE.test(lines[end]!) && (end === i || !IMPORT_START.test(lines[end]!))) end++;
    const m = IMPORT_FROM.exec(lines.slice(i, end + 1).join("\n"));
    if (m === null) continue;
    for (const [local, name] of clauseBindings(m[1]!)) bind(local, { spec: m[3]!, name });
    i = end;
  }
  return imports;
}

/** The `.use(` statements of a file; one that does not close within a few lines is left out. */
function readUses(masked: string[]): UseStatement[] {
  return masked.flatMap((line, i) => {
    const use = USE_CALL.exec(line);
    if (use === null) return [];
    const text = [line.slice(use[0].length), ...masked.slice(i + 1, i + MAX_USE_LINES)].join("\n");
    const call = callArguments(text);
    if (call === null) return [];
    return [{ line: i + 1, lastLine: i + text.slice(0, call.end).split("\n").length, receiver: use[1]!, args: call.args }];
  });
}

/** `const a = b` counts as a second name only with its `;`: without it the next line may go on (`express` / `.Router()`). */
const DECLARATION = new RegExp(String.raw`(?:^|[;{])\s*(export\s+)?(?:const|let|var)\s+(${NAME})(?:[^=;{]*=\s*(${NAME})\s*;)?`, "g");

/** The variables of a file. The original lines are read: `const router = require("express").Router()` is blanked in the masked ones. */
function readVariables(lines: string[]): RouterFile["variables"] {
  const variables: RouterFile["variables"] = new Map();
  for (const line of lines) {
    for (const [, exported, name, other] of line.matchAll(DECLARATION)) {
      const known = variables.get(name!);
      if (known) known.declarations++;
      else variables.set(name!, { declarations: 1, indent: indentOf(line), exported: exported !== undefined, other });
    }
  }
  return variables;
}

/** The router behind a variable: itself, or `b` for `const a = b;`. null unless the file declares the variable exactly once. */
function routerOf(file: RouterFile, name: string): string | null {
  const variable = file.variables.get(name);
  if (variable?.declarations !== 1) return null;
  return variable.other !== undefined && file.variables.get(variable.other)?.declarations === 1 ? variable.other : name;
}

const MAIN_EXPORT = new RegExp(
  String.raw`^\s*(?:export\s+default\s+|export\s*=\s*|(?:exports\s*=\s*)?module\.exports\s*=\s*|exports\.default\s*=\s*)(${NAME})\s*(?:;\s*)?(?:\/\/.*)?$`,
);
const EXPORT_LIST = /^\s*export\s*\{([^{}]*)\}\s*(?:;\s*)?(?:\/\/.*)?$/;

/** The router that a file exports under a name (null: the default export); null when it exports no single variable. */
function exportedRouter(file: RouterFile, name: string | null): string | null {
  const exported = new Set<string>();
  if (name !== null && file.variables.get(name)?.exported) exported.add(name);
  for (const line of file.masked) {
    const main = name === null ? MAIN_EXPORT.exec(line)?.[1] : undefined;
    if (main !== undefined) exported.add(main);
    for (const [local, as] of namedList(EXPORT_LIST.exec(line)?.[1] ?? "")) if (as === (name ?? "default")) exported.add(local);
  }
  return exported.size === 1 ? routerOf(file, [...exported][0]!) : null;
}

const TS_EXTENSIONS = [".ts", ".tsx", ".mts", ".cts"];
const JS_EXTENSIONS = [".js", ".jsx", ".mjs", ".cjs"];
/** The source files that a name with an output extension stands for in TypeScript. */
const SOURCE_EXTENSIONS: Record<string, string[]> = { ".js": [".ts", ".tsx"], ".jsx": [".tsx"], ".mjs": [".mts"], ".cjs": [".cts"] };

/**
 * The files a relative module name may mean, in the order they are looked up: the language of the importing file first.
 * None for a package or a path alias.
 */
function moduleCandidates(fromPath: string, spec: string): string[] {
  if (!/^\.\.?(?:\/|$)/.test(spec)) return [];
  const base = posix.join(posix.dirname(fromPath), spec);
  if (base === ".." || base.startsWith("../")) return [];
  const fromJs = JS_EXTENSIONS.includes(posix.extname(fromPath));
  const extensions = fromJs ? [...JS_EXTENSIONS, ...TS_EXTENSIONS] : [...TS_EXTENSIONS, ...JS_EXTENSIONS];
  const index = extensions.map((e) => posix.join(base, `index${e}`));
  if (/(?:^|\/)\.{0,2}$/.test(spec)) return index;
  const extension = posix.extname(base);
  const written = extensions.includes(extension) ? [base] : [];
  const source = (SOURCE_EXTENSIONS[extension] ?? []).map((e) => base.slice(0, base.length - extension.length) + e);
  return [...(fromJs ? [...written, ...source] : [...source, ...written]), ...extensions.map((e) => base + e), ...index];
}

/** A name that is no member (`a.b`) and no piece of a path (`"./routes/a.ts"`); the slash may end a comment. */
const IDENTIFIER = /(?<![\w$.]|(?<!\*)\/)[A-Za-z_$][\w$]*/g;
const INLINE_MODULE = /(?<![\w$.])(?:require|import)\(\s*(["'`])([^"'`\n]+)\1/g;

/** A line without its comments: `* …` and `/* …` at its start, and a `// …` that starts it or follows a space. */
function withoutComments(line: string): string {
  const text = line.trimStart();
  if (text.startsWith("*") || text.startsWith("//")) return "";
  const close = text.startsWith("/*") ? text.indexOf("*/") : -2;
  const code = close === -2 ? text : close === -1 ? "" : text.slice(close + 2);
  const comment = /\s\/\//.exec(code);
  return comment === null ? code : code.slice(0, comment.index);
}

/** Thrown when a search passes its limit: an unfinished search confirms nothing. */
class SearchLimit extends Error {}

class MountSearch {
  private readonly files = new Map<string, RouterFile | null>();
  private readonly modules = new Map<string, RouterFile | null>();
  private readonly answers = new Map<string, boolean>();

  constructor(
    private readonly reader: CodeReader,
    private readonly goal: MountGoal,
  ) {}

  /** The parsed file; null when it is missing, undefined when it is there and cannot be read. */
  async file(path: string): Promise<RouterFile | null | undefined> {
    const known = this.files.get(path);
    if (known !== undefined) return known;
    const read = await this.reader.peek(this.goal.repoKey, path);
    if (!read.ok && read.reason !== "file_missing") return undefined;
    const file = read.ok
      ? { path, lines: read.lines, masked: read.masked, imports: readImports(read.lines), uses: readUses(read.masked), variables: readVariables(read.lines) }
      : null;
    this.files.set(path, file);
    return file;
  }

  private async module(fromPath: string, spec: string): Promise<RouterFile | null> {
    const candidates = moduleCandidates(fromPath, spec);
    if (candidates.length === 0) return null;
    const key = candidates.join("\0");
    const known = this.modules.get(key);
    if (known !== undefined) return known;
    if (this.modules.size >= MAX_MODULES) throw new SearchLimit();
    let found: RouterFile | null = null;
    for (const path of candidates) {
      const file = await this.file(path);
      if (file === null) continue;
      found = file ?? null;
      break;
    }
    this.modules.set(key, found);
    return found;
  }

  /** The module an argument of `.use(` names: an imported name or a `require("…")`. */
  private refOf(file: RouterFile, arg: string): ModuleRef | null {
    if (BARE_NAME.test(arg)) return file.imports.get(arg) ?? null;
    const required = REQUIRE_ARGUMENT.exec(arg);
    return required === null ? null : { spec: required[2]!, name: null };
  }

  /** Whether a module is the endpoint's router, or a router that mounts it, directly or through others. */
  private async leadsToGoal(fromPath: string, first: ModuleRef): Promise<boolean> {
    const question = `${fromPath}\0${first.spec}\0${first.name ?? ""}`;
    const known = this.answers.get(question);
    if (known !== undefined) return known;
    const answer = await this.search(fromPath, first);
    this.answers.set(question, answer);
    return answer;
  }

  private async search(fromPath: string, first: ModuleRef): Promise<boolean> {
    const seen = new Set<string>();
    let level = [{ from: fromPath, ref: first }];
    while (level.length > 0) {
      const next: typeof level = [];
      // The endpoint's own file first: a folder of routers is then not read whole.
      const mayBeGoal = (r: (typeof level)[number]): boolean => moduleCandidates(r.from, r.ref.spec).includes(this.goal.path);
      for (const step of [...level.filter(mayBeGoal), ...level.filter((r) => !mayBeGoal(r))]) {
        const file = await this.module(step.from, step.ref.spec);
        const router = file && exportedRouter(file, step.ref.name);
        if (!file || router === null || seen.has(`${file.path}\0${router}`)) continue;
        seen.add(`${file.path}\0${router}`);
        if (this.registersGoal(file, router)) return true;
        for (const use of file.uses.filter((u) => routerOf(file, u.receiver) === router)) {
          for (const arg of use.args) {
            const ref = this.refOf(file, arg);
            if (ref !== null) next.push({ from: file.path, ref });
          }
        }
      }
      level = next;
    }
    return false;
  }

  /** The endpoint stands at the depth of its router's declaration: deeper, a parameter may have the router's name. */
  private registersGoal(file: RouterFile, router: string): boolean {
    if (file.path !== this.goal.path || routerOf(file, this.goal.router) !== router) return false;
    return indentOf(file.lines[this.goal.line - 1]!) === file.variables.get(this.goal.router)!.indent;
  }

  /** The index of the argument that mounts the endpoint's router, or -1. */
  async mountArgument(file: RouterFile, use: UseStatement): Promise<number> {
    for (const [i, arg] of use.args.entries()) {
      const ref = this.refOf(file, arg);
      if (ref !== null && (await this.leadsToGoal(file.path, ref))) return i;
    }
    return -1;
  }

  /** The lines outside the imports that name a router leading to the endpoint, in whatever way. */
  async mentions(file: RouterFile): Promise<number[]> {
    const found: number[] = [];
    for (const [i, line] of file.masked.entries()) {
      const code = withoutComments(line);
      const refs: (ModuleRef | null)[] = [...code.matchAll(INLINE_MODULE)].map((m) => ({ spec: m[2]!, name: null }));
      for (const [name] of code.matchAll(IDENTIFIER)) if (file.imports.has(name)) refs.push(file.imports.get(name)!);
      for (const ref of refs) {
        if (ref !== null && !(await this.leadsToGoal(file.path, ref))) continue;
        found.push(i + 1);
        break;
      }
    }
    return found;
  }
}

const isString = (arg: string): boolean => /^["'`]/.test(arg);
const FILTER_HEAD = new RegExp(String.raw`^(?:this\.)?${NAME}(?:\.${NAME})*(?=\(|$)`);

/** The name of the function an argument is or calls: `requireUser` for `auth.requireUser` and `requireUser({ … })`, none for another shape. */
function filterName(arg: string): string {
  return FILTER_HEAD.exec(arg)?.[0].split(".").pop() ?? "";
}

/**
 * The lines among `near` (1-based) of the file `path` whose `.use(` runs before the endpoint, each with the names of the
 * filters it takes. Every line of the file that names a router leading to the endpoint has to be a mount that the filter
 * covers: the request may come through any of them. A filter covers the mounts below it on the same variable and in the
 * same block, when it is the first argument (a path in front would limit it). One written in a mount, before the router,
 * covers that mount only.
 */
export async function mountedFilters(reader: CodeReader, goal: MountGoal, path: string, near: number[]): Promise<Map<number, string>> {
  const found = new Map<number, string>();
  const search = new MountSearch(reader, goal);
  try {
    const file = await search.file(path);
    const claimed = file?.uses.filter((u) => near.includes(u.line)) ?? [];
    if (!file || claimed.length === 0) return found;
    const mounts: { use: UseStatement; arg: number }[] = [];
    for (const use of file.uses) {
      const arg = await search.mountArgument(file, use);
      if (arg !== -1) mounts.push({ use, arg });
    }
    const inMount = (line: number): boolean => mounts.some(({ use }) => line >= use.line && line <= use.lastLine);
    if (mounts.length === 0 || !(await search.mentions(file)).every(inMount)) return found;
    for (const use of claimed) {
      const own = mounts.find((m) => m.use === use);
      if (own !== undefined) {
        const filters = use.args.slice(0, own.arg).filter((a) => !isString(a));
        if (mounts.length === 1 && filters.length > 0) found.set(use.line, filters.map(filterName).join("\n"));
        continue;
      }
      const covers = mounts.every(
        (m) =>
          m.use.receiver === use.receiver &&
          m.use.line > use.line &&
          indentOf(file.lines[m.use.line - 1]!) === indentOf(file.lines[use.line - 1]!) &&
          staysInBlock(file.lines, use.line, m.use.line),
      );
      const first = use.args[0];
      if (covers && first !== undefined && !isString(first) && !isOpaquePath(first)) found.set(use.line, filterName(first));
    }
    return found;
  } catch (err) {
    if (err instanceof SearchLimit) return new Map();
    throw err;
  }
}
