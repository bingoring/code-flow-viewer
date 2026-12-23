// What is selected, opened and shown on the flow screen, and how that changes (2-5 business-logic-model §3, R139, R156). Pure.
import type { FlowGraph } from "../../shared/api";
import type { Selection } from "./FlowScreen";
import type { CardScope } from "./layout";
import type { FlowModel } from "./model";

export interface ScreenState {
  selection: Selection | null;
  /** Group step ids. */
  openGroups: ReadonlySet<number>;
  showOther: boolean;
  showDetached: boolean;
  /** R244: whether the panel lies on the diagram and the timeline. Only while something is selected. */
  full: boolean;
}

/** The scopes of cards that are only on the screen while their toggle is on (R139). */
export type ToggledScope = Exclude<CardScope, "main">;

export type ScreenAction =
  | { kind: "select"; selection: Selection | null }
  | { kind: "toggleGroup"; groupId: number }
  | { kind: "showScope"; scope: ToggledScope; show: boolean }
  | { kind: "full"; full: boolean };

/** R139, domain-entities §2.4: the error and its causes are on the screen from the start, the error step also inside its group. */
export function initialScreen({ debug }: FlowGraph, model: FlowModel): ScreenState {
  const marked = debug ? [debug.errorStepId, ...debug.causes.map((c) => c.stepId)] : [];
  const scopes = marked.flatMap((stepId) => scopesOf({ kind: "step", stepId }, model));
  const group = debug && groupOf(debug.errorStepId, model);
  return {
    selection: null,
    openGroups: new Set(group === null ? [] : [group]),
    showOther: scopes.includes("other"),
    showDetached: scopes.includes("detached"),
    full: false,
  };
}

export function screenReducer(state: ScreenState, action: ScreenAction, model: FlowModel): ScreenState {
  switch (action.kind) {
    case "select":
      return select(state, action.selection, model);
    case "toggleGroup": {
      const openGroups = new Set(state.openGroups);
      if (!openGroups.delete(action.groupId)) openGroups.add(action.groupId);
      return { ...state, openGroups };
    }
    case "showScope": {
      const { scope, show } = action;
      const hides = !show && state.selection !== null && scopesOf(state.selection, model).includes(scope);
      return { ...state, [scope === "other" ? "showOther" : "showDetached"]: show, selection: hides ? null : state.selection, full: state.full && !hides };
    }
    case "full":
      return { ...state, full: action.full && state.selection !== null };
  }
}

/** Whether a toggle has taken the selected card off the screen, and the selection with it. Closing the panel changes no toggle. */
export function hidesSelected(before: ScreenState, now: ScreenState): boolean {
  const turnedOff = (before.showOther && !now.showOther) || (before.showDetached && !now.showDetached);
  return turnedOff && before.selection !== null && now.selection === null;
}

/** R156: what is selected comes on the screen: its group opens and the toggle of its path goes on. */
function select(state: ScreenState, selection: Selection | null, model: FlowModel): ScreenState {
  if (selection === null) return state.selection === null ? state : { ...state, selection, full: false };
  const scopes = scopesOf(selection, model);
  const group = selection.kind === "step" ? groupOf(selection.stepId, model) : null;
  return {
    selection,
    // R169: the same set unless a group opens, because another one has the flow laid out again.
    openGroups: group === null || state.openGroups.has(group) ? state.openGroups : new Set([...state.openGroups, group]),
    showOther: state.showOther || scopes.includes("other"),
    showDetached: state.showDetached || scopes.includes("detached"),
    full: state.full,
  };
}

/** The scopes of the cards a selection needs on the screen: the card of a step, both ends of a link, none for an activity. A trigger has its own. */
function scopesOf(selection: Selection, model: FlowModel): CardScope[] {
  if (selection.kind === "trigger") return model.triggers.filter((t) => t.stepId === selection.stepId).map((t) => t.scope);
  const ids = cardIdsOf(selection, model);
  return model.cards.filter((c) => ids.includes(c.id)).map((c) => c.scope);
}

function cardIdsOf(selection: Exclude<Selection, { kind: "trigger" }>, { cardOf, wires }: FlowModel): number[] {
  if (selection.kind === "activity") return [];
  if (selection.kind === "step") return [cardOf.get(selection.stepId)!];
  const { from, to } = wires.find((w) => w.id === selection.wireId)!;
  return [from, to];
}

/** The group a step is inside of; null for a step with its own card and for a group. */
export function groupOf(stepId: number, { cardOf }: FlowModel): number | null {
  const cardId = cardOf.get(stepId)!;
  return cardId === stepId ? null : cardId;
}
