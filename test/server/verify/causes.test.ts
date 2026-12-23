import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { mapFileEditToRepo } from "../../../src/server/analysis/inputs";
import { CodeReader } from "../../../src/server/verify/codeReader";
import { verifyCauses } from "../../../src/server/verify/causes";
import type { Place } from "../../../src/server/verify/places";
import type { SanitizedFlow } from "../../../src/server/verify/sanitize";
import type { FileEdit, Hunk } from "../../../src/shared/api";
import { scratch } from "../../helpers/scratch";

const s = scratch();
afterEach(() => s.cleanup());

type Cause = NonNullable<SanitizedFlow["debug"]>["causes"][number];

function flowOf(causes: Cause[]): SanitizedFlow {
  return {
    title: "t",
    sessionTaskIndex: 1,
    steps: [],
    links: [],
    entries: [],
    debug: { symptom: { source: "s", errorType: "e", message: "m" }, errorStep: "err", causes },
  };
}
const state = (line: number, path = "src/a.ts", repo = "app", activitySeqs: number[] = []): Cause => ({ step: "st", line: { repo, path, line }, name: "c", activitySeqs });
const before = (beforeLine: number, path = "src/a.ts", repo = "app"): Cause => ({ step: "st", line: { repo, path, beforeLine }, name: "c", activitySeqs: [] });

function edit(path: string, hunks: Hunk[] | null): FileEdit {
  return { path, activitySeqs: [1], before: { state: "unknown", reason: "no_base" }, after: { state: "unknown", reason: "no_base" }, source: "edit_input", hunks, afterRanges: null, shellMentionAfterLastEdit: false, diffTimedOut: false };
}
const hunk = (lines: string[], oldStart = 10): Hunk => ({ oldStart, oldLines: 0, newStart: oldStart, newLines: 0, lines });

function env() {
  const root = s.realDir("cfv-cause-");
  mkdirSync(join(root, "src"));
  writeFileSync(join(root, "src", "a.ts"), "l1\nl2\nl3\n");
  const base = s.realDir("cfv-cause-base-");
  const repos = [{ repoKey: "app", copyPath: root, baseCopyPath: base }];
  return { root, base, repos, reader: new CodeReader(new Map([["app", root]])) };
}

const nothingChanged = async (_: Place): Promise<boolean> => false;
async function run(flow: SanitizedFlow, fileEdits: FileEdit[] = [], pathIssues = new Set<string>(), changed = nothingChanged) {
  const { repos, reader } = cur!;
  return verifyCauses({ flow, session: { fileEdits }, repos, reader, pathIssues, changed });
}
let cur: ReturnType<typeof env> | undefined;

async function setup() {
  cur = env();
  return cur;
}

describe("verifyCauses state shape (R121)", () => {
  it("R121: a line inside the file is confirmed and keeps its state shape", async () => {
    await setup();
    const out = await run(flowOf([state(2, "./src/a.ts", "app", [4, 5])]));
    expect(out).toEqual({
      symptom: { source: "s", errorType: "e", message: "m" },
      errorStepRef: "err",
      causes: [{ stepRef: "st", line: { kind: "state", repoKey: "app", path: "src/a.ts", line: 2 }, name: "c", activitySeqs: [4, 5], verdict: { confirmed: true } }],
    });
  });
  it("R121: the first and the last line are inside, line 0 and one past the end are not", async () => {
    await setup();
    const out = await run(flowOf([state(1), state(3), state(4)]));
    expect(out!.causes.map((c) => c.verdict)).toEqual([{ confirmed: true }, { confirmed: true }, { confirmed: false, reason: "line_out_of_range" }]);
  });
  it("R121: a path that failed R108 is path_outside_copy without reading the file", async () => {
    const e = await setup();
    const reads: string[] = [];
    const reader = new CodeReader(new Map([["app", e.root]]), { onDiskRead: (p) => reads.push(p) });
    const out = await verifyCauses({ flow: flowOf([state(1, "../escape.ts"), state(1, "src/a.ts")]), session: { fileEdits: [] }, repos: e.repos, reader, pathIssues: new Set(["app\0../escape.ts", "app\0src/a.ts"]), changed: nothingChanged });
    expect(out!.causes.map((c) => c.verdict)).toEqual([{ confirmed: false, reason: "path_outside_copy" }, { confirmed: false, reason: "path_outside_copy" }]);
    expect(reads).toEqual([]);
    expect(reader.fileStates()).toEqual([]);
  });
  it("R121: a path issue is keyed by repo too", async () => {
    await setup();
    const out = await run(flowOf([state(1)]), [], new Set(["other\0src/a.ts"]));
    expect(out!.causes[0]!.verdict).toEqual({ confirmed: true });
  });
  it("R121: the reader's reason is passed on: file_missing, repo_missing, file_unreadable", async () => {
    const e = await setup();
    writeFileSync(join(e.root, "src", "bin.dat"), Buffer.from([65, 0, 66]));
    const out = await run(flowOf([state(1, "src/nope.ts"), state(1, "src/a.ts", "ghost"), state(1, "src/bin.dat")]));
    expect(out!.causes.map((c) => c.verdict)).toEqual([
      { confirmed: false, reason: "file_missing" },
      { confirmed: false, reason: "repo_missing" },
      { confirmed: false, reason: "file_unreadable" },
    ]);
  });
  it("R327: a line that is not the one it was when the flows were found is not confirmed", async () => {
    const e = await setup();
    writeFileSync(join(e.root, "src", "b.ts"), "l1\n");
    const edits = [edit(join(e.root, "src/a.ts"), [hunk([" a"], 2)])];
    const asked: Place[] = [];
    const out = await run(flowOf([state(2, "src/a.ts"), state(1, "src/b.ts"), state(1, "src/nope.ts"), before(2)]), edits, new Set(), async (p) => (asked.push(p), p.path !== "src/b.ts"));
    // The place reaches from the top of the file: the same text at the same number can be another line.
    expect(asked).toEqual([{ repoKey: "app", path: "src/a.ts", from: 1, to: 2 }, { repoKey: "app", path: "src/b.ts", from: 1, to: 1 }]);
    // A line of a session edit is looked for in the session, which is stored.
    expect(out!.causes.map((c) => c.verdict)).toEqual([{ confirmed: false, reason: "file_changed" }, { confirmed: true }, { confirmed: false, reason: "file_missing" }, { confirmed: true }]);
  });
  it("R121: a flow without debug has nothing to judge", async () => {
    await setup();
    expect(await run({ title: "t", sessionTaskIndex: 1, steps: [], links: [], entries: [] })).toBeNull();
  });
});

describe("verifyCauses before shape (R121)", () => {
  it("R121: hunk lines are only context (leading space) or removed (leading -) lines in old numbering", async () => {
    const e = await setup();
    const lines = [" ctx10", "-old11", "+new11", "+new12", " ctx12", "-old13"];
    const edits = [edit(join(e.root, "src/a.ts"), [hunk(lines)])];
    const out = await run(flowOf([before(10), before(11), before(12), before(13), before(14), before(9)]), edits);
    expect(out!.causes.map((c) => c.line.kind)).toEqual(["edit", "edit", "edit", "edit", "unresolved", "unresolved"]);
    expect(out!.causes.map((c) => c.verdict)).toEqual([
      { confirmed: true },
      { confirmed: true },
      { confirmed: true },
      { confirmed: true },
      { confirmed: false, reason: "edit_not_found" },
      { confirmed: false, reason: "edit_not_found" },
    ]);
    expect(out!.causes[0]!.line).toEqual({ kind: "edit", fileEditIndex: 0, beforeLine: 10 });
  });
  it("R121: counting added lines as old lines would shift the lookup, so a line past the old range stays unresolved", async () => {
    const e = await setup();
    // old lines 5..6 only; the three added lines would stretch it to 5..9 if counted.
    const edits = [edit(join(e.root, "src/a.ts"), [hunk([" a", "+x", "+y", "+z", "-b"], 5)])];
    const out = await run(flowOf([before(6), before(7), before(9)]), edits);
    expect(out!.causes.map((c) => c.line.kind)).toEqual(["edit", "unresolved", "unresolved"]);
  });
  it("R121: a pure addition hunk holds no old line", async () => {
    const e = await setup();
    const edits = [edit(join(e.root, "src/a.ts"), [hunk(["+a", "+b"], 5)])];
    expect((await run(flowOf([before(5), before(6)]), edits))!.causes.map((c) => c.line.kind)).toEqual(["unresolved", "unresolved"]);
  });
  it("R121: several hunks are searched, each with its own oldStart", async () => {
    const e = await setup();
    const edits = [edit(join(e.root, "src/a.ts"), [hunk([" a", "-b"], 2), hunk([" c", " d"], 50)])];
    const out = await run(flowOf([before(3), before(51), before(4), before(49)]), edits);
    expect(out!.causes.map((c) => c.line.kind)).toEqual(["edit", "edit", "unresolved", "unresolved"]);
  });
  it("R121: the edit's file is the cause's repo and path; another path or another repo does not match", async () => {
    const e = await setup();
    const edits = [edit(join(e.root, "src/other.ts"), [hunk([" a"], 1)])];
    expect((await run(flowOf([before(1)]), edits))!.causes[0]!.verdict).toEqual({ confirmed: false, reason: "edit_not_found" });
    const e2 = [edit(join(e.root, "src/a.ts"), [hunk([" a"], 1)])];
    expect((await run(flowOf([before(1, "src/a.ts", "web")]), e2))!.causes[0]!.verdict).toEqual({ confirmed: false, reason: "edit_not_found" });
    expect((await run(flowOf([before(1, "./src/a.ts")]), e2))!.causes[0]!.line).toEqual({ kind: "edit", fileEditIndex: 0, beforeLine: 1 });
  });
  it("R121: an edit outside every root maps to no repo", async () => {
    await setup();
    const edits = [edit("/elsewhere/src/a.ts", [hunk([" a"], 1)])];
    expect((await run(flowOf([before(1)]), edits))!.causes[0]!.verdict).toEqual({ confirmed: false, reason: "edit_not_found" });
  });
  it("R121: an edit under the base copy is found (temp worktree run), with the index in session.fileEdits", async () => {
    const e = await setup();
    const edits = [edit(join(e.root, "src/z.ts"), [hunk([" a"], 1)]), edit(join(e.base, "src/a.ts"), [hunk([" a", " b"], 7)])];
    const out = await run(flowOf([before(8)]), edits);
    expect(out!.causes[0]).toMatchObject({ line: { kind: "edit", fileEditIndex: 1, beforeLine: 8 }, verdict: { confirmed: true } });
  });
  it("R121: when the copy and its base copy are both edited, the first edit that holds the line wins", async () => {
    const e = await setup();
    const edits = [
      edit(join(e.root, "src/a.ts"), [hunk([" a"], 3)]),
      edit(join(e.base, "src/a.ts"), [hunk([" a", " b"], 7)]),
      edit(join(e.root, "src/a.ts"), [hunk([" a", " b"], 7)]),
    ];
    const out = await run(flowOf([before(8), before(3), before(99)]), edits);
    expect(out!.causes.map((c) => c.line)).toEqual([
      { kind: "edit", fileEditIndex: 1, beforeLine: 8 },
      { kind: "edit", fileEditIndex: 0, beforeLine: 3 },
      { kind: "unresolved", repoKey: "app", path: "src/a.ts", beforeLine: 99 },
    ]);
  });
  it("R121: an edit in a Claude Code worktree of the repo counts for the repo's own path", async () => {
    const e = await setup();
    // The worktree is gone, so the run judges the repo root: both roots are the same folder.
    const repos = [{ repoKey: "app", copyPath: e.root, baseCopyPath: e.root }];
    const causeLines = async (edits: FileEdit[], ...lines: number[]) =>
      (await verifyCauses({ flow: flowOf(lines.map((n) => before(n))), session: { fileEdits: edits }, repos, reader: e.reader, pathIssues: new Set(), changed: nothingChanged }))!.causes.map((c) => [c.line, c.verdict.confirmed]);
    const other = edit(join(e.root, "src/b.ts"), [hunk([" a", "-b"], 7)]);
    const inWorktree = edit(join(e.root, ".claude/worktrees/w1/src/a.ts"), [hunk([" a", "-b"], 7)]);
    expect(await causeLines([other, inWorktree], 8, 9)).toEqual([
      [{ kind: "edit", fileEditIndex: 1, beforeLine: 8 }, true],
      [{ kind: "unresolved", repoKey: "app", path: "src/a.ts", beforeLine: 9 }, false],
    ]);
    // The same file edited in the main copy as well: the edit that holds the line is taken, in session order.
    const inMain = edit(join(e.root, "src/a.ts"), [hunk([" a"], 2)]);
    expect(await causeLines([inMain, inWorktree], 8, 2)).toEqual([
      [{ kind: "edit", fileEditIndex: 1, beforeLine: 8 }, true],
      [{ kind: "edit", fileEditIndex: 0, beforeLine: 2 }, true],
    ]);
  });
  it("R121: hunks that are null, or have no such line, are unresolved with edit_not_found", async () => {
    const e = await setup();
    const out = await run(flowOf([before(1)]), [edit(join(e.root, "src/a.ts"), null)]);
    expect(out!.causes[0]).toMatchObject({ line: { kind: "unresolved", repoKey: "app", path: "src/a.ts", beforeLine: 1 }, verdict: { confirmed: false, reason: "edit_not_found" } });
    // A null-hunk edit does not hide a later edit that has hunks.
    const e2 = await run(flowOf([before(1)]), [edit(join(e.root, "src/a.ts"), null), edit(join(e.root, "src/a.ts"), [hunk([" a"], 1)])]);
    expect(e2!.causes[0]!.line).toEqual({ kind: "edit", fileEditIndex: 1, beforeLine: 1 });
  });
  it("R121: no file edits at all is edit_not_found", async () => {
    await setup();
    expect((await run(flowOf([before(1)])))!.causes[0]!.verdict).toEqual({ confirmed: false, reason: "edit_not_found" });
  });
  it("R121: a before-shaped path that failed R108 is path_outside_copy and stays unresolved", async () => {
    const e = await setup();
    const edits = [edit(join(e.root, "src/a.ts"), [hunk([" a"], 1)])];
    const out = await run(flowOf([before(1)]), edits, new Set(["app\0src/a.ts"]));
    expect(out!.causes[0]).toMatchObject({ line: { kind: "unresolved" }, verdict: { confirmed: false, reason: "path_outside_copy" } });
  });
});

describe("mapFileEditToRepo (R121)", () => {
  it("R121: the longest root wins, through copyPath or baseCopyPath", () => {
    const repos = [
      { repoKey: "outer", copyPath: "/w" },
      { repoKey: "inner", copyPath: "/w/tmp-1", baseCopyPath: "/w/inner" },
    ];
    expect(mapFileEditToRepo("/w/inner/src/a.ts", repos)).toEqual({ repoKey: "inner", repoPath: "src/a.ts" });
    expect(mapFileEditToRepo("/w/tmp-1/src/a.ts", repos)).toEqual({ repoKey: "inner", repoPath: "src/a.ts" });
    expect(mapFileEditToRepo("/w/other/a.ts", repos)).toEqual({ repoKey: "outer", repoPath: "other/a.ts" });
    expect(mapFileEditToRepo("/x/a.ts", repos)).toBeNull();
    // A Claude Code worktree below the root is a root of its own, also when the copy is that worktree.
    const root = [{ repoKey: "app", copyPath: "/w/app", baseCopyPath: "/w/app" }];
    expect(mapFileEditToRepo("/w/app/.claude/worktrees/w1/src/a.ts", root)).toEqual({ repoKey: "app", repoPath: "src/a.ts" });
    expect(mapFileEditToRepo("/w/app/.claude/worktrees/w1/src/a.ts", [{ repoKey: "app", copyPath: "/w/app/.claude/worktrees/w1" }])).toEqual({ repoKey: "app", repoPath: "src/a.ts" });
    expect(mapFileEditToRepo("/w/app/.claude/worktrees/w1", root)).toEqual({ repoKey: "app", repoPath: ".claude/worktrees/w1" });
    for (const rel of [".claude/settings.json", "packages/.claude/worktrees/w1/a.ts", ".claude/worktrees-old/w1/a.ts"]) {
      expect(mapFileEditToRepo(`/w/app/${rel}`, root)).toEqual({ repoKey: "app", repoPath: rel });
    }
    // A sibling folder that only shares a name prefix is not inside the root.
    expect(mapFileEditToRepo("/w/inner-two/a.ts", [{ repoKey: "inner", copyPath: "/w/inner" }])).toBeNull();
  });
});
