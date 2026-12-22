import { describe, it, expect } from "vitest";
import { DetailPanel } from "../../src/web/flow/DetailPanel";
import type { Selection } from "../../src/web/flow/FlowScreen";
import { shopGraph } from "../helpers/flowGraph";
import { drawPanel, panelProps } from "./drawPanel";

describe("R157: one panel for each selection", () => {
  // What was opened or is still being read in a panel is gone with it, and a new one starts at the top.
  const keyOf = (selection: Selection) => DetailPanel(panelProps(shopGraph(), selection)).key;

  it("R157: another selection is another panel, also another kind with the same number", () => {
    const keys = [keyOf({ kind: "step", stepId: 8 }), keyOf({ kind: "step", stepId: 9 }), keyOf({ kind: "activity", seq: 8 }), keyOf({ kind: "wire", wireId: "8>9" }), keyOf({ kind: "wire", wireId: "9>10" })];
    expect(keys).not.toContain(null);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("R157: the same selection keeps its panel", () => {
    expect(keyOf({ kind: "step", stepId: 8 })).toBe(keyOf({ kind: "step", stepId: 8 }));
  });
});

describe("R235: no 「·」 in a panel", () => {
  it("R235: of any step, line and activity of a flow", () => {
    const flow = shopGraph();
    const { model } = panelProps(flow, { kind: "activity", seq: 1 });
    const selections: Selection[] = [
      ...flow.steps.map((s): Selection => ({ kind: "step", stepId: s.id })),
      ...model.wires.map((w): Selection => ({ kind: "wire", wireId: w.id })),
      ...model.timeline.map((t): Selection => ({ kind: "activity", seq: t.seq })),
    ];
    for (const selection of selections) expect([selection, drawPanel(flow, selection)]).toEqual([selection, expect.not.stringContaining("·")]);
  });
});
