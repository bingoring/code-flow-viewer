import type { FileEdit, FlowActivityDetail, FlowEdit, FlowGraph, Hunk, RepoCodeState, SessionRead, SessionViewResponse } from "../../shared/api";
import { afterRangesOf } from "../../shared/hunks";
import { mapFileEditToRepo } from "../analysis/inputs";
import { MAX_LINE_LENGTH } from "../limits";
import { isEditTool } from "../sessions/fileEdits";

// R134, R135: the part of a run's session snapshot that belongs to one flow. The snapshot also holds raw inputs, tool
// use ids, agent ids, file contents, instructions and absolute paths, so every object here is built field by field.

const MAX_DIFF_LINES = 1000;
/** Lines kept before the first cause line when its hunk is not cut from the top (sliceStart says when it is fewer or more). */
const CAUSE_LEAD = 100;

/** Pure. `repos` is the code state of the run that made the flow; a null snapshot gives an empty view. */
export function buildSessionView(flow: FlowGraph, snapshot: SessionRead | null, repos: RepoCodeState[]): SessionViewResponse {
  if (snapshot === null) return { activities: [], edits: [], unmappedEdits: 0, otherActivities: 0 };

  const mapped = new Set(flow.activities.map((a) => a.seq));
  const shown = new Set(mapped);
  const causeLines = new Map<number, number[]>(); // index of an edit to the lines before it that causes name
  if (flow.debug) {
    const { symptom, causes } = flow.debug;
    if (symptom.activitySeq !== undefined) shown.add(symptom.activitySeq);
    for (const { line, activitySeqs } of causes) {
      for (const seq of activitySeqs) shown.add(seq);
      if (line.kind === "edit") causeLines.set(line.fileEditIndex, [...(causeLines.get(line.fileEditIndex) ?? []), line.beforeLine]);
    }
  }

  const toolOf = new Map(snapshot.activities.map((a) => [a.seq, a.toolName]));
  const edits: FlowEdit[] = [];
  let unmappedEdits = 0;
  for (const [index, edit] of snapshot.fileEdits.entries()) {
    const lines = causeLines.get(index);
    if (lines === undefined && !edit.activitySeqs.some((seq) => mapped.has(seq))) continue;
    const place = mapFileEditToRepo(edit.path, repos);
    if (place === null) {
      unmappedEdits++;
      continue;
    }
    edits.push({
      index,
      repoKey: place.repoKey,
      path: place.repoPath,
      activitySeqs: edit.activitySeqs,
      ...(edit.hunks === null
        ? { hunks: null, afterRanges: null, omittedLines: 0, cutLines: false }
        : { afterRanges: afterRangesOf(edit.hunks), ...limitDiff(edit.hunks, lines ?? []) }),
      noDiff: noDiffReason(edit, toolOf),
      shellMentionAfterLastEdit: edit.shellMentionAfterLastEdit,
    });
  }

  return {
    // The snapshot lists activities in seq order.
    activities: snapshot.activities.filter((a) => shown.has(a.seq)).map(
      (a): FlowActivityDetail => ({
        seq: a.seq,
        at: a.at,
        actor: a.actor.kind === "main" ? { kind: "main" } : { kind: "subagent", agentType: a.actor.agentType },
        toolName: a.toolName,
        inputPreview: a.inputPreview,
        result: a.result,
      }),
    ),
    edits,
    unmappedEdits,
    otherActivities: snapshot.activities.filter((a) => !mapped.has(a.seq)).length,
  };
}

function noDiffReason(edit: FileEdit, toolOf: Map<number, string>): FlowEdit["noDiff"] {
  if (edit.hunks !== null) return null;
  if (edit.diffTimedOut) return "timed_out";
  return edit.activitySeqs.some((seq) => isEditTool(toolOf.get(seq) ?? "")) ? "unknown_content" : "other_tool";
}

/** At most MAX_DIFF_LINES lines of a diff: the hunks with a cause line first, shortest first, then the others from the top. The hunks stay in order. */
function limitDiff(hunks: Hunk[], causeLines: number[]): { hunks: Hunk[]; omittedLines: number; cutLines: boolean } {
  const parts = hunks.map((hunk) => ({ hunk, causeAt: causeIndexes(hunk, causeLines), kept: null as Hunk | null }));
  let room = MAX_DIFF_LINES;
  const withCause = parts.filter((p) => p.causeAt.length > 0).sort((a, b) => a.hunk.lines.length - b.hunk.lines.length);
  for (const p of [...withCause, ...parts.filter((x) => x.causeAt.length === 0)]) {
    if (room === 0) break;
    p.kept = sliceHunk(p.hunk, sliceStart(p.hunk.lines.length, p.causeAt, room), room);
    room -= p.kept.lines.length;
  }
  const kept = parts.flatMap((p) => p.kept ?? []);
  return {
    hunks: kept.map((h) => ({ ...h, lines: h.lines.map((l) => l.slice(0, MAX_LINE_LENGTH)) })),
    omittedLines: hunks.reduce((n, h) => n + h.lines.length, 0) - (MAX_DIFF_LINES - room),
    cutLines: kept.some((h) => h.lines.some((l) => l.length > MAX_LINE_LENGTH)),
  };
}

/** Where the given lines before the edit are in hunk.lines, ascending. Added lines have no number before the edit. */
function causeIndexes(hunk: Hunk, causeLines: number[]): number[] {
  const out: number[] = [];
  let line = hunk.oldStart;
  for (const [i, text] of hunk.lines.entries()) {
    if (text.startsWith("+")) continue;
    if (causeLines.includes(line)) out.push(i);
    line++;
  }
  return out;
}

/**
 * The first line to keep of a hunk of `length` lines: the top, unless that leaves out a cause line. Then it is
 * CAUSE_LEAD lines before the first cause line: fewer when the last one (or the first, when both do not fit) would
 * fall out of the room, more when the hunk would end before the room is full.
 */
function sliceStart(length: number, causeAt: number[], room: number): number {
  const first = causeAt[0];
  const last = causeAt.at(-1);
  if (first === undefined || last === undefined || last < room) return 0;
  const span = last - first;
  const lead = Math.min(CAUSE_LEAD, room - 1 - (span < room ? span : 0));
  return Math.max(0, Math.min(first - lead, length - room));
}

/** `count` lines of a hunk from `start` on, with a header that gives them their own line numbers. */
function sliceHunk(hunk: Hunk, start: number, count: number): Hunk {
  const skipped = hunk.lines.slice(0, start);
  const lines = hunk.lines.slice(start, start + count);
  return {
    oldStart: hunk.oldStart + countWithout("+", skipped),
    oldLines: countWithout("+", lines),
    newStart: hunk.newStart + countWithout("-", skipped),
    newLines: countWithout("-", lines),
    lines,
  };
}

function countWithout(mark: "+" | "-", lines: string[]): number {
  return lines.filter((l) => !l.startsWith(mark)).length;
}
