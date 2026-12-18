// R234: the shared stylesheets carry the values of the approved design, and the flow screen keeps its own look under them.
// Read from the files: nothing here lays a page out.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
const MOCKUP = "../../docs/waypoint/02-construction/2-6-session-list/mockup/";
const app = read("../../src/web/app.css");
const screens = read("../../src/web/screens.css");
const flow = read("../../src/web/flow/flow.css");

/** The text of the first block that opens with `head {`, up to its closing brace at the same depth. */
function block(css: string, head: string): string {
  const start = css.indexOf(`${head} {`);
  if (start < 0) throw new Error(`no ${head}`);
  let depth = 0;
  for (let i = css.indexOf("{", start); i < css.length; i++) {
    if (css[i] === "{") depth++;
    if (css[i] === "}" && --depth === 0) return css.slice(start, i + 1);
  }
  throw new Error(`open ${head}`);
}
const DARK = "@media (prefers-color-scheme: dark)";
/** The custom properties set in a block, without comments. */
const props = (css: string) => Object.fromEntries([...css.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/(--[\w-]+):\s*([^;]+);/g)].map((m) => [m[1], m[2]!.trim()]));
/** Every selector of every rule, split at the commas that are not inside parentheses. */
function selectors(css: string): string[] {
  const out: string[] = [];
  for (const m of css.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{};]+)\{/g)) {
    const text = m[1]!.trim();
    if (text.startsWith("@")) continue;
    let depth = 0;
    let part = "";
    for (const ch of text) {
      if (ch === "(") depth++;
      if (ch === ")") depth--;
      if (ch === "," && depth === 0) {
        out.push(part.trim());
        part = "";
      } else part += ch;
    }
    out.push(part.trim());
  }
  return out;
}
/** The declarations of the one rule with this selector, at the start of a line. */
function rule(css: string, selector: string): string[] {
  const found = css.split(`\n${selector} {\n`);
  if (found.length !== 2) throw new Error(`${found.length - 1} rules ${selector}`);
  return found[1]!.slice(0, found[1]!.indexOf("}")).split(";").map((d) => d.trim()).filter(Boolean);
}
const FENCE = ":where(:not(.flow-screen *))";

describe("R234: the values of the design", () => {
  it("R234: the colors are those of mockup/tokens.css, light and dark", () => {
    const tokens = read(`${MOCKUP}tokens.css`);
    const light = props(block(tokens, ":root"));
    const dark = props(block(tokens, DARK));
    expect(Object.keys(light)).toHaveLength(21);
    expect(props(block(app, ":root"))).toEqual(light);
    expect(props(block(app, DARK))).toEqual(dark);
  });

  it("R234: the type scale, the spacing, the radii and the easing are those of mockup/app.css, and --space stays", () => {
    const mockup = props(block(read(`${MOCKUP}app.css`), ":root"));
    const base = props(block(app.slice(app.indexOf("\n:root {", app.indexOf(DARK))), ":root"));
    expect(base).toEqual(mockup);
    expect(base["--space"]).toBe("16px");
  });

  it("R234: every custom property a rule reads is set", () => {
    const set = new Set(Object.keys({ ...props(app), ...props(screens) }));
    const read = [...`${app}\n${screens}`.matchAll(/var\((--[\w-]+)/g)].map((m) => m[1]);
    expect(read.filter((name) => !set.has(name!))).toEqual([]);
  });

  it("R234: main.tsx loads the screens after the shared base", () => {
    const main = read("../../src/web/main.tsx");
    expect(main.indexOf('import "./app.css";')).toBeGreaterThan(0);
    expect(main.indexOf('import "./screens.css";')).toBeGreaterThan(main.indexOf('import "./app.css";'));
  });
});

describe("R234: the flow screen keeps its own buttons, icons, marks and margins", () => {
  const all = [...selectors(app), ...selectors(screens)];

  it("R234: no shared rule for every button, icon or mark reaches the flow screen", () => {
    const bare = all.filter((s) => /^(button|\.icon|\.mark)(?=[\s:]|$)/.test(s) && !s.startsWith(`${s.match(/^\S+?(?=[\s:]|$)/)![0]}${FENCE}`));
    // A button that cannot be pressed looked so on the flow screen before 2-6 too.
    expect(bare).toEqual(["button:disabled"]);
    for (const s of [`button${FENCE}`, `.icon${FENCE}`, `.mark${FENCE}`, `.mark${FENCE} .icon`, `button${FENCE}:hover`]) expect(all).toContain(s);
  });

  it("R234: the buttons of the flow screen keep what they had from the base before 2-6", () => {
    expect(rule(app, ":where(.flow-screen) button")).toEqual(["border: 0", "border-radius: 8px", "font: inherit", "cursor: pointer"]);
  });

  it("R234: the start margin of auto that flow.css gives every .mark is taken back for the marks of the screens", () => {
    expect(rule(flow, ".mark")).toContain("margin-inline-start: auto");
    expect(rule(app, `.mark${FENCE}`)).toContain("margin-inline-start: 0");
  });

  it("R234: the margins of the browser go only outside the flow screen and the pages of 2-1", () => {
    expect(rule(app, ":where(h2, h3, h4, p, dl, dd):where(:not(.flow-screen *, .page *))")).toEqual(["margin: 0"]);
    expect(all.filter((s) => /^(h2|h3|h4|p|dl|dd)$/.test(s))).toEqual([]);
  });

  it("R234: the rules of the 2-1 page that share a name with a screen of 2-6 hold only inside .page", () => {
    for (const name of ["facts", "path", "probe", "probe-result"]) {
      const old = selectors(app).filter((s) => new RegExp(`\\.${name}(?![\\w-])`).test(s));
      expect([name, old.every((s) => s.startsWith(".page "))]).toEqual([name, true]);
    }
  });

  it("R234: on the 2-1 page a failed probe is not drawn in the green of the settings' first probe line", () => {
    expect(rule(app, ".page .probe-result p:first-child")).toContain("color: var(--fg)");
    expect(rule(app, ".page .probe-result p.problem")).toEqual(["color: var(--problem)"]);
    expect(app.indexOf("\n.page .probe-result p.problem {")).toBeGreaterThan(app.indexOf("\n.page .probe-result p:first-child {"));
    expect(rule(app, ".page .probe-result")).toContain("display: block");
  });
});

describe("R220, R219: the settings draw only what passed in green, and an invalid choice like an invalid input", () => {
  it("R220: the green is the line of a probe that passed (after its check icon), never a failure or a note in the region", () => {
    expect(rule(screens, ".probe-result > .icon + div > p:first-child")).toEqual(["color: var(--ok)", "font-weight: 500"]);
    expect(selectors(screens).filter((s) => s.startsWith(".probe-result") && s.endsWith("p:first-child"))).toEqual([".probe-result > .icon + div > p:first-child"]);
  });

  it("R216, R219: a select marked invalid has the border of an invalid input", () => {
    expect(rule(app, 'input[aria-invalid="true"],\nselect[aria-invalid="true"]')).toEqual(["border-color: var(--problem)", "box-shadow: inset 0 0 0 1px var(--problem)"]);
  });

  it("R219: the hint and the input of the model take their room from the spacing tokens, not from a style attribute", () => {
    expect(rule(screens, ".model .hint")).toEqual(["margin-block-start: var(--s2)"]);
    expect(rule(screens, ".model-custom")).toEqual(["margin-block-start: var(--s4)"]);
  });
});

describe("R174: the sticky header hides nothing that has the focus (WCAG 2.4.11)", () => {
  it("R174: the page scrolls a focused or linked element below the bar and the band", () => {
    expect(rule(app, ".app-header")).toEqual(expect.arrayContaining(["position: sticky", "top: 0"]));
    expect(rule(app, ".app-bar")).toContain("height: 52px");
    // The bar, the band (a small button of 32px between two --s2 paddings), their two 1px borders, and --s2 of room.
    expect(rule(app, ".live-band")).toEqual(expect.arrayContaining(["padding: var(--s2) var(--s6)", "border-block-start: 1px solid var(--line)"]));
    expect(rule(app, "button.small,\n.button.small")).toContain("min-height: 32px");
    expect(rule(app, "html:has(.app-header)")).toEqual(["scroll-padding-block-start: calc(52px + var(--s2) + 32px + var(--s2) + 2px + var(--s2))"]);
  });
});

describe("R183: the dot of the live state", () => {
  it("R183: off has no dot; no session is drawn as no server, dot and band", () => {
    expect(rule(app, '.live[data-state="off"]::before')).toEqual(["content: none"]);
    expect(rule(app, '.live:is([data-state="offline"], [data-state="no_session"])::before')).toEqual(["background: var(--problem)"]);
    expect(rule(app, '.live-band:is([data-state="offline"], [data-state="no_session"])')).toEqual(["background: var(--problem-soft)"]);
  });
});
