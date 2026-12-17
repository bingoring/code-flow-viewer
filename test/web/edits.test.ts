import { describe, it, expect } from "vitest";
import { editsForStep } from "../../src/web/flow/edits";
import type { CauseLine, CodeBasis, FlowEdit, Hunk, SessionViewResponse } from "../../src/shared/api";
import { cause, group, step } from "../helpers/flowGraph";

/** A hunk whose numbers start at `start` on both sides; counts come from the lines. */
const hunk = (start: number, ...lines: string[]): Hunk => ({
  oldStart: start,
  oldLines: lines.filter((l) => !l.startsWith("+")).length,
  newStart: start,
  newLines: lines.filter((l) => !l.startsWith("-")).length,
  lines,
});
/** Line `at` is replaced, with three context lines around it. */
const change = (at: number): Hunk => hunk(at - 3, " a", " b", " c", "-old", "+new", " d", " e", " f");

const edit = (index: number, hunks: Hunk[] | null, o: Partial<FlowEdit> = {}): FlowEdit => ({
  index, repoKey: "api", path: "src/a.ts", activitySeqs: [index + 100], hunks, omittedLines: 0, cutLines: false,
  noDiff: hunks ? null : "other_tool", shellMentionAfterLastEdit: false, ...o,
});
const view = (...edits: FlowEdit[]): SessionViewResponse => ({ activities: [], edits, unmappedEdits: 0, otherActivities: 0 });
const editLine = (fileEditIndex: number, beforeLine: number): CauseLine => ({ kind: "edit", fileEditIndex, beforeLine });

/** The step of every case: src/a.ts:10-20 in api. */
const target = step(1, "api", { path: "src/a.ts", lines: [10, 20] });
const run = (edits: FlowEdit[], o: { lines?: CauseLine[]; matchedSeqs?: number[]; codeBasis?: CodeBasis | null } = {}) =>
  editsForStep({ step: target, causes: (o.lines ?? []).map((l) => cause(1, l)), view: view(...edits), matchedSeqs: o.matchedSeqs ?? [], codeBasis: o.codeBasis === undefined ? "session_copy" : o.codeBasis });

describe("R160: editsForStep", () => {
  it("R160: the hunk with the cause line and the hunk whose changed lines touch the step are main, the rest is rest", () => {
    const [far, own, other] = [change(50), change(15), change(80)];
    const e = edit(0, [own, far, other]);
    expect(run([e], { lines: [editLine(0, 50)] })).toEqual([{ edit: e, causeLines: [50], main: [own, far], rest: [other] }]);
  });

  it("R160: a cause line belongs to the hunk whose lines before the edit hold it, context lines included", () => {
    const h = change(50); // lines 47 to 53 before the edit
    const isMain = (line: number) => run([edit(0, [h])], { lines: [editLine(0, line)] })[0]!.main.length === 1;
    expect([46, 47, 50, 53, 54].map(isMain)).toEqual([false, true, true, true, false]);
    // Lines were only added: the cause line is the context line before them.
    const added = hunk(60, " a", "+x", "+y", " b");
    expect(run([edit(0, [added])], { lines: [editLine(0, 60)] })[0]!.main).toEqual([added]);
  });

  it("R160: two causes on one edit give their lines once each, ascending", () => {
    expect(run([edit(0, [change(15)])], { lines: [editLine(0, 16), editLine(0, 14), editLine(0, 16)] })[0]!.causeLines).toEqual([14, 16]);
  });

  it("R160: changed lines touch the step from its first to its last line; a removal counts at the next line", () => {
    const touches = (h: Hunk) => run([edit(0, [h])]).length === 1;
    expect([9, 10, 20, 21].map((at) => touches(change(at)))).toEqual([false, true, true, false]);
    expect(touches(hunk(8, " a", "-gone", " b", " c", " d"))).toBe(false); // the next line is 9
    expect(touches(hunk(8, " a", " b", "-gone", " c", " d"))).toBe(true); // the next line is 10
  });

  it("R160: a hunk of a neighboring function whose context lines alone reach into the step is not main", () => {
    const neighbor = change(8); // context lines 9 to 11
    const own = change(15);
    expect(run([edit(0, [neighbor])])).toEqual([]);
    expect(run([edit(0, [neighbor, own])])).toMatchObject([{ main: [own], rest: [neighbor] }]);
  });

  it("R160: with current_fallback the step's lines are not used", () => {
    const own = change(15);
    const far = change(50);
    expect(run([edit(0, [own])], { codeBasis: "current_fallback" })).toEqual([]);
    expect(run([edit(0, [own, far])], { codeBasis: "current_fallback", lines: [editLine(0, 50)] })).toMatchObject([{ main: [far], rest: [own] }]);
    for (const codeBasis of ["session_copy", "temp_worktree", null] as const) expect(run([edit(0, [own])], { codeBasis })).toHaveLength(1);
  });

  it("R160: an edit made by a matching activity shows every hunk when none is main by its lines", () => {
    const [far, farther, own] = [change(50), change(80), change(15)];
    expect(run([edit(0, [far, farther])], { matchedSeqs: [7, 100] })).toMatchObject([{ causeLines: [], main: [far, farther], rest: [] }]);
    expect(run([edit(0, [far, own])], { matchedSeqs: [100] })).toMatchObject([{ main: [own], rest: [far] }]);
    expect(run([edit(0, [far])], { matchedSeqs: [7] })).toEqual([]);
  });

  it("R160: an edit of another file is there only when a cause points at it, and the step's lines do not apply to it", () => {
    const [near, far] = [change(15), change(50)];
    for (const o of [{ path: "src/b.ts" }, { repoKey: "web" }]) {
      const e = edit(3, [near, far], o);
      expect(run([e])).toEqual([]);
      expect(run([e], { matchedSeqs: [103] })).toEqual([]);
      expect(run([e], { lines: [editLine(3, 50)] })).toEqual([{ edit: e, causeLines: [50], main: [far], rest: [near] }]);
    }
  });

  it("R160: causes that point at no edit bring none", () => {
    const lines: CauseLine[] = [
      { kind: "state", repoKey: "api", path: "src/a.ts", line: 50 },
      { kind: "unresolved", repoKey: "api", path: "src/a.ts", beforeLine: 50 },
      editLine(9, 50),
    ];
    expect(run([edit(0, [change(50)])], { lines })).toEqual([]);
  });

  it("R160: an edit without a diff keeps its place with empty main and rest", () => {
    const none = edit(0, null);
    expect(run([none], { matchedSeqs: [100] })).toEqual([{ edit: none, causeLines: [], main: [], rest: [] }]);
    expect(run([none], { lines: [editLine(0, 12)] })).toEqual([{ edit: none, causeLines: [12], main: [], rest: [] }]);
    expect(run([none])).toEqual([]);
    const undone = edit(1, []); // edited and changed back
    expect(run([undone], { matchedSeqs: [101] })).toEqual([{ edit: undone, causeLines: [], main: [], rest: [] }]);
  });

  it("R160: edits keep the order of the session view, and a group step has none", () => {
    const edits = [edit(4, [change(15)]), edit(2, [change(12)])];
    expect(run(edits).map((e) => e.edit.index)).toEqual([4, 2]);
    expect(editsForStep({ step: group(1, 2), causes: [], view: view(...edits), matchedSeqs: [104], codeBasis: "session_copy" })).toEqual([]);
  });
});
