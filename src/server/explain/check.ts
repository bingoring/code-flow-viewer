import type { ExplainedSource, LineText } from "../../shared/api";
import { EXPLAIN_LIMITS, lengthOf, SOURCE_NAME_MAX, type SourceAnswer, type StepAnswer } from "../../shared/explainSchema";
import { normalizeRepo } from "../analysis/merge";
import type { CodeStep, ExplainedStep, KnownFile } from "../store/explainStore";
import { bodyEnd, guessedEnd } from "../verify/bodyEnd";
import type { CodeReader, ReadFile } from "../verify/codeReader";
import { pathOnDisk, stripDot } from "../verify/sanitize";
import type { FileStateRow } from "../verify/types";

// R459~R463: what the app can say about an explanation without understanding it: that its lines, names and places are in
// the code. A text that fails is left out whole, never cut.

/** Why a text or an item is left out. */
export type DropReason = "shape" | "place" | "length" | "name" | "line" | "too_many";

export interface CheckContext {
  /** The repos the analyzer could read, by the folder it read them in. */
  repos: { repoKey: string; copyPath: string }[];
  /** A reader of those folders that was made after the answer had come. */
  reader: CodeReader;
  /** The files that the run has read, under every name it has for one: by `filesOnDisk`. */
  known: (repoKey: string, pathOnDisk: string) => KnownFile[];
  /** Hears of everything that is left out, except what had no right shape to begin with. */
  onDrop?: (reason: DropReason, what: string) => void;
}

/** R460: the files that a run has read, by the one place that each has on the disk now. */
export async function filesOnDisk(files: KnownFile[], repos: CheckContext["repos"]): Promise<CheckContext["known"]> {
  const byPlace = new Map<string, KnownFile[]>();
  const keyOf = (repoKey: string, path: string): string => JSON.stringify([repoKey, path]);
  for (const f of files) {
    const repo = repos.find((r) => r.repoKey === f.repoKey);
    const path = repo === undefined ? null : await pathOnDisk(repo.copyPath, f.path);
    if (path !== null) byPlace.set(keyOf(f.repoKey, path), [...(byPlace.get(keyOf(f.repoKey, path)) ?? []), f]);
  }
  return (repoKey, path) => byPlace.get(keyOf(repoKey, path)) ?? [];
}

type Lines = readonly string[];

const linesOf = (file: ReadFile): Lines => (file.ok ? file.lines : []);
const rangeOf = (lines: Lines, from: number, to: number): string => lines.slice(from - 1, to).join("\n");
/** Spaces count as one, so that a name reads the same however its line is written. */
const evenly = (code: string): string => code.replace(/[^\S\n]+/g, " ");

/** A whole file, evenly spaced; made once for all the items that are in it. */
const evenFiles = new WeakMap<Lines, string>();
function evenFile(lines: Lines): string {
  const made = evenFiles.get(lines) ?? evenly(lines.join("\n"));
  evenFiles.set(lines, made);
  return made;
}

const WORD = /[\p{L}\p{N}_$]/u;

/** A name without the arguments that are written after it. */
const withoutArgs = (name: string): string => name.replace(/\s*\([^()]*\)$/, "");

/** R460: the last part of a name as it is written where it is defined or used: `read` of `cache.read()`. */
const lastPart = (name: string): string => /[\p{L}\p{N}_$]+$/u.exec(withoutArgs(name))?.[0] ?? name;

/** Whether the code, evenly spaced, has the word. */
function hasWord(at: string, word: string): boolean {
  const isEdge = (outside: string | undefined, inside: string | undefined): boolean => outside === undefined || !WORD.test(outside) || !WORD.test(inside ?? "");
  for (let i = at.indexOf(word); i !== -1; i = at.indexOf(word, i + 1)) {
    if (isEdge(at[i - 1], word[0]) && isEdge(at[i + word.length], word.at(-1))) return true;
  }
  return false;
}

/** Whether a line has the whole path and no word goes on after it. A route can: `/loans$` is the path `/loans`, though `$` is a letter of a name. */
const hasPath = (line: string, path: string): boolean => line.split(path).slice(1).some((after) => !/^[\p{L}\p{N}_]/u.test(after));

/** R460: whether a line, evenly spaced, has what the name says. A name of several words is no name but what the line says itself. */
const namesLine = (line: string, name: string): boolean =>
  (hasWord(line, lastPart(name)) && (!/\s/.test(withoutArgs(name)) || line.includes(withoutArgs(name)))) || (name.includes("/") && hasPath(line, name));

/** The words of a name: `picksCache`, `read` and `id` of `picksCache.read(id)`. */
const wordsOf = (name: string): string[] => name.match(/[\p{L}\p{N}_$]+/gu) ?? [];

/** R461: whether every name between backticks is in the code. A name that is shortened with an ellipsis is looked for in its parts. */
function namesAreIn(text: string, code: string): boolean {
  const parts = text.split("`");
  if (parts.length % 2 === 0) return false; // one backtick has no other
  return parts
    .filter((_, i) => i % 2 === 1)
    .every((name) => {
      const pieces = name.split(/…|\.{3}/).map((p) => p.trim()).filter((p) => p !== "");
      return pieces.length > 0 && pieces.every((p) => code.includes(p));
    });
}

const fileStateOf = (reader: CodeReader, repoKey: string, path: string): FileStateRow | undefined => reader.fileStates().find((f) => f.repoKey === repoKey && f.path === path);

/** null: the file of the step is not as the run read it, so the answer is on other code (R459). */
export async function checkStep(step: CodeStep, answer: StepAnswer, { repos, reader, known, onDrop }: CheckContext): Promise<ExplainedStep | null> {
  const lines = linesOf(await reader.read(step.repoKey, step.path));
  const stepPath = stripDot(step.path);
  if (fileStateOf(reader, step.repoKey, stepPath)?.blobSha1 !== step.blobSha1) return null;
  const own = evenly(rangeOf(lines, step.lineStart, step.lineEnd));

  let dropped = answer.leftOut;
  const drop = (reason: DropReason, what: unknown): void => {
    dropped++;
    onDrop?.(reason, typeof what === "string" ? what : JSON.stringify(what));
  };
  /** `wrong` says why an item cannot stay, or null. */
  const keep = <T>(items: T[], wrong: (item: T) => DropReason | null): T[] =>
    items.filter((item) => {
      const why = wrong(item);
      if (why !== null) drop(why, item);
      return why === null;
    });
  const atMost = <T>(items: T[], max: number): T[] => {
    for (const item of items.slice(max)) drop("too_many", item);
    return items.slice(0, max);
  };
  const wrongText = (text: string, max: number, code: string): DropReason | null => (lengthOf(text) > max ? "length" : namesAreIn(text, code) ? null : "name");

  // R460: the places of the other code, then its texts: these can name the code of each other.
  const diskPath = async (repoKey: string, path: string): Promise<string | null> => pathOnDisk(repos.find((r) => r.repoKey === repoKey)!.copyPath, path);
  const ownPath = await diskPath(step.repoKey, step.path);
  const places = new Set<string>();
  const place = async ({ name, text, ...s }: SourceAnswer): Promise<{ source: ExplainedSource; code: string; file: FileStateRow } | DropReason> => {
    // First, as what looks for its words takes longer the longer it is.
    if (lengthOf(name) > SOURCE_NAME_MAX) return "length";
    const repoKey = normalizeRepo(s.repo, repos);
    const onDisk = repoKey === null ? null : await diskPath(repoKey, s.path);
    if (repoKey === null || onDisk === null) return "place";
    if (repoKey === step.repoKey && onDisk === ownPath && s.line >= step.lineStart && s.line <= step.lineEnd) return "place";
    // The name that the run has for it, so that the screen finds the step that is there (R481).
    const names = known(repoKey, onDisk);
    const path = (names.find((f) => f.path === stripDot(s.path)) ?? names[0])?.path ?? onDisk;
    const read = await reader.read(repoKey, path);
    const file = fileStateOf(reader, repoKey, path);
    const line = linesOf(read)[s.line - 1];
    if (!read.ok || file === undefined || line === undefined || !namesLine(evenly(line), name)) return "place";
    if (names.some((f) => f.blobSha1 !== file.blobSha1)) return "place";
    const at = JSON.stringify([repoKey, onDisk, s.line]);
    if (places.has(at)) return "place";
    places.add(at);
    const lineEnd = bodyEnd(path, read.lines, s.line);
    const range = evenly(rangeOf(read.lines, s.line, lineEnd ?? guessedEnd(path, read.lines, s.line)));
    // `PicksCache.read` is written nowhere, but its words are: in the file that defines it, or in the step that calls it.
    const isCode = wordsOf(name).every((word) => hasWord(own, word) || hasWord(evenFile(read.lines), word));
    return { source: { name, text, repoKey, path, line: s.line, lineEnd }, code: isCode ? `${name}\n${range}` : range, file };
  };
  const found: Exclude<Awaited<ReturnType<typeof place>>, DropReason>[] = [];
  for (const s of answer.sources) {
    const at = await place(s);
    if (typeof at === "string") drop(at, s);
    else found.push(at);
  }
  const codeWith = (sources: typeof found): string => [own, ...sources.map((s) => s.code)].join("\n");
  const allCode = codeWith(found);
  const sources = atMost(
    keep(found, ({ source }) => wrongText(source.text, EXPLAIN_LIMITS.sourceText, allCode)),
    EXPLAIN_LIMITS.sources,
  );

  // R461, R462: what is left is all the code that the texts on the step can name.
  const code = codeWith(sources);
  const wrongHow = answer.how === null ? null : wrongText(answer.how, EXPLAIN_LIMITS.how, code);
  if (wrongHow !== null) drop(wrongHow, answer.how);
  const noted = new Set<number>();
  const wrongNote = ({ line, text }: LineText): DropReason | null => {
    if (line < step.lineStart || line > step.lineEnd || (lines[line - 1] ?? "").trim() === "" || noted.has(line)) return "line";
    const why = wrongText(text, EXPLAIN_LIMITS.noteText, code);
    if (why === null) noted.add(line);
    return why;
  };
  const notes = atMost(keep(answer.notes, wrongNote), EXPLAIN_LIMITS.notes).sort((a, b) => a.line - b.line);
  const missing = atMost(keep(answer.missing, (m) => (lengthOf(m) > EXPLAIN_LIMITS.missingText ? "length" : null)), EXPLAIN_LIMITS.missing);

  const files = new Map(sources.map(({ file }) => [JSON.stringify([file.repoKey, file.path]), file]));
  return {
    nodeId: step.nodeId,
    explanation: { how: wrongHow === null ? answer.how : null, notes, sources: sources.map((s) => s.source), missing },
    dropped,
    sourceFiles: [...files.values()],
  };
}
