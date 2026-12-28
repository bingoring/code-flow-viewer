import type { ExplainedSource, LineText } from "../../shared/api";
import { EXPLAIN_LIMITS, lengthOf, type SourceAnswer, type StepAnswer } from "../../shared/explainSchema";
import { normalizeRepo } from "../analysis/merge";
import type { CodeStep, ExplainedStep, KnownHash } from "../store/explainStore";
import { bodyEnd } from "../verify/bodyEnd";
import type { CodeReader, ReadFile } from "../verify/codeReader";
import { stripDot } from "../verify/sanitize";
import type { FileStateRow } from "../verify/types";

// R459~R463: what the app can say about an explanation without understanding it: that its lines, names and places are in
// the code. A text that fails is left out whole, never cut.

export interface CheckContext {
  /** The repos the analyzer could read, by the folder it read them in. */
  repos: { repoKey: string; copyPath: string }[];
  /** A reader of those folders that was made after the answer had come. */
  reader: CodeReader;
  known: KnownHash;
}

type Lines = readonly string[];

const linesOf = (file: ReadFile): Lines => (file.ok ? file.lines : []);
const rangeOf = (lines: Lines, from: number, to: number): string => lines.slice(from - 1, to).join("\n");
/** Spaces count as one, so that a name reads the same however its line is written. */
const evenly = (code: string): string => code.replace(/[^\S\n]+/g, " ");

const WORD = /[\p{L}\p{N}_$]/u;

/** R460: the last part of a name as it is written where it is defined or used: `read` of `cache.read()`. */
function lastPart(name: string): string {
  return /[\p{L}\p{N}_$]+$/u.exec(name.replace(/\s*\([^()]*\)$/, ""))?.[0] ?? name;
}

function hasWord(line: string, word: string): boolean {
  const at = evenly(line);
  const isEdge = (outside: string | undefined, inside: string | undefined): boolean => outside === undefined || !WORD.test(outside) || !WORD.test(inside ?? "");
  for (let i = at.indexOf(word); i !== -1; i = at.indexOf(word, i + 1)) {
    if (isEdge(at[i - 1], word[0]) && isEdge(at[i + word.length], word.at(-1))) return true;
  }
  return false;
}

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
export async function checkStep(step: CodeStep, answer: StepAnswer, { repos, reader, known }: CheckContext): Promise<ExplainedStep | null> {
  const lines = linesOf(await reader.read(step.repoKey, step.path));
  const stepPath = stripDot(step.path);
  if (fileStateOf(reader, step.repoKey, stepPath)?.blobSha1 !== step.blobSha1) return null;
  const own = evenly(rangeOf(lines, step.lineStart, step.lineEnd));

  let dropped = answer.leftOut;
  const keep = <T>(items: T[], isRight: (item: T) => boolean): T[] => {
    const kept = items.filter(isRight);
    dropped += items.length - kept.length;
    return kept;
  };
  const atMost = <T>(items: T[], max: number): T[] => {
    dropped += Math.max(0, items.length - max);
    return items.slice(0, max);
  };

  // R460: the places of the other code, then its texts: these can name the code of each other.
  const places = new Set<string>();
  const place = async (s: SourceAnswer): Promise<{ source: ExplainedSource; code: string; file: FileStateRow } | null> => {
    const repoKey = normalizeRepo(s.repo, repos);
    if (repoKey === null) return null;
    const path = stripDot(s.path);
    if (repoKey === step.repoKey && path === stepPath && s.line >= step.lineStart && s.line <= step.lineEnd) return null;
    const read = await reader.read(repoKey, path);
    const file = fileStateOf(reader, repoKey, path);
    const line = linesOf(read)[s.line - 1];
    if (!read.ok || file === undefined || line === undefined || !hasWord(line, lastPart(s.name))) return null;
    const stored = known(repoKey, path);
    if (stored !== undefined && stored !== file.blobSha1) return null;
    const at = JSON.stringify([repoKey, path, s.line]);
    if (places.has(at)) return null;
    places.add(at);
    const lineEnd = bodyEnd(path, read.lines, s.line);
    const { name, text } = s;
    return { source: { name, text, repoKey, path, line: s.line, lineEnd }, code: evenly(`${name}\n${rangeOf(read.lines, s.line, lineEnd ?? s.line)}`), file };
  };
  const found: NonNullable<Awaited<ReturnType<typeof place>>>[] = [];
  for (const s of answer.sources) {
    const at = await place(s);
    if (at === null) dropped++;
    else found.push(at);
  }
  const codeWith = (sources: typeof found): string => [own, ...sources.map((s) => s.code)].join("\n");
  const allCode = codeWith(found);
  const sources = atMost(
    keep(found, ({ source }) => lengthOf(source.text) <= EXPLAIN_LIMITS.sourceText && namesAreIn(source.text, allCode)),
    EXPLAIN_LIMITS.sources,
  );

  // R461, R462: what is left is all the code that the texts on the step can name.
  const code = codeWith(sources);
  const isHowRight = answer.how === null || (lengthOf(answer.how) <= EXPLAIN_LIMITS.how && namesAreIn(answer.how, code));
  if (!isHowRight) dropped++;
  const noted = new Set<number>();
  const isRightNote = ({ line, text }: LineText): boolean => {
    if (line < step.lineStart || line > step.lineEnd || (lines[line - 1] ?? "").trim() === "") return false;
    if (lengthOf(text) > EXPLAIN_LIMITS.noteText || !namesAreIn(text, code) || noted.has(line)) return false;
    noted.add(line);
    return true;
  };
  const notes = atMost(keep(answer.notes, isRightNote), EXPLAIN_LIMITS.notes).sort((a, b) => a.line - b.line);
  const missing = atMost(keep(answer.missing, (m) => lengthOf(m) <= EXPLAIN_LIMITS.missingText), EXPLAIN_LIMITS.missing);

  const files = new Map(sources.map(({ file }) => [JSON.stringify([file.repoKey, file.path]), file]));
  return {
    nodeId: step.nodeId,
    explanation: { how: isHowRight ? answer.how : null, notes, sources: sources.map((s) => s.source), missing },
    dropped,
    sourceFiles: [...files.values()],
  };
}
