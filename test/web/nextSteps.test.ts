import { describe, it, expect } from "vitest";
import type { FlowGraph, FlowGraphLink } from "../../src/shared/api";
import { buildFlowModel } from "../../src/web/flow/model";
import { marksAfterEdit, nextMarks, notesOf, stepAt, stepsAfter } from "../../src/web/flow/nextSteps";
import { child, entry, flowGraph, group, link, shopGraph, step } from "../helpers/flowGraph";
import { change, fileEdit } from "../helpers/sessionView";

const at = (line: number, path = "src/f1.ts", repoKey = "r") => ({ repoKey, path, line });
const with_ = (l: FlowGraphLink, o: Partial<FlowGraphLink>): FlowGraphLink => ({ ...l, ...o });
const after = (flow: FlowGraph, stepId: number) => stepsAfter(flow, buildFlowModel(flow, null), stepId);
const linesOf = (flow: FlowGraph, stepId = 1) => after(flow, stepId).map(({ card, line }) => [card.id, line]);
/** Step 1 at src/f1.ts:10-20 in front of the others. */
const flowOf = (links: FlowGraphLink[], ...others: ReturnType<typeof step>[]) =>
  flowGraph({ steps: [step(1, "r", { lines: [10, 20] }), ...others], links, entries: [entry(1, "main")] });

describe("R248: the next steps of a step and the lines that lead to them", () => {
  it("R248: one for each link that leaves it, with the verdict of the link", () => {
    const flow = flowOf([link(1, 2), link(1, 3, "string_missing"), link(2, 3)], step(2), step(3));
    expect(after(flow, 1).map(({ card, verdict }) => [card.name, verdict])).toEqual([["f2", { confirmed: true }], ["f3", { confirmed: false, reason: "string_missing" }]]);
    expect(after(flow, 3)).toEqual([]);
  });

  it("R248: the line is that of the evidence, or else the one the analyzer named", () => {
    const flow = flowOf([with_(link(1, 2), { evidence: at(12), claimed: at(3) }), with_(link(1, 3), { claimed: at(14) }), link(1, 4)], step(2), step(3), step(4));
    expect(linesOf(flow)).toEqual([[2, 12], [3, 14], [4, null]]);
  });

  it("R248: a line of another file or repo is none of this code", () => {
    const flow = flowOf([with_(link(1, 2), { evidence: at(12, "src/other.ts") }), with_(link(1, 3), { claimed: at(12, "src/f1.ts", "other") })], step(2), step(3));
    expect(linesOf(flow)).toEqual([[2, null], [3, null]]);
  });

  it("R248: a line of the file outside the lines of the step counts: the whole file shows it", () => {
    expect(linesOf(flowOf([with_(link(1, 2), { evidence: at(40) })], step(2)))).toEqual([[2, 40]]);
  });

  it("R248: what a step contains begins on its own first line", () => {
    const inside = step(2, "r", { kind: "send", path: "src/f1.ts", lines: [15, 16] });
    expect(linesOf(flowOf([link(1, 2, null, "contain")], inside))).toEqual([[2, 15]]);
    expect(linesOf(flowOf([link(1, 3, null, "contain")], step(3)))).toEqual([[3, null]]);
  });

  it("R248: a handler is registered where its start point stands; a filter without a line has none", () => {
    const flow = flowOf([link(1, 2, null, "register"), link(1, 3, "string_missing", "register")], step(2), step(3, "r", { kind: "filter" }));
    expect(linesOf(flow)).toEqual([[2, 10], [3, null]]);
  });

  it("R248: those with a line come first, by line, the others in flow order", () => {
    const flow = flowOf([link(1, 2), with_(link(1, 3), { evidence: at(18) }), link(1, 4), with_(link(1, 5), { evidence: at(11) }), with_(link(1, 6), { evidence: at(18) })], ...[2, 3, 4, 5, 6].map((id) => step(id)));
    expect(linesOf(flow)).toEqual([[5, 11], [3, 18], [6, 18], [2, null], [4, null]]);
  });

  it("R248: a link of a step to itself leads nowhere", () => {
    expect(linesOf(flowOf([link(1, 1), link(1, 2)], step(2)))).toEqual([[2, null]]);
  });

  it("R248: a filter in a group is the next step, not its group; a group has none of its own", () => {
    const flow = shopGraph();
    expect(after(flow, 3).map((n) => n.card.name)).toEqual(["requireUser", "rateLimit", "requireAdmin", "OrderService.pay"]);
    expect(after(flow, 4)).toEqual([]);
    const own = flowGraph({ steps: [step(1), group(2, 1), child(3, 2, 0)], links: [link(1, 3)], entries: [entry(1, "main")] });
    expect(after(own, 2)).toEqual([]);
  });
});

describe("R278: why a step is called", () => {
  it("R278: the words of the link go with it to its line, but not those of a link that is not confirmed", () => {
    const flow = flowOf([with_(link(1, 2), { evidence: at(12), why: "값을 읽으려고" }), with_(link(1, 3, "string_missing"), { claimed: at(14), why: "보내려고" })], step(2), step(3));
    expect(after(flow, 1).map((n) => n.why)).toEqual(["값을 읽으려고", null]);
    expect(nextMarks(after(flow, 1)).map((m) => m.why)).toEqual(["값을 읽으려고", null]);
  });
});

describe("R480: the notes of the lines", () => {
  const first = [{ line: 3, text: "첫 줄 글" }];
  const explained = (notes: { line: number; text: string }[]) => ({ nodeKey: "n", how: null, notes, sources: [], missing: [] });

  it("R480: an explanation takes the place of the first notes, also when it has none; without one they stay", () => {
    expect(notesOf({ notes: first }, null)).toEqual(first);
    expect(notesOf({ notes: first }, explained([{ line: 5, text: "설명" }]))).toEqual([{ line: 5, text: "설명" }]);
    expect(notesOf({ notes: first }, explained([]))).toEqual([]);
  });
});

describe("R481: the step that has a line", () => {
  const flow = flowOf(
    [],
    step(2, "r", { path: "src/a.ts", lines: [10, 40] }),
    step(3, "r", { path: "src/a.ts", lines: [20, 25] }),
    step(4, "r", { path: "src/a.ts", lines: [50, 60], reason: "locator_invalid" }),
    step(5, "r", { path: "src/a.ts", lines: [70, 80], reason: "symbol_missing" }),
  );
  const at = (line: number, self = 1, over: Partial<{ repoKey: string; path: string }> = {}) => stepAt(flow, { repoKey: "r", path: "src/a.ts", line, ...over }, self);

  it("R481: the one with the least code around the line, from its first line to its last", () => {
    expect([at(9), at(10), at(20), at(25), at(26), at(40), at(41)]).toEqual([null, 2, 3, 3, 2, 2, null]);
  });

  it("R481: not the explained step itself, nor a step of another file or repo", () => {
    expect(at(22, 3)).toBe(2);
    expect(at(22, 1, { path: "src/b.ts" })).toBeNull();
    expect(at(22, 1, { repoKey: "other" })).toBeNull();
  });

  it("R481: not a step whose code the screen cannot show; one that is not confirmed for another reason counts", () => {
    expect([at(55), at(75)]).toEqual([null, 5]);
  });
});

describe("R252: the lines of an edit that lead to a next step", () => {
  const flow = flowOf([with_(link(1, 2), { evidence: at(12) }), link(1, 3)], step(2), step(3));
  const node = flow.steps[0]!.node!;
  const steps = after(flow, 1);
  const edit = fileEdit(0, [change(12)], { repoKey: "r", path: "src/f1.ts" });

  it("R252: those of the next steps that have a line", () => {
    expect(nextMarks(steps)).toEqual([{ kind: "next", line: 12, card: steps[0]!.card, verdict: { confirmed: true }, why: null }]);
    for (const codeBasis of ["session_copy", "temp_worktree"] as const) expect(marksAfterEdit(steps, { edit, node, notes: [], codeBasis })).toEqual(nextMarks(steps));
  });

  it("R252: none where the lines after the edit may not be those of the analyzed code", () => {
    expect(marksAfterEdit(steps, { edit, node, notes: [], codeBasis: "current_fallback" })).toEqual([]);
    expect(marksAfterEdit(steps, { edit, node, notes: [], codeBasis: null })).toEqual([]);
    expect(marksAfterEdit(steps, { edit: { ...edit, shellMentionAfterLastEdit: true }, node, notes: [], codeBasis: "session_copy" })).toEqual([]);
  });

  it("R279: what the analyzer says of the lines goes with them, under the same condition", () => {
    const notes = [{ line: 11, text: "금액을 다시 계산한다" }];
    expect(marksAfterEdit(steps, { edit, node, notes, codeBasis: "session_copy" })).toEqual([...nextMarks(steps), { kind: "text", line: 11, text: "금액을 다시 계산한다" }]);
    expect(marksAfterEdit(steps, { edit, node, notes, codeBasis: "current_fallback" })).toEqual([]);
    expect(marksAfterEdit(steps, { edit: { ...edit, path: "src/f2.ts" }, node, notes, codeBasis: "session_copy" })).toEqual([]);
  });

  it("R252: none in an edit of another file", () => {
    expect(marksAfterEdit(steps, { edit: { ...edit, path: "src/f2.ts" }, node, notes: [], codeBasis: "session_copy" })).toEqual([]);
    expect(marksAfterEdit(steps, { edit: { ...edit, repoKey: "other" }, node, notes: [], codeBasis: "session_copy" })).toEqual([]);
  });
});
