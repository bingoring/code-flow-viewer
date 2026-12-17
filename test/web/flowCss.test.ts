// The places and sizes of R166, read from the stylesheet: nothing here lays a page out.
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
  const WIDE = "@container (width >= 960px)";

  it("R166: the width is measured on the screen itself, and the grid that depends on it is inside", () => {
    expect(rule(".flow-screen")).toContain("container-type: inline-size");
    expect(css.match(/@container.*/g)).toEqual([`${WIDE} {`]);
  });

  it("R166: from 960px on the panel is a column of 24rem at the right, without the limit of a panel below", () => {
    expect(rule(".flow-grid:has(> .panel)", WIDE)).toContain("grid-template-columns: minmax(0, 1fr) 24rem");
    expect(rule(".flow-grid > .panel", WIDE)).toEqual(expect.arrayContaining(["grid-area: 2 / 2 / span 2", "max-height: none"]));
  });

  it("R166: below the diagram it takes at most 44% of the height of the window", () => {
    expect(rule(".panel")).toEqual(expect.arrayContaining(["max-height: 44dvh", "overflow-y: auto"]));
  });

  it("R166: the diagram is never lower than 200px, and the page grows when the window has no room for that", () => {
    expect(rule(".flow-grid")).toEqual(expect.arrayContaining(["grid-template-rows: auto minmax(200px, 1fr)", "min-height: 100dvh"]));
  });
});
