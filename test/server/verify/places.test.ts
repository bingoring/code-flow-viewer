import { mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { Flows } from "../../../src/server/analysis/merge";
import { CodeReader } from "../../../src/server/verify/codeReader";
import { changedPlaces, linePlace, readPlaces, stepPlace, type Place } from "../../../src/server/verify/places";
import { scratch } from "../../helpers/scratch";

const s = scratch();
afterEach(() => s.cleanup());

const at = (from: number, to: number, path = "src/a.ts", repoKey = "app"): Place => ({ repoKey, path, from, to });
/** A flow with one step for each place. */
const steps = (...places: Place[]): Flows => [
  {
    title: "t",
    sessionTaskIndex: 1,
    steps: places.map((p, i) => ({ ref: `s${i}`, node: { repo: p.repoKey, kind: "function", locator: `${p.path}#f`, name: "f", path: p.path, lineStart: p.from, lineEnd: p.to, inputs: [], outputs: [] } })),
    links: [],
    entries: [],
  },
];

function setup(text: string) {
  const root = s.realDir("cfv-places-");
  mkdirSync(join(root, "src"));
  const write = (t: string, path = "src/a.ts"): void => writeFileSync(join(root, path), t);
  write(text);
  const roots = new Map([["app", root]]);
  const then = async (flows: Flows) => readPlaces(flows, roots);
  /** Which of the places changed since `was`. */
  const changed = async (was: Awaited<ReturnType<typeof then>>, places: Place[]) => {
    const ask = changedPlaces(was, new CodeReader(roots));
    return Promise.all(places.map(ask));
  };
  return { root, write, then, changed };
}

describe("the lines a flow names, then and now (R327)", () => {
  it("compares the lines of a place, not the file", async () => {
    const x = setup("a\nb\nc\nd\n");
    const places = [at(1, 2), at(3, 4), at(2, 3)];
    const was = await x.then(steps(...places));
    expect(was.map(({ sha1, ...p }) => [p, /^[0-9a-f]{40}$/.test(sha1)])).toEqual(places.map((p) => [p, true]));
    expect(await x.changed(was, places)).toEqual([false, false, false]);
    x.write("a\nb\nc\nD\ne\n");
    expect(await x.changed(was, places)).toEqual([false, true, false]);
    x.write("new\na\nb\nc\nd\n"); // the same lines, one further down
    expect(await x.changed(was, places)).toEqual([true, true, true]);
    x.write("a\r\nb\r\nc\r\nd\r\n"); // the same lines, checked out with other line ends
    expect(await x.changed(was, places)).toEqual([false, false, false]);
  });

  it("takes everything above a single line with it: the same text at the same number can be another line", async () => {
    const x = setup("}\n}\nx\n");
    const line = { repo: "app", path: "./src/a.ts", line: 2 };
    expect(linePlace(line)).toEqual({ ...at(1, 2), path: "./src/a.ts" });
    const [flow] = steps(at(3, 3));
    const cause = { step: "s0", name: "c", activitySeqs: [] };
    const was = await x.then([
      {
        ...flow!,
        entries: [{ step: "s0", basis: "none", trigger: { kind: "schedule", name: "n", line: { ...line, line: 1 } } }],
        debug: { symptom: { source: "s", errorType: "e", message: "m" }, errorStep: "s0", causes: [{ ...cause, line }, { ...cause, line: { repo: "app", path: "src/a.ts", beforeLine: 3 } }] },
      },
    ]);
    expect(was.map((p) => [p.path, p.from, p.to])).toEqual([["src/a.ts", 3, 3], ["src/a.ts", 1, 1], ["src/a.ts", 1, 2]]);
    x.write("{\n}\nx\n");
    expect(await x.changed(was, [linePlace(line), at(3, 3)])).toEqual([true, false]);
  });

  it("does not depend on how the path is written, as long as both times read the same file", async () => {
    const x = setup("a\nb\n");
    symlinkSync("src", join(x.root, "linked"));
    symlinkSync("src/a.ts", join(x.root, "one.ts"));
    const places = ["./src/a.ts", "src//a.ts", "src/./a.ts", "linked/a.ts", "one.ts"].map((path) => at(1, 1, path));
    const was = await x.then(steps(...places));
    expect(was).toHaveLength(5);
    expect(await x.changed(was, places)).toEqual([false, false, false, false, false]);
    x.write("0\na\nb\n");
    expect(await x.changed(was, places)).toEqual([true, true, true, true, true]);
  });

  it("counts a place as changed when it could not be read then and can be now, or the other way round", async () => {
    const x = setup("a\nb\n");
    const gone = at(1, 1, "src/late.ts");
    const places = [gone, at(2, 3), at(0, 1), at(2, 1), at(1, 1, "../out.ts"), at(1, 1, "src/a.ts", "other"), at(1, 1)];
    const was = await x.then(steps(...places));
    expect(was).toHaveLength(1);
    expect(await x.changed(was, places)).toEqual([false, false, false, false, false, false, false]);
    x.write("a\nb\nc\n");
    x.write("late\n", "src/late.ts");
    expect(await x.changed(was, places)).toEqual([true, true, false, false, false, false, false]);
    rmSync(join(x.root, "src/a.ts"));
    expect(await x.changed(was, [at(1, 1)])).toEqual([true]);
    expect(stepPlace({ repo: "app", path: "p", lineStart: 2, lineEnd: 3 })).toEqual(at(2, 3, "p"));
  });

  it("R112: looking at a place leaves no file state: only what a verdict reads has one", async () => {
    const x = setup("a\n");
    const reader = new CodeReader(new Map([["app", x.root]]));
    expect(await changedPlaces([], reader)(at(1, 1))).toBe(true);
    expect(reader.fileStates()).toEqual([]);
  });
});
