// Picks the file edits that belong to a step and splits their hunks (2-5 R160). Pure.
import type { CodeBasis, FlowEdit, FlowGraph, FlowGraphStep, Hunk, SessionViewResponse } from "../../shared/api";
import { afterRangesOf } from "../../shared/hunks";

export type FlowCause = NonNullable<FlowGraph["debug"]>["causes"][number];

export interface StepEdit {
  edit: FlowEdit;
  /** Lines before the edit that the causes name, ascending. */
  causeLines: number[];
  /**
   * Hunks shown first: those with a cause line or with changed lines inside the step. When there is none, all of them if
   * one of the edit's activities matches the step, also for an edit of another file that a cause names.
   */
  main: Hunk[];
  rest: Hunk[];
}

/** `causes` are the causes of this step and `matchedSeqs` the activities that match it (guesses left out). */
export function editsForStep(args: {
  step: FlowGraphStep;
  causes: FlowCause[];
  view: SessionViewResponse;
  matchedSeqs: number[];
  codeBasis: CodeBasis | null;
}): StepEdit[] {
  const { node } = args.step;
  const matched = new Set(args.matchedSeqs);
  const out: StepEdit[] = [];
  for (const edit of args.view.edits) {
    const named = args.causes.flatMap((c) => (c.line.kind === "edit" && c.line.fileEditIndex === edit.index ? c.line.beforeLine : []));
    const causeLines = [...new Set(named)].sort((a, b) => a - b);
    const sameFile = node !== null && node.repoKey === edit.repoKey && node.path === edit.path;
    if (!sameFile && causeLines.length === 0) continue;

    // Line numbers of the step are from the analyzed code: they say nothing about another file or about code without the edit.
    const byLines = sameFile && args.codeBasis !== "current_fallback";
    const isMain = (h: Hunk): boolean =>
      causeLines.some((line) => line >= h.oldStart && line < h.oldStart + h.oldLines) ||
      (byLines && afterRangesOf([h]).some((r) => r.start <= node.lineEnd && r.end >= node.lineStart));
    const isMatched = edit.activitySeqs.some((seq) => matched.has(seq));
    const hunks = edit.hunks ?? [];
    let main = hunks.filter(isMain);
    if (main.length === 0 && isMatched) main = hunks;
    if (causeLines.length === 0 && main.length === 0 && !isMatched) continue;
    out.push({ edit, causeLines, main, rest: hunks.filter((h) => !main.includes(h)) });
  }
  return out;
}
