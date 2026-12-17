export interface RetryButtonProps {
  /** What it reads again. Several of these buttons can be on the screen, so their names say it (R165). */
  what: string;
  onRetry: () => void;
}

/** R130: reads again what could not be read. */
export function RetryButton({ what, onRetry }: RetryButtonProps) {
  return <button type="button" className="flow-button" aria-label={`다시 시도: ${what}`} onClick={onRetry}>다시 시도</button>;
}
