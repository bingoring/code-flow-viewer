import type { SessionSummary } from "../../shared/api";
import { readJsonLines, type JsonLineOptions } from "./lineReader";
import { classifyRecord, cutCodePoints, instructionOf, readTimestamp, UnknownCounter } from "./records";

// Version of the SummaryState format. Raise it whenever the format or the rules of
// R59, R61 and R65 change, so cached states are read again from the start (R62).
export const SUMMARY_VERSION = 2;

export type SummaryState = Omit<SessionSummary, "id" | "file" | "hasSubagents" | "sizeBytes"> & {
  customTitle: string | null;
  summaryTitle: string | null;
  oversizedLines: number;
  unknownTypes: Record<string, number>;
};

const NO_TITLE = "(제목 없음)";
/** R60, R61: titles are kept (in the state too) cut to this many code points. */
export const TITLE_CODE_POINTS = 40;
const LIMITS = { cwds: 20, branches: 20, cliVersions: 10 } as const;

export function emptySummaryState(): SummaryState {
  return {
    title: NO_TITLE,
    firstPrompt: "",
    startedAt: null,
    endedAt: null,
    cwds: [],
    branches: [],
    cliVersions: [],
    instructionCount: 0,
    unknownRecords: 0,
    badLines: 0,
    customTitle: null,
    summaryTitle: null,
    oversizedLines: 0,
    unknownTypes: {},
  };
}

function nonEmptyString(v: unknown): string | null {
  return typeof v === "string" && v !== "" ? v : null;
}

function cutTitle(v: string | null): string | null {
  return v === null ? null : cutCodePoints(v, TITLE_CODE_POINTS);
}

function addCapped(list: string[], value: unknown, max: number): void {
  if (typeof value === "string" && value !== "" && list.length < max && !list.includes(value)) list.push(value);
}

// Continues a summary from `offset` (a line boundary) with the lines after it. Returns a new
// state (the input is not changed) and the position after the last complete line read.
// Timestamps come from every record; cwd, branch and version from consumed records only (R60).
export async function continueSummary(
  file: string,
  offset: number,
  state: SummaryState,
  opts?: JsonLineOptions,
): Promise<{ state: SummaryState; nextOffset: number }> {
  const next = structuredClone(state);
  const unknown = UnknownCounter.from(next.unknownTypes);
  let nextOffset = offset;

  for await (const item of readJsonLines(file, offset, opts)) {
    nextOffset = item.endOffset;
    if (item.kind !== "record") {
      if (item.kind === "bad") next.badLines++;
      else next.oversizedLines++;
      continue;
    }
    const r = item.value;
    // A timestamp is read from every record (R61); nothing else of ignored kinds is (R60).
    const at = readTimestamp(r);
    if (at) {
      next.startedAt ??= at;
      next.endedAt = at;
    }
    const cls = classifyRecord(r);
    if (cls.kind === "unknown") unknown.add(cls.name);
    if (cls.kind !== "consumed") continue;

    addCapped(next.cwds, r.cwd, LIMITS.cwds);
    addCapped(next.branches, r.gitBranch, LIMITS.branches);
    addCapped(next.cliVersions, r.version, LIMITS.cliVersions);

    // R60: the stored state keeps titles cut to 40 code points only.
    if (cls.type === "custom-title") {
      next.customTitle = cutTitle(nonEmptyString(r.customTitle)) ?? next.customTitle;
    } else if (cls.type === "summary") {
      next.summaryTitle = cutTitle(nonEmptyString(r.summary)) ?? next.summaryTitle;
    }
    const instruction = instructionOf(r, next.endedAt);
    if (instruction) {
      next.instructionCount++;
      if (next.instructionCount === 1) next.firstPrompt = instruction.preview;
    }
  }

  next.unknownRecords = unknown.total;
  next.unknownTypes = unknown.byType;
  next.title = cutCodePoints(next.customTitle ?? next.summaryTitle ?? (next.firstPrompt || NO_TITLE), TITLE_CODE_POINTS);
  return { state: next, nextOffset };
}

export function toSummary(
  id: string,
  file: string,
  state: SummaryState,
  extra: { hasSubagents: boolean; sizeBytes: number },
): SessionSummary {
  return {
    id,
    file,
    title: state.title,
    firstPrompt: state.firstPrompt,
    startedAt: state.startedAt,
    endedAt: state.endedAt,
    cwds: [...state.cwds],
    branches: [...state.branches],
    cliVersions: [...state.cliVersions],
    instructionCount: state.instructionCount,
    hasSubagents: extra.hasSubagents,
    sizeBytes: extra.sizeBytes,
    unknownRecords: state.unknownRecords,
    badLines: state.badLines,
  };
}
