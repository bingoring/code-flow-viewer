// R234: the shared stylesheets carry the values of the approved design, and the flow screen keeps its own look under them.
// Read from the files: nothing here lays a page out.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { colorOf, contrast } from "../helpers/contrast";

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
    // --header-block-size is set by AppHeader on the root (R174), and read with a fallback.
    const set = new Set([...Object.keys({ ...props(app), ...props(screens) }), "--header-block-size"]);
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
    for (const s of [`button${FENCE}`, `.icon${FENCE}`, `.mark${FENCE}`, `.mark${FENCE} .icon`, `button${FENCE}:not(:disabled, [aria-disabled="true"]):hover`]) expect(all).toContain(s);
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

  it("R175, R234: the rules of the first page of 2-1 went with it; the error pages keep .page, and no rule of it reaches a screen of 2-6", () => {
    const old = selectors(app).filter((s) => /\.(subtitle|recent|recent-list|recent-meta|facts|path|probe|probe-result)(?![\w-])/.test(s));
    expect(old).toEqual([]);
    expect(selectors(app).filter((s) => /\.page(?![\w-])/.test(s))).toEqual([":where(h2, h3, h4, p, dl, dd):where(:not(.flow-screen *, .page *))", ".page", ":where(.page, .flow-screen) h2"]);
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
  it("R174: the page scrolls a focused or linked element below the header as drawn, and --s2 more", () => {
    expect(rule(app, ".app-header")).toEqual(expect.arrayContaining(["position: sticky", "top: 0"]));
    // The header measures itself (AppHeader); before it has, the bar (52px), a band of one small button (32px between two
    // --s2 paddings) and their two 1px borders.
    expect(rule(app, ".app-bar")).toContain("height: 52px");
    expect(rule(app, ".live-band")).toEqual(expect.arrayContaining(["padding: var(--s2) var(--s6)", "border-block-start: 1px solid var(--line)"]));
    expect(rule(app, "button.small,\n.button.small")).toContain("min-height: 32px");
    expect(rule(app, "html:has(.app-header)")).toEqual(["scroll-padding-block-start: calc(var(--header-block-size, 102px) + var(--s2))"]);
  });
});

describe("R183: the dot of the live state", () => {
  it("R183: off has no dot; no session is drawn as no server, dot and band", () => {
    expect(rule(app, '.live[data-state="off"]::before')).toEqual(["content: none"]);
    expect(rule(app, '.live:is([data-state="offline"], [data-state="no_session"])::before')).toEqual(["background: var(--problem)"]);
    expect(rule(app, '.live-band:is([data-state="offline"], [data-state="no_session"])')).toEqual(["background: var(--problem-soft)"]);
  });
});

describe("R228, R230: a button that keeps the focus but cannot be pressed now, and buttons alike", () => {
  // A button or a link drawn as one.
  const buttonHovers = selectors(app).filter((s) => s.endsWith(":hover") && /(?<![\w-])\.?button(?![\w-])/.test(s));

  const INACTIVE = ':not([data-busy="true"])';
  // Read in each test, so that a missing rule fails its tests, not the file.
  const inactiveRules = () => ({
    primary: rule(app, `:is(button:where(:not(.flow-screen *)), .button)[aria-disabled="true"]${INACTIVE}`),
    secondary: rule(app, `:is(button, .button).secondary[aria-disabled="true"]${INACTIVE}`),
    inBand: rule(app, `:is(.confirm, .run-band, .live-band) :is(button, .button).secondary[aria-disabled="true"]${INACTIVE}`),
    danger: rule(app, `button.danger[aria-disabled="true"]${INACTIVE}`),
    trigger: rule(app, `button.secondary.danger-trigger[aria-disabled="true"]${INACTIVE}`),
  });
  const value = (decls: string[], prop: string): string => {
    const d = decls.find((x) => x.startsWith(`${prop}: `));
    if (!d) throw new Error(`no ${prop}`);
    return d.slice(prop.length + 2);
  };

  it("R228: a button that cannot be pressed now and keeps its words fades its fill and words toward the surface", () => {
    expect(inactiveRules()).toEqual({
      primary: ["background: color-mix(in oklab, var(--accent), var(--surface) 35%)", "cursor: not-allowed"],
      secondary: ["background: color-mix(in oklab, var(--control), var(--surface) 50%)", "box-shadow: inset 0 0 0 1px var(--line)", "color: color-mix(in oklab, var(--fg), var(--surface) 45%)"],
      inBand: ["background: var(--surface)"],
      danger: ["background: color-mix(in oklab, var(--problem), var(--surface) 35%)"],
      trigger: ["color: color-mix(in oklab, var(--problem), var(--surface) 25%)"],
    });
  });

  it("R228: no rule fades a button that keeps the focus as a whole, which would fade its focus ring too", () => {
    const fading = selectors(app).filter((s) => s.includes("aria-disabled") && !s.includes(":hover") && !s.includes(":active"));
    expect(fading.length).toBeGreaterThanOrEqual(6);
    for (const s of fading) expect([s, rule(app, s).some((d) => d.startsWith("opacity"))]).toEqual([s, false]);
    // A disabled button (2-1, the flow screen) takes no focus: it fades as a whole, as before.
    expect(rule(app, "button:disabled")).toEqual(["opacity: 0.5", "cursor: not-allowed"]);
  });

  it("R228: a button whose words say it is busy keeps its colors; only the pointer says it waits", () => {
    expect(rule(app, ':is(button:where(:not(.flow-screen *)), .button)[aria-disabled="true"][data-busy="true"]')).toEqual(["cursor: progress"]);
    // Every rule that colors a button that cannot be pressed leaves out a busy one (hover and press leave out both).
    const coloring = selectors(app).filter((x) => x.includes('[aria-disabled="true"]') && !/:(hover|active)$/.test(x) && rule(app, x).some((d) => /^(background|color|box-shadow):/.test(d)));
    expect(coloring.length).toBe(5);
    for (const s of coloring) expect([s, s.endsWith(INACTIVE)]).toEqual([s, true]);
  });

  describe("R228: the faded words stay readable and the ring keeps full strength, light and dark", () => {
    /** Each inactive look: [faded words, faded fill, the same button's words and fill while it can be pressed]. */
    const pairsOf = (): Record<string, [string, string, string, string]> => {
      const inactive = inactiveRules();
      const fill = value(inactive.secondary, "background");
      const words = value(inactive.secondary, "color");
      return {
        primary: ["var(--accent-fg)", value(inactive.primary, "background"), "var(--accent-fg)", "var(--accent)"],
        secondary: [words, fill, "var(--fg)", "var(--control)"],
        "secondary in a confirm": [words, value(inactive.inBand, "background"), "var(--fg)", "var(--surface)"],
        danger: ["var(--surface)", value(inactive.danger, "background"), "var(--surface)", "var(--problem)"],
        "delete trigger": [value(inactive.trigger, "color"), fill, "var(--problem)", "var(--control)"],
      };
    };
    const themes = { light: props(block(app, ":root")), dark: props(block(app, DARK)) };
    for (const [theme, tokens] of Object.entries(themes)) {
      const c = (v: string) => colorOf(v, tokens);

      it(`R228 (${theme}): every faded label keeps 3:1 or more and is fainter than when it can be pressed`, () => {
        const pairs = pairsOf();
        for (const [name, [fg, bg, activeFg, activeBg]] of Object.entries(pairs)) {
          const faded = contrast(c(fg), c(bg));
          expect([name, faded >= 3, faded < contrast(c(activeFg), c(activeBg))]).toEqual([name, true, true]);
        }
      });

      it(`R228 (${theme}): a busy button's words keep 4.5:1 (its colors do not change), and the focus ring 3:1 on every ground`, () => {
        expect(contrast(c("var(--accent-fg)"), c("var(--accent)"))).toBeGreaterThanOrEqual(4.5);
        expect(contrast(c("var(--fg)"), c("var(--control)"))).toBeGreaterThanOrEqual(4.5);
        expect(contrast(c("var(--fg)"), c("var(--surface)"))).toBeGreaterThanOrEqual(4.5);
        for (const ground of ["--bg", "--surface", "--lane"]) expect(contrast(c("var(--accent)"), c(`var(${ground})`))).toBeGreaterThanOrEqual(3);
      });
    }
  });

  it("R228: no button changes its color on hover while it cannot be pressed", () => {
    expect(buttonHovers.length).toBeGreaterThanOrEqual(4);
    for (const s of buttonHovers) expect([s, s.includes(':not(:disabled, [aria-disabled="true"])')]).toEqual([s, true]);
  });

  it("R230: a link drawn as a button shrinks when pressed, as a button does; neither does while it cannot be pressed", () => {
    expect(selectors(app)).toContain(':is(button:where(:not(.flow-screen *)), .button):not(:disabled, [aria-disabled="true"]):active');
    expect(selectors(app).filter((s) => s.endsWith(":active"))).toEqual([':is(button:where(:not(.flow-screen *)), .button):not(:disabled, [aria-disabled="true"]):active']);
  });

  it("R228: the hover of a button reaches no button drawn otherwise (no .link-button rule is left to beat)", () => {
    expect(selectors(app).filter((x) => x.includes("link-button"))).toEqual([]);
  });

  it("R230: an expanded primary button looks pressed, as an expanded secondary one does", () => {
    expect(rule(app, 'button:where(:not(.flow-screen *)):not(.secondary, .danger)[aria-expanded="true"]')).toEqual(["background: color-mix(in oklab, var(--accent), var(--fg) 14%)"]);
  });
});

describe("R229: words of no fixed length do not push out of a narrow screen", () => {
  it("R229: a band with a button wraps it to the next line, and its sentence keeps a readable width", () => {
    expect(rule(screens, ".warn-band:has(> button)")).toEqual(["flex-wrap: wrap"]);
    expect(rule(screens, ".warn-band > p")).toEqual(["flex: 1 1 12rem", "min-width: 0"]);
    // On the next line the button starts under the sentence, not under the icon (16px) and the gap.
    expect(rule(app, ".icon:where(:not(.flow-screen *))")).toContain("width: 16px");
    expect(rule(screens, ".warn-band:has(> button) > button")).toEqual(["margin-inline-start: calc(16px + var(--s2))"]);
    expect(rule(app, ".actions")).toContain("flex-wrap: wrap");
  });

  it("R229: a button that carries a workspace name wraps its words and breaks inside a long name", () => {
    expect(rule(app, ":is(button, .button).long-label")).toEqual(["padding-block: var(--s1)", "white-space: normal", "overflow-wrap: anywhere", "text-align: start"]);
  });
});

describe("R183, R194, R206, R233: what changes while a run runs, and forced colors", () => {
  it("R194, R206: the call counts that change while a run runs have figures of one width", () => {
    for (const s of [".calls", ".st-sub", ".step-detail"]) expect([s, rule(screens, s)]).toEqual([s, expect.arrayContaining(["font-variant-numeric: tabular-nums"])]);
  });

  it("R228: in forced colors, which replace the faded colors, a button that cannot be pressed is GrayText; a busy one is left alone", () => {
    const forced = block(screens, "@media (forced-colors: active)");
    // As heavy as each rule that fades the words, and later, so that GrayText is what forced colors keep.
    const inactive = [
      ':is(button:where(:not(.flow-screen *)), .button)[aria-disabled="true"]:not([data-busy="true"])',
      ':is(button, .button).secondary[aria-disabled="true"]:not([data-busy="true"])',
      'button.secondary.danger-trigger[aria-disabled="true"]:not([data-busy="true"])',
    ];
    expect(forced).toContain(`  ${inactive.join(",\n  ")} {\n    border-color: GrayText;\n    color: GrayText;\n  }`);
    for (const s of inactive.slice(1)) expect(selectors(app)).toContain(s);
    expect(forced).not.toContain("data-busy=\"true\"]) {\n    outline");
    expect(forced.match(/\[data-busy="true"\](?!\))/g)).toBeNull();
  });

  it("R233: in forced colors the current screen's tab keeps a mark (its underline is a shadow, which goes)", () => {
    expect(block(screens, "@media (forced-colors: active)")).toContain('  .app-nav a[aria-current="page"] {\n    border-block-end: 2px solid CanvasText;\n  }');
  });
});
