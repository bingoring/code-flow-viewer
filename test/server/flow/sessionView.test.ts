import { describe, it, expect } from "vitest";
import { buildSessionView } from "../../../src/server/flow/sessionView";
import { diffContents } from "../../../src/server/sessions/diff";
import type { Activity, CauseLine, FileEdit, FlowGraph, Hunk, RepoCodeState, SessionRead } from "../../../src/shared/api";
import { afterRangesOf } from "../../../src/shared/hunks";
import { editsForStep } from "../../../src/web/flow/edits";
import { activity, cause, flowGraph, step } from "../../helpers/flowGraph";

const COPY = "/copies/shop-worktree";
const BASE = "/base/shop";
const repos: RepoCodeState[] = [
  { repoKey: "shop", displayName: "shop", copyPath: COPY, baseCopyPath: BASE, usedTempWorktree: true, commit: "c", branch: null, targetBranch: null, dirty: false },
];

const act = (seq: number, o: Partial<Activity> = {}): Activity => ({
  seq, at: `2026-12-10T00:00:${String(seq).padStart(2, "0")}Z`, actor: { kind: "main" }, toolUseId: `toolu_${seq}`, toolName: "Read",
  input: { file_path: "/x" }, inputPreview: `preview ${seq}`, result: "ok", resultAt: null, instructionIndex: 1, ...o,
});
const fileEdit = (path: string, activitySeqs: number[], o: Partial<FileEdit> = {}): FileEdit => ({
  path, activitySeqs, before: { state: "unknown", reason: "no_base" }, after: { state: "unknown", reason: "no_base" }, source: "edit_input",
  hunks: null, afterRanges: null, shellMentionAfterLastEdit: false, diffTimedOut: false, ...o,
});
const snapshotOf = (activities: Activity[], fileEdits: FileEdit[] = []): SessionRead =>
  ({ summary: { title: "t" }, instructions: [], activities, fileEdits, info: {} }) as unknown as SessionRead;

const errorStep = step(1, "shop", { error: true });
const editLine = (fileEditIndex: number, beforeLine: number): CauseLine => ({ kind: "edit", fileEditIndex, beforeLine });
/** A flow with the given mapped activities and causes on its error step. */
const flowOf = (seqs: number[], causes: { line: CauseLine; activitySeqs?: number[] }[] = []): FlowGraph =>
  flowGraph({ steps: [errorStep], activities: seqs.map((seq) => activity(seq)), causes: causes.map((c) => ({ ...cause(1, c.line), activitySeqs: c.activitySeqs ?? [] })) });

/** A hunk built from a string of " ", "-" and "+" marks. Every line's text names its own line numbers. */
function hunk(marks: string, oldStart = 1, newStart = oldStart): Hunk {
  let [old, now] = [oldStart, newStart];
  const lines = [...marks].map((m) => (m === "+" ? `+n${now++}` : m === "-" ? `-o${old++}` : ` o${old++} n${now++}`));
  return { oldStart, oldLines: old - oldStart, newStart, newLines: now - newStart, lines };
}
/** Whether the header of a hunk made by hunk(), cut or not, still gives every line its own numbers. */
const isNumberedRight = (h: Hunk): boolean => {
  const again = hunk(h.lines.map((l) => l[0]).join(""), h.oldStart, h.newStart);
  return JSON.stringify(again) === JSON.stringify(h);
};
/** The view of one edit of src/a.ts that the flow's only activity made, with cause lines. */
function viewOf(hunks: Hunk[], causeLines: number[] = []) {
  const view = buildSessionView(flowOf([1], causeLines.map((n) => ({ line: editLine(0, n) }))), snapshotOf([act(1, { toolName: "Edit" })], [fileEdit(`${COPY}/src/a.ts`, [1], { hunks })]), repos);
  expect(view.edits).toHaveLength(1);
  const edit = view.edits[0]!;
  return { ...edit, hunks: edit.hunks! };
}

describe("R134: activities of the session view", () => {
  it("R134: only the activities of the flow, of its symptom and of its causes, once each and in seq order", () => {
    const flow = flowOf([6, 2], [{ line: editLine(0, 1), activitySeqs: [4, 6] }, { line: editLine(0, 1), activitySeqs: [1] }]);
    flow.debug!.symptom.activitySeq = 5;
    const activities = Array.from({ length: 8 }, (_, i) => act(i + 1));
    expect(buildSessionView(flow, snapshotOf(activities), repos).activities.map((a) => a.seq)).toEqual([1, 2, 4, 5, 6]);
  });

  it("R134: an activity has its time, actor, tool, input preview and result", () => {
    const sub = { kind: "subagent", agentId: "agent-1", agentType: "Explore", description: "d" } as const;
    const activities = [act(1, { toolName: "Bash", inputPreview: "npm test", result: "error" }), act(2, { actor: sub }), act(3, { actor: { ...sub, agentType: null } })];
    expect(buildSessionView(flowOf([1, 2, 3]), snapshotOf(activities), repos).activities).toEqual([
      { seq: 1, at: "2026-12-10T00:00:01Z", actor: { kind: "main" }, toolName: "Bash", inputPreview: "npm test", result: "error" },
      { seq: 2, at: "2026-12-10T00:00:02Z", actor: { kind: "subagent", agentType: "Explore" }, toolName: "Read", inputPreview: "preview 2", result: "ok" },
      { seq: 3, at: "2026-12-10T00:00:03Z", actor: { kind: "subagent", agentType: null }, toolName: "Read", inputPreview: "preview 3", result: "ok" },
    ]);
  });

  it("R134: otherActivities counts every session activity that is not mapped to the flow, the symptom's and the causes' included", () => {
    const flow = flowOf([2, 3], [{ line: editLine(0, 1), activitySeqs: [1] }]);
    const view = buildSessionView(flow, snapshotOf(Array.from({ length: 6 }, (_, i) => act(i + 1))), repos);
    expect([view.activities.length, view.otherActivities]).toEqual([3, 4]);
  });

  it("R134: a run without a snapshot gives an empty view", () => {
    expect(buildSessionView(flowOf([1], [{ line: editLine(0, 1), activitySeqs: [1] }]), null, repos)).toEqual({ activities: [], edits: [], unmappedEdits: 0, otherActivities: 0 });
  });
});

describe("R134: edits of the session view", () => {
  it("R134: the edits a cause points at and the edits made by the flow's activities, with their place in the snapshot", () => {
    const flow = flowOf([3, 4], [{ line: editLine(3, 1), activitySeqs: [1] }, { line: { kind: "unresolved", repoKey: "shop", path: "src/other.ts", beforeLine: 1 } }]);
    const edits = [
      fileEdit(`${COPY}/src/other.ts`, [2, 5]), // another flow's
      fileEdit(`${COPY}/src/mine.ts`, [2, 4]),
      fileEdit(`${COPY}/src/cause-activity.ts`, [1]), // made by an activity of a cause, which is not mapped to the flow
      fileEdit(`${BASE}/src/cause.ts`, [2], { hunks: [hunk("-+")], shellMentionAfterLastEdit: true }),
    ];
    const view = buildSessionView(flow, snapshotOf([1, 2, 3, 4, 5].map((seq) => act(seq)), edits), repos);
    expect(view.edits).toEqual([
      { index: 1, repoKey: "shop", path: "src/mine.ts", activitySeqs: [2, 4], hunks: null, afterRanges: null, omittedLines: 0, cutLines: false, noDiff: "other_tool", shellMentionAfterLastEdit: false },
      { index: 3, repoKey: "shop", path: "src/cause.ts", activitySeqs: [2], hunks: [hunk("-+")], afterRanges: [{ start: 1, end: 1 }], omittedLines: 0, cutLines: false, noDiff: null, shellMentionAfterLastEdit: true },
    ]);
    expect(view.unmappedEdits).toBe(0);
  });

  it("R134: an edit of the flow outside every repo is left out and counted; another flow's is not counted", () => {
    const edits = [fileEdit("/elsewhere/notes.md", [1]), fileEdit("/elsewhere/other.md", [2]), fileEdit(`${COPY}/src/a.ts`, [1])];
    const view = buildSessionView(flowOf([1]), snapshotOf([act(1), act(2)], edits), repos);
    expect([view.edits.map((e) => [e.index, e.path]), view.unmappedEdits]).toEqual([[[2, "src/a.ts"]], 1]);
  });

  it("R134: noDiff says why there is no diff, and an edit that cancelled out has an empty diff", () => {
    const activities = [act(1, { toolName: "Bash" }), act(2, { toolName: "Edit" }), act(3, { toolName: "Write" }), act(4, { toolName: "MultiEdit" }), act(5, { toolName: "NotebookEdit" })];
    const edit = (seqs: number[], o: Partial<FileEdit> = {}) => fileEdit(`${COPY}/src/a.ts`, seqs, o);
    const edits = [edit([1]), edit([5]), edit([1, 2]), edit([3]), edit([4]), edit([2], { diffTimedOut: true }), edit([2], { hunks: [] }), edit([2], { hunks: [hunk("+")] })];
    const view = buildSessionView(flowOf([1, 2, 3, 4, 5]), snapshotOf(activities, edits), repos);
    expect(view.edits.map((e) => [e.noDiff, e.hunks?.length ?? null])).toEqual([
      ["other_tool", null], ["other_tool", null], ["unknown_content", null], ["unknown_content", null], ["unknown_content", null], ["timed_out", null], [null, 0], [null, 1],
    ]);
  });
});

describe("R134: limits of a diff", () => {
  it("R134: a diff of 1,000 lines is whole and a new file of 1,200 lines keeps its first 1,000", () => {
    const whole = [hunk("+".repeat(600)), hunk("+".repeat(400), 1, 700)];
    expect(viewOf(whole)).toMatchObject({ hunks: whole, omittedLines: 0, cutLines: false });
    const { hunks, omittedLines } = viewOf([hunk("+".repeat(1200))]);
    expect([hunks, omittedLines]).toEqual([[hunk("+".repeat(1000))], 200]);
  });

  it("R134: without a cause line the hunks are kept from the top, and one that gets no room is left out", () => {
    const { hunks, omittedLines } = viewOf([hunk("+".repeat(700)), hunk(" -+".repeat(150), 10, 710), hunk("-+", 500, 900)]);
    expect([hunks.map((h) => h.lines.length), omittedLines]).toEqual([[700, 300], 152]);
    expect(hunks[1]).toEqual(hunk(" -+".repeat(100), 10, 710));
  });

  it("R134: the hunk with the cause line is kept first, and the order of the hunks stays", () => {
    const [front, back] = [hunk("+".repeat(700)), hunk("-".repeat(350) + "+".repeat(350), 10, 710)];
    const { hunks, omittedLines } = viewOf([front, back], [12]);
    expect([hunks, omittedLines]).toEqual([[hunk("+".repeat(300)), back], 400]);
  });

  const headerOf = ({ oldStart, oldLines, newStart, newLines }: Hunk) => ({ oldStart, oldLines, newStart, newLines });

  it("R134: a cause line near the end of a long hunk keeps the last 1,000 lines, with their line numbers right", () => {
    const long = hunk(" -+".repeat(400), 1, 5);
    expect(long.lines[1099]).toBe("-o734"); // line 1,100 of the hunk
    const { hunks, omittedLines } = viewOf([long], [734]);
    expect(hunks.map((h) => h.lines)).toEqual([long.lines.slice(200)]);
    expect(headerOf(hunks[0]!)).toEqual({ oldStart: 135, oldLines: 666, newStart: 138, newLines: 667 });
    expect(isNumberedRight(hunks[0]!)).toBe(true);
    expect(omittedLines).toBe(200);
  });

  it("R134: a cause line in the middle of a very long hunk keeps 1,000 lines from 100 before it, with their line numbers right", () => {
    const long = hunk(" -++".repeat(750), 1, 5);
    expect(long.lines[1097]).toBe("-o550");
    const { hunks, omittedLines } = viewOf([long], [550]);
    expect(hunks.map((h) => h.lines)).toEqual([long.lines.slice(997, 1997)]);
    expect(headerOf(hunks[0]!)).toEqual({ oldStart: 500, oldLines: 500, newStart: 753, newLines: 750 });
    expect(isNumberedRight(hunks[0]!)).toBe(true);
    expect(omittedLines).toBe(2000);
  });

  it("R134: the room that a cause hunk leaves goes to the other hunks from the top", () => {
    const [front, middle, back] = [hunk("+".repeat(500)), hunk("-".repeat(201), 100, 501), hunk("+".repeat(500), 2000, 900)];
    const { hunks, omittedLines } = viewOf([front, middle, back], [150]);
    expect([hunks, omittedLines]).toEqual([[front, middle, hunk("+".repeat(299), 2000, 900)], 201]);
  });

  it("R134: a cause line near the top of a long hunk keeps the top", () => {
    const { hunks } = viewOf([hunk("-".repeat(1200))], [1000]);
    expect(hunks).toEqual([hunk("-".repeat(1000))]);
  });

  it("R134: a long hunk with a cause line leaves room for a shorter one with another, and the order of the hunks stays", () => {
    const { hunks, omittedLines } = viewOf([hunk("-".repeat(1500)), hunk("-+", 3000)], [5, 3000]);
    expect([hunks, omittedLines]).toEqual([[hunk("-".repeat(998)), hunk("-+", 3000)], 502]);
  });

  it("R134: a cause hunk that gets little room still has its cause line", () => {
    const [long, short] = [hunk("-".repeat(1200)), hunk("-".repeat(950), 5000)];
    const { hunks, omittedLines } = viewOf([long, short], [600, 5000]);
    expect([hunks, omittedLines]).toEqual([[hunk("-".repeat(50), 551, 1), short], 1150]); // lines 551 to 600
  });

  it("R134: two cause lines of one long hunk are both kept when they fit, with up to 100 lines before the first", () => {
    const shown = (causeLines: number[]) => {
      const [h] = viewOf([hunk("-".repeat(3000))], causeLines).hunks;
      return [h!.oldStart, h!.oldStart + h!.oldLines - 1];
    };
    expect(shown([1100, 500])).toEqual([400, 1399]);
    expect(shown([101, 1051])).toEqual([52, 1051]);
    expect(shown([501, 1451])).toEqual([452, 1451]);
    expect(shown([501, 900, 1500])).toEqual([501, 1500]); // 1,000 lines from the first to the last
    expect(shown([501, 1501])).toEqual([401, 1400]); // one line too far apart: the first cause line decides
  });

  it("R134: a line over 500 characters is cut and cutLines says so; one of 500 is not", () => {
    const line = (length: number) => ({ oldStart: 1, oldLines: 0, newStart: 1, newLines: 1, lines: ["+" + "x".repeat(length - 1)] });
    expect(viewOf([line(500)])).toMatchObject({ hunks: [line(500)], cutLines: false });
    expect(viewOf([line(500), line(501)])).toMatchObject({ hunks: [line(500), line(500)], cutLines: true, omittedLines: 0 });
  });

  it("R134: a cut does not leave half of a character behind", () => {
    const line = (text: string) => ({ oldStart: 1, oldLines: 0, newStart: 1, newLines: 1, lines: [text] });
    const start = "+" + "x".repeat(498);
    expect(viewOf([line(start + "😀")])).toMatchObject({ hunks: [line(start)], cutLines: true });
  });

  it("R134: a long line that was left out does not set cutLines", () => {
    const long = { oldStart: 1, oldLines: 0, newStart: 1001, newLines: 1, lines: ["+" + "x".repeat(900)] };
    expect(viewOf([hunk("+".repeat(1000)), long])).toMatchObject({ cutLines: false, omittedLines: 1 });
  });
});

describe("R134, R160: the changed lines of a diff that is cut", () => {
  it("R134: afterRanges are those of the whole diff, and null without one", () => {
    const { hunks, afterRanges } = viewOf([hunk("+".repeat(1200)), hunk(" -+ ", 10, 1300)]);
    expect([hunks.map((h) => h.newLines), afterRanges]).toEqual([[1000], [{ start: 1, end: 1200 }, { start: 1301, end: 1301 }]]);
    expect(viewOf([]).afterRanges).toEqual([]);
    // The snapshot can know the changed lines of an edit without a diff (R75).
    const noDiff = fileEdit(`${COPY}/src/a.ts`, [1], { afterRanges: [{ start: 4, end: 6 }] });
    expect(buildSessionView(flowOf([1]), snapshotOf([act(1)], [noDiff]), repos).edits[0]).toMatchObject({ hunks: null, afterRanges: null });
  });

  /** What the screen makes of the edit for a step at these lines of the file, with no cause and no matching activity: the numbers of the hunks shown first and of the others. */
  const shownAt = (edit: ReturnType<typeof viewOf>, lines: [number, number]) =>
    editsForStep({ step: step(1, "shop", { path: "src/a.ts", lines }), causes: [], view: { activities: [], edits: [edit], unmappedEdits: 0, otherActivities: 0 }, matchedSeqs: [], codeBasis: "session_copy" }).map(
      ({ main, rest, changeHidden }) => ({ main: main.map((h) => edit.hunks.indexOf(h)), rest: rest.map((h) => edit.hunks.indexOf(h)), changeHidden }),
    );

  it("R160: a step whose lines of a new file of 1,200 lines are behind the limit has the edit, and is told that its change is not shown", () => {
    const edit = viewOf([hunk("+".repeat(1200))]);
    expect(edit.omittedLines).toBe(200);
    expect(shownAt(edit, [100, 150])).toEqual([{ main: [0], rest: [], changeHidden: false }]);
    expect(shownAt(edit, [1100, 1150])).toEqual([{ main: [], rest: [0], changeHidden: true }]);
    expect(shownAt(edit, [990, 1010])).toEqual([{ main: [0], rest: [], changeHidden: false }]);
  });

  it("R160: of a replaced block that is cut among its removed lines, the steps in the block have the edit and the one in front of it has not", () => {
    const edit = viewOf([hunk("   " + "-".repeat(998) + "+".repeat(998) + "   ", 10, 10)]);
    expect(edit.hunks.map((h) => [h.newStart, h.newLines])).toEqual([[10, 3]]);
    for (const lines of [[13, 1010], [500, 600]] as const) expect([lines, shownAt(edit, [...lines])]).toEqual([lines, [{ main: [], rest: [0], changeHidden: true }]]);
    expect(shownAt(edit, [1, 12])).toEqual([]);
  });

  it("R160: a hunk that got no room is told too", () => {
    const edit = viewOf([hunk("+".repeat(1000)), hunk(" -+ ", 10, 1300)]);
    expect(edit.hunks).toHaveLength(1);
    expect(shownAt(edit, [1290, 1310])).toEqual([{ main: [], rest: [0], changeHidden: true }]);
  });

  const text = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => `line ${from + i}\n`).join("");
  it.each<[string, before: string, after: string]>([
    ["added lines", text(1, 40), text(1, 10) + "new a\nnew b\n" + text(11, 30) + "new c\n" + text(31, 40)],
    ["replaced lines", text(1, 40), text(1, 4) + "new\n" + text(6, 20) + "new\nnew\n" + text(24, 40)],
    ["removals only", text(1, 40), text(1, 9) + text(13, 25) + text(27, 40)],
    ["a removal at the end of the file", text(1, 20), text(1, 17)],
    ["a removal at the start of the file", text(1, 20), text(4, 20)],
    ["an emptied file", text(1, 12), ""],
    ["a new file", "", text(1, 12)],
  ])("R160: for a diff that is not cut (%s) the hunks shown first are those whose own changed lines touch the step", (_, before, after) => {
    const edit = viewOf(diffContents(before, after).hunks!);
    expect(edit.omittedLines).toBe(0);
    for (let start = 1; start <= 45; start++) {
      for (let end = start; end <= 45; end++) {
        const own = edit.hunks.flatMap((h, i) => (afterRangesOf([h]).some((r) => r.start <= end && r.end >= start) ? [i] : []));
        const others = edit.hunks.flatMap((_h, i) => (own.includes(i) ? [] : [i]));
        expect([start, end, shownAt(edit, [start, end])]).toEqual([start, end, own.length === 0 ? [] : [{ main: own, rest: others, changeHidden: false }]]);
      }
    }
  });
});

describe("R135: what the session view leaves out", () => {
  it("R135: no raw input, tool use id, agent id or description, file content, instruction or absolute path", () => {
    const secrets = {
      input: "SECRET-INPUT", toolUseId: "toolu_SECRET", agentId: "agent-SECRET", description: "SECRET-DESCRIPTION",
      before: "SECRET-BEFORE", after: "SECRET-AFTER", instruction: "SECRET-INSTRUCTION",
      "path in the copy": COPY, "path in the base copy": BASE, "path outside every repo": "/elsewhere",
    };
    const actor = { kind: "subagent", agentId: secrets.agentId, agentType: "Explore", description: secrets.description } as const;
    const activities = [act(1, { toolUseId: secrets.toolUseId, input: { content: secrets.input }, toolName: "Write", actor, inputPreview: "Write src/a.ts" }), act(2)];
    const edits = [
      fileEdit(`${COPY}/src/a.ts`, [1], {
        before: { state: "known", text: `${secrets.before}\nold\n` }, after: { state: "known", text: `${secrets.after}\nnew\n` }, hunks: [hunk("-+", 2)], afterRanges: [{ start: 2, end: 2 }],
      }),
      fileEdit(`${BASE}/src/b.ts`, [1], { hunks: [hunk("+")] }),
      fileEdit("/elsewhere/notes.md", [1], { hunks: [hunk("+")] }),
    ];
    const snapshot = { ...snapshotOf(activities, edits), instructions: [{ index: 1, at: null, source: "user", text: secrets.instruction, preview: secrets.instruction }] } as SessionRead;
    const view = buildSessionView(flowOf([1], [{ line: editLine(0, 2), activitySeqs: [2] }]), snapshot, repos);
    expect([view.activities.length, view.edits.map((e) => e.path), view.unmappedEdits]).toEqual([2, ["src/a.ts", "src/b.ts"], 1]);
    const text = JSON.stringify(view);
    expect(Object.entries(secrets).filter(([, secret]) => text.includes(secret)).map(([field]) => field)).toEqual([]);
  });
});
