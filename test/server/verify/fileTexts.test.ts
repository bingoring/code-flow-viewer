import { mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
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
    const was = await readFileTexts([file("src/a.ts")], x.roots);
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
    const was = await readFileTexts(paths.map((p) => file(p)), x.roots);
    expect(await x.changed(was, ...paths)).toEqual([false, false, false, false]);
    x.write("0\na\n");
    expect(await x.changed(was, ...paths)).toEqual([true, true, true, true]);
  });

  it("counts a file as changed when it could not be read then and can be now, or the other way round", async () => {
    const x = setup("a\n");
    x.write(Buffer.from([0, 1]), "src/bin.ts");
    const names = [file("src/a.ts"), file("src/late.ts"), file("src/bin.ts"), file("../out.ts"), file("src/a.ts", "other")];
    const was = await readFileTexts(names, x.roots);
    expect(was.map((f) => f.path)).toEqual(["src/a.ts"]);
    const asked = ["src/a.ts", "src/late.ts", "src/bin.ts", "../out.ts", ["other", "src/a.ts"]] as const;
    const ask = () => x.changed(was, ...asked.map((a) => (typeof a === "string" ? a : ([...a] as [string, string]))));
    expect(await ask()).toEqual([false, false, false, false, false]);
    x.write("late\n", "src/late.ts");
    x.write("text\n", "src/bin.ts");
    rmSync(join(x.root, "src/a.ts"));
    expect(await ask()).toEqual([true, true, true, false, false]);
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
