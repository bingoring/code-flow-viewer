// Reads the code of a block in parts (2-5 R161), outside React.
import type { CodeSnippetResponse } from "../../shared/api";
import { MAX_SNIPPET_LINES } from "../../shared/limits";
import type { JsonOutcome } from "../api";
import type { ReadSnippet } from "./data";
import type { RepoFile } from "./model";

export interface Range {
  from: number;
  to: number;
}

export interface SnippetRead {
  /** no_session: the server was started again, so asking once more cannot help (R130). */
  status: "reading" | "read" | "failed" | "no_session" | "not_in_flow";
  /** The answers so far, one below the other. */
  parts: CodeSnippetResponse[];
}

export const NOTHING_READ: SnippetRead = { status: "reading", parts: [] };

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

/** R161: those of `lines` that come with the next parts. None once a part is the file as it is now: the numbers may be those of other lines. */
export function linesToCome(span: Range, parts: CodeSnippetResponse[], lines: number[]): number[] {
  if (!hasMore(span, parts) || parts.some((p) => p.content !== "analyzed")) return [];
  const { from } = nextRange(span, parts);
  return lines.filter((line) => line >= from && line <= lastLine(span, parts));
}

export function withAnswer(parts: CodeSnippetResponse[], answer: JsonOutcome<CodeSnippetResponse>): SnippetRead {
  if (answer.kind === "ok") return { status: "read", parts: [...parts, answer.value] };
  if (answer.kind === "no_session") return { status: "no_session", parts };
  // The flow itself is on the screen, so what was not found is the file (R136).
  return { status: answer.kind === "not_found" ? "not_in_flow" : "failed", parts };
}

export interface CodeReader {
  /** Asks for the next lines, or again for those that failed. */
  readNext(): void;
  /** Nothing is handed on afterwards. */
  close(): void;
}

/** Reads the first lines of `span` and hands on what there is. Of several requests only the newest counts. */
export function openCode(readSnippet: ReadSnippet, file: RepoFile, span: Range, onRead: (read: SnippetRead) => void): CodeReader {
  let parts: CodeSnippetResponse[] = [];
  let asks = 0;
  const readNext = (): void => {
    const own = ++asks;
    onRead({ status: "reading", parts });
    void readSnippet({ ...file, ...nextRange(span, parts) }).then((answer) => {
      if (own !== asks) return;
      const read = withAnswer(parts, answer);
      parts = read.parts;
      onRead(read);
    });
  };
  readNext();
  return {
    readNext,
    close: () => {
      asks++;
    },
  };
}
