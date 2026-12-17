// Hand-built session views for the screen's tests (2-5): activities, file edits and their hunks.
import type { CauseLine, FlowActivityDetail, FlowEdit, Hunk, SessionViewResponse } from "../../src/shared/api";
import { afterRangesOf } from "../../src/shared/hunks";

/** A hunk whose numbers start at `start` on both sides, or at `newStart` after the edit; counts come from the lines. */
export const hunkAt = (start: number, lines: string[], newStart = start): Hunk => ({
  oldStart: start,
  oldLines: lines.filter((l) => !l.startsWith("+")).length,
  newStart,
  newLines: lines.filter((l) => !l.startsWith("-")).length,
  lines,
});
export const hunk = (start: number, ...lines: string[]): Hunk => hunkAt(start, lines);
/** Line `at` is replaced, with three context lines around it. */
export const change = (at: number): Hunk => hunk(at - 3, " a", " b", " c", "-old", "+new", " d", " e", " f");

/** An edit of src/a.ts in api by activity index + 100. Without hunks another tool made it. Its diff is whole unless told otherwise. */
export const fileEdit = (index: number, hunks: Hunk[] | null, o: Partial<FlowEdit> = {}): FlowEdit => ({
  index, repoKey: "api", path: "src/a.ts", activitySeqs: [index + 100], hunks, afterRanges: hunks && afterRangesOf(hunks), omittedLines: 0, cutLines: false,
  noDiff: hunks ? null : "other_tool", shellMentionAfterLastEdit: false, ...o,
});
export const editLine = (fileEditIndex: number, beforeLine: number): CauseLine => ({ kind: "edit", fileEditIndex, beforeLine });

/** An activity of the main session, one minute after the one before it. */
export const detail = (seq: number, o: Partial<FlowActivityDetail> = {}): FlowActivityDetail => ({
  seq, at: `2026-07-03T05:${String(seq).padStart(2, "0")}:00.000Z`, actor: { kind: "main" }, toolName: "Read", inputPreview: "", result: "ok", ...o,
});

export const sessionView = (o: Partial<SessionViewResponse> = {}): SessionViewResponse => ({ activities: [], edits: [], unmappedEdits: 0, otherActivities: 0, ...o });
