import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { MetaRow } from "../../src/web/MetaRow";
import { textOf } from "../helpers/html";

const draw = (items: Parameters<typeof MetaRow>[0]["items"], className = "s-meta") => renderToStaticMarkup(<MetaRow className={className} items={items} />);
/** What is seen: the text without the parts moved off the screen. */
const seen = (html: string) => textOf(html.replace(/<span class="visually-hidden">[^<]*<\/span>/g, ""));
const SEP = '<span class="visually-hidden">, </span>';

describe("R190: the meta row", () => {
  it("R190: one span for each item, and between them a 「, 」 only for screen readers", () => {
    const html = draw(["shop/api", <span key="b" className="mono">feat/coupon</span>, "지시 6개"]);
    expect(html).toBe(`<p class="s-meta"><span>shop/api</span>${SEP}<span><span class="mono">feat/coupon</span></span>${SEP}<span>지시 6개</span></p>`);
    expect(textOf(html)).toBe("shop/api , feat/coupon , 지시 6개");
  });

  it("R190: no separator glyph is seen; space alone parts the items", () => {
    const html = draw(["레포 3개", "12월 18일 09:02에 찾음", "분석 12개"], "ws-meta");
    expect(html).not.toContain("·");
    expect(seen(html)).toBe("레포 3개 12월 18일 09:02에 찾음 분석 12개");
    expect(seen(html)).not.toMatch(/[·,|/•]/);
  });

  it("R190: one item has no separator, and an item that is not there leaves none behind", () => {
    expect(draw(["Claude Code 2.4.1"], "probe-meta")).toBe('<p class="probe-meta"><span>Claude Code 2.4.1</span></p>');
    expect(draw(["a", null, false, undefined, "b"])).toBe(`<p class="s-meta"><span>a</span>${SEP}<span>b</span></p>`);
    expect(draw([])).toBe('<p class="s-meta"></p>');
  });

  it("R190: every row drawn this way parts its items by a 16px gap and wraps whole items", () => {
    const app = readFileSync(new URL("../../src/web/app.css", import.meta.url), "utf8");
    const screens = readFileSync(new URL("../../src/web/screens.css", import.meta.url), "utf8");
    expect(app).toMatch(/--s4: 16px;/);
    for (const selector of [".s-meta", ".ws-meta", ".probe-meta", ".band-status"]) {
      const body = new RegExp(`^\\${selector} \\{([^}]*)\\}`, "m").exec(screens)?.[1] ?? "";
      const declarations = body.split(";").map((d) => d.trim());
      expect([selector, declarations]).toEqual([selector, expect.arrayContaining(["display: flex", "flex-wrap: wrap"])]);
      expect([selector, declarations.find((d) => d.startsWith("gap:"))]).toEqual([selector, expect.stringMatching(/^gap: \S+ var\(--s4\)$/)]);
    }
  });
});

describe("R194: a meta row as a live region", () => {
  it("R194: with a role it is the live region itself, and it can be drawn empty before anything is said", () => {
    expect(renderToStaticMarkup(<MetaRow role="status" className="band-status" items={[]} />)).toBe('<p role="status" class="band-status"></p>');
    expect(renderToStaticMarkup(<MetaRow role="status" className="band-status" items={["a", "b"]} />)).toBe(`<p role="status" class="band-status"><span>a</span>${SEP}<span>b</span></p>`);
  });
});
