// Where the lines of a block stand on the screen while others come in or are looked for (2-5 R160; 2-8 R258, R259).
import { flushSync } from "react-dom";

/** R245: the body of the panel scrolls, or below the diagram the panel itself. The one that cannot scroll stays at 0. */
const scrollersOf = (block: HTMLElement): Element[] => [block.closest(".panel-body"), block.closest(".panel")].filter((b) => b !== null);

/**
 * Changes what is above the lines of a block. The panel scrolls so that the first line that was there stays where it is on
 * the screen, also where the browser itself does that. It cannot scroll up past its top: there the lines move up when fewer
 * come in than what went away was high.
 */
export function keepPlace(block: HTMLElement, change: () => void): void {
  const line = block.querySelector(".code-line");
  const boxes = scrollersOf(block);
  if (!line || boxes.length === 0) return change();
  const before = line.getBoundingClientRect().top;
  flushSync(change);
  for (const box of boxes) box.scrollTop += line.getBoundingClientRect().top - before;
}

/** Opens more lines of a block with a button in it. */
export function openLines(block: HTMLElement, open: () => void): void {
  // The button disappears; keep keyboard focus on an element that stays.
  block.focus({ preventScroll: true });
  keepPlace(block, open);
}

/** R246: the lines of a block are about to be drawn anew. The focus goes from them to the block, which stays. */
export function leaveLines(block: HTMLElement): void {
  const focused = document.activeElement;
  if (focused !== block && block.contains(focused)) block.focus({ preventScroll: true });
}

/** The same for the diff that has the focus: its lines get another shape (R255). */
export function leaveHunk(): void {
  const block = document.activeElement?.closest(".hunk")?.closest<HTMLElement>(".code");
  if (block) leaveLines(block);
}

/** How many lines stand above one that was scrolled to. */
const LINES_ABOVE = 3;

/** R259: scrolls the line of a block with this index into view, unless it is there. The focus stays where it is. */
export function showLine(block: HTMLElement, index: number): void {
  const line = block.querySelectorAll(".code-line")[index];
  const box = block.closest(".panel-body");
  if (!line || !box) return;
  const at = line.getBoundingClientRect();
  const seen = box.getBoundingClientRect();
  if (at.top < seen.top || at.bottom > seen.bottom) box.scrollTop += at.top - seen.top - LINES_ABOVE * at.height;
}
