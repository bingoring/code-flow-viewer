import { describe, expect, it } from "vitest";
import { verifyActivities } from "../../../src/server/verify/activities";
import type { SanitizedFlow, SanitizeResult } from "../../../src/server/verify/sanitize";

type A = SanitizeResult["activities"][number];

const repos = [
  { repoKey: "app", copyPath: "/work/app-copy", baseCopyPath: "/work/app" },
  { repoKey: "web", copyPath: "/work/web" },
];

function node(ref: string, path: string, lineStart: number, lineEnd: number, repo = "app") {
  return { ref, node: { repo, kind: "function" as const, locator: `${path}#${ref}`, name: ref, path, lineStart, lineEnd, inputs: [], outputs: [] } };
}
const flow = (steps: SanitizedFlow["steps"]): SanitizedFlow => ({ title: "t", sessionTaskIndex: 1, steps, links: [], entries: [] });
const flows = [flow([node("s1", "src/a.ts", 10, 20), { ref: "g", group: { name: "grp", ownerRef: "s1" } }, node("s2", "src/b.ts", 1, 5)])];

function act(over: Partial<A> & { path?: string; repo?: string; lineStart?: number; lineEnd?: number } = {}): A {
  const { path, repo, lineStart, lineEnd, ...rest } = over;
  return {
    seq: 1,
    kind: "read",
    summary: "s",
    targets: [{ repo: repo ?? "app", path: path ?? "src/a.ts", ...(lineStart === undefined ? {} : { lineStart }), ...(lineEnd === undefined ? {} : { lineEnd }) }],
    mapping: [{ flow: 0, step: "s1" }],
    ...rest,
  } as A;
}

const sessionActivities = (input: unknown, seq = 1) => [{ seq, input }];
const run = (activities: A[], input: unknown = { command: "sed -n 12,14p src/a.ts" }, seq = 1) =>
  verifyActivities({ activities, flows, sessionActivities: sessionActivities(input, seq), repos });
const verdictOf = (out: ReturnType<typeof run>, i = 0) => out[0]!.mappings[i]!.verdict;

describe("verifyActivities (R120)", () => {
  it("R120: a shell input that names the file, with an overlapping line range, is a match", () => {
    const out = run([act({ kind: "run", lineStart: 12, lineEnd: 14 })]);
    expect(out[0]).toMatchObject({ seq: 1, kind: "run", summary: "s" });
    expect(out[0]!.targets).toEqual([{ repoKey: "app", path: "src/a.ts", lineStart: 12, lineEnd: 14, mentioned: true }]);
    expect(out[0]!.mappings).toEqual([{ flowIndex: 0, stepRef: "s1", verdict: "match" }]);
  });
  it("R120: ranges that touch at one line overlap; ranges that miss each other are a guess", () => {
    expect(verdictOf(run([act({ lineStart: 20, lineEnd: 30 })]))).toBe("match");
    expect(verdictOf(run([act({ lineStart: 1, lineEnd: 10 })]))).toBe("match");
    expect(verdictOf(run([act({ lineStart: 21, lineEnd: 30 })]))).toBe("guess");
    expect(verdictOf(run([act({ lineStart: 1, lineEnd: 9 })]))).toBe("guess");
    expect(verdictOf(run([act({ lineStart: 12, lineEnd: 14 })]))).toBe("match");
  });
  it("R120: a target without a full line range matches on the file alone", () => {
    expect(verdictOf(run([act()]))).toBe("match");
    expect(verdictOf(run([act({ lineStart: 99 })]))).toBe("match");
    expect(verdictOf(run([act({ lineEnd: 99 })]))).toBe("match");
  });
  it("R120: an inverted target range never overlaps", () => {
    expect(verdictOf(run([act({ lineStart: 15, lineEnd: 12 })]))).toBe("guess");
  });
  it("R120: another file, another repo or a file the step's node does not hold is a guess", () => {
    expect(verdictOf(run([act({ path: "src/b.ts" })], { file: "src/b.ts" }))).toBe("guess");
    expect(verdictOf(run([act({ repo: "web" })]))).toBe("guess");
    expect(verdictOf(run([act({ path: "src/a.ts" })], { command: "ls" }))).toBe("guess");
  });
  it("R120: a target that is not mentioned in the input is a guess, even when the path equals the node's", () => {
    const out = run([act()], { command: "cat other.ts" });
    expect(out[0]!.targets[0]!.mentioned).toBe(false);
    expect(out[0]!.mappings[0]!.verdict).toBe("guess");
  });
  it("R120: any one mentioned target that fits is enough", () => {
    const a = act({ mapping: [{ flow: 0, step: "s2" }] });
    a.targets = [
      { repo: "app", path: "src/a.ts" },
      { repo: "app", path: "src/b.ts" },
    ];
    const out = run([a], { command: "cat src/b.ts" });
    expect(out[0]!.targets.map((t) => t.mentioned)).toEqual([false, true]);
    expect(out[0]!.mappings[0]!.verdict).toBe("match");
    // The mentioned target is the one that misses the node: still a guess.
    const b = { ...a, mapping: [{ flow: 0, step: "s1" }] };
    expect(run([b], { command: "cat src/b.ts" })[0]!.mappings[0]!.verdict).toBe("guess");
  });
  it("R120: a ./ target and an absolute path inside the copy or the base copy match", () => {
    expect(verdictOf(run([act({ path: "./src/a.ts" })]))).toBe("match");
    const copy = run([act({ path: "/work/app-copy/src/a.ts" })]);
    expect(copy[0]!.targets[0]!.path).toBe("src/a.ts");
    expect(copy[0]!.mappings[0]!.verdict).toBe("match");
    const base = run([act({ path: "/work/app/src/a.ts" })]);
    expect(base[0]!.targets[0]!.path).toBe("src/a.ts");
    expect(base[0]!.mappings[0]!.verdict).toBe("match");
  });
  it("R120: an absolute path is made relative to the target repo's own roots, the longest one", () => {
    const nested = [{ repoKey: "app", copyPath: "/work", baseCopyPath: "/work/app" }, { repoKey: "web", copyPath: "/work/web" }];
    const out = verifyActivities({ activities: [act({ path: "/work/app/src/a.ts" })], flows, sessionActivities: sessionActivities({ f: "a.ts" }), repos: nested });
    expect(out[0]!.targets[0]!.path).toBe("src/a.ts");
    // A path inside another repo's root is not inside this target's repo.
    const other = run([act({ path: "/work/web/src/a.ts" })], { f: "a.ts" });
    expect(other[0]!.targets[0]!.path).toBe("/work/web/src/a.ts");
    expect(other[0]!.mappings[0]!.verdict).toBe("guess");
  });
  it("R120: a target in a Claude Code worktree of the repo counts for the repo's own path", () => {
    for (const path of ["/work/app/.claude/worktrees/w1/src/a.ts", "/work/app-copy/.claude/worktrees/w1/src/a.ts", ".claude/worktrees/w1/src/a.ts", "./.claude/worktrees/w1/src/a.ts"]) {
      const out = run([act({ path, lineStart: 12, lineEnd: 14 })], { file_path: path });
      expect([path, out[0]!.targets[0]]).toEqual([path, { repoKey: "app", path: "src/a.ts", lineStart: 12, lineEnd: 14, mentioned: true }]);
      expect([path, out[0]!.mappings[0]!.verdict]).toEqual([path, "match"]);
    }
    // Another file of the worktree, and another repo's worktree, are still no match.
    expect(verdictOf(run([act({ path: "/work/app/.claude/worktrees/w1/src/b.ts" })], { f: "src/b.ts" }))).toBe("guess");
    expect(verdictOf(run([act({ path: "/work/web/.claude/worktrees/w1/src/a.ts", repo: "web" })], { f: "src/a.ts" }))).toBe("guess");
    // A copy that is itself a worktree folder is the longer root.
    const inside = [{ repoKey: "app", copyPath: "/work/app/.claude/worktrees/w1", baseCopyPath: "/work/app" }];
    const out = verifyActivities({ activities: [act({ path: "/work/app/.claude/worktrees/w1/src/a.ts" })], flows, sessionActivities: sessionActivities({ f: "a.ts" }), repos: inside });
    expect([out[0]!.targets[0]!.path, out[0]!.mappings[0]!.verdict]).toEqual(["src/a.ts", "match"]);
  });
  it("R120: an absolute path outside both roots stays as it is and never matches", () => {
    const out = run([act({ path: "/elsewhere/src/a.ts" })], { f: "a.ts" });
    expect(out[0]!.targets[0]).toMatchObject({ path: "/elsewhere/src/a.ts", mentioned: true });
    expect(out[0]!.mappings[0]!.verdict).toBe("guess");
    // Even when the node claims that same absolute path.
    const absFlows = [flow([node("s1", "/elsewhere/src/a.ts", 1, 5)])];
    const same = verifyActivities({ activities: [act({ path: "/elsewhere/src/a.ts" })], flows: absFlows, sessionActivities: sessionActivities({ f: "a.ts" }), repos });
    expect(same[0]!.mappings[0]!.verdict).toBe("guess");
    // A target repo that is not in the list has no roots.
    expect(run([act({ repo: "ghost", path: "/work/app/src/a.ts" })], { f: "a.ts" })[0]!.mappings[0]!.verdict).toBe("guess");
  });
  it("R120: a path with a .. segment never matches", () => {
    const absFlows = [flow([node("s1", "../a.ts", 1, 5)])];
    const out = verifyActivities({ activities: [act({ path: "../a.ts" })], flows: absFlows, sessionActivities: sessionActivities({ f: "a.ts" }), repos });
    expect(out[0]!.mappings[0]!.verdict).toBe("guess");
  });
  it("R120: a step of a group is a guess", () => {
    expect(verdictOf(run([act({ mapping: [{ flow: 0, step: "g" }] })]))).toBe("guess");
  });
  it("R120: a mapping outside the flow has no verdict", () => {
    const out = run([act({ mapping: [{ flow: 0, step: null }] })]);
    expect(out[0]!.mappings).toEqual([{ flowIndex: 0, stepRef: null, verdict: null }]);
  });
  it("R120: a mapping to a flow or step that does not exist is never a match", () => {
    expect(verdictOf(run([act({ mapping: [{ flow: 5, step: "s1" }] })]))).toBe("guess");
    expect(verdictOf(run([act({ mapping: [{ flow: 0, step: "nope" }] })]))).toBe("guess");
  });
  it("R120: every mapping of an activity is judged on its own", () => {
    const out = verifyActivities({
      activities: [act({ mapping: [{ flow: 0, step: "s1" }, { flow: 0, step: "s2" }, { flow: 1, step: null }] })],
      flows,
      sessionActivities: sessionActivities({ command: "cat src/a.ts" }),
      repos,
    });
    expect(out[0]!.mappings.map((m) => m.verdict)).toEqual(["match", "guess", null]);
  });
  it("R120: mentioned looks at the raw input of the session activity with the same seq", () => {
    const sess = [{ seq: 1, input: { f: "other.ts" } }, { seq: 2, input: { f: "a.ts" } }];
    const out = verifyActivities({ activities: [act({ seq: 2 })], flows, sessionActivities: sess, repos });
    expect(out[0]!.targets[0]!.mentioned).toBe(true);
    const out1 = verifyActivities({ activities: [act({ seq: 1 })], flows, sessionActivities: sess, repos });
    expect(out1[0]!.targets[0]!.mentioned).toBe(false);
  });
  it("R120: a missing session activity, an input that cannot be stringified or an empty file name is not mentioned", () => {
    expect(run([act({ seq: 7 })])[0]!.targets[0]!.mentioned).toBe(false);
    expect(run([act()], () => 1)[0]!.targets[0]!.mentioned).toBe(false);
    expect(run([act({ path: "src/" })], { f: "anything" })[0]!.targets[0]!.mentioned).toBe(false);
    expect(run([act({ path: "src/a.ts/" })], { f: "src/a.ts/" })[0]!.targets[0]!.mentioned).toBe(false);
  });
  it("R120: the file name is matched as written, also when JSON escaping changes it", () => {
    expect(run([act({ path: 'src/we"ird.ts' })], { command: 'cat src/we"ird.ts' })[0]!.targets[0]!.mentioned).toBe(true);
    expect(run([act({ path: "src/back\\slash.ts" })], { command: "cat back\\slash.ts" })[0]!.targets[0]!.mentioned).toBe(true);
    expect(run([act({ path: "src/A.ts" })], { command: "cat a.ts" })[0]!.targets[0]!.mentioned).toBe(false);
  });
  it("R120: targets without line numbers carry no range keys", () => {
    const t = run([act()])[0]!.targets[0]!;
    expect("lineStart" in t).toBe(false);
    expect("lineEnd" in t).toBe(false);
  });
  it("R120: an activity without targets or mappings maps to nothing", () => {
    const out = run([act({ targets: [], mapping: [] })]);
    expect(out[0]).toMatchObject({ targets: [], mappings: [] });
  });
});
