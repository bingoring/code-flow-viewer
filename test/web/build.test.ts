import { afterEach, it, expect } from "vitest";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildWeb } from "../../scripts/build.mjs";

let out = "";
afterEach(() => {
  if (out) rmSync(out, { recursive: true, force: true });
  out = "";
});

it("builds a page with no inline scripts and no external resources (R21, R34)", async () => {
  out = mkdtempSync(join(tmpdir(), "cfv-web-"));
  await buildWeb({ outDir: out });
  const html = readFileSync(join(out, "index.html"), "utf8");
  expect(html).toMatch(/<script type="module"[^>]* src="\/assets\/[^"]+\.js"><\/script>/);
  expect(html).not.toMatch(/<script(?![^>]*\bsrc=)[^>]*>/);
  const files = [html, ...readdirSync(join(out, "assets")).map((f) => readFileSync(join(out, "assets", f), "utf8"))];
  for (const f of files) expect(f).not.toMatch(/(src|href)=["'](https?:|data:)|url\(["']?(https?:|data:)/);
});

it("R170: the page names its own icon, so that the browser does not ask for /favicon.ico", async () => {
  out = mkdtempSync(join(tmpdir(), "cfv-web-"));
  await buildWeb({ outDir: out });
  const icon = /<link rel="icon" type="image\/svg\+xml"[^>]* href="(\/assets\/[^"]+\.svg)"/.exec(readFileSync(join(out, "index.html"), "utf8"))?.[1];
  expect(icon).toBeDefined();
  expect(existsSync(join(out, icon!))).toBe(true);
});
