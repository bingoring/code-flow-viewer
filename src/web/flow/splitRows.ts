// The lines of a hunk as rows with the lines before the edit at the left and those after it at the right (2-8 R255). Pure.
import type { Hunk } from "../../shared/api";

export interface SplitCell {
  /** The number of the line on its own side. */
  n: number;
  text: string;
}

export interface SplitRow {
  before: SplitCell | null;
  after: SplitCell | null;
  /** A line that was kept is the same on both sides. */
  changed: boolean;
}

/** In a run of changes the first removed line stands beside the first added one, and so on. The side with fewer lines stays empty at the end. */
export function splitRows({ oldStart, newStart, lines }: Hunk): SplitRow[] {
  const rows: SplitRow[] = [];
  let removed: SplitCell[] = [];
  let added: SplitCell[] = [];
  const flush = (): void => {
    for (let i = 0; i < Math.max(removed.length, added.length); i++) rows.push({ before: removed[i] ?? null, after: added[i] ?? null, changed: true });
    removed = [];
    added = [];
  };
  let before = oldStart;
  let after = newStart;
  for (const line of lines) {
    const text = line.slice(1);
    if (line.startsWith("-")) removed.push({ n: before++, text });
    else if (line.startsWith("+")) added.push({ n: after++, text });
    else {
      flush();
      rows.push({ before: { n: before++, text }, after: { n: after++, text }, changed: false });
    }
  }
  flush();
  return rows;
}
