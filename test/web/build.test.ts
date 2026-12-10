import { afterEach, it, expect } from "vitest";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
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
  for (const f of files) expect(f).not.toMatch(/(src|href)=["']https?:|url\(["']?(https?:|data:)/);
});
