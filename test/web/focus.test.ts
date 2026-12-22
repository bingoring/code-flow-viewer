import { describe, it, expect, vi } from "vitest";
import type { Selection } from "../../src/web/flow/FlowScreen";
import { closedBy, focusMove, keepFocus, leavesLegend, skipToTimeline } from "../../src/web/flow/focus";
import { buildFlowModel } from "../../src/web/flow/model";
import { child, entry, flowGraph, group, link, shopGraph, step } from "../helpers/flowGraph";

const stepOf = (stepId: number): Selection => ({ kind: "step", stepId });
const wireOf = (wireId: string): Selection => ({ kind: "wire", wireId });
const activityOf = (seq: number): Selection => ({ kind: "activity", seq });

const el = (tagName: string) => ({ tagName });
const BODY = el("BODY");

const shop = shopGraph();
const model = buildFlowModel(shop, null);
const move = (before: Selection | null, now: Selection | null, opener: string | null, focused: { tagName: string } | null = BODY) =>
  focusMove({ before, now, opener, focused, hidden: false }, shop, model);

describe("R164: what a key closes", () => {
  const press = (key: string, repeat = false) => ({ key, repeat });

  it("R164: Esc closes the legend first, and the panel when the legend is closed", () => {
    expect(closedBy(press("Escape"), true, false)).toBe("legend");
    expect(closedBy(press("Escape"), false, false)).toBe("panel");
  });

  it("R246: a panel opened to the full goes back to its place before it closes, and the legend over it goes first", () => {
    expect(closedBy(press("Escape"), true, true)).toBe("legend");
    expect(closedBy(press("Escape"), false, true)).toBe("full");
  });

  it("R164: a held Esc closes one thing, so what it repeats closes nothing", () => {
    for (const legendOpen of [true, false]) for (const full of [true, false]) expect(closedBy(press("Escape", true), legendOpen, full)).toBeNull();
  });

  it("R164: no other key closes anything", () => {
    for (const key of ["Enter", " ", "Tab", "Esc"]) expect(closedBy(press(key), true, true)).toBeNull();
  });
});

describe("R164: the focus when something is selected", () => {
  it("R164: from the diagram it goes to the title of the panel, also when another panel was open", () => {
    for (const before of [null, stepOf(8)]) {
      expect(move(before, stepOf(13), "card:13")).toEqual({ to: "panelTitle" });
      expect(move(before, stepOf(6), "child:6")).toEqual({ to: "panelTitle" });
      expect(move(before, wireOf("3>4"), "wire:3>4")).toEqual({ to: "panelTitle" });
    }
  });

  it("R164: from inside the panel too: that button is gone", () => {
    expect(move(stepOf(13), wireOf("12>13"), null)).toEqual({ to: "panelTitle" });
  });

  it("R164: from the timeline it stays on the item, which comes into sight", () => {
    expect(move(null, stepOf(13), "symptom", el("BUTTON"))).toEqual({ to: "opener", key: "symptom" });
    expect(move(stepOf(8), activityOf(1), "activity:1", el("BUTTON"))).toEqual({ to: "opener", key: "activity:1" });
  });

  it("R164: nothing happens before anything is selected", () => {
    expect(move(null, null, null)).toBeNull();
  });
});

describe("R164: the focus when the panel closes", () => {
  const keys = (selection: Selection, opener: string | null = null) => {
    const to = move(selection, null, opener);
    return to?.to === "firstOf" ? to.keys : to;
  };

  it("R164: it moves only when it was in the panel, which is gone, or on nothing of its own", () => {
    for (const focused of [BODY, el("MAIN"), null]) expect(move(stepOf(13), null, "card:13", focused)).toEqual({ to: "firstOf", keys: ["card:13", "card:13"] });
    for (const tag of ["BUTTON", "SUMMARY", "A", "H2"]) expect(move(stepOf(13), null, "card:13", el(tag))).toBeNull();
  });

  it("R164: opened from the diagram or the timeline, the element that was pressed comes first", () => {
    expect(keys(wireOf("3>4"), "wire:3>4")).toEqual(["wire:3>4", "wire:3>4", "card:4"]);
    expect(keys(stepOf(13), "symptom")).toEqual(["symptom", "card:13"]);
    expect(keys(stepOf(6), "activity:5")).toEqual(["activity:5", "child:6", "card:4"]);
    expect(keys(activityOf(1), "activity:1")).toEqual(["activity:1", "activity:1"]);
  });

  it("R164: chosen inside a panel, what stands for it; for a child also the card of its group, which may be closed", () => {
    expect(keys(stepOf(12))).toEqual(["card:12"]);
    expect(keys(stepOf(4))).toEqual(["card:4"]);
    expect(keys(stepOf(6))).toEqual(["child:6", "card:4"]);
    expect(keys(activityOf(1))).toEqual(["activity:1"]);
  });

  it("R164: a connection without a 「?」 has the card of the step it leads to", () => {
    expect(keys(wireOf("12>13"))).toEqual(["wire:12>13", "card:13"]);
    expect(keys(wireOf("16>10"))).toEqual(["wire:16>10", "card:10"]);
  });

  it("R164: one that leads to a child has its line and then its group, one with links to several children the group", () => {
    const flow = flowGraph({ steps: [step(1), group(2, 1), child(3, 2, 0), child(4, 2, 1)], links: [link(1, 4)], entries: [entry(1, "main")] });
    const of = (f: typeof flow) => focusMove({ before: wireOf("1>2"), now: null, opener: null, focused: BODY, hidden: false }, f, buildFlowModel(f, null));
    expect(of(flow)).toEqual({ to: "firstOf", keys: ["wire:1>2", "child:4", "card:2"] });
    expect(of({ ...flow, links: [link(1, 3), link(1, 4)] })).toEqual({ to: "firstOf", keys: ["wire:1>2", "card:2"] });
    expect(of({ ...flow, links: [] })).toEqual({ to: "firstOf", keys: ["wire:1>2", "card:2"] });
  });
});

describe("R164: the focus when a toggle hides what is selected", () => {
  const hide = (focused: { tagName: string } | null, opener: string | null = "card:14") => focusMove({ before: stepOf(14), now: null, opener, focused, hidden: true }, shop, model);

  it("R164: it stays where it is, also on <main>, where a press with the mouse puts it in Safari", () => {
    for (const tag of ["MAIN", "BUTTON", "SUMMARY", "A"]) expect(hide(el(tag))).toBeNull();
  });

  it("R164: only when it went away with the panel it goes to the title of the flow, not to a card that goes too", () => {
    for (const focused of [BODY, null]) for (const opener of ["card:14", null]) expect(hide(focused, opener)).toEqual({ to: "firstOf", keys: [] });
  });
});

describe("R164: the legend and the focus", () => {
  const [inside, outside] = [el("BUTTON"), el("BUTTON")];
  const legend = { contains: (other: { tagName: string }) => other === inside };

  it("R164: the focus on an element outside the legend leaves it", () => {
    expect(leavesLegend(legend, outside)).toBe(true);
    expect(leavesLegend(legend, inside)).toBe(false);
  });

  it("R164: the focus on <main> does not: a press on the texts of the legend puts it there", () => {
    for (const tag of ["MAIN", "BODY"]) expect(leavesLegend(legend, el(tag))).toBe(false);
  });
});

describe("R164: a press with the mouse", () => {
  /** An element as far as `closest` goes: the names of itself and what it is inside of. */
  const press = (...path: string[]) => {
    const preventDefault = vi.fn();
    keepFocus({ target: { closest: (selector: string) => selector.split(", ").find((s) => path.includes(s)) ?? null } as unknown as Element, preventDefault });
    return preventDefault.mock.calls.length;
  };

  it("R164: on an empty place it leaves the focus where it is, on a button or a link it does not interfere", () => {
    expect(press("div")).toBe(1);
    for (const tag of ["button", "a", "summary", "[tabindex='0']"]) expect(press("svg", tag)).toBe(0);
  });
});

describe("R164: skipping the diagram", () => {
  it("R164: the title of the timeline gets the focus", () => {
    const focus = vi.fn();
    skipToTimeline({ getElementById: (id) => (id === "timeline-title" ? ({ focus } as unknown as HTMLElement) : null) });
    expect(focus).toHaveBeenCalledOnce();
  });
});
