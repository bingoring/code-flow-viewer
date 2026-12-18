// R214, R228: the settings' own focus decisions. The keeper that gives the focus to the nearest heading when a control
// goes is shared by the screens (../focusKeeper.ts): when a change of the settings takes away the control that had the
// focus (a retry button that goes, a select that goes, a confirm that changes or closes, a card that is deleted), the
// focus goes to the confirm's h4, the card's h3, the section's h2, else the screen's h1 (SETTINGS_AROUND).
import type { AroundTable } from "../focusKeeper";

/** The containers of the settings that a control can be in, innermost first, each with its heading. */
export const SETTINGS_AROUND: AroundTable = [
  [".confirm", "h4"],
  [".ws", "h3"],
  [".set-sec", "h2"],
];

/**
 * R214: the heading of a workspace just registered takes the focus when its card is drawn. `after`: the reads started
 * before the registration; a read started after it (`applied` greater) that came without the card drops the wish, so
 * that a later read does not take the focus from wherever the user went.
 */
export function registerFocusStep(pending: { id: number; after: number } | null, now: { drawn: boolean; applied: number }): "focus" | "drop" | "wait" {
  if (pending === null) return "wait";
  if (now.drawn) return "focus";
  return now.applied > pending.after ? "drop" : "wait";
}
