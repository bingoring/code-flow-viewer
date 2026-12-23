// Where the focus is on the flow screen, and what closes there with it or with a key (2-5 R164).
import type { FlowGraph } from "../../shared/api";
import type { Selection } from "./FlowScreen";
import type { FlowModel } from "./model";
import { groupOf } from "./screenState";
import { TIMELINE_TITLE_ID } from "./Timeline";

/** As much of an element as the focus is judged by. */
type Focused = Pick<Element, "tagName">;

/** Whether what had the focus is gone. */
const isFocusLost = (focused: Focused | null): boolean => focused === null || focused.tagName === "BODY";

/** Whether nothing of its own has the focus: what had it is gone, or the user pressed on something that cannot take it. */
export const isFocusFree = (focused: Focused | null): boolean => isFocusLost(focused) || focused?.tagName === "MAIN";

/**
 * What a key press closes: one thing at a time, the legend first. A panel that is opened to the full goes back to its place
 * before it closes (R246). What a held Esc repeats closes nothing more.
 */
export function closedBy({ key, repeat }: Pick<KeyboardEvent, "key" | "repeat">, legendOpen: boolean, full: boolean): "legend" | "full" | "panel" | null {
  if (key !== "Escape" || repeat) return null;
  if (legendOpen) return "legend";
  return full ? "full" : "panel";
}

export type FocusMove =
  | { to: "panelTitle" }
  /** The focus is there already. A panel that opens beside the timeline may leave no room for the item. */
  | { to: "opener"; key: string }
  /** The first of these data-keys that is on the screen, or the title of the flow. */
  | { to: "firstOf"; keys: string[] };

export interface SelectionChange {
  before: Selection | null;
  now: Selection | null;
  /** The data-key of what was pressed for the last selection. Null for a button of the panel: it is gone with its panel. */
  opener: string | null;
  /** What has the focus after the change. The panel that closed took the focus with it when it had it. */
  focused: Focused | null;
  /** Whether a toggle has closed the panel: what was selected is off the screen, and what was pressed for it may be too. */
  hidden: boolean;
}

/** Where the focus goes when the selection has changed; null leaves it where it is. */
export function focusMove({ before, now, opener, focused, hidden }: SelectionChange, flow: FlowGraph, model: FlowModel): FocusMove | null {
  if (now !== null) return opener !== null && isInTimeline(opener) ? { to: "opener", key: opener } : { to: "panelTitle" };
  if (hidden) return isFocusLost(focused) ? { to: "firstOf", keys: [] } : null;
  if (before === null || !isFocusFree(focused)) return null;
  return { to: "firstOf", keys: [...(opener === null ? [] : [opener]), ...keysOf(before, flow, model)] };
}

const isInTimeline = (key: string): boolean => key === "symptom" || key.startsWith("activity:");

/** The data-keys of what stands for a selection, the best one first. */
function keysOf(selection: Selection, { links }: FlowGraph, model: FlowModel): string[] {
  if (selection.kind === "activity") return [`activity:${selection.seq}`];
  if (selection.kind === "step") return keysOfStep(selection.stepId, model);
  if (selection.kind === "trigger") return [`trigger:${selection.stepId}`, ...keysOfStep(selection.stepId, model)];
  // A confirmed connection has no 「?」: the step it leads to stands for it, or the card when its links lead to several steps.
  const wire = model.wires.find((w) => w.id === selection.wireId)!;
  const to = wire.links.length === 1 ? links[wire.links[0]!]!.toStepId : wire.to;
  return [`wire:${wire.id}`, ...keysOfStep(to, model)];
}

/** The line of a child is gone when its group is closed. */
function keysOfStep(stepId: number, model: FlowModel): string[] {
  const group = groupOf(stepId, model);
  return group === null ? [`card:${stepId}`] : [`child:${stepId}`, `card:${group}`];
}

/** Whether the legend closes because `target` has got the focus, which it could cover. `<main>` gets it from a press on the texts of the legend. */
export const leavesLegend = <E extends Focused>(legend: { contains(other: NoInfer<E>): boolean }, target: E): boolean => !legend.contains(target) && !isFocusFree(target);

/** What a press needs to land on to take the focus itself. */
const TAKES_FOCUS = "a, button, summary, [tabindex='0']";

/** For a press with the mouse: on an empty place it would move the focus to `<main>`. */
export function keepFocus(e: { target: EventTarget | null; preventDefault(): void }): void {
  if (!(e.target as Element).closest(TAKES_FOCUS)) e.preventDefault();
}

export const skipToTimeline = (page: Pick<Document, "getElementById">): void => page.getElementById(TIMELINE_TITLE_ID)?.focus();
