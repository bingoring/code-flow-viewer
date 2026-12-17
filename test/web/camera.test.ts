import { describe, it, expect } from "vitest";
import { MARGIN, MARGIN_RIGHT, revealViewport, startViewport, type Size, type Viewport } from "../../src/web/flow/camera";
import { cardHeight, layoutFlow, type Box, type LayoutCard, type LayoutWire } from "../../src/web/flow/layout";
import { buildFlowModel } from "../../src/web/flow/model";
import { shopGraph } from "../helpers/flowGraph";

const model = buildFlowModel(shopGraph(), null);
const cards = model.cards.filter((c) => c.scope === "main").map((c): LayoutCard => ({ id: c.id, lane: c.lane, scope: c.scope, height: cardHeight(c.children.length, false) }));
const ids = new Set(cards.map((c) => c.id));
const wires = model.wires.filter((w) => ids.has(w.from) && ids.has(w.to)).map((w): LayoutWire => ({ from: w.from, to: w.to, confirmed: w.confirmed }));
const { bounds, boxes } = layoutFlow(model.lanes, cards, wires);
/** The error step of the shop (13) is the last card of the worker lane. */
const errorBox = boxes.get(13)!;

/** Screen position of a box under a viewport. */
const onScreen = (box: { x: number; y: number; width: number; height: number }, v: Viewport) => ({
  left: box.x * v.zoom + v.x,
  top: box.y * v.zoom + v.y,
  right: (box.x + box.width) * v.zoom + v.x,
  bottom: (box.y + box.height) * v.zoom + v.y,
});

describe("R163: first view", () => {
  it("R163: the whole flow at 70% or more when it fits: from the left margin, centered across", () => {
    const size: Size = { width: 1440, height: 700 };
    const v = startViewport(bounds, errorBox, size);
    expect(v.zoom).toBeCloseTo((1440 - 48) / bounds.width, 10);
    expect(v.zoom).toBeGreaterThanOrEqual(0.7);
    const flow = onScreen(bounds, v);
    expect(flow.left).toBeCloseTo(MARGIN, 10);
    expect(flow.right).toBeLessThanOrEqual(1440 - MARGIN + 1e-9);
    expect(flow.top + flow.bottom).toBeCloseTo(700, 10);
  });

  it("R163: a flow that does not fit shows the error card at 70% or more, its middle at 72% of the width, the flow starting at or left of the margin", () => {
    const size: Size = { width: 960, height: 700 };
    const v = startViewport(bounds, errorBox, size);
    const card = onScreen(errorBox, v);
    expect(v.zoom).toBeGreaterThanOrEqual(0.7);
    expect((card.left + card.right) / 2).toBeCloseTo(0.72 * 960, 6);
    expect(onScreen(bounds, v).left).toBeLessThanOrEqual(MARGIN);
    expect(card.left).toBeGreaterThanOrEqual(0);
    expect(card.right).toBeLessThanOrEqual(960);
  });

  it("R163: a card near the left edge keeps the flow's left edge at the margin instead of leaving a gap", () => {
    const first = boxes.get(1)!;
    const v = startViewport(bounds, first, { width: 960, height: 700 });
    expect(onScreen(bounds, v).left).toBeCloseTo(MARGIN, 10);
  });

  it("R163: a flow taller than the screen centers the focus card across, a short one is centered whole", () => {
    const tall: Size = { width: 960, height: 200 };
    const v = startViewport(bounds, errorBox, tall);
    const card = onScreen(errorBox, v);
    expect(v.zoom).toBe(0.7);
    expect((card.top + card.bottom) / 2).toBeCloseTo(100, 6);
    const high = startViewport(bounds, errorBox, { width: 960, height: 2000 });
    expect(onScreen(bounds, high).top + onScreen(bounds, high).bottom).toBeCloseTo(2000, 6);
  });

  it("R163: without a focus card the flow starts at the left margin", () => {
    const v = startViewport(bounds, null, { width: 960, height: 700 });
    expect(onScreen(bounds, v).left).toBeCloseTo(MARGIN, 10);
  });

  for (const height of [265, 700]) {
    for (const width of [320, 360, 420, 520, 576, 960, 1440]) {
      it(`R163: ${width}x${height}: after the reveal the error card is inside the margins (24px left, 64px right)`, () => {
        const size: Size = { width, height };
        const start = startViewport(bounds, errorBox, size);
        const v = revealViewport(errorBox, start, size) ?? start;
        const card = onScreen(errorBox, v);
        expect(v.zoom).toBe(start.zoom);
        expect(card.left).toBeGreaterThanOrEqual(MARGIN - 1e-9);
        expect(card.right).toBeLessThanOrEqual(width - MARGIN_RIGHT + 1e-9);
        expect(card.top).toBeGreaterThanOrEqual(MARGIN - 1e-9);
        expect(card.bottom).toBeLessThanOrEqual(height - MARGIN + 1e-9);
      });
    }
  }
});

describe("R163: bringing a box into view", () => {
  const size: Size = { width: 800, height: 600 };
  const view: Viewport = { x: 100, y: 50, zoom: 2 };
  // Inside the margins on screen: x from 24 to 736, y from 24 to 576, so in flow coordinates x 0..318 and y 0..263.
  const box = (x: number, y: number, width = 100, height = 50) => ({ x, y, width, height });

  it("R163: a box inside the margins needs no move", () => {
    expect(revealViewport(box(10, 10), view, size)).toBeNull();
    expect(revealViewport(box(0, 0, 318, 263), view, size)).toBeNull();
  });

  it("R163: a box past a side moves the view by just what is missing, in each of the four directions", () => {
    // Left: screen left = 100 + 2 * (-40) = 20, 4px short of 24.
    expect(revealViewport(box(-40, 10), view, size)).toEqual({ ...view, x: 104 });
    // Right: screen right = 100 + 2 * (300 + 100) = 900, 164 past 736.
    expect(revealViewport(box(300, 10), view, size)).toEqual({ ...view, x: 100 - 164 });
    // Top: screen top = 50 + 2 * (-30) = -10, 34 short of 24.
    expect(revealViewport(box(10, -30), view, size)).toEqual({ ...view, y: 50 + 34 });
    // Bottom: screen bottom = 50 + 2 * (260 + 50) = 670, 94 past 576.
    expect(revealViewport(box(10, 260), view, size)).toEqual({ ...view, y: 50 - 94 });
  });

  it("R163: both axes move together and the zoom stays", () => {
    const v = revealViewport(box(300, 260), view, size)!;
    expect([v.x, v.y, v.zoom]).toEqual([100 - 164, 50 - 94, 2]);
  });

  it("R163: a box wider or taller than the room is aligned to the left or top margin", () => {
    expect(revealViewport(box(10, 10, 400, 50), view, size)).toEqual({ ...view, x: MARGIN - 10 * 2 });
    expect(revealViewport(box(10, 10, 100, 400), view, size)).toEqual({ ...view, y: MARGIN - 10 * 2 });
  });
});
