import { posix } from "node:path";
import type { CodeReader } from "./codeReader";
import { callArguments, isOpaquePath, staysInBlock, USE_CALL } from "./codeText";

// R118 (2-7): the filters that the app or a parent router takes in another file than the endpoint. A `.use(` line there
// counts only when the endpoint's router is mounted on the same variable, and the mount is found by following the
// modules that the code imports by a relative path. What cannot be followed is not confirmed.

/** The router that registers the endpoint: `router` is the variable of its registration statement. */
export interface MountGoal {
  repoKey: string;
  path: string;
  router: string;
}

/** How many router files may lie between the `.use(` line and the endpoint, the endpoint's own file included. */
const MAX_HOPS = 4;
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

/** A `<receiver>.use(` statement. */
interface UseStatement {
  line: number;
  receiver: string;
  args: string[];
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

/** A variable of a file: `other` is `b` for `const a = b;`. */
interface Variable {
  declarations: number;
  exported: boolean;
  other: string | undefined;
}

const REQUIRE = String.raw`require\(\s*(["'\`])([^"'\`\n]+)`;
const REQUIRE_BINDING = new RegExp(String.raw`^\s*(?:const|let|var|import)\s+(${NAME})(?:\s*:[^=\n]*)?\s*=\s*${REQUIRE}\2\s*\)(?:\.default)?\s*(?:;|\/\/|$)`);
const REQUIRE_ARGUMENT = new RegExp(String.raw`^${REQUIRE}\1\s*\)(?:\.default)?$`);
const IMPORT_START = /^\s*import(?=[\s{*])/;
const FROM_MODULE = /\bfrom\s*["']/;
const IMPORT_FROM = /^\s*import([\w$\s{},*]*?)\bfrom\s*(["'])([^"'\n]+)\2/;
const BARE_NAME = new RegExp(`^${NAME}$`);
const WHOLE_BINDING = new RegExp(String.raw`^(?:\*\s*as\s+)?(${NAME})$`);
const NAMED_BINDING = new RegExp(String.raw`^(${NAME})(?:\s+as\s+(${NAME}))?$`);

/** The names an import clause binds, each with the export it takes: `a, { b as c }` gives a -> default and c -> b. */
function clauseBindings(clause: string): [string, string | null][] {
  const open = clause.indexOf("{");
  const head = open === -1 ? clause : clause.slice(0, open);
  const list = open === -1 ? "" : clause.slice(open + 1).split("}")[0]!;
  const whole = head.split(",").flatMap((part): [string, string | null][] => {
    const m = WHOLE_BINDING.exec(part.trim());
    return m === null ? [] : [[m[1]!, null]];
  });
  const named = list.split(",").flatMap((part): [string, string | null][] => {
    const m = NAMED_BINDING.exec(part.trim());
    return m === null ? [] : [[m[2] ?? m[1]!, m[1] === "default" ? null : m[1]!]];
  });
  return [...whole, ...named];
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
  return masked.flatMap((text, i) => {
    const use = USE_CALL.exec(text);
    if (use === null) return [];
    const args = callArguments([text.slice(use[0].length), ...masked.slice(i + 1, i + MAX_USE_LINES)].join("\n"));
    return args === null ? [] : [{ line: i + 1, receiver: use[1]!, args }];
  });
}

const DECLARATION = new RegExp(String.raw`(?:^|[;{])\s*(export\s+)?(?:const|let|var)\s+(${NAME})(?:[^=;{]*=\s*(${NAME})\s*;?\s*$)?`, "g");

/** The variables of a file. The original lines are read: `const router = require("express").Router()` is blanked in the masked ones. */
function readVariables(lines: string[]): RouterFile["variables"] {
  const variables: RouterFile["variables"] = new Map();
  for (const line of lines) {
    for (const [, exported, name, other] of line.matchAll(DECLARATION)) {
      const known = variables.get(name!);
      if (known) known.declarations++;
      else variables.set(name!, { declarations: 1, exported: exported !== undefined, other });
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

function parseRouterFile(path: string, lines: string[], masked: string[]): RouterFile {
  return { path, lines, masked, imports: readImports(lines), uses: readUses(masked), variables: readVariables(lines) };
}

const MAIN_EXPORT = new RegExp(
  String.raw`^\s*(?:export\s+default\s+|export\s*=\s*|(?:exports\s*=\s*)?module\.exports\s*=\s*|exports\.default\s*=\s*)(${NAME})\s*;?\s*(?:\/\/.*)?$`,
);

/** The router that a file exports under a name (null: the default export); null when it exports no single variable. */
function exportedRouter(file: RouterFile, name: string | null): string | null {
  if (name !== null) return file.variables.get(name)?.exported ? routerOf(file, name) : null;
  const names = new Set(file.masked.flatMap((l) => MAIN_EXPORT.exec(l)?.[1] ?? []));
  return names.size === 1 ? routerOf(file, [...names][0]!) : null;
}

const CODE_EXTENSIONS = [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"];
/** The source files that a name with an output extension stands for in TypeScript. */
const SOURCE_EXTENSIONS: Record<string, string[]> = { ".js": [".ts", ".tsx"], ".jsx": [".tsx"], ".mjs": [".mts"], ".cjs": [".cts"] };

/** The files a relative module name may mean, in the order they are looked up; none for a package or a path alias. */
function moduleCandidates(fromPath: string, spec: string): string[] {
  if (!/^\.\.?(?:\/|$)/.test(spec)) return [];
  const base = posix.join(posix.dirname(fromPath), spec);
  if (base === ".." || base.startsWith("../")) return [];
  const index = CODE_EXTENSIONS.map((e) => posix.join(base, `index${e}`));
  if (/(?:^|\/)\.{0,2}$/.test(spec)) return index;
  const extension = posix.extname(base);
  const stem = base.slice(0, base.length - extension.length);
  return [
    ...(SOURCE_EXTENSIONS[extension] ?? []).map((e) => stem + e),
    ...(CODE_EXTENSIONS.includes(extension) ? [base] : []),
    ...CODE_EXTENSIONS.map((e) => base + e),
    ...index,
  ];
}

/** Thrown when a search passes a limit: an unfinished search confirms nothing. */
class SearchLimit extends Error {}

class MountSearch {
  private readonly files = new Map<string, RouterFile | null>();
  private readonly modules = new Map<string, RouterFile | null>();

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
    const file = read.ok ? parseRouterFile(path, read.lines, read.masked) : null;
    this.files.set(path, file);
    return file;
  }

  private async module(fromPath: string, spec: string): Promise<RouterFile | null> {
    const key = `${posix.dirname(fromPath)}\0${spec}`;
    const known = this.modules.get(key);
    if (known !== undefined) return known;
    if (this.modules.size >= MAX_MODULES) throw new SearchLimit();
    let found: RouterFile | null = null;
    for (const path of moduleCandidates(fromPath, spec)) {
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

  /** Whether an argument of `.use(` is the endpoint's router, or a router that mounts it, directly or through others. */
  async leadsToGoal(from: RouterFile, arg: string): Promise<boolean> {
    const first = this.refOf(from, arg);
    if (first === null) return false;
    const seen = new Set<string>();
    let level = [{ from: from.path, ref: first }];
    for (let hop = 1; level.length > 0; hop++) {
      if (hop > MAX_HOPS) throw new SearchLimit();
      const next: typeof level = [];
      const mayBeGoal = (r: (typeof level)[number]): boolean => moduleCandidates(r.from, r.ref.spec).includes(this.goal.path);
      for (const step of [...level.filter(mayBeGoal), ...level.filter((r) => !mayBeGoal(r))]) {
        const file = await this.module(step.from, step.ref.spec);
        const router = file && exportedRouter(file, step.ref.name);
        if (!file || router === null || seen.has(`${file.path}\0${router}`)) continue;
        seen.add(`${file.path}\0${router}`);
        if (file.path === this.goal.path && routerOf(file, this.goal.router) === router) return true;
        for (const use of file.uses) {
          if (routerOf(file, use.receiver) !== router) continue;
          for (const a of use.args) {
            const ref = this.refOf(file, a);
            if (ref !== null) next.push({ from: file.path, ref });
          }
        }
      }
      level = next;
    }
    return false;
  }
}

const isString = (arg: string): boolean => /^["'`]/.test(arg);

/**
 * The lines among `near` (1-based) of the file `path` whose `.use(` runs before the endpoint, each with the text that may
 * name the filter. The first statement that mounts the endpoint's router on the same variable decides: a filter stands
 * above it and is its first argument (a path in front would limit it), or stands in it before the router.
 */
export async function mountedFilters(reader: CodeReader, goal: MountGoal, path: string, near: number[]): Promise<Map<number, string>> {
  const found = new Map<number, string>();
  const search = new MountSearch(reader, goal);
  const file = await search.file(path);
  if (!file) return found;
  const firstMount = async (receiver: string): Promise<{ line: number; arg: number } | null> => {
    for (const use of file.uses.filter((u) => u.receiver === receiver)) {
      for (const [arg, text] of use.args.entries()) if (await search.leadsToGoal(file, text)) return { line: use.line, arg };
    }
    return null;
  };
  try {
    const mounts = new Map<string, { line: number; arg: number } | null>();
    for (const use of file.uses.filter((u) => near.includes(u.line))) {
      if (!mounts.has(use.receiver)) mounts.set(use.receiver, await firstMount(use.receiver));
      const mount = mounts.get(use.receiver);
      if (!mount || use.args.length === 0) continue;
      if (use.line === mount.line) {
        const before = use.args.slice(0, mount.arg).filter((a) => !isString(a));
        if (before.length > 0) found.set(use.line, before.join("\n"));
      } else if (use.line < mount.line && staysInBlock(file.lines, use.line, mount.line) && !isString(use.args[0]!) && !isOpaquePath(use.args[0]!)) {
        found.set(use.line, use.args[0]!);
      }
    }
  } catch (err) {
    if (err instanceof SearchLimit) return new Map();
    throw err;
  }
  return found;
}
