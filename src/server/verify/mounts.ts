import { posix } from "node:path";
import type { CodeReader } from "./codeReader";
import { callArguments, indentOf, isOpaquePath, staysInBlock, USE_CALL } from "./codeText";

// R118 (2-7): the filters that the app or a parent router takes in another file than the endpoint. Two questions are asked
// of that file, and they are answered with different care.
// - Which statements mount the endpoint's router? Only what is read exactly counts (`mountArgument`).
// - Where else might a request get to the endpoint's file? Every place that names a module which reaches that file counts,
//   whatever the code there does with it (`onlyMountedAt`).
// A `.use(` line is a filter of the endpoint only when the mounts are the only such places and the filter covers them all.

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
/** The end of a statement that fills its line; the comments are gone by then. */
const LINE_END = String.raw`\s*(?:;\s*)?$`;

/** An imported module: `name` is the export it takes, null for the default one (or the whole `module.exports`). */
interface ModuleRef {
  spec: string;
  name: string | null;
}

/** A `<receiver>.use(` statement that fills its lines, and its first and last line. */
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
  /** The lines without indentation and comments. */
  code: string[];
  /** Local name -> the modules it is bound to, more than one when the file binds the name again. */
  imports: Map<string, ModuleRef[]>;
  /** The lines (1-based) of the import statements that were read whole. */
  importLines: Set<number>;
  uses: UseStatement[];
  variables: Map<string, Variable>;
}

/** The index of a `// …` that starts a line or follows a space, outside of quotes, or the end of the line. */
function lineCommentAt(line: string): number {
  if (!line.includes("//")) return line.length;
  const open = new Set<string>();
  for (let i = 0; i < line.length; i++) {
    const c = line[i]!;
    if (c === "\\") i++;
    else if (c === '"' || c === "'" || c === "`") {
      if (!open.delete(c)) open.add(c);
    } else if (c === "/" && line[i + 1] === "/" && open.size === 0 && (i === 0 || /\s/.test(line[i - 1]!))) return i;
  }
  return line.length;
}

/**
 * The lines without indentation and comments. A comment over several lines counts only when it starts its line: `/*` in the
 * middle may be part of a string, like a file pattern. What is not taken for a comment stays code, the safe side.
 */
function codeOf(lines: string[]): string[] {
  let inComment = false;
  return lines.map((line) => {
    let text = line.trimStart();
    if (inComment || text.startsWith("/*")) {
      const close = text.indexOf("*/", inComment ? 0 : 2);
      inComment = close === -1;
      text = inComment ? "" : text.slice(close + 2).trimStart();
    }
    return text.slice(0, lineCommentAt(text));
  });
}

const REQUIRE_BINDING = new RegExp(String.raw`^(?:const|let|var|import)\s+(${NAME})\s*(?::[^=\n]*)?=\s*require\(\s*(["'\`])([^"'\`\n]+)\2\s*\)(?:\.default)?${LINE_END}`);
const REQUIRE_ARGUMENT = /^require\(\s*(["'`])([^"'`\n]+)\1\s*\)(?:\.default)?$/;
const IMPORT_START = /^import(?=[\s{*])/;
const FROM_MODULE = /\bfrom\s*["']/;
const IMPORT_FROM = new RegExp(String.raw`^import([\w$\s{},*]*?)\bfrom\s*(["'])([^"'\n]+)\2${LINE_END}`);
/** `import type X from` and `import type { X } from`: nothing that runs. */
const TYPE_CLAUSE = /^\s*type\s+[\w$*{]/;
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
  if (TYPE_CLAUSE.test(clause)) return [];
  const open = clause.indexOf("{");
  const head = open === -1 ? clause : clause.slice(0, open);
  const whole = head.split(",").flatMap((part): [string, string | null][] => {
    const m = WHOLE_BINDING.exec(part.trim());
    return m === null ? [] : [[m[1]!, null]];
  });
  const named = open === -1 ? [] : namedList(clause.slice(open + 1).split("}")[0]!);
  return [...whole, ...named.map(([name, local]): [string, string | null] => [local, name === "default" ? null : name])];
}

/** The modules a file binds to a name: static imports and `const x = require("…")`, each alone on its lines. */
function readImports(code: string[]): Pick<RouterFile, "imports" | "importLines"> {
  const imports: RouterFile["imports"] = new Map();
  const importLines = new Set<number>();
  const bind = (local: string, ref: ModuleRef): void => void imports.set(local, [...(imports.get(local) ?? []), ref]);
  for (let i = 0; i < code.length; i++) {
    const required = REQUIRE_BINDING.exec(code[i]!);
    if (required !== null) {
      bind(required[1]!, { spec: required[3]!, name: null });
      importLines.add(i + 1);
      continue;
    }
    if (!IMPORT_START.test(code[i]!)) continue;
    const last = Math.min(code.length, i + MAX_IMPORT_LINES);
    let end = i;
    while (end < last && !FROM_MODULE.test(code[end]!) && (end === i || !IMPORT_START.test(code[end]!))) end++;
    const m = IMPORT_FROM.exec(code.slice(i, end + 1).join("\n"));
    if (m === null) continue;
    for (const [local, name] of clauseBindings(m[1]!)) bind(local, { spec: m[3]!, name });
    for (; i < end; i++) importLines.add(i + 1);
    importLines.add(end + 1);
  }
  return { imports, importLines };
}

const REST_OF_LINE = new RegExp(`^${LINE_END}`);

/** The `.use(` statements of a file. One that does not close within a few lines, or that shares its last line with other code, is left out. */
function readUses(code: string[]): UseStatement[] {
  return code.flatMap((line, i) => {
    const use = USE_CALL.exec(line);
    if (use === null) return [];
    const text = [line.slice(use[0].length), ...code.slice(i + 1, i + MAX_USE_LINES)].join("\n");
    const call = callArguments(text);
    if (call === null || !REST_OF_LINE.test(text.slice(call.end).split("\n", 1)[0]!)) return [];
    return [{ line: i + 1, lastLine: i + text.slice(0, call.end).split("\n").length, receiver: use[1]!, args: call.args }];
  });
}

/** `const a = b` counts as a second name only with its `;`: without it the next line may go on (`express` / `.Router()`). */
const DECLARATION = new RegExp(String.raw`(?:^|[;{])\s*(export\s+)?(?:const|let|var)\s+(${NAME})(?:[^=;{]*=\s*(${NAME})\s*;)?`, "g");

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

const MAIN_EXPORT = new RegExp(String.raw`^(?:export\s+default\s+|export\s*=\s*|(?:exports\s*=\s*)?module\.exports\s*=\s*|exports\.default\s*=\s*)(${NAME})${LINE_END}`);
const EXPORT_LIST = new RegExp(String.raw`^export\s*\{([^{}]*)\}${LINE_END}`);

/** The variables a line exports: the local name and the name it is exported under, `default` for the main export. */
function exportsOf(line: string): [string, string][] {
  const main = MAIN_EXPORT.exec(line)?.[1];
  return main !== undefined ? [[main, "default"]] : namedList(EXPORT_LIST.exec(line)?.[1] ?? "");
}

/** The router that a file exports under a name (null: the default export); null when it exports no single variable. */
function exportedRouter(file: RouterFile, name: string | null): string | null {
  const exported = new Set<string>();
  if (name !== null && file.variables.get(name)?.exported) exported.add(name);
  for (const line of file.code) for (const [local, as] of exportsOf(line)) if (as === (name ?? "default")) exported.add(local);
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

/** A name that is no member (`a.b`, but `...b` is none) and no piece of a path (`"./routes/a.ts"`); the slash may end a comment. */
const IDENTIFIER = /(?<![\w$]|(?<!\.\.)\.|(?<!\*)\/)[A-Za-z_$][\w$]*/g;
/** A string that is written like a relative module, wherever it stands; `"."` and `".."` only where a module is named. */
const RELATIVE_MODULE = /(["'`])(\.\.?\/[^"'`\n]*)\1|(?:\bfrom\s*|\b(?:require|import)\(\s*)(["'`])(\.\.?)\3/g;

const modulesIn = (line: string): string[] => [...line.matchAll(RELATIVE_MODULE)].map((m) => (m[2] ?? m[4])!);

/** A call that hands a request on to what it is given, wherever it stands. A query is no such call: `db.all("SELECT …")`. */
const MOUNTS = /\.use\(|\.route\(|\.all\(\s*(?:["'`][/*(]|\/)/;
/** A top-level statement whose lines run only when it is called, or never. */
const DECLARES = /^(?:export\s+)?(?:default\s+)?(?:declare\s+)?(?:abstract\s+)?(?:async\s+)?(?:function|class|interface|type|enum|namespace)\b/;
const OPENS_BODY = /(?:=>|\))\s*\{\s*$/;
const CONTROL = /^(?:\}\s*)?(?:if|else|for|while|switch|try|catch|with|do)\b/;

/** The lines (index) of the statements that run when the file is loaded, without the bodies of the functions in them. */
function topLevelLines(file: RouterFile): number[] {
  const found: number[] = [];
  let runs = false;
  let body = Infinity;
  for (const [i, line] of file.code.entries()) {
    if (line === "") continue;
    const indent = indentOf(file.lines[i]!);
    if (indent > body) continue;
    body = OPENS_BODY.test(line) && !CONTROL.test(line) ? indent : Infinity;
    if (indent === 0 && !/^[)\]}]/.test(line)) runs = !DECLARES.test(line);
    if (runs) found.push(i);
  }
  return found;
}

const MEMBERS = /^(?:\s*(?:\?\.|!?\.)\s*[\w$]+)+/;
/** The start of the arguments of a call that passes on an app or a router. */
const PASSES_ROUTER = /^\(\s*(?:[^()]*,\s*)?\w*(?:app|router)\s*[,)]/i;
const MAX_CALL_TEXT = 200;

/** Whether what follows a name only calls it (or one of its members), so that the name itself goes nowhere. */
function onlyCalled(after: string): boolean {
  const text = after.slice(0, MAX_CALL_TEXT);
  const call = text.slice(MEMBERS.exec(text)?.[0].length ?? 0).trimStart();
  return (call.startsWith("(") && !PASSES_ROUTER.test(call)) || call.startsWith("`");
}

/**
 * The modules a file may hand a request on to: all it names when it mounts something, else those it names in its top-level
 * statements and those whose name it uses as a value anywhere: an argument, a returned value, a part of an object. A module
 * that is only called stays out, or the search would walk through all the code of the services.
 */
function handedOn(file: RouterFile): string[] {
  const all = file.code.some((line) => MOUNTS.test(line));
  const topLevel = new Set(all ? [] : topLevelLines(file));
  const specs = new Set<string>();
  for (const [i, line] of file.code.entries()) {
    if (file.importLines.has(i + 1)) continue;
    for (const spec of modulesIn(line)) specs.add(spec);
    for (const match of line.matchAll(IDENTIFIER)) {
      const refs = file.imports.get(match[0]);
      if (refs === undefined || (!all && !topLevel.has(i) && onlyCalled(line.slice(match.index + match[0].length)))) continue;
      for (const ref of refs) specs.add(ref.spec);
    }
  }
  return [...specs];
}

/** Thrown when a search passes its limit: an unfinished search confirms nothing. */
class SearchLimit extends Error {}

class MountSearch {
  private readonly files = new Map<string, RouterFile | null>();
  private readonly modules = new Map<string, RouterFile | null | undefined>();
  private readonly answers = new Map<string, boolean>();
  /** Path -> whether the file reaches the endpoint's file. */
  private readonly reaching = new Map<string, boolean>();

  /** `path` is the file with the filters: a module that imports it back leads nowhere new. */
  constructor(
    private readonly reader: CodeReader,
    private readonly goal: MountGoal,
    path: string,
  ) {
    this.reaching.set(path, false);
  }

  /** The parsed file; null when it is missing, undefined when it is there and cannot be read. */
  async file(path: string): Promise<RouterFile | null | undefined> {
    const known = this.files.get(path);
    if (known !== undefined) return known;
    const read = await this.reader.peek(this.goal.repoKey, path);
    if (!read.ok && read.reason !== "file_missing") return undefined;
    let file: RouterFile | null = null;
    if (read.ok) {
      const code = codeOf(read.lines);
      file = { path, lines: read.lines, code, ...readImports(code), uses: readUses(code), variables: readVariables(read.lines) };
    }
    this.files.set(path, file);
    return file;
  }

  /** The file a module name means; null when there is none in the repo, undefined when it cannot be read. */
  private async module(fromPath: string, spec: string): Promise<RouterFile | null | undefined> {
    const candidates = moduleCandidates(fromPath, spec);
    if (candidates.length === 0) return null;
    const key = candidates.join("\0");
    if (this.modules.has(key)) return this.modules.get(key);
    if (this.modules.size >= MAX_MODULES) throw new SearchLimit();
    let found: RouterFile | null | undefined = null;
    for (const path of candidates) {
      found = await this.file(path);
      if (found !== null) break;
    }
    this.modules.set(key, found);
    return found;
  }

  private mayBeGoal(fromPath: string, spec: string): boolean {
    return moduleCandidates(fromPath, spec).includes(this.goal.path);
  }

  /** The module an argument of `.use(` names: an imported name or a `require("…")`. */
  private refOf(file: RouterFile, arg: string): ModuleRef | null {
    if (BARE_NAME.test(arg)) {
      const refs = file.imports.get(arg) ?? [];
      return refs.length === 1 ? refs[0]! : null;
    }
    const required = REQUIRE_ARGUMENT.exec(arg);
    return required === null ? null : { spec: required[2]!, name: null };
  }

  /** Whether a module is exactly the endpoint's router, or a router that mounts it, directly or through others. */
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
      const mayBeGoal = (r: (typeof level)[number]): boolean => this.mayBeGoal(r.from, r.ref.spec);
      for (const step of [...level.filter(mayBeGoal), ...level.filter((r) => !mayBeGoal(r))]) {
        const file = await this.module(step.from, step.ref.spec);
        const router = file && exportedRouter(file, step.ref.name);
        if (!file || !router || seen.has(`${file.path}\0${router}`)) continue;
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

  /**
   * Whether a module is the endpoint's file, or a file that may hand a request on to it, directly or through others. Which
   * export is taken and what the files do with it is not asked. A file that cannot be read may do so.
   */
  private async reachesGoal(fromPath: string, spec: string): Promise<boolean> {
    const first = await this.module(fromPath, spec);
    const queue = [first];
    const seen = new Set<string>();
    for (const file of queue) {
      if (file === null || (file && (seen.has(file.path) || this.reaching.get(file.path) === false))) continue;
      if (file === undefined || file.path === this.goal.path || this.reaching.get(file.path)) {
        if (first) this.reaching.set(first.path, true);
        return true;
      }
      seen.add(file.path);
      const specs = handedOn(file);
      // The endpoint's own file first: a folder of routers is then not read whole.
      for (const s of specs) if (this.mayBeGoal(file.path, s)) queue.push(await this.module(file.path, s));
      if (queue.some((f) => f?.path === this.goal.path)) continue;
      for (const s of specs) queue.push(await this.module(file.path, s));
    }
    for (const path of seen) this.reaching.set(path, false);
    return false;
  }

  /** Whether the file names a module that reaches the endpoint's file, or a name imported from one, on no other line than `mountLines` and its imports. */
  async onlyMountedAt(file: RouterFile, mountLines: Set<number>): Promise<boolean> {
    const names = new Set<string>();
    for (const [name, refs] of file.imports) for (const ref of refs) if (await this.reachesGoal(file.path, ref.spec)) names.add(name);
    for (const [i, line] of file.code.entries()) {
      if (mountLines.has(i + 1) || file.importLines.has(i + 1)) continue;
      for (const [name] of line.matchAll(IDENTIFIER)) if (names.has(name)) return false;
      for (const spec of modulesIn(line)) if (await this.reachesGoal(file.path, spec)) return false;
    }
    return true;
  }
}

const isString = (arg: string): boolean => /^["'`]/.test(arg);
const FILTER_HEAD = new RegExp(String.raw`^(?:this\.)?${NAME}(?:\.${NAME})*`);

/** The name of the function an argument is or calls: `requireUser` for `auth.requireUser` and `requireUser({ … })`, none for anything more, like `requireUser().unless(…)`. */
function filterName(arg: string): string {
  const head = FILTER_HEAD.exec(arg)?.[0] ?? "";
  const rest = arg.slice(head.length);
  const whole = rest === "" || (rest.startsWith("(") && callArguments(rest.slice(1))?.end === rest.length - 1);
  return whole ? head.split(".").pop()! : "";
}

/**
 * The lines among `near` (1-based) of the file `path` whose `.use(` runs before the endpoint, each with the names of the
 * filters it takes. A request may come through any place of the file that names a module reaching the endpoint's file, so
 * all of them have to be mounts that the filter covers. It covers the mounts below it on the same variable and in the same
 * block, when it is the first argument (a path in front would limit it). One written in a mount, before the router, covers
 * that mount only.
 */
export async function mountedFilters(reader: CodeReader, goal: MountGoal, path: string, near: number[]): Promise<Map<number, string>> {
  const found = new Map<number, string>();
  const search = new MountSearch(reader, goal, path);
  try {
    const file = await search.file(path);
    const claimed = file?.uses.filter((u) => near.includes(u.line)) ?? [];
    if (!file || claimed.length === 0) return found;
    const mounts: { use: UseStatement; arg: number }[] = [];
    const mountLines = new Set<number>();
    for (const use of file.uses) {
      const arg = await search.mountArgument(file, use);
      if (arg === -1) continue;
      mounts.push({ use, arg });
      for (let line = use.line; line <= use.lastLine; line++) mountLines.add(line);
    }
    if (mounts.length === 0 || !(await search.onlyMountedAt(file, mountLines))) return found;
    const lastMount = mounts[mounts.length - 1]!.use.line;
    for (const use of claimed) {
      const own = mounts.find((m) => m.use === use);
      if (own !== undefined) {
        const filters = use.args.slice(0, own.arg).filter((a) => !isString(a));
        if (mounts.length === 1 && filters.length > 0) found.set(use.line, filters.map(filterName).join("\n"));
        continue;
      }
      const depth = indentOf(file.lines[use.line - 1]!);
      const covers =
        mounts.every((m) => m.use.receiver === use.receiver && m.use.line > use.line && indentOf(file.lines[m.use.line - 1]!) === depth) &&
        staysInBlock(file.lines, use.line, lastMount);
      const first = use.args[0];
      if (covers && first !== undefined && !isString(first) && !isOpaquePath(first)) found.set(use.line, filterName(first));
    }
    return found;
  } catch (err) {
    if (err instanceof SearchLimit) return new Map();
    throw err;
  }
}
