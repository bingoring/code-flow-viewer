import { structuredPatch } from "diff";
import type { Hunk } from "../../shared/api";
import { afterRangesOf, mergeRanges } from "../../shared/hunks";

export { afterRangesOf, mergeRanges };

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

/** Number of lines in a text; a final line break does not start another line. */
export function lineCountOf(text: string): number {
  if (text === "") return 0;
  let n = 0;
  for (let i = text.indexOf("\n"); i !== -1; i = text.indexOf("\n", i + 1)) n++;
  return text.endsWith("\n") ? n : n + 1;
}
