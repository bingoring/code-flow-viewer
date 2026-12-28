import { describe, it, expect } from "vitest";
import { revealViewport, startViewport } from "../../src/web/flow/camera";
import { cardHeight, childBox, layoutFlow, MARK_SIZE, markPoint } from "../../src/web/flow/layout";
import { buildFlowModel, layoutOf, visibleFlow, type FlowModel } from "../../src/web/flow/model";
import { edgeParts, PART_HEAD } from "../../src/web/flow/parts";
import { firstView, focusTarget, selectionBox, viewAfterResize, viewShowing, type Look } from "../../src/web/flow/useCamera";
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

describe("R441: the first view of a flow of several parts", () => {
  /** 1 to 8 in one part and 11, 12 in another. */
  const sceneWith = (error?: number) => {
    const steps = [1, 2, 3, 4, 5, 6, 7, 8, 11, 12].map((id) => step(id, id > 10 ? "b" : `a${id % 4}`, { error: id === error }));
    const model = buildFlowModel(flowGraph({ steps, links: [...[1, 2, 3, 4, 5, 6, 7].map((n) => link(n, n + 1)), link(11, 12)], entries: [entry(1, "other"), entry(11, "other")] }), null);
    const openGroups = new Set<number>();
    return { model, openGroups, layout: layoutOf(model, { openGroups, showOther: false, showDetached: false }) };
  };
  const low = { width: 960, height: 300 };
  const topOf = (scene: ReturnType<typeof sceneWith>, part: number, view: { y: number; zoom: number }) => scene.layout.parts[part]!.y * view.zoom + view.y;

  it("R441: without an error step the title of the first part is at the top", () => {
    const scene = sceneWith();
    const view = firstView(scene, low);
    expect(scene.layout.parts).toHaveLength(2);
    expect(topOf(scene, 0, view)).toBeCloseTo(8, 9);
  });

  it("R441: an error step in the second part shows with the title of that part", () => {
    for (const s of [low, { width: 390, height: 300 }]) {
      const scene = sceneWith(12);
      const view = firstView(scene, s);
      expect(topOf(scene, 1, view)).toBeGreaterThanOrEqual(8 - 1e-9);
      expect((scene.layout.parts[1]!.y + PART_HEAD) * view.zoom + view.y).toBeLessThanOrEqual(s.height - 24);
      const card = scene.layout.boxes.get(12)!;
      expect(revealViewport(card, view, s)).toBeNull();
    }
  });

  it("R441, R443: the room for the button at the lower edge does not push the title away", () => {
    // The first card is that of the second entry, under a lane with its trigger. The first entry is a part below.
    const nightly = { kind: "schedule" as const, name: "매일 새벽 예약 실행", line: null };
    const model = buildFlowModel(flowGraph({ steps: [step(1, "a"), step(2, "a")], links: [], entries: [entry(1, "other", nightly), entry(2, "other")] }), null);
    const openGroups = new Set<number>();
    const scene = { model, openGroups, layout: layoutOf(model, { openGroups, showOther: false, showDetached: false }) };
    const card = scene.layout.boxes.get(1)!;
    const edges: unknown[] = [];
    const tops = [300, 260, 240, 220, 200].map((height) => {
      const view = firstView(scene, { width: 960, height });
      const top = topOf(scene, 0, view);
      edges.push(edgeParts(scene.layout.parts, view, { width: 960, height }).below);
      // Never higher than the card needs for the margin, and at its place whenever both fit.
      const needed = height - 24 - (card.y + card.height - scene.layout.parts[0]!.y) * view.zoom;
      expect(top, `${height}px`).toBeCloseTo(Math.min(8, needed), 9);
      return top;
    });
    expect(edges).toEqual([null, 1, 1, 1, 1]);
    expect(tops.map((top) => top > 7.9)).toEqual([true, true, true, false, false]);
  });

  it("R441: without room for both the step wins", () => {
    const scene = sceneWith(8);
    const tiny = { width: 960, height: 120 };
    const view = firstView(scene, tiny);
    expect(revealViewport(scene.layout.boxes.get(8)!, view, tiny)).toBeNull();
    expect(topOf(scene, 0, view)).toBeLessThan(0);
  });
});

describe("R443: a flow of several parts after the canvas got another size", () => {
  it("R443: the focused card keeps clear of the button at the lower edge, which leads to the next part", () => {
    const steps = [1, 2, 11, 12].map((id) => step(id, id > 10 ? "b" : `a${id}`));
    const model = buildFlowModel(flowGraph({ steps, links: [link(1, 2), link(11, 12)], entries: [entry(1, "other"), entry(11, "other")] }), null);
    const openGroups = new Set<number>();
    const layout = layoutOf(model, { openGroups, showOther: false, showDetached: false });
    const card = layout.boxes.get(2)!;
    const low = { width: 960, height: 200 };
    const now = { x: 24, y: 36, zoom: 1 };
    expect(card.y + card.height + now.y).toBeGreaterThan(low.height);
    const to = viewAfterResize({ scene: { model, layout, openGroups }, selection: null, focusKey: "card:2", acted: true, now }, low)!;
    expect(card.y + card.height + to.y).toBe(low.height - 52);
  });
});

describe("R163: showing a box while the view may be sliding", () => {
  const box = { x: 0, y: 0, width: 184, height: 64 };

  it("R163: a box outside comes in, as revealViewport says", () => {
    const now = { x: -72, y: 100, zoom: 1 };
    expect(viewShowing([box], now, size, [])).toEqual(revealViewport(box, now, size));
    expect(viewShowing([box], now, size, [])).toEqual({ x: 24, y: 100, zoom: 1 });
  });

  it("R163: for a box that is inside right now the view is told to stay, so that a running slide does not carry it out", () => {
    const now = { x: 60, y: 100, zoom: 1 };
    expect(viewShowing([box], now, size, [])).toEqual(now);
  });

  it("R163: two boxes both come in where they have room, and without it the last one does", () => {
    const now = { x: 60, y: 100, zoom: 1 };
    const below = (y: number) => ({ ...box, y });
    expect(viewShowing([below(680), box], now, size, [])).toEqual({ x: 60, y: 32, zoom: 1 });
    expect(viewShowing([below(900), box], now, size, [])).toEqual({ x: 60, y: 24, zoom: 1 });
    expect(viewShowing([box, below(900)], now, size, [])).toEqual({ x: 60, y: -188, zoom: 1 });
  });

  it("R163: a canvas without a size is left alone", () => {
    expect(viewShowing([box], { x: -72, y: 100, zoom: 1 }, { width: 0, height: 800 }, [])).toBeNull();
    expect(viewShowing([box], { x: -72, y: 100, zoom: 1 }, { width: 1440, height: 0 }, [])).toBeNull();
  });
});

describe("R163: the view after the canvas got another size", () => {
  const wide = firstView(closed, size);
  const small = { width: 700, height: 440 };
  const look = (o: Partial<Look> = {}): Look => ({ scene: closed, selection: null, focusKey: null, acted: true, now: wide, ...o });
  const showing = (stepId: number) => viewShowing([selectionBox({ kind: "step", stepId }, closed)!], wide, small, []);

  it("R163: the first view is taken at the first size that is not zero", () => {
    const none = look({ acted: false, now: null });
    expect(viewAfterResize(none, { width: 0, height: 0 })).toBeNull();
    expect(viewAfterResize(none, { width: 1440, height: 0 })).toBeNull();
    expect(viewAfterResize(none, size)).toEqual(wide);
  });

  it("R163: it is taken again at every size until the user acts", () => {
    const at300 = look({ acted: false, now: firstView(closed, { width: 300, height: 800 }) });
    expect(viewAfterResize(at300, size)).toEqual(wide);
    expect(viewAfterResize(look({ ...at300, acted: true }), size)).toBeNull();
  });

  it("R163: after that a resize brings the selected step in", () => {
    expect(viewAfterResize(look({ selection: { kind: "step", stepId: 13 } }), small)).toEqual(showing(13));
    expect(showing(13)).not.toEqual(wide);
  });

  it("R163: the element with the keyboard focus comes before the selection", () => {
    const both = look({ focusKey: "card:13", selection: { kind: "step", stepId: 1 } });
    expect(viewAfterResize(both, small)).toEqual(showing(13));
    expect(viewAfterResize(look({ focusKey: "card:13" }), small)).toEqual(showing(13));
  });

  it("R163: a hidden canvas moves nothing, and neither does an activity", () => {
    expect(viewAfterResize(look({ focusKey: "card:13" }), { width: 0, height: 0 })).toBeNull();
    expect(viewAfterResize(look({ selection: { kind: "activity", seq: 1 } }), small)).toBeNull();
  });

  describe("R163: an activity is selected, which is not on the diagram", () => {
    const activity = { kind: "activity", seq: 1 } as const;
    const low = { width: 520, height: 228 };
    const card = (scene: typeof closed, id: number) => scene.layout.boxes.get(id)!;
    /** A view that has the top left corner of the canvas at this point of the flow. */
    const from = (x: number, y: number) => ({ x: -x, y: -y, zoom: 1 });
    /** Below every card. */
    const nowhere = from(0, closed.layout.bounds.y + closed.layout.bounds.height + 1);

    it("R163: without any card in view the error step comes in, by as much as it needs", () => {
      const to = viewAfterResize(look({ selection: activity, now: nowhere }), low);
      expect(to).toEqual(revealViewport(card(closed, 13), nowhere, low));
      expect(to).not.toBeNull();
    });

    it("R163: the error step of an opened group is its line", () => {
      const steps = [step(1), group(2, 1), ...Array.from({ length: 12 }, (_, i) => child(3 + i, 2, i, "r", { error: i === 11 }))];
      const scene = sceneOf(buildFlowModel(flowGraph({ steps, links: [], entries: [entry(1, "main")] }), null), [2]);
      const away = from(0, 5000);
      expect(viewAfterResize(look({ scene, selection: activity, now: away }), low)).toEqual(revealViewport(childBox(card(scene, 2), 11), away, low));
    });

    it("R163: without an error step the first card comes in", () => {
      const flow = flowGraph({ steps: [step(1), step(2), step(3)], links: [link(1, 2), link(2, 3)], entries: [entry(1, "main")] });
      const scene = sceneOf(buildFlowModel(flow, null));
      const away = from(5000, 0);
      expect(viewAfterResize(look({ scene, selection: activity, now: away }), low)).toEqual(revealViewport(card(scene, 1), away, low));
    });

    it("R163: one card in view is enough to move nothing, even a corner of it, at every edge", () => {
      const last = card(closed, 13);
      const first = card(closed, 1);
      const corners = [
        from(last.x + last.width - 1, last.y + last.height - 1),
        from(first.x + 1 - low.width, first.y + 1 - low.height),
      ];
      for (const now of corners) expect(viewAfterResize(look({ selection: activity, now }), low)).toBeNull();
      // A step further and it is gone. No other card is near these two corners.
      const beyond = [from(last.x + last.width, last.y + last.height - 1), from(first.x - low.width, first.y + 1 - low.height)];
      for (const now of beyond) expect(viewAfterResize(look({ selection: activity, now }), low)).toEqual(revealViewport(last, now, low));
    });

    it("R163: the zoom counts", () => {
      // Right of the canvas at 100%, inside it at 50%.
      const first = card(closed, 1);
      const at = (zoom: number) => ({ x: 600 - first.x, y: -first.y * zoom, zoom });
      expect(viewAfterResize(look({ selection: activity, now: at(1) }), low)).not.toBeNull();
      expect(viewAfterResize(look({ selection: activity, now: { ...at(0.5), x: 500 - first.x * 0.5 } }), low)).toBeNull();
    });

    it("R163: with nothing selected the view stays where the user has moved it", () => {
      expect(viewAfterResize(look({ now: nowhere }), low)).toBeNull();
    });
  });
});
