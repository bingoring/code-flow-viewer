import { structuredPatch } from "diff";
import type { Hunk, LineRange } from "../../shared/api";

const DEFAULT_TIMEOUT_MS = 2000;
const DEFAULT_CONTEXT = 3;
/** R74: line splitting and hunk building run outside jsdiff's timeout, so longer inputs are not diffed. */
export const DIFF_MAX_INPUT_LENGTH = 8_000_000;

/** R74: the combined length of before and after in UTF-16 units (null counts as 0). */
export function diffInputLength(before: string | null, after: string | null): number {
  return (before?.length ?? 0) + (after?.length ?? 0);
}

/**
 * R74: line diff of two file contents (null is an empty file). hunks is null when the diff ran
 * past timeoutMs, or without diffing when the inputs together are longer than maxInputLength.
 * "\ No newline at end of file" markers are left out of the hunk lines.
 */
export function diffContents(
  before: string | null,
  after: string | null,
  opts: { timeoutMs?: number; context?: number; maxInputLength?: number } = {},
): { hunks: Hunk[] | null; timedOut: boolean } {
  if (diffInputLength(before, after) > (opts.maxInputLength ?? DIFF_MAX_INPUT_LENGTH)) return { hunks: null, timedOut: true };
  const patch = structuredPatch("a", "b", before ?? "", after ?? "", "", "", {
    context: opts.context ?? DEFAULT_CONTEXT,
    timeout: opts.timeoutMs ?? DEFAULT_TIMEOUT_MS,
  });
  if (patch === undefined) return { hunks: null, timedOut: true };
  const hunks = patch.hunks.map((h) => ({
    oldStart: h.oldStart,
    oldLines: h.oldLines,
    newStart: h.newStart,
    newLines: h.newLines,
    lines: h.lines.filter((l) => !l.startsWith("\\")),
  }));
  return { hunks, timedOut: false };
}

/**
 * R75: after-side line ranges of the changes in hunks. A run of added lines is one range; a change
 * block with removed lines only maps to the after line right behind it. Positions are kept inside
 * the hunk's after-side lines: with context lines (diffContents uses 3), a removal without a
 * following line sits at the end of the file, so the hunk's last after line is the file's last
 * line, and a hunk without after lines means the after content is empty (no range).
 */
export function afterRangesOf(hunks: Hunk[]): LineRange[] {
  const out: LineRange[] = [];
  for (const h of hunks) {
    const last = h.newStart + h.newLines - 1;
    let line = h.newStart; // after-side number of the next line
    let added: LineRange | null = null; // the open run of "+" lines
    let blockAdded = false; // the current change block has "+" lines
    let blockRemoved = false; // the current change block has "-" lines
    const closeBlock = (): void => {
      if (blockRemoved && !blockAdded && last >= 1) {
        const at = Math.min(Math.max(line, 1), last);
        out.push({ start: at, end: at });
      }
      blockAdded = false;
      blockRemoved = false;
    };
    for (const l of h.lines) {
      if (l.startsWith("+")) {
        if (added) added.end = line;
        else out.push((added = { start: line, end: line }));
        blockAdded = true;
        line++;
      } else if (l.startsWith("-")) {
        added = null;
        blockRemoved = true;
      } else {
        added = null;
        closeBlock();
        line++;
      }
    }
    closeBlock();
  }
  return mergeRanges(out);
}

/** Sorts ranges and joins overlapping or touching ones (R75). */
export function mergeRanges(ranges: LineRange[]): LineRange[] {
  const sorted = [...ranges].sort((a, b) => a.start - b.start || a.end - b.end);
  const out: LineRange[] = [];
  for (const r of sorted) {
    const prev = out[out.length - 1];
    if (prev && r.start <= prev.end + 1) prev.end = Math.max(prev.end, r.end);
    else out.push({ ...r });
  }
  return out;
}

/** Number of lines in a text; a final line break does not start another line. */
export function lineCountOf(text: string): number {
  if (text === "") return 0;
  let n = 0;
  for (let i = text.indexOf("\n"); i !== -1; i = text.indexOf("\n", i + 1)) n++;
  return text.endsWith("\n") ? n : n + 1;
}
