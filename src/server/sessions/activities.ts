import type { Activity, Actor } from "../../shared/api";
import { NO_TIME } from "../../shared/noTime";
import { cutCodePoints } from "./records";

// Raw material scanSession collects from a session's records; collectActivities (R66) and the
// file-edit builder (R68~R76) work from these.
export interface RawToolUse {
  id: string;
  name: string;
  input: unknown;
  at: string | null;
  actor: Actor;
  fileRank: number; // 0 for the main session file, 1.. for subagent files in id order
  line: number;
  block: number;
  cwd: string | null;
}

/**
 * R375: the parts of an edit's input that Claude Code did not apply as they were (the user changed them while allowing
 * the edit, or the program did), as it applied them. Only what differs is kept.
 */
export interface AppliedInput {
  content?: string;
  old_string?: string;
  new_string?: string;
  replace_all?: boolean;
  edits?: unknown[];
}

export interface RawToolResult {
  toolUseId: string;
  isError: boolean;
  at: string | null;
  textHead: string; // first 40 characters of the result text
  toolUseResult: { type?: string; originalFile?: string; applied?: AppliedInput } | null;
}

export interface RawBackup {
  path: string;
  version: number;
  backupFileName: string | null;
  backupTime: string;
}

const PREVIEW_CODE_POINTS = 200;

// R66: activities in time order (ties: main file, agent id, line, block), with result and instruction index.
export function collectActivities(
  uses: RawToolUse[],
  results: Map<string, RawToolResult>,
  instructions: { index: number; at: string | null }[],
  startedAt: string | null,
): Activity[] {
  // An activity without a readable time takes the previous one's in the same file, else startedAt.
  const inFileOrder = [...uses].sort((a, b) => a.fileRank - b.fileRank || a.line - b.line || a.block - b.block);
  const timed: { use: RawToolUse; at: string; ms: number }[] = [];
  let prevRank = -1;
  let prevAt = startedAt ?? NO_TIME;
  const seen = new Set<string>();
  for (const use of inFileOrder) {
    if (seen.has(use.id)) continue; // the first occurrence of an id wins
    seen.add(use.id);
    if (use.fileRank !== prevRank) {
      prevRank = use.fileRank;
      prevAt = startedAt ?? NO_TIME;
    }
    const at = use.at !== null && !Number.isNaN(Date.parse(use.at)) ? use.at : prevAt;
    prevAt = at;
    timed.push({ use, at, ms: Date.parse(at) });
  }
  timed.sort(
    (a, b) =>
      a.ms - b.ms ||
      a.use.fileRank - b.use.fileRank ||
      a.use.line - b.use.line ||
      a.use.block - b.use.block,
  );

  // Instruction times; a null time counts as before every activity. Prefix maximum of the index
  // over time-sorted instructions answers "last instruction at or before t".
  const ins = instructions
    .map((i) => ({ ms: i.at === null || Number.isNaN(Date.parse(i.at)) ? -Infinity : Date.parse(i.at), index: i.index }))
    .sort((a, b) => a.ms - b.ms || a.index - b.index);
  const prefixMax: number[] = [];
  for (const i of ins) prefixMax.push(Math.max(i.index, prefixMax[prefixMax.length - 1] ?? 0));
  const indexAt = (ms: number): number => {
    let lo = 0;
    let hi = ins.length; // first position with ins.ms > ms
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (ins[mid]!.ms <= ms) lo = mid + 1;
      else hi = mid;
    }
    return lo === 0 ? 0 : prefixMax[lo - 1]!;
  };

  const out: Activity[] = [];
  for (const { use, at, ms } of timed) {
    const res = results.get(use.id);
    out.push({
      seq: out.length + 1,
      at,
      actor: use.actor,
      toolUseId: use.id,
      toolName: use.name,
      input: use.input,
      inputPreview: cutCodePoints(JSON.stringify(use.input) ?? "", PREVIEW_CODE_POINTS),
      result: res ? (res.isError ? "error" : "ok") : "missing",
      resultAt: res?.at ?? null,
      instructionIndex: indexAt(ms),
    });
  }
  return out;
}
