import { describe, it, expect } from "vitest";
import { isInView, MARGIN, MARGIN_RIGHT, revealViewport, startViewport, type Size, type Viewport } from "../../src/web/flow/camera";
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
const boxAt = (x: number, y: number): Box => ({ x, y, width: 184, height: 64, col: 0, row: 0 });

/** Screen position of a box under a viewport. */
const onScreen = (box: { x: number; y: number; width: number; height: number }, v: Viewport) => ({
  left: box.x * v.zoom + v.x,
  top: box.y * v.zoom + v.y,
  right: (box.x + box.width) * v.zoom + v.x,
  bottom: (box.y + box.height) * v.zoom + v.y,
});

describe("R163: first view", () => {
  it("R163: the whole flow at 70% or more when it fits: from the left margin, centered vertically", () => {
    const size: Size = { width: 1440, height: 700 };
    const v = startViewport(bounds, errorBox, size);
    expect(v.zoom).toBeCloseTo((1440 - MARGIN - MARGIN_RIGHT) / bounds.width, 10);
    expect(v.zoom).toBeGreaterThanOrEqual(0.7);
    const flow = onScreen(bounds, v);
    expect(flow.left).toBeCloseTo(MARGIN, 10);
    expect(flow.right).toBeLessThanOrEqual(1440 - MARGIN_RIGHT + 1e-9);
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

  it("R163: a flow taller than the screen centers the focus card vertically, a short one is centered whole", () => {
    const tall: Size = { width: 960, height: 200 };
    const v = startViewport(bounds, errorBox, tall);
    const card = onScreen(errorBox, v);
    expect(v.zoom).toBe(0.7);
    expect((card.top + card.bottom) / 2).toBeCloseTo(100, 6);
    const high = startViewport(bounds, errorBox, { width: 960, height: 2000 });
    expect(onScreen(bounds, high).top + onScreen(bounds, high).bottom).toBeCloseTo(2000, 6);
  });

  it("R441: a flow of several parts that is taller than the canvas leaves no more room free above and below it than 8 and 24px", () => {
    const tall = { x: 0, y: -48, width: 600, height: 1200 };
    const size: Size = { width: 960, height: 500 };
    const [first, middle, last] = [40, 500, 1070].map((y) => onScreen(tall, startViewport(tall, boxAt(0, y), size, true)));
    expect(first!.top).toBeCloseTo(8, 9);
    expect(last!.bottom).toBeCloseTo(500 - MARGIN, 9);
    // In between the focus card is in the middle, as in a flow in one piece.
    expect(middle).toEqual(onScreen(tall, startViewport(tall, boxAt(0, 500), size)));
    expect(onScreen(tall, startViewport(tall, boxAt(0, 40), size)).top).toBeGreaterThan(8);
  });

  it("R441: one that fits is centered all the same", () => {
    const low = { x: 0, y: -48, width: 600, height: 400 };
    for (const size of [{ width: 1440, height: 700 }, { width: 400, height: 700 }]) expect(startViewport(low, boxAt(0, 40), size, true)).toEqual(startViewport(low, boxAt(0, 40), size));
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
        // Right after a reveal nothing is left to move: a second call is no move, not a move by rounding.
        expect(revealViewport(errorBox, v, size)).toBeNull();
      });
    }
  }

  it("R163: a second reveal right after a reveal is no move, for sizes and cards of every kind", () => {
    for (let width = 300; width <= 1500; width += 17) {
      for (let height = 200; height <= 900; height += 23) {
        const size: Size = { width, height };
        const start = startViewport(bounds, errorBox, size);
        for (const [id, box] of boxes) {
          const first = revealViewport(box, start, size);
          if (first) expect([width, height, id, revealViewport(box, first, size)]).toEqual([width, height, id, null]);
        }
      }
    }
  });
});

describe("R163: first view, exact values", () => {
  const flow = (x: number, width: number, height: number) => ({ x, y: 0, width, height });

  it("R163: a small flow that fits stays at 100%, from the left margin and centered vertically", () => {
    const small = flow(0, 500, 200);
    const v = startViewport(small, null, { width: 1440, height: 700 });
    expect(v).toEqual({ x: MARGIN, y: 250, zoom: 1 });
  });

  it("R163: a flow too wide for the screen but not too tall is shown at (height - 24) / its height when that is above 70%", () => {
    const wide = flow(0, 3000, 800);
    const v = startViewport(wide, boxAt(2000, 300), { width: 960, height: 700 });
    expect(v.zoom).toBeCloseTo((700 - MARGIN) / 800, 10);
  });

  it("R163: a flow that starts left of 0 (cards added on the left) still starts at the left margin", () => {
    const v = startViewport(flow(-300, 900, 400), null, { width: 1440, height: 700 });
    expect(onScreen(flow(-300, 900, 400), v).left).toBeCloseTo(MARGIN, 10);
    expect(v.x).toBeCloseTo(MARGIN + 300, 10);
  });

  it("R163: without a focus card a flow taller than the screen is centered whole", () => {
    const tall = flow(0, 3000, 2000);
    const v = startViewport(tall, null, { width: 960, height: 500 });
    expect(v.zoom).toBe(0.7);
    expect(v.y).toBeCloseTo((500 - 2000 * 0.7) / 2, 10);
  });

  it("R163: a flow that fits only because of its height limit is drawn whole and centered (rounding must not push it out)", () => {
    // 300 * ((241 - 24) / 300) is a rounding step above 241 - 24.
    const limited = flow(0, 400, 300);
    const v = startViewport(limited, boxAt(0, 0), { width: 960, height: 241 });
    const screen = onScreen(limited, v);
    expect(v.zoom).toBeCloseTo((241 - MARGIN) / 300, 10);
    expect(screen.top + screen.bottom).toBeCloseTo(241, 9);
    expect(screen.top).toBeGreaterThan(0);
  });

  it("R163: when the whole shop fits, revealing any card moves nothing sideways", () => {
    const size: Size = { width: 1440, height: 700 };
    const v = startViewport(bounds, errorBox, size);
    for (const [id, box] of boxes) expect([id, revealViewport(box, v, size)?.x ?? v.x]).toEqual([id, v.x]);
  });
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

describe("R163: whether a card is in view", () => {
  // At 50% it is 100 by 40 on a canvas of 400 by 300.
  const box = { x: 1000, y: 600, width: 200, height: 80 };
  const at = (left: number, top: number) => isInView(box, { x: left - 500, y: top - 300, zoom: 0.5 }, { width: 400, height: 300 });

  it.each([
    ["left", [-99, 100], [-100, 100]],
    ["right", [399, 100], [400, 100]],
    ["top", [100, -39], [100, -40]],
    ["bottom", [100, 299], [100, 300]],
  ] as const)("R163: at the %s edge one pixel of it is enough", (_edge, [inX, inY], [outX, outY]) => {
    expect(at(inX, inY)).toBe(true);
    expect(at(outX, outY)).toBe(false);
  });
});
