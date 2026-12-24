import { mkdirSync, renameSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CodeReader } from "../../../src/server/verify/codeReader";
import { changedFiles, readFileTexts } from "../../../src/server/verify/fileTexts";
import { scratch } from "../../helpers/scratch";

const s = scratch();
afterEach(() => s.cleanup());

const file = (path: string, repoKey = "app") => ({ repoKey, path });

function setup(text: string) {
  const root = s.realDir("cfv-texts-");
  mkdirSync(join(root, "src"));
  const write = (t: string | Buffer, path = "src/a.ts"): void => writeFileSync(join(root, path), t);
  write(text);
  const roots = new Map([["app", root]]);
  const changed = async (was: Awaited<ReturnType<typeof readFileTexts>>, ...paths: (string | [string, string])[]) => {
    const ask = changedFiles(was, new CodeReader(roots));
    return Promise.all(paths.map((p) => (typeof p === "string" ? ask("app", p) : ask(...p))));
  };
  return { root, roots, write, changed };
}

describe("the files a flow names, then and now (R327)", () => {
  it("compares the lines, not how they end", async () => {
    const x = setup("a\nb\n");
    const was = await readFileTexts([file("src/a.ts")], x.roots, Infinity);
    expect(was).toEqual([{ ...file("src/a.ts"), sha1: expect.stringMatching(/^[0-9a-f]{40}$/) }]);
    expect(await x.changed(was, "src/a.ts", "./src/a.ts")).toEqual([false, false]);
    x.write("a\r\nb"); // as another checkout may hold it
    expect(await x.changed(was, "src/a.ts")).toEqual([false]);
    for (const other of ["a\nb\n\n", "a\nB\n", "b\na\n", ""]) {
      x.write(other);
      expect(await x.changed(was, "src/a.ts")).toEqual([true]);
    }
  });

  it("does not depend on how the path is written, as long as both times read the same file", async () => {
    const x = setup("a\n");
    symlinkSync("src", join(x.root, "linked"));
    symlinkSync("src/a.ts", join(x.root, "one.ts"));
    const paths = ["src//a.ts", "src/./a.ts", "linked/a.ts", "one.ts"];
    const was = await readFileTexts(paths.map((p) => file(p)), x.roots, Infinity);
    expect(await x.changed(was, ...paths)).toEqual([false, false, false, false]);
    x.write("0\na\n");
    expect(await x.changed(was, ...paths)).toEqual([true, true, true, true]);
  });

  it("counts a file as changed when it could not be read then and can be now, or the other way round", async () => {
    const x = setup("a\n");
    x.write(Buffer.from([0, 1]), "src/bin.ts");
    const names = [file("src/a.ts"), file("src/late.ts"), file("src/bin.ts"), file("../out.ts"), file("src/a.ts", "other")];
    const was = await readFileTexts(names, x.roots, Infinity);
    expect(was.map((f) => f.path)).toEqual(["src/a.ts"]);
    const asked = ["src/a.ts", "src/late.ts", "src/bin.ts", "../out.ts", ["other", "src/a.ts"]] as const;
    const ask = () => x.changed(was, ...asked.map((a) => (typeof a === "string" ? a : ([...a] as [string, string]))));
    expect(await ask()).toEqual([false, false, false, false, false]);
    x.write("late\n", "src/late.ts");
    x.write("text\n", "src/bin.ts");
    rmSync(join(x.root, "src/a.ts"));
    expect(await ask()).toEqual([true, true, true, false, false]);
  });

  it("counts a file written since the given time as changed, with the same text too, and an older file moved into its place", async () => {
    const x = setup("a\n");
    x.write("b\n", "src/b.ts");
    x.write("old\n", "src/old.ts");
    const day = 86_400_000;
    const long = new Date(Date.now() - day);
    for (const f of ["src/a.ts", "src/b.ts", "src/old.ts"]) utimesSync(join(x.root, f), long, long);
    await new Promise((r) => setTimeout(r, 20));
    const since = Date.now();
    await new Promise((r) => setTimeout(r, 20));
    x.write("a\n");
    renameSync(join(x.root, "src/old.ts"), join(x.root, "src/moved.ts"));
    const names = [file("src/a.ts"), file("src/b.ts"), file("src/moved.ts")];
    expect(await x.changed(await readFileTexts(names, x.roots, since), "src/a.ts", "src/b.ts", "src/moved.ts")).toEqual([true, false, true]);
    expect(await x.changed(await readFileTexts(names, x.roots, Infinity), "src/a.ts", "src/b.ts", "src/moved.ts")).toEqual([false, false, false]);
  });

  it("R352: a file with a time in the future is not one that was written since", async () => {
    const x = setup("a\n");
    const later = new Date(Date.now() + 86_400_000);
    utimesSync(join(x.root, "src/a.ts"), later, later);
    await new Promise((r) => setTimeout(r, 20));
    const since = Date.now();
    expect(await x.changed(await readFileTexts([file("src/a.ts")], x.roots, since), "src/a.ts")).toEqual([false]);
    x.write("a\n");
    expect(await x.changed(await readFileTexts([file("src/a.ts")], x.roots, since), "src/a.ts")).toEqual([true]);
  });

  it("R112: looking at a file leaves no file state, and it is read once", async () => {
    const x = setup("a\n");
    const reads: string[] = [];
    const reader = new CodeReader(x.roots, { onDiskRead: (p) => reads.push(p) });
    const ask = changedFiles([], reader);
    expect([await ask("app", "src/a.ts"), await ask("app", "./src/a.ts")]).toEqual([true, true]);
    expect(reader.fileStates()).toEqual([]);
    expect(reads).toHaveLength(1);
  });
});
