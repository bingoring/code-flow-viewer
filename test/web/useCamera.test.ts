import { describe, it, expect } from "vitest";
import { revealViewport, startViewport } from "../../src/web/flow/camera";
import { cardHeight, childBox, layoutFlow, MARK_SIZE, markPoint } from "../../src/web/flow/layout";
import { buildFlowModel, visibleFlow, type FlowModel } from "../../src/web/flow/model";
import { firstView, focusTarget, selectionBox } from "../../src/web/flow/useCamera";
import { child, entry, flowGraph, group, link, shopGraph, step } from "../helpers/flowGraph";

const sceneOf = (model: FlowModel, open: number[] = []) => {
  const openGroups = new Set(open);
  const { cards, wires } = visibleFlow(model, { showOther: false, showDetached: false });
  return { model, openGroups, layout: layoutFlow(model.lanes, cards.map((c) => ({ id: c.id, lane: c.lane, scope: c.scope, height: cardHeight(c.children.length, openGroups.has(c.id)) })), wires) };
};
const shop = buildFlowModel(shopGraph(), null);
const closed = sceneOf(shop);
const opened = sceneOf(shop, [4]);
const size = { width: 1440, height: 800 };

describe("R163: the box of what is selected", () => {
  it("R163: a step is its card, a group its whole card", () => {
    expect(selectionBox({ kind: "step", stepId: 13 }, closed)).toEqual(closed.layout.boxes.get(13));
    expect(selectionBox({ kind: "step", stepId: 4 }, opened)).toEqual(opened.layout.boxes.get(4));
  });

  it("R163: a child step is its own line of an opened group, the card of a closed one", () => {
    expect(selectionBox({ kind: "step", stepId: 7 }, opened)).toEqual(childBox(opened.layout.boxes.get(4)!, 2));
    expect(selectionBox({ kind: "step", stepId: 7 }, closed)).toEqual(closed.layout.boxes.get(4));
  });

  it("R163: a link is the place of its mark", () => {
    const [x, y] = markPoint(closed.layout, closed.layout.routes.find((r) => r.from === 3 && r.to === 4)!);
    expect(selectionBox({ kind: "wire", wireId: "3>4" }, closed)).toEqual({ x: x - 12, y: y - 12, width: MARK_SIZE, height: MARK_SIZE });
  });

  it("R163: nothing to show for an activity, a hidden step or a hidden link", () => {
    expect(selectionBox({ kind: "activity", seq: 1 }, closed)).toBeNull();
    expect(selectionBox({ kind: "step", stepId: 15 }, closed)).toBeNull();
    expect(selectionBox({ kind: "wire", wireId: "15>16" }, closed)).toBeNull();
  });
});

describe("R163: what a focused element stands for", () => {
  it("R163: the key of a card, a child line and a mark", () => {
    expect(focusTarget("card:13")).toEqual({ kind: "step", stepId: 13 });
    expect(focusTarget("child:7")).toEqual({ kind: "step", stepId: 7 });
    expect(focusTarget("wire:3>4")).toEqual({ kind: "wire", wireId: "3>4" });
  });
});

describe("R163: the first view of a flow", () => {
  const placed = (scene: ReturnType<typeof sceneOf>, cardId: number, stepId: number, s = size) => {
    const start = startViewport(scene.layout.bounds, scene.layout.boxes.get(cardId)!, s);
    return revealViewport(selectionBox({ kind: "step", stepId }, scene)!, start, s) ?? start;
  };

  it("R163: the error step, brought inside the margins", () => {
    const narrow = { width: 320, height: 500 };
    expect(firstView(closed, narrow)).toEqual(placed(closed, 13, 13, narrow));
    expect(firstView(closed, size)).toEqual(placed(closed, 13, 13));
  });

  it("R163: without an error step the first card", () => {
    const flow = flowGraph({ steps: [step(1), step(2), step(3)], links: [link(1, 2), link(2, 3)], entries: [entry(1, "main")] });
    const scene = sceneOf(buildFlowModel(flow, null));
    const narrow = { width: 320, height: 500 };
    expect(firstView(scene, narrow)).toEqual(placed(scene, 1, 1, narrow));
  });

  it("R163: an error step inside an opened group is its line", () => {
    const steps = [step(1), group(2, 1), ...Array.from({ length: 12 }, (_, i) => child(3 + i, 2, i, "r", { error: i === 11 }))];
    const flow = flowGraph({ steps, links: [], entries: [entry(1, "main")] });
    const low = { width: 400, height: 300 };
    const scene = sceneOf(buildFlowModel(flow, null), [2]);
    expect(firstView(scene, low)).toEqual(placed(scene, 2, 14, low));
  });
});
