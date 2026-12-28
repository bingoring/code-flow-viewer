import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { batchesOf, splitByFile, type StepSource } from "../../../src/server/explain/pick";
import type { CodeStep } from "../../../src/server/store/explainStore";
import { blobSha1OfBytes } from "../../../src/server/verify/codeReader";
import { scratch } from "../../helpers/scratch";

const s = scratch();
afterEach(() => s.cleanup());

const step = (nodeId: number, more: Partial<CodeStep> = {}): CodeStep => ({
  nodeId, kind: "function", name: `f${nodeId}`, role: null, repoKey: "library", path: "src/due.ts", lineStart: 1, lineEnd: 10, blobSha1: blobSha1OfBytes(Buffer.from("due\n")), ...more,
});

describe("splitByFile (R452)", () => {
  const library = (): string => {
    const dir = s.realDir("cfv-pick-");
    mkdirSync(join(dir, "src"));
    writeFileSync(join(dir, "src/due.ts"), "due\n");
    writeFileSync(join(dir, "src/days.ts"), "days\n");
    return dir;
  };
  const split = (steps: CodeStep[], source: StepSource) => splitByFile(steps, new Map([["library", source]]));

  it("leaves out the steps of a file that is not as it was, and of one that is gone", async () => {
    const root = library();
    const steps = [step(1), step(2, { path: "src/days.ts" }), step(3, { path: "src/gone.ts" }), step(4)];
    expect(await split(steps, { root })).toEqual({
      ready: [steps[0], steps[3]],
      skipped: [{ nodeId: 2, reason: "file_changed" }, { nodeId: 3, reason: "file_changed" }],
    });
    rmSync(join(root, "src/due.ts"));
    expect((await split([steps[0]!], { root })).skipped).toEqual([{ nodeId: 1, reason: "file_changed" }]);
  });

  it("tells the two reasons apart why a repo cannot be read, and takes a commit that is there as it is", async () => {
    expect((await split([step(1)], "commit_gone")).skipped).toEqual([{ nodeId: 1, reason: "commit_gone" }]);
    expect((await split([step(1)], "repo_missing")).skipped).toEqual([{ nodeId: 1, reason: "repo_missing" }]);
    expect((await splitByFile([step(1)], new Map())).skipped).toEqual([{ nodeId: 1, reason: "repo_missing" }]);
    expect((await split([step(1, { path: "src/gone.ts" })], "same")).skipped).toEqual([]);
  });
});

describe("batchesOf (R454)", () => {
  const sizes = (steps: CodeStep[]): number[] => batchesOf(steps).map((b) => b.length);
  const lines = (n: number, i = 1): CodeStep => step(i, { lineStart: 11, lineEnd: 10 + n });

  it("takes at most six steps into a call, in their order", () => {
    const steps = Array.from({ length: 13 }, (_, i) => step(i + 1));
    expect(sizes(steps)).toEqual([6, 6, 1]);
    expect(batchesOf(steps).flat()).toEqual(steps);
    expect(batchesOf([])).toEqual([]);
  });

  it("takes at most 500 lines into a call, and a longer step alone", () => {
    expect(sizes([lines(250), lines(250)])).toEqual([2]);
    expect(sizes([lines(250), lines(251)])).toEqual([1, 1]);
    expect(sizes([lines(10), lines(501), lines(10), lines(10)])).toEqual([1, 1, 2]);
  });
});
