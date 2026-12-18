import { describe, it, expect } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { Mark, MARK_KINDS, type MarkKind } from "../../src/web/Mark";

const draw = (kind: MarkKind, className?: string) => renderToStaticMarkup(<Mark kind={kind} className={className} />);

describe("R233: the state mark", () => {
  it("R233: each of the seven kinds has its own class and icon", () => {
    const table: [MarkKind, string, string | null][] = [
      ["done", "mark mark-done", "check"], // flows, a finished step: filled with the accent, a check
      ["fail", "mark mark-fail", "error"], // failed, the stopped step: filled with the problem color, an exclamation
      ["run", "mark mark-run", null], // running, the current step: half filled
      ["none", "mark", null], // not analyzed, a waiting step: empty
      ["cancel", "mark", "minus"], // cancelled: empty with a bar
      ["empty", "mark", "dot"], // no flows: empty with a dot
      ["legacy", "mark mark-legacy", null], // not verified: a dashed ring
    ];
    expect(table.map(([kind]) => kind)).toEqual([...MARK_KINDS]);
    for (const [kind, classes, icon] of table) {
      const html = draw(kind);
      expect([kind, /^<span class="([^"]*)"/.exec(html)?.[1]]).toEqual([kind, classes]);
      const icons = [...html.matchAll(/class="icon icon-(\w+)"/g)].map((m) => m[1]);
      expect([kind, icons]).toEqual([kind, icon === null ? [] : [icon]]);
    }
  });

  it("R233: the shapes differ, not only the colors", () => {
    const shapes = MARK_KINDS.map((k) => draw(k).replace(/ aria-hidden="true"/g, ""));
    expect(new Set(shapes).size).toBe(MARK_KINDS.length);
  });

  it("R233: the mark is always decoration; the words beside it carry the meaning", () => {
    for (const kind of MARK_KINDS) {
      const html = draw(kind);
      expect(html).toMatch(/^<span class="[^"]*" aria-hidden="true">/);
      expect(html.replace(/<[^>]*>/g, "")).toBe("");
    }
  });

  it("R233: the icon in the mark has the heavier stroke of the design", () => {
    expect(draw("done")).toContain('stroke-width="2.5"');
  });

  it("R233: a class of the place comes after the classes of the mark", () => {
    expect(draw("run", "s-mark")).toMatch(/^<span class="mark mark-run s-mark" aria-hidden="true">/);
    expect(draw("none", "s-mark")).toMatch(/^<span class="mark s-mark" aria-hidden="true">/);
  });

  it("R190: no 「·」 in a mark", () => {
    for (const kind of MARK_KINDS) expect(draw(kind)).not.toContain("·");
  });
});
