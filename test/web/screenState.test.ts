import { describe, it, expect } from "vitest";
import type { FlowGraph } from "../../src/shared/api";
import type { Selection } from "../../src/web/flow/FlowScreen";
import { buildFlowModel } from "../../src/web/flow/model";
import { hidesSelected, initialScreen, screenReducer, type ScreenAction, type ScreenState } from "../../src/web/flow/screenState";
import { cause, child, entry, flowGraph, group, link, shopGraph, step } from "../helpers/flowGraph";
import { editLine } from "../helpers/sessionView";

const stepOf = (stepId: number): Selection => ({ kind: "step", stepId });
const wireOf = (wireId: string): Selection => ({ kind: "wire", wireId });
const activityOf = (seq: number): Selection => ({ kind: "activity", seq });
const select = (selection: Selection | null): ScreenAction => ({ kind: "select", selection });

const initial = (flow: FlowGraph): ScreenState => initialScreen(flow, buildFlowModel(flow, null));

/** shop with a detached step 20 that leads to the other entry path, and a detached group 22 of step 21. Other entry: 14, 15, 16, which joins at 10. */
const shop = shopGraph({ steps: [step(20, "web"), step(21, "web"), group(22, 21), child(23, 22, 0, "web")], links: [link(20, 15)] });
const model = buildFlowModel(shop, null);
const start = initial(shop);
const after = (state: ScreenState, ...actions: ScreenAction[]): ScreenState => actions.reduce((s, a) => screenReducer(s, a, model), state);

describe("R139, R156: the screen a flow opens with", () => {
  const error = { error: true };

  it("R139: nothing is selected, opened or added when the error and its cause are on the main path", () => {
    expect(start).toEqual({ selection: null, openGroups: new Set(), showOther: false, showDetached: false, full: false });
    expect(initial(flowGraph({ steps: [step(1), step(2)], entries: [entry(1, "main")] }))).toEqual(start);
  });

  it("R139: the error step on another entry path or detached turns on the toggle of its cards, and only that one", () => {
    const flow = (...steps: ReturnType<typeof step>[]) => flowGraph({ steps: [step(1), ...steps], entries: [entry(1, "main"), entry(2, "other")] });
    expect(initial(flow(step(2, "r", error), step(3)))).toEqual({ ...start, showOther: true });
    expect(initial(flow(step(2), step(3, "r", error)))).toEqual({ ...start, showDetached: true });
  });

  it("R139: so does a step with a cause, beside an error step on the main path", () => {
    const withCause = (stepId: number) => shopGraph({ steps: [step(20)], causes: [cause(stepId, editLine(0, 1))] });
    expect(initial(withCause(15))).toEqual({ ...start, showOther: true });
    expect(initial(withCause(20))).toEqual({ ...start, showDetached: true });
    expect(initial(withCause(11))).toEqual(start);
  });

  it("R139: a child counts where its group card is, also when a line from the main path keeps that on the screen", () => {
    const flow = (owner: number, links: ReturnType<typeof link>[]) =>
      flowGraph({ steps: [step(1), step(2), group(3, owner), child(4, 3, 0, "r", error)], links, entries: [entry(1, "main")] });
    expect(initial(flow(2, [])).showDetached).toBe(true);
    expect(initial(flow(1, [])).showDetached).toBe(false);
  });

  it("R139: without a main entry every card shows without a toggle", () => {
    expect(initial(flowGraph({ steps: [step(1), step(2, "r", error)], entries: [entry(1, "other")] }))).toEqual(start);
  });

  it("R139: the group that holds the error step is open, the others are closed", () => {
    const steps = [step(1), group(2, 1), child(3, 2, 0), group(4, 1), child(5, 4, 0), child(6, 4, 1, "r", error)];
    const flow = flowGraph({ steps, entries: [entry(1, "main")], causes: [cause(3, editLine(0, 1))] });
    expect(initial(flow).openGroups).toEqual(new Set([4]));
  });
});

describe("R156: selecting", () => {
  it("R156: one thing at a time, a step, a link or an activity", () => {
    for (const selection of [stepOf(13), wireOf("3>4"), activityOf(1)]) {
      expect(after(start, select(stepOf(8)), select(selection))).toEqual({ ...start, selection });
    }
  });

  it("R156: a step inside a closed group opens it and leaves the others as they are", () => {
    expect(after(start, select(stepOf(6)))).toEqual({ ...start, selection: stepOf(6), openGroups: new Set([4]) });
    const other = { ...start, openGroups: new Set([22]) };
    expect(after(other, select(stepOf(6))).openGroups).toEqual(new Set([22, 4]));
    expect(other.openGroups).toEqual(new Set([22]));
  });

  it("R156: the group itself is selected without being opened", () => {
    expect(after(start, select(stepOf(4)))).toEqual({ ...start, selection: stepOf(4) });
  });

  it("R156: a step on a hidden path turns on the toggle of that path", () => {
    expect(after(start, select(stepOf(15)))).toEqual({ ...start, selection: stepOf(15), showOther: true });
    expect(after(start, select(stepOf(20)))).toEqual({ ...start, selection: stepOf(20), showDetached: true });
    expect(after(start, select(stepOf(23)))).toEqual({ ...start, selection: stepOf(23), showDetached: true, openGroups: new Set([22]) });
  });

  it("R156: so does a link with an end on it, and each end counts", () => {
    expect(after(start, select(wireOf("16>10")))).toEqual({ ...start, selection: wireOf("16>10"), showOther: true });
    expect(after(start, select(wireOf("21>22")))).toEqual({ ...start, selection: wireOf("21>22"), showDetached: true });
    expect(after(start, select(wireOf("20>15")))).toEqual({ ...start, selection: wireOf("20>15"), showOther: true, showDetached: true });
  });

  it("R156: an activity changes nothing else, and neither does what is on the screen already", () => {
    const shown = { ...start, showOther: true, showDetached: true };
    for (const selection of [activityOf(1), stepOf(13), wireOf("3>4")]) expect(after(shown, select(selection))).toEqual({ ...shown, selection });
  });

  it("R169: a selection that opens no group keeps the set of open groups, so that nothing is laid out again", () => {
    const open = after(start, select(stepOf(6)));
    for (const selection of [stepOf(7), stepOf(4), stepOf(13), wireOf("3>4"), activityOf(1), null]) {
      expect(after(open, select(selection)).openGroups).toBe(open.openGroups);
    }
  });

  it("R156: Esc, the close button and a press on an empty part take the selection away and leave the rest", () => {
    const open = after(start, select(stepOf(23)));
    expect(after(open, select(null))).toEqual({ ...open, selection: null });
    expect(after(start, select(null))).toBe(start);
  });
});

describe("R162: groups", () => {
  const toggle: ScreenAction = { kind: "toggleGroup", groupId: 4 };

  it("R162: a group opens and closes, whatever is selected", () => {
    const open = after({ ...start, selection: stepOf(13), openGroups: new Set([22]) }, toggle);
    expect(open).toEqual({ ...start, selection: stepOf(13), openGroups: new Set([22, 4]) });
    expect(after(open, toggle).openGroups).toEqual(new Set([22]));
  });

  it("R162: a press on the card of an open group closes it and selects it, so it does not open again", () => {
    expect(after(start, select(stepOf(6)), toggle, select(stepOf(4)))).toEqual({ ...start, selection: stepOf(4) });
  });
});

describe("R153, R156: the two toggles", () => {
  const show = (scope: "other" | "detached", on: boolean): ScreenAction => ({ kind: "showScope", scope, show: on });

  it("R153: each shows and hides its own cards", () => {
    expect(after(start, show("other", true))).toEqual({ ...start, showOther: true });
    expect(after(start, show("detached", true))).toEqual({ ...start, showDetached: true });
    const both = { ...start, showOther: true, showDetached: true };
    expect(after(both, show("other", false))).toEqual({ ...start, showDetached: true });
    expect(after(both, show("detached", false))).toEqual({ ...start, showOther: true });
  });

  it("R156: hiding the selected card takes the selection away, also that of a child and of a link with an end there", () => {
    for (const selection of [stepOf(15), wireOf("14>15"), wireOf("16>10")]) expect(after(start, select(selection), show("other", false))).toEqual(start);
    expect(after(start, select(wireOf("20>15")), show("other", false))).toEqual({ ...start, showDetached: true });
    for (const selection of [stepOf(20), stepOf(22), wireOf("21>22")]) expect(after(start, select(selection), show("detached", false))).toEqual(start);
    expect(after(start, select(stepOf(23)), show("detached", false)).selection).toBeNull();
  });

  it("R164: a toggle that takes the selection away hides it; to close it or to choose something else does not", () => {
    const hides = (state: ScreenState, action: ScreenAction) => hidesSelected(state, after(state, action));
    const on = (selection: Selection | null): ScreenState => ({ ...start, showOther: true, showDetached: true, selection });
    expect(hides(on(stepOf(15)), show("other", false))).toBe(true);
    expect(hides(on(stepOf(20)), show("detached", false))).toBe(true);
    expect(hides(on(stepOf(15)), select(null))).toBe(false);
    expect(hides(on(stepOf(15)), select(stepOf(13)))).toBe(false);
    expect(hides(on(stepOf(15)), show("detached", false))).toBe(false);
    expect(hides(on(null), show("other", false))).toBe(false);
  });

  it("R156: a selection that stays on the screen stays selected", () => {
    const both = { ...start, showOther: true, showDetached: true };
    for (const selection of [stepOf(13), wireOf("3>4"), activityOf(1)]) {
      expect(after({ ...both, selection }, show("other", false), show("detached", false))).toEqual({ ...start, selection });
    }
    expect(after({ ...both, selection: stepOf(15) }, show("detached", false)).selection).toEqual(stepOf(15));
    for (const stepId of [13, 15]) expect(after(start, select(stepOf(stepId)), show("other", true)).selection).toEqual(stepOf(stepId));
  });
});

describe("R244: the panel opened to the full", () => {
  const full: ScreenAction = { kind: "full", full: true };

  it("R244: only a panel can be, and it goes back to its place", () => {
    expect(after(start, full).full).toBe(false);
    const open = after(start, select(stepOf(13)), full);
    expect(open).toMatchObject({ selection: stepOf(13), full: true });
    expect(after(open, { kind: "full", full: false })).toMatchObject({ selection: stepOf(13), full: false });
  });

  it("R244: it stays when something else is selected, also when a group or a toggle changes", () => {
    const open = after(start, select(stepOf(13)), full);
    for (const actions of [[select(stepOf(8))], [select(wireOf("3>4"))], [select(activityOf(1))], [{ kind: "toggleGroup", groupId: 4 }], [{ kind: "showScope", scope: "other", show: true }]] as ScreenAction[][]) expect(after(open, ...actions).full).toBe(true);
  });

  it("R244: it goes with the panel: a panel that opens later stands in its place", () => {
    const open = after(start, select(stepOf(15)), full);
    for (const close of [select(null), { kind: "showScope", scope: "other", show: false } as const]) {
      expect(after(open, close)).toMatchObject({ selection: null, full: false });
      expect(after(open, close, select(stepOf(13))).full).toBe(false);
    }
  });
});
