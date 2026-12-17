export interface RetryButtonProps {
  /** What it reads again. Several of these buttons can be on the screen, so their names say it (R165). */
  what: string;
  onRetry: () => void;
}

/** The button goes away at the press and something else moves under the pointer: the rest of a double click is not for that. */
function dropRestOfDoubleClick(): void {
  const drop = (e: MouseEvent): void => {
    if (e.detail < 2) return document.removeEventListener("click", drop, true);
    e.preventDefault();
    e.stopPropagation();
  };
  document.addEventListener("click", drop, true);
}

/** R130: reads again what could not be read. */
export function RetryButton({ what, onRetry }: RetryButtonProps) {
  const onClick = (): void => {
    dropRestOfDoubleClick();
    onRetry();
  };
  return <button type="button" className="flow-button" aria-label={`다시 시도: ${what}`} onClick={onClick}>다시 시도</button>;
}
