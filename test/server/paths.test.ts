import { describe, it, expect, afterEach } from "vitest";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { normalizeRoot, pathsOverlap, isInsideOrEqual, realPathOrSelf } from "../../src/server/paths";
import { scratch } from "../helpers/scratch";

const s = scratch();
afterEach(() => s.cleanup());

describe("normalizeRoot (R44)", () => {
  it("R44: relative, '/', NUL, newline, carriage return and over-long paths are invalid_path", async () => {
    for (const p of ["rel/x", "", "/", "/a\0b", "/a\nb", "/a\rb", "/" + "a".repeat(4096)]) {
      expect(await normalizeRoot(p)).toEqual({ ok: false, error: "invalid_path" });
    }
  });
  it("R44: case-only path — a lower-case spelling of an existing CaseDir normalizes to the on-disk CaseDir", async (ctx) => {
    const d = s.realDir("cfv-case-");
    mkdirSync(join(d, "CaseDir"));
    const lower = await normalizeRoot(join(d, "casedir"));
    if (!lower.ok) return ctx.skip(); // case-sensitive filesystem
    expect(lower).toEqual({ ok: true, root: join(d, "CaseDir") });
  });
  it("R44: a missing path is path_not_found, a file is not_a_directory", async () => {
    const d = s.realDir("cfv-nf-");
    writeFileSync(join(d, "f.txt"), "x");
    expect(await normalizeRoot(join(d, "nope"))).toEqual({ ok: false, error: "path_not_found" });
    expect(await normalizeRoot(join(d, "f.txt"))).toEqual({ ok: false, error: "not_a_directory" });
  });
  it("R44: a trailing slash and a symlinked path normalize to the realpath without a trailing slash", async () => {
    const d = s.realDir("cfv-ln-");
    mkdirSync(join(d, "real"));
    symlinkSync(join(d, "real"), join(d, "link"));
    expect(await normalizeRoot(join(d, "real") + "/")).toEqual({ ok: true, root: join(d, "real") });
    expect(await normalizeRoot(join(d, "link"))).toEqual({ ok: true, root: join(d, "real") });
    const viaTmp = s.dir("cfv-tmp-");
    expect(await normalizeRoot(viaTmp)).toMatchObject({ ok: true, root: await realPathOrSelf(viaTmp) });
  });
});

describe("overlap (R45)", () => {
  it.each([["/a/b", "/a/b", true], ["/a/b/c", "/a/b", true], ["/a/b", "/a/b/c", true], ["/a/bc", "/a/b", false]])(
    "R45: pathsOverlap(%s, %s) = %s",
    (a, b, want) => expect(pathsOverlap(a, b)).toBe(want),
  );
  it("R45: isInsideOrEqual is directional and segment-based", () => {
    expect(isInsideOrEqual("/a/b/c", "/a/b")).toBe(true);
    expect(isInsideOrEqual("/a/b", "/a/b/c")).toBe(false);
    expect(isInsideOrEqual("/a/bc", "/a/b")).toBe(false);
  });
  it("R68: realPathOrSelf keeps a missing path as is", async () => {
    expect(await realPathOrSelf("/nonexistent-cfv/x")).toBe("/nonexistent-cfv/x");
  });
});
