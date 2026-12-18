import type { Hunk, LineRange } from "./api";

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
