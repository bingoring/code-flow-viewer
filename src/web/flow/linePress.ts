// A press on a line that leads to the next step (2-8 R251).

/** How long a press waits for a second one, in ms: two of them select a word, and that must not lead away from it. */
export const SECOND_PRESS = 300;

interface Press {
  /** How many presses this one ends, as the browser counts them. */
  detail: number;
  currentTarget: Pick<Element, "isConnected">;
}

/** What the user does next, wherever it is, takes the place of a press that still waits. */
const NEXT = ["pointerdown", "keydown"] as const;
let waiting: ReturnType<typeof setTimeout> | undefined;

function forget(): void {
  clearTimeout(waiting);
  for (const type of NEXT) document.removeEventListener(type, forget, true);
}

/** Goes on when nothing else is pressed meanwhile, no text is selected and the line is still there. */
export function pressLine({ detail, currentTarget: line }: Press, go: () => void): void {
  forget();
  if (detail > 1) return;
  waiting = setTimeout(() => {
    forget();
    if (line.isConnected && getSelection()?.isCollapsed !== false) go();
  }, SECOND_PRESS);
  for (const type of NEXT) document.addEventListener(type, forget, true);
}
