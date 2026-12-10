// test/server/http/webAssets.test.ts
import { it, expect, afterEach } from "vitest";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { scratch } from "../../helpers/scratch";
import { loadWebAssets, contentTypeFor } from "../../../src/server/http/webAssets";

const s = scratch();
afterEach(() => s.cleanup());

it("loads nested files by URL path, and an empty Map when the folder is missing (R33)", () => {
  const dir = s.dir("cfv-wa-");
  mkdirSync(join(dir, "assets")); writeFileSync(join(dir, "index.html"), "<p>x</p>"); writeFileSync(join(dir, "assets", "a.js"), "1");
  const m = loadWebAssets(dir);
  expect([...m.keys()].sort()).toEqual(["/assets/a.js", "/index.html"]);
  expect(m.get("/assets/a.js")).toEqual({ body: Buffer.from("1"), contentType: "text/javascript; charset=utf-8" });
  expect(loadWebAssets(join(dir, "missing")).size).toBe(0);
});

it("maps extensions to content types (R34)", () => {
  expect(["a.html", "a.js", "a.css", "a.svg", "a.json", "a.png", "a.ico", "a.woff2", "a.map"].map(contentTypeFor)).toEqual([
    "text/html; charset=utf-8", "text/javascript; charset=utf-8", "text/css; charset=utf-8", "image/svg+xml",
    "application/json", "image/png", "image/x-icon", "font/woff2", "application/octet-stream",
  ]);
});

it("skips symbolic links, including broken ones (R34)", () => {
  const dir = s.dir("cfv-wa-");
  const outside = s.dir("cfv-out-");
  writeFileSync(join(outside, "secret.txt"), "s"); writeFileSync(join(dir, "index.html"), "<p>x</p>");
  symlinkSync(join(outside, "secret.txt"), join(dir, "link.txt")); symlinkSync(join(outside, "gone"), join(dir, "broken.txt"));
  symlinkSync(outside, join(dir, "linkdir"));
  expect([...loadWebAssets(dir).keys()]).toEqual(["/index.html"]);
});
