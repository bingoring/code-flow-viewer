import { describe, it, expect } from "vitest";
import { clampWidth, keyWidth, PanelDrag, pressedWidth, usualWidth, widest } from "../../src/web/flow/panelWidth";

const room = { grid: 1440, rem: 16 };

describe("R241: how wide the panel can be", () => {
  it("R241: 24rem at first, at least 20rem, and 20rem are left to the diagram", () => {
    expect(usualWidth(room)).toBe(384);
    expect(clampWidth(100, room)).toBe(320);
    expect(clampWidth(500.4, room)).toBe(500);
    expect(clampWidth(5000, room)).toBe(1120);
    expect(widest(room)).toBe(1120);
  });

  it("R241: the limits follow the size of the text", () => {
    expect([clampWidth(0, { grid: 1440, rem: 20 }), usualWidth({ grid: 1440, rem: 20 }), widest({ grid: 1440, rem: 20 })]).toEqual([400, 480, 1040]);
  });

  it("R241: without room for both the panel keeps its 20rem", () => {
    expect(clampWidth(500, { grid: 500, rem: 16 })).toBe(320);
  });
});

describe("R242: the ways to set it beside dragging", () => {
  it("R242: a press goes from a wide panel to the usual width and from there to half of the screen", () => {
    expect(pressedWidth(600, room)).toBe(384);
    expect(pressedWidth(385, room)).toBe(384);
    expect(pressedWidth(384, room)).toBe(720);
    expect(pressedWidth(320, room)).toBe(720);
  });

  it("R242: the arrows move the edge by 16px, Home and End go to the ends", () => {
    expect(keyWidth("ArrowLeft", 384, room)).toBe(400);
    expect(keyWidth("ArrowRight", 384, room)).toBe(368);
    expect(keyWidth("ArrowRight", 325, room)).toBe(320);
    expect(keyWidth("ArrowLeft", 1110, room)).toBe(1120);
    expect(keyWidth("Home", 700, room)).toBe(320);
    expect(keyWidth("End", 700, room)).toBe(1120);
  });

  it("R242: other keys do nothing to it", () => {
    for (const key of ["ArrowUp", "ArrowDown", "Enter", " ", "Escape", "Tab"]) expect(keyWidth(key, 384, room)).toBeNull();
  });
});

describe("R242: a drag of the handle", () => {
  it("R242: the edge follows the pointer, to the left for a wider panel, and stays where it is let go", () => {
    const drag = new PanelDrag(1056, 384, room);
    expect(drag.move(956)).toBe(484);
    expect(drag.move(1000)).toBe(440);
    expect(drag.release()).toBe(440);
  });

  it("R242: it stops at the limits and comes back from there with the pointer", () => {
    const drag = new PanelDrag(1056, 384, room);
    expect(drag.move(0)).toBe(1120);
    expect(drag.move(1400)).toBe(320);
    expect(drag.move(1056)).toBe(384);
    expect(drag.release()).toBe(384);
  });

  it("R242: a pointer that trembles by 3px has pressed it, and the panel does not tremble with it", () => {
    const drag = new PanelDrag(1056, 384, room);
    expect([drag.move(1053), drag.move(1059)]).toEqual([384, 384]);
    expect(drag.release()).toBe(720);
  });

  it("R242: a drag that comes back to where it began is no press", () => {
    const drag = new PanelDrag(1056, 384, room);
    drag.move(1040);
    drag.move(1056);
    expect(drag.release()).toBe(384);
  });

  it("R242: before the release the width is the one under the pointer, which a drag that is broken off leaves as it is", () => {
    const drag = new PanelDrag(1056, 384, room);
    expect(drag.width).toBe(384);
    drag.move(956);
    expect(drag.width).toBe(484);
  });
});
