// R233: the state mark of a session and of a step. Its shape tells the state, not its color alone; it is decoration, and the
// words beside it carry the meaning.
import { Icon, type IconName } from "./flow/icons";

export const MARK_KINDS = ["done", "fail", "run", "none", "cancel", "empty", "legacy"] as const;
/**
 * done: flows, a finished step. fail: failed, the stopped step. run: running, the current step. none: not analyzed, a
 * waiting step. cancel: cancelled. empty: no flows. legacy: an analysis from before the steps were verified.
 */
export type MarkKind = (typeof MARK_KINDS)[number];

const LOOKS: Record<MarkKind, { modifier: string | null; icon: IconName | null }> = {
  done: { modifier: "mark-done", icon: "check" },
  fail: { modifier: "mark-fail", icon: "error" },
  run: { modifier: "mark-run", icon: null },
  none: { modifier: null, icon: null },
  cancel: { modifier: null, icon: "minus" },
  empty: { modifier: null, icon: "dot" },
  legacy: { modifier: "mark-legacy", icon: null },
};

export function Mark({ kind, className }: { kind: MarkKind; className?: string }) {
  const { modifier, icon } = LOOKS[kind];
  return (
    <span className={["mark", modifier, className].filter(Boolean).join(" ")} aria-hidden="true">
      {icon && <Icon name={icon} strokeWidth={2.5} />}
    </span>
  );
}
