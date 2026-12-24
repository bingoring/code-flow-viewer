import { posix } from "node:path";
import type { CodeReader } from "./codeReader";
import { firstTokenAt, scanJs, scanSource, type Scan, type Token } from "./codeScan";
import { callArguments, isOpaquePath, USE_CALL } from "./codeText";
import { exportsAs } from "./exports";
import { beginsUse, runsBefore, standsBesideDeclaration } from "./useOrder";
import { means, variableOf, type Variable } from "./variables";

// R118 (2-7): the filters that the app or a parent router takes in another file than the endpoint. Two questions are asked
// of that file, and they are answered with different care.
// - Which statements mount the endpoint's router? Only what is read exactly counts (`mountArgument`).
// - Where else might a request get to the endpoint's file? Every place that names a module which reaches that file by its
//   imports counts, whatever the code there does with it (`onlyMountedAt`).
// A `.use(` line is a filter of the endpoint only when the mounts are the only such places and the filter covers them all.

/** The router that registers the endpoint: `router` is the variable of its registration statement, which begins at `line`. */
export interface MountGoal {
  repoKey: string;
  path: string;
  line: number;
  router: string;
}

/** How many modules one search may look up. */
const MAX_MODULES = 5000;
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

/** A module that a file binds to a name, and the line where the statement begins. */
interface Import extends ModuleRef {
  line: number;
}

/** A `<receiver>.use(` statement that fills its lines, and its first and last line. */
interface UseStatement {
  line: number;
  lastLine: number;
  receiver: string;
  args: string[];
}

interface RouterFile {
  path: string;
  lines: string[];
  /** The lines without indentation and comments. */
  code: string[];
  /** The other relative modules it names, as written: all but type imports, whether or not it uses them. */
  modules: string[];
  /** Local name -> the modules it is bound to, more than one when the file binds the name again. */
  imports: Map<string, Import[]>;
  /** The lines (1-based) of the import statements that were read whole. */
  importLines: Set<number>;
  uses: UseStatement[];
  /** What `readsWhole` said, once it is asked. */
  whole?: boolean;
}

/** Where the code of a line ends (its length, or the start of a `// …`), and whether a comment opens in it that goes on below. */
function scanLine(line: string): { end: number; opens: boolean } {
  let quote = "";
  for (let i = 0; i < line.length; i++) {
    const c = line[i]!;
    if (c === "\\") i++;
    else if (quote !== "") quote = c === quote ? "" : quote;
    else if (c === '"' || c === "'" || c === "`") quote = c;
    else if (c === "/" && line[i + 1] === "*") {
      const close = line.indexOf("*/", i + 2);
      if (close === -1) return { end: line.length, opens: true };
      i = close + 1;
    } else if (c === "/" && line[i + 1] === "/" && (i === 0 || /\s/.test(line[i - 1]!))) return { end: i, opens: false };
  }
  return { end: line.length, opens: false };
}

/**
 * The lines without indentation and comments. A comment over several lines is taken out only when it starts its line: a `/*`
 * in the middle may be part of a pattern. The lines below one (`unsure`, 1-based) stay code that may name a router, but no
 * statement there counts.
 */
function codeOf(lines: string[]): { code: string[]; unsure: Set<number> } {
  const unsure = new Set<number>();
  let inComment = false;
  let doubt = false;
  const code = lines.map((line, i) => {
    let text = line.trimStart();
    if (doubt) {
      unsure.add(i + 1);
      const close = text.indexOf("*/");
      doubt = close === -1 || scanLine(text.slice(close + 2)).opens;
      return text;
    }
    if (inComment || text.startsWith("/*")) {
      const close = text.indexOf("*/", inComment ? 0 : 2);
      inComment = close === -1;
      text = inComment ? "" : text.slice(close + 2).trimStart();
    }
    const { end, opens } = scanLine(text);
    doubt = opens;
    return text.slice(0, end);
  });
  return { code, unsure };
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
  const bind = (local: string, ref: Import): void => void imports.set(local, [...(imports.get(local) ?? []), ref]);
  for (let i = 0; i < code.length; i++) {
    const required = REQUIRE_BINDING.exec(code[i]!);
    if (required !== null) {
      bind(required[1]!, { spec: required[3]!, name: null, line: i + 1 });
      importLines.add(i + 1);
      continue;
    }
    if (!IMPORT_START.test(code[i]!)) continue;
    const last = Math.min(code.length, i + MAX_IMPORT_LINES);
    let end = i;
    while (end < last && !FROM_MODULE.test(code[end]!) && (end === i || !IMPORT_START.test(code[end]!))) end++;
    const m = IMPORT_FROM.exec(code.slice(i, end + 1).join("\n"));
    if (m === null) continue;
    for (const [local, name] of clauseBindings(m[1]!)) bind(local, { spec: m[3]!, name, line: i + 1 });
    for (; i < end; i++) importLines.add(i + 1);
    importLines.add(end + 1);
  }
  return { imports, importLines };
}

const REST_OF_LINE = new RegExp(`^${LINE_END}`);

/** The `.use(` statements of a file. One that may stand in a comment, that does not close within a few lines, or that shares its last line with other code, is left out. */
function readUses(code: string[], unsure: Set<number>): UseStatement[] {
  return code.flatMap((line, i) => {
    const use = USE_CALL.exec(line);
    if (use === null || unsure.has(i + 1)) return [];
    const text = [line.slice(use[0].length), ...code.slice(i + 1, i + MAX_USE_LINES)].join("\n");
    const call = callArguments(text);
    if (call === null || !REST_OF_LINE.test(text.slice(call.end).split("\n", 1)[0]!)) return [];
    return [{ line: i + 1, lastLine: i + text.slice(0, call.end).split("\n").length, receiver: use[1]!, args: call.args }];
  });
}

function variableIn({ path, lines }: RouterFile, name: string): Variable | null {
  const scan = scanJs(path, lines);
  return scan === null ? null : variableOf(scan, name);
}

/**
 * R344: the router behind a variable: itself, or `b` for a `const a = b;` beside the declaration of `b`; in a function, `b`
 * may be a parameter. null for a variable that is not declared exactly once or gets another value.
 */
function routerOf(file: RouterFile, name: string): string | null {
  const variable = variableIn(file, name);
  if (variable === null) return null;
  const { block, other } = variable;
  return other !== undefined && variableIn(file, other)?.block === block ? other : name;
}

/**
 * R344: the router that a file exports under a name (null: the default export); null when it exports no single variable, or
 * one that is not declared beside the export: a function may have its own variable of that name.
 */
function exportedRouter(file: RouterFile, name: string | null): string | null {
  const scan = scanJs(file.path, file.lines);
  const exported = scan === null ? [] : exportsAs(scan, name ?? "default");
  const variable = exported[0]?.variable ?? null;
  if (variable === null) return null;
  const block = variableIn(file, variable)?.block;
  return exported.every((e) => e.variable === variable && e.block === block) ? routerOf(file, variable) : null;
}

/** R344: whether a name in the statement `use` means the module that an import of the file binds to it. */
function isBound({ path, lines }: RouterFile, use: UseStatement, name: string, { line }: Import): boolean {
  const scan = scanJs(path, lines);
  const at = scan === null ? -1 : firstTokenAt(scan.tokens, line);
  // A text may have a line that looks like an import: no token begins there.
  return scan !== null && scan.tokens[at]?.line === line && means(scan, name, at, firstTokenAt(scan.tokens, use.line));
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

function readModules(code: string[], { imports, importLines }: Pick<RouterFile, "imports" | "importLines">): string[] {
  const imported = [...imports.values()].flatMap((refs) => refs.map((ref) => ref.spec));
  return [...new Set([...imported, ...code.flatMap((line, i) => (importLines.has(i + 1) ? [] : modulesIn(line)))])];
}

/** Thrown when a search passes its limit: an unfinished search confirms nothing. */
class SearchLimit extends Error {}

class MountSearch {
  private readonly modules = new Map<string, RouterFile | null | undefined>();
  private readonly answers = new Map<string, boolean>();
  /** The files whose modules lead to the endpoint's file, with that file. */
  private reaching: Promise<Set<string>> | undefined;

  constructor(
    private readonly reader: CodeReader,
    private readonly goal: MountGoal,
    /** The files that were read, shared by the searches of a run. */
    private readonly files: Map<string, RouterFile | null>,
  ) {}

  /** The parsed file; null when it is missing, undefined when it is there and cannot be read. */
  async file(path: string): Promise<RouterFile | null | undefined> {
    const key = `${this.goal.repoKey}\0${path}`;
    const known = this.files.get(key);
    if (known !== undefined) return known;
    const read = await this.reader.peek(this.goal.repoKey, path);
    if (!read.ok && read.reason !== "file_missing") return undefined;
    let file: RouterFile | null = null;
    if (read.ok) {
      const { code, unsure } = codeOf(read.lines);
      const imports = readImports(code);
      const uses = readUses(code, unsure).filter((u) => beginsUse(path, read.lines, u));
      file = { path, lines: read.lines, code, ...imports, modules: readModules(code, imports), uses };
    }
    this.files.set(key, file);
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

  /** The module an argument of the `.use(` statement names: an imported name or a `require("…")`. */
  private refOf(file: RouterFile, use: UseStatement, arg: string): ModuleRef | null {
    if (BARE_NAME.test(arg)) {
      const refs = file.imports.get(arg) ?? [];
      return refs.length === 1 && isBound(file, use, arg, refs[0]!) ? refs[0]! : null;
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
        for (const use of file.uses.filter((u) => routerOf(file, u.receiver) === router && standsBesideDeclaration(file.path, file.lines, u.line, u.receiver))) {
          for (const arg of use.args) {
            const ref = this.refOf(file, use, arg);
            if (ref !== null) next.push({ from: file.path, ref });
          }
        }
      }
      level = next;
    }
    return false;
  }

  private registersGoal(file: RouterFile, router: string): boolean {
    const { path, line, router: receiver } = this.goal;
    return file.path === path && routerOf(file, receiver) === router && standsBesideDeclaration(path, file.lines, line, receiver);
  }

  /** The index of the argument that mounts the endpoint's router, or -1. */
  async mountArgument(file: RouterFile, use: UseStatement): Promise<number> {
    for (const [i, arg] of use.args.entries()) {
      const ref = this.refOf(file, use, arg);
      if (ref !== null && (await this.leadsToGoal(file.path, ref))) return i;
    }
    return -1;
  }

  /**
   * Finds the files that a request may pass on its way from `start` to the endpoint's file: those that name it as a module,
   * directly or through others. What they do with it is not asked: a function that is only called may mount the router or
   * return it. A file that cannot be read may reach it. A module that names `start` leads nowhere new.
   */
  private async findReaching(start: RouterFile): Promise<Set<string>> {
    const namedBy = new Map<string, string[]>([[start.path, []]]);
    const found = [this.goal.path];
    const files = [start];
    for (const file of files) {
      for (const spec of file.modules) {
        const other = await this.module(file.path, spec);
        if (other === undefined) found.push(file.path);
        if (!other) continue;
        const known = namedBy.get(other.path);
        if (known !== undefined) known.push(file.path);
        else {
          namedBy.set(other.path, [file.path]);
          files.push(other);
        }
      }
    }
    const reaching = new Set<string>();
    for (const path of found) {
      if (reaching.has(path) || path === start.path) continue;
      reaching.add(path);
      found.push(...(namedBy.get(path) ?? []));
    }
    return reaching;
  }

  /** Whether a text of the start file names a module that reaches the endpoint's file, or a name imported from one. */
  async mayReach(start: RouterFile, text: string): Promise<boolean> {
    const reaching = await (this.reaching ??= this.findReaching(start));
    const imported = [...text.matchAll(IDENTIFIER)].flatMap(([name]) => start.imports.get(name) ?? []);
    for (const spec of [...imported.map((ref) => ref.spec), ...modulesIn(text)]) {
      const file = await this.module(start.path, spec);
      if (file === undefined || (file !== null && reaching.has(file.path))) return true;
    }
    return false;
  }

  /** Whether no other line than `mountLines` and the imports may lead a request to the endpoint's file. */
  async onlyMountedAt(start: RouterFile, mountLines: Set<number>): Promise<boolean> {
    for (const [i, line] of start.code.entries()) {
      if (!mountLines.has(i + 1) && !start.importLines.has(i + 1) && (await this.mayReach(start, line))) return false;
    }
    return true;
  }
}

/** What the filters of a run share: the files, and one search for each endpoint and file with filters. */
interface RunSearches {
  files: Map<string, RouterFile | null>;
  searches: Map<string, MountSearch>;
}
const runs = new WeakMap<CodeReader, RunSearches>();

function searchFor(reader: CodeReader, goal: MountGoal, path: string): MountSearch {
  const run: RunSearches = runs.get(reader) ?? { files: new Map(), searches: new Map() };
  runs.set(reader, run);
  const key = [goal.repoKey, goal.path, goal.line, goal.router, path].join("\0");
  const search = run.searches.get(key) ?? new MountSearch(reader, goal, run.files);
  run.searches.set(key, search);
  return search;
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

/** A statement that mounts the endpoint's router, and which argument the router is. */
interface Mount {
  use: UseStatement;
  arg: number;
}

/** The statements of the file that mount the endpoint's router; none unless the file is read whole and they are the only way from there to its file. */
async function findMounts(search: MountSearch, file: RouterFile): Promise<Mount[]> {
  if (!readsWhole(file)) return [];
  const mounts: Mount[] = [];
  const mountLines = new Set<number>();
  for (const use of file.uses) {
    const arg = await search.mountArgument(file, use);
    if (arg === -1) continue;
    mounts.push({ use, arg });
    for (let line = use.line; line <= use.lastLine; line++) mountLines.add(line);
  }
  return mounts.length > 0 && (await search.onlyMountedAt(file, mountLines)) ? mounts : [];
}

/** R336, R343: whether the filter runs before all the mounts, and there is one. */
function runsBeforeAll({ path, lines }: RouterFile, use: Pick<UseStatement, "line" | "receiver">, mounts: Mount[]): boolean {
  return mounts.length > 0 && mounts.every((m) => runsBefore(path, lines, use, { line: m.use.line, end: m.use.lastLine }));
}

/** Nothing is found when a search passes its limit. */
async function withinLimit<T>(search: () => Promise<T>, none: T): Promise<T> {
  try {
    return await search();
  } catch (err) {
    if (err instanceof SearchLimit) return none;
    throw err;
  }
}

/**
 * The lines among `near` (1-based) of the file `path` whose `.use(` runs before the endpoint, each with the names of the
 * filters it takes. A request may come through any place of the file that names a module reaching the endpoint's file, so
 * all of them have to be mounts that the filter covers. It covers the mounts that it runs before (R343), when it is the
 * first argument (a path in front would limit it). One written in a mount, before the router, covers that mount only.
 */
export async function mountedFilters(reader: CodeReader, goal: MountGoal, path: string, near: number[]): Promise<Map<number, string>> {
  return withinLimit(async () => {
    const found = new Map<number, string>();
    const search = searchFor(reader, goal, path);
    const file = await search.file(path);
    const claimed = file?.uses.filter((u) => near.includes(u.line)) ?? [];
    if (!file || claimed.length === 0) return found;
    const mounts = await findMounts(search, file);
    for (const use of claimed) {
      const own = mounts.find((m) => m.use === use);
      if (own !== undefined) {
        const before = use.args.slice(0, own.arg);
        const filters = before.filter((a) => !isString(a));
        if (mounts.length === 1 && filters.length > 0 && !(await search.mayReach(file, before.join("\n")))) found.set(use.line, filters.map(filterName).join("\n"));
        continue;
      }
      const first = use.args[0];
      if (runsBeforeAll(file, use, mounts) && first !== undefined && !isString(first) && !isOpaquePath(first)) found.set(use.line, filterName(first));
    }
    return found;
  }, new Map());
}

/**
 * Whether the lines that are searched hold all of the code: without their comments they still read as the same tokens. They
 * lack some where a text or a pattern looks like a comment, and a mount may be among them.
 */
function readsWhole(file: RouterFile): boolean {
  return (file.whole ??= sameTokens(scanJs(file.path, file.lines), scanSource(file.path, "js", file.code.join("\n"))));
}

/** Whether two texts have the same words and signs on the same lines. What their strings hold is not compared. */
function sameTokens(a: Scan | null, b: Scan): boolean {
  const signs = (scan: Scan | null): Token[] => scan?.tokens.filter((t) => t.kind !== "string") ?? [];
  const [all, others] = [signs(a), signs(b)];
  return all.length > 0 && all.length === others.length && all.every((t, i) => t.text === others[i]!.text && t.line === others[i]!.line);
}

/**
 * R336 (2-11): whether a filter without a name, the statement `use` of the file `path`, runs before all the mounts there. A
 * statement that is itself a mount does not run before itself.
 */
export async function coversEndpoint(reader: CodeReader, goal: MountGoal, path: string, use: Pick<UseStatement, "line" | "receiver">): Promise<boolean> {
  return withinLimit(async () => {
    const search = searchFor(reader, goal, path);
    const file = await search.file(path);
    return !!file && runsBeforeAll(file, use, await findMounts(search, file));
  }, false);
}
