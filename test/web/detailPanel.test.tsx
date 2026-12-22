import { describe, it, expect } from "vitest";
import { Children, isValidElement, type ReactElement, type ReactNode } from "react";
import { DetailPanel } from "../../src/web/flow/DetailPanel";
import type { Selection } from "../../src/web/flow/FlowScreen";
import { shopGraph } from "../helpers/flowGraph";
import { textOf } from "../helpers/html";
import { drawPanel, panelProps } from "./drawPanel";

describe("R157: one panel for each selection", () => {
  // What was opened or is still being read in a panel is gone with it, and a new one starts at the top.
  // The key is that of the content: the box around it, which has the handle, stays (R247).
  const keyOf = (selection: Selection) => {
    const panel: ReactElement<{ children: ReactNode }> = DetailPanel(panelProps(shopGraph(), selection));
    expect(panel.key).toBeNull();
    return Children.toArray(panel.props.children).filter(isValidElement).at(-1)!.key;
  };

  it("R157: another selection is another panel, also another kind with the same number", () => {
    const keys = [keyOf({ kind: "step", stepId: 8 }), keyOf({ kind: "step", stepId: 9 }), keyOf({ kind: "activity", seq: 8 }), keyOf({ kind: "wire", wireId: "8>9" }), keyOf({ kind: "wire", wireId: "9>10" })];
    expect(keys).not.toContain(null);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("R157: the same selection keeps its panel", () => {
    expect(keyOf({ kind: "step", stepId: 8 })).toBe(keyOf({ kind: "step", stepId: 8 }));
  });
});

describe("R241, R244, R245: the box of the panel", () => {
  const flow = shopGraph();
  const selections: Selection[] = [{ kind: "step", stepId: 13 }, { kind: "step", stepId: 4 }, { kind: "wire", wireId: "3>4" }, { kind: "activity", seq: 1 }];

  it("R242, R247: every panel has the handle in front, a separator with a name that takes the focus; a full one has none", () => {
    for (const selection of selections) {
      expect(drawPanel(flow, selection)).toMatch(/^<aside class="panel"[^>]*><div class="panel-handle" role="separator" tabindex="0" aria-orientation="vertical" aria-label="세부 너비"/i);
      expect(drawPanel(flow, selection, { full: true })).not.toContain("separator");
    }
  });

  it("R245: every panel has the button to the full and back and the one that closes it, in this order", () => {
    for (const selection of selections) {
      const names = (full: boolean) => [...drawPanel(flow, selection, { full }).matchAll(/<button type="button" class="tool[^"]*"([^>]*)>(.*?)<\/button>/g)].map((m) => /aria-label="([^"]*)"/.exec(m[1]!)?.[1] ?? textOf(m[2]!));
      expect(names(false)).toEqual(["크게 보기", "세부 닫기"]);
      expect(names(true)).toEqual(["작게 보기", "세부 닫기"]);
    }
  });

  it("R245: the head stands before what scrolls, not in it", () => {
    for (const selection of selections) expect(drawPanel(flow, selection)).toMatch(/<\/header>(<div class="panel-reasons">.*?<\/div>)?<div class="panel-body">/);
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
