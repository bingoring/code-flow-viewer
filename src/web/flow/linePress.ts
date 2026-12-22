// A press on a line that leads to the next step (2-8 R251).

/** How long a press waits for a second one, in ms: two of them select a word, and that must not lead away from it. */
export const SECOND_PRESS = 300;

interface Press {
  /** How many presses this one ends, as the browser counts them. */
  detail: number;
  currentTarget: Pick<Element, "isConnected">;
}

let waiting: ReturnType<typeof setTimeout> | undefined;

/** Goes on when no second press comes, no text is selected and the line is still there. */
export function pressLine({ detail, currentTarget: line }: Press, go: () => void): void {
  clearTimeout(waiting);
  if (detail > 1) return;
  waiting = setTimeout(() => {
    if (line.isConnected && getSelection()?.isCollapsed !== false) go();
  }, SECOND_PRESS);
}
