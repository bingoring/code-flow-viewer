// Reads the code of a block in parts (2-5 R161), in both directions (2-8 R258), outside React.
import type { CodeSnippetResponse } from "../../shared/api";
import { MAX_SNIPPET_LINES } from "../../shared/limits";
import type { JsonOutcome } from "../api";
import type { ReadSnippet } from "./data";
import type { RepoFile } from "./model";

export interface Range {
  from: number;
  to: number;
}

/** Where lines are read: in front of those that are there, or behind them. */
export type Side = "before" | "after";

export interface SnippetRead {
  /** no_session: the server was started again, so asking once more cannot help (R130). */
  status: "reading" | "read" | "failed" | "no_session" | "not_in_flow";
  /** What the status is about. The first lines count as those behind. */
  side: Side;
  /** The answers so far, one below the other. */
  parts: CodeSnippetResponse[];
  /** When it failed (R323); only with `failed`. */
  failedAt?: number;
}

export const NOTHING_READ: SnippetRead = { status: "reading", side: "after", parts: [] };

/** Lines in front of a step when its block cannot begin at the top of the span. */
const LEAD = 20;

/** R258: the first lines to ask for: from the top of the span when the last line of `range` comes with them, else from a little in front of `range`. */
export function firstRange(span: Range, range: Range): Range {
  const from = range.to - span.from < MAX_SNIPPET_LINES ? span.from : Math.max(span.from, range.from - LEAD);
  return { from, to: Math.min(span.to, from + MAX_SNIPPET_LINES - 1) };
}

/** The lines of `span` to ask for in front of the parts that are there; null when there are none. */
export function rangeBefore(span: Range, parts: CodeSnippetResponse[]): Range | null {
  const first = parts[0];
  if (!first || first.content === "unavailable") return null;
  // A place behind the end of the file has no lines, but the file has some.
  const to = Math.min(first.from - 1, first.totalLines);
  return to < span.from ? null : { from: Math.max(span.from, to - MAX_SNIPPET_LINES + 1), to };
}

/** The next lines of `span` to ask for, behind the parts that are there. */
export function nextRange(span: Range, parts: CodeSnippetResponse[]): Range {
  const last = parts.at(-1);
  const from = last && last.content !== "unavailable" ? last.from + last.lines.length : span.from;
  return { from, to: Math.min(span.to, from + MAX_SNIPPET_LINES - 1) };
}

/** The last line of `span` that is in the file, as far as the parts tell. */
export const lastLine = (span: Range, parts: CodeSnippetResponse[]): number =>
  Math.min(span.to, Math.max(0, ...parts.map((p) => (p.content === "unavailable" ? 0 : p.totalLines))));

export function hasMore(span: Range, parts: CodeSnippetResponse[]): boolean {
  const last = parts.at(-1);
  if (!last || last.content === "unavailable" || last.lines.length === 0) return false;
  return nextRange(span, parts).from <= Math.min(span.to, last.totalLines);
}

/** R161: those of `lines` that come with more parts on one side. None once a part is the file as it is now: the numbers may be those of other lines. */
export function linesToCome(span: Range, parts: CodeSnippetResponse[], lines: number[], side: Side): number[] {
  if (parts.some((p) => p.content !== "analyzed")) return [];
  if (side === "before") {
    const { to } = rangeBefore(span, parts) ?? { to: 0 };
    return lines.filter((line) => line >= span.from && line <= to);
  }
  if (!hasMore(span, parts)) return [];
  const { from } = nextRange(span, parts);
  return lines.filter((line) => line >= from && line <= lastLine(span, parts));
}

export function withAnswer(parts: CodeSnippetResponse[], answer: JsonOutcome<CodeSnippetResponse>, side: Side): SnippetRead {
  // As the first part it would stand for the whole file, and nothing could be asked for in front of it again.
  if (side === "before" && answer.kind === "ok" && answer.value.content === "unavailable") return { status: "failed", side, parts, failedAt: Date.now() };
  if (answer.kind === "ok") return { status: "read", side, parts: side === "before" ? [answer.value, ...parts] : [...parts, answer.value] };
  if (answer.kind === "no_session") return { status: "no_session", side, parts };
  // The flow itself is on the screen, so what was not found is the file (R136).
  return answer.kind === "not_found" ? { status: "not_in_flow", side, parts } : { status: "failed", side, parts, failedAt: answer.at };
}

export interface CodeReader {
  /** Asks for more lines on this side, or again for those that failed. */
  readMore(side: Side): void;
  /** Nothing is handed on afterwards. */
  close(): void;
}

/** Reads the first lines of `span`, those of `range` among them, and hands on what there is. Of several requests only the newest counts. */
export function openCode(readSnippet: ReadSnippet, file: RepoFile, { span, range }: { span: Range; range: Range }, onRead: (read: SnippetRead) => void): CodeReader {
  let parts: CodeSnippetResponse[] = [];
  let asks = 0;
  const readMore = (side: Side): void => {
    const ask = parts.length === 0 ? firstRange(span, range) : side === "before" ? rangeBefore(span, parts) : nextRange(span, parts);
    if (!ask) return;
    const own = ++asks;
    onRead({ status: "reading", side, parts });
    void readSnippet({ ...file, ...ask }).then((answer) => {
      if (own !== asks) return;
      const read = withAnswer(parts, answer, side);
      parts = read.parts;
      onRead(read);
    });
  };
  readMore("after");
  return {
    readMore,
    close: () => {
      asks++;
    },
  };
}
