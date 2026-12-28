// The places and sizes of R166 and what R167 tells without a color, read from the stylesheet: nothing here lays a page out.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../../src/web/flow/flow.css", import.meta.url), "utf8");

/** The declarations of the one rule with this selector, at the start of a line or inside the at-rule `within`. */
function rule(selector: string, within?: string): string[] {
  const block = within === undefined ? css : css.slice(css.indexOf(`${within} {`), css.indexOf("\n}", css.indexOf(`${within} {`)));
  const indent = within === undefined ? "" : "  ";
  const found = block.split(`\n${indent}${selector} {\n`);
  if (found.length !== 2) throw new Error(`${found.length - 1} rules ${selector}`);
  return found[1]!.slice(0, found[1]!.indexOf("}")).split(";").map((d) => d.trim()).filter(Boolean);
}

describe("R166: where the panel is and how large", () => {
  const WIDE = "@container screen (width >= 960px)";

  it("R166: the width is measured on the screen itself, and the grid that depends on it is inside", () => {
    expect(rule(".flow-screen")).toContain("container: screen / inline-size");
    // Named: the diagram and the panel are containers too, and what is inside would ask the nearest one.
    expect(css.match(/@container.*/g)).toEqual([`${WIDE} {`, "@container canvas (width < 640px) {", "@container panel (width < 30rem) {"]);
  });

  it("R443: on a narrow diagram a button at its edge leaves the room to the name of the part, and still tells of further ones", () => {
    expect(rule(".flow-canvas")).toContain("container: canvas / inline-size");
    expect(rule(".part-jump .part-note:not(.is-more)", "@container canvas (width < 640px)")).toEqual(["display: none"]);
  });

  it("R166, R241: from 960px on the panel is a column at the right, of 24rem or as wide as it was made, without the limit of a panel below", () => {
    expect(rule(".flow-grid:has(> .panel)", WIDE)).toContain("grid-template-columns: minmax(0, 1fr) clamp(20rem, var(--panel, 24rem), 100% - 20rem)");
    expect(rule(".flow-grid > .panel", WIDE)).toEqual(expect.arrayContaining(["grid-area: 2 / 2 / span 2", "max-height: none"]));
  });

  it("R242, R247: the handle is there from 960px on alone, 24px wide", () => {
    expect(rule(".panel-handle")).toEqual(["display: none"]);
    // The two are equally specific, so the later one counts.
    expect(css.indexOf("\n.panel-handle {")).toBeLessThan(css.indexOf(WIDE));
    expect(rule(".panel-handle", WIDE)).toEqual(expect.arrayContaining(["width: 24px", "touch-action: none"]));
  });

  it("R244: opened to the full the panel lies on the diagram and the timeline, which keep their places below it", () => {
    expect(rule(".flow-grid.is-full")).toEqual(["height: 100dvh"]);
    expect(rule(".flow-grid.is-full > .panel")).toEqual(expect.arrayContaining(["grid-area: 2 / 1 / span 2 / -1", "max-height: none"]));
    expect(rule(".is-full > :is(.flow-canvas, .flow-empty)")).toEqual(["grid-area: 2 / 1"]);
    expect(rule(".is-full > .timeline")).toEqual(["grid-area: 3 / 1"]);
  });

  it("R254: opened to the full, from 960px on, the code of a step has the wide column and the rest one of 17rem", () => {
    expect(rule(".is-full .panel-body:has(> .panel-code)", WIDE)).toContain("grid-template-columns: minmax(0, 1fr) 17rem");
    expect(rule(".is-full .panel-body > :is(.panel-role, .panel-how, .panel-reasons)", WIDE)).toEqual(["grid-column: 1 / -1"]);
  });

  it("R245: the head stays while the rest scrolls, but not in a low panel below the diagram", () => {
    expect(rule(".panel-body")).not.toContain("overflow-y: auto");
    expect(rule(".flow-grid > .panel > .panel-body", WIDE)).toContain("overflow-y: auto");
    expect(rule(".flow-grid.is-full > .panel > .panel-body")).toContain("overflow-y: auto");
  });

  it("R166: below the diagram it takes at most 44% of the height of the window", () => {
    expect(rule(".panel")).toEqual(expect.arrayContaining(["max-height: 44dvh", "overflow-y: auto"]));
  });

  it("R166: a section of the panel is no grid: Safari gives the rows of a grid inside a grid the height for another width, and text hangs out of its button", () => {
    const section = rule(".panel section");
    expect(section).toEqual(expect.arrayContaining(["display: flex", "flex-direction: column"]));
  });

  it("R166: the diagram is never lower than 200px, and the page grows when the window has no room for that", () => {
    expect(rule(".flow-grid")).toEqual(expect.arrayContaining(["grid-template-rows: auto minmax(200px, 1fr)", "min-height: 100dvh"]));
  });
});

describe("R255: before and after side by side", () => {
  it("R255: both sides are as wide as each other, and long lines wrap", () => {
    expect(rule(".split")).toEqual(expect.arrayContaining(["width: 100%", "table-layout: fixed"]));
    expect(rule(".split .line-text")).toEqual(expect.arrayContaining(["min-width: 0", "white-space: pre-wrap"]));
  });

  it("R255: a scroll bar that comes and goes does not change the width the shape is chosen by", () => {
    for (const box of [".panel", ".panel-body"]) expect(rule(box)).toContain("scrollbar-gutter: stable");
  });
});

describe("R258: lines that come in front", () => {
  it("R258: while they are read, the status is as high as the button that stood there", () => {
    const height = (selector: string) => rule(selector).find((d) => d.startsWith("min-height:"));
    expect(height(".code-note.for-button")).toBe(height(".flow-screen .flow-button"));
  });
});

describe("R264, R265: the lines of a selected step", () => {
  const width = (selector: string): number => Number(/stroke-width: ([\d.]+)/.exec(rule(selector).join(";"))![1]);

  it("R264: a near line is thicker than a far one, and a far one than the others, so color is not the only cue", () => {
    expect([width(".wire-line"), width(".wire.is-far .wire-line"), width(".wire:is(.is-in, .is-out) .wire-line")]).toEqual([1.75, 2.5, 3.5]);
  });

  it("R264: the color of a side is for confirmed lines alone, on the line and on its tip", () => {
    for (const [side, color] of [["in", "--fg"], ["out", "--accent"]]) {
      expect(rule(`.wire.is-${side}:not(.is-unsure) .wire-line`)).toEqual([`stroke: var(${color})`]);
      expect(rule(`.wire.is-${side}:not(.is-unsure) .wire-tip`)).toEqual([`fill: var(${color})`]);
    }
  });

  it("R264: the dots of a line from outside the code stay apart when it is thick", () => {
    const gap = (selector: string, width: number): number => {
      const [on, off] = rule(selector).find((r) => r.startsWith("stroke-dasharray"))!.split(": ")[1]!.split(" ").map(Number);
      // A round end adds half the width on each side of a dash.
      return (off! - width) / (on! + width);
    };
    expect(gap(".wire.is-outside .wire-line", 1.75)).toBeCloseTo(1);
    for (const width of [2.5, 3.5]) expect(gap(".wire.is-outside:is(.is-in, .is-out) .wire-line", width)).toBeGreaterThan(0.75);
  });

  it("R265: they lie over the other lines, near ones on top, and the lines have a layer of their own under the cards", () => {
    expect(rule(".flow-canvas .react-flow__edges")).toEqual(["isolation: isolate"]);
    expect(rule(".flow-canvas .react-flow__edges svg:has(:is(.is-in, .is-out))")).toEqual(["z-index: 1 !important"]);
    expect(rule(".flow-canvas .react-flow__edges svg:has(:is(.is-in, .is-out):not(.is-far))")).toEqual(["z-index: 2 !important"]);
  });
});

describe("R167: what is selected or marked is told by more than its color (WCAG 1.4.1)", () => {
  it("R167: a selected child line has a thicker border and its text stays where it was, a selected guess in the timeline has a ring", () => {
    expect(rule(".flow-canvas .child")).toEqual(expect.arrayContaining(["padding: 0 6px", "border: 1.5px solid var(--edge)"]));
    expect(rule('.flow-canvas .child[aria-pressed="true"]')).toEqual(expect.arrayContaining(["padding-inline: 4.5px", "border-width: 3px"]));
    expect(rule('.activity[aria-pressed="true"] .dot.is-guess')).toContain("outline: 2px solid var(--accent)");
  });

  it("R167: where the browser replaces the colors and drops fills and shadows, toggles, timeline items and marked lines have a shape of their own", () => {
    const FORCED = "@media (forced-colors: active)";
    expect(rule('.flow-screen .flow-button[aria-pressed="true"]', FORCED)).toContain("border-width: 3px");
    expect(rule('.activity[aria-pressed="true"] .dot', FORCED)).toContain("outline: 2px solid");
    expect(rule(".line-group:is(.is-cause, .is-evidence)", FORCED)).toContain("outline: 2px solid");
    expect(rule(".line-group.is-next", FORCED)).toContain("outline: 1px dashed");
  });
});
