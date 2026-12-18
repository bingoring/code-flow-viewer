import { describe, it, expect } from "vitest";
import { DetailPanel } from "../../src/web/flow/DetailPanel";
import type { Selection } from "../../src/web/flow/FlowScreen";
import { shopGraph } from "../helpers/flowGraph";
import { panelProps } from "./drawPanel";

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
