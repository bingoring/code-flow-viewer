// Which lines of a diff are on the screen, and which cause lines are not (2-5 R160, R161; 2-8 R256).
import type { Hunk } from "../../shared/api";
import type { SplitRow } from "./splitRows";

/** A hunk shows this many lines until the rest is asked for. */
const HUNK_LINES = 80;
/** Lines in front of the first cause line when a hunk does not start at its top. */
const CAUSE_LEAD = 20;

/** The lines of a hunk that are shown, or its rows when before and after stand side by side, as indexes; `to` is the one behind the last. */
export interface HunkWindow {
  from: number;
  to: number;
  /** The cause lines behind `to`, by their number before the edit. None are in front of `from`: the first one is always shown. */
  causesBelow: number[];
}

/** The number each line of a hunk had before the edit; null for an added one. A cause names a line by this number. */
export function numbersBefore({ oldStart, lines }: Hunk): (number | null)[] {
  let next = oldStart;
  return lines.map((text) => (text.startsWith("+") ? null : next++));
}

/** Whether one of the hunks holds the line that has this number after the edit. A hunk may be cut, so its lines count, not its length. */
export const isInHunks = (hunks: Hunk[], line: number): boolean =>
  hunks.some(({ newStart, lines }) => line >= newStart && line < newStart + lines.filter((text) => !text.startsWith("-")).length);

/** The cause lines among lines with these numbers, with their index. */
const causesAmong = (numbers: (number | null)[], causeLines: number[]): { line: number; at: number }[] =>
  numbers.flatMap((line, at) => (line !== null && causeLines.includes(line) ? [{ line, at }] : []));

/** The sides of a hunk whose other lines were asked for. */
export interface Opened {
  above: boolean;
  below: boolean;
}

/** The first 80 lines, or 80 others that hold the first cause line when it is not among them, and the sides that were opened. */
function windowOf(numbers: (number | null)[], causeLines: number[], opened: Opened): HunkWindow {
  const { length } = numbers;
  const causes = causesAmong(numbers, causeLines);
  const first = causes[0]?.at ?? 0;
  const start = first < HUNK_LINES ? 0 : Math.min(first - CAUSE_LEAD, length - HUNK_LINES);
  const from = opened.above ? 0 : start;
  const to = opened.below ? length : Math.min(length, start + HUNK_LINES);
  return { from, to, causesBelow: causes.filter((c) => c.at >= to).map((c) => c.line) };
}

export const hunkWindow = (hunk: Hunk, causeLines: number[], opened: Opened): HunkWindow => windowOf(numbersBefore(hunk), causeLines, opened);

/** The same for before and after side by side: 80 rows. */
export const rowWindow = (rows: SplitRow[], causeLines: number[], opened: Opened): HunkWindow => windowOf(rows.map((r) => r.before?.n ?? null), causeLines, opened);

/** The cause lines that no hunk of the answer holds: they are among the lines the server left out. */
export const causesLeftOut = (hunks: Hunk[], causeLines: number[]): number[] =>
  causeLines.filter((line) => !hunks.some((h) => numbersBefore(h).includes(line)));

/** Says that cause lines are not on the screen; null without any. `before` stands in front of numbers that are those before an edit. */
export function outOfViewText(lines: number[], before = ""): string | null {
  // Two causes may be on one line.
  const numbers = [...new Set(lines)].sort((a, b) => a - b).map((n) => `${n}번`);
  return numbers.length === 0 ? null : `원인 줄(${before}${numbers.join(", ")} 줄)은 지금 보이지 않는 줄에 있음`;
}
