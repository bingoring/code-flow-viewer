import { describe, it, expect, afterEach } from "vitest";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { resolveInCopy, sanitizeFlows } from "../../../src/server/verify/sanitize";
import type { Flows } from "../../../src/server/analysis/merge";
import type { NodeKind } from "../../../src/shared/analyzerSchema";
import { scratch } from "../../helpers/scratch";

const s = scratch();
afterEach(() => s.cleanup());

type Step = Flows[number]["steps"][number];
type Flow = Flows[number];

function node(
  ref: string,
  over: { path?: string; locator?: string; kind?: NodeKind; child?: Step["child"] } = {},
): Step {
  return {
    ref,
    ...(over.child ? { child: over.child } : {}),
    node: {
      repo: "app",
      kind: over.kind ?? "function",
      locator: over.locator ?? `${over.path ?? "src/a.ts"}#fn_${ref}`,
      name: ref,
      path: over.path ?? "src/a.ts",
      lineStart: 1,
      lineEnd: 2,
      inputs: [],
      outputs: [],
    },
  };
}

function flow(over: Partial<Flow> & { steps: Step[] }): Flow {
  return { title: "t", sessionTaskIndex: 1, links: [], entries: [], ...over };
}

function env() {
  const root = s.realDir("cfv-san-copy-");
  const outside = s.realDir("cfv-san-out-");
  mkdirSync(join(root, "src"));
  writeFileSync(join(root, "src", "a.ts"), "x");
  writeFileSync(join(outside, "secret.ts"), "x");
  return { root, outside };
}

const ctxOf = (root: string, seqs = [1, 2, 3], instr = [1, 2]) => ({
  seqs: new Set(seqs),
  instructionIndexes: new Set(instr),
  copyRoots: new Map([["app", root]]),
});

describe("resolveInCopy (R108)", () => {
  it("R108: a plain relative path and ./ prefixed path resolve inside the copy", async () => {
    const { root } = env();
    expect(await resolveInCopy(root, "src/a.ts")).toBe(join(root, "src", "a.ts"));
    expect(await resolveInCopy(root, "./src/a.ts")).toBe(join(root, "src", "a.ts"));
    expect(await resolveInCopy(root, "src/missing/deep.ts")).toBe(join(root, "src", "missing", "deep.ts"));
  });
  it("R108: absolute paths, .. segments and empty paths are null", async () => {
    const { root, outside } = env();
    expect(await resolveInCopy(root, join(outside, "secret.ts"))).toBeNull();
    expect(await resolveInCopy(root, "a/../b")).toBeNull();
    expect(await resolveInCopy(root, "../x")).toBeNull();
    expect(await resolveInCopy(root, "")).toBeNull();
    expect(await resolveInCopy(root, "./")).toBeNull();
  });
  it("R108: a symlink pointing outside the copy is null", async () => {
    const { root, outside } = env();
    symlinkSync(outside, join(root, "link"));
    expect(await resolveInCopy(root, "link/secret.ts")).toBeNull();
  });
  it("R108: a symlink escape through a missing sub-folder is null", async () => {
    const { root, outside } = env();
    symlinkSync(outside, join(root, "link"));
    expect(await resolveInCopy(root, "link/nope/deep/x.ts")).toBeNull();
  });
  it("R108: a symlink that stays inside the copy is allowed", async () => {
    const { root } = env();
    symlinkSync(join(root, "src"), join(root, "alias"));
    expect(await resolveInCopy(root, "alias/a.ts")).toBe(join(root, "src", "a.ts"));
  });
});

describe("sanitizeFlows R108", () => {
  it("R108: ./ prefixes are stripped from node paths, locator file slots, evidence and cause lines", async () => {
    const { root } = env();
    const f = flow({
      steps: [node("a", { path: "./src/a.ts", locator: "./src/a.ts#go" }), node("b")],
      links: [{ from: "a", to: "b", kind: "call", evidence: [{ repo: "app", path: "./src/a.ts", line: 1 }] }],
      entries: [{ step: "a", basis: "none" }],
      debug: {
        symptom: { source: "s", errorType: "e", message: "m" },
        errorStep: "a",
        causes: [{ step: "a", line: { repo: "app", path: "./src/a.ts", line: 1 }, name: "c", activitySeqs: [] }],
      },
    });
    const r = await sanitizeFlows([f], [], ctxOf(root));
    const out = r.flows[0]!;
    expect(out.steps[0]!.node!.path).toBe("src/a.ts");
    expect(out.steps[0]!.node!.locator).toBe("src/a.ts#go");
    expect(out.links[0]!.evidence[0]!.path).toBe("src/a.ts");
    expect(out.debug!.causes[0]!.line.path).toBe("src/a.ts");
    expect(r.pathIssues.size).toBe(0);
    expect(f.steps[0]!.node!.path).toBe("./src/a.ts"); // input not mutated
  });

  it("R108: bad node, evidence and cause paths land in pathIssues and are kept; stack files are dropped", async () => {
    const { root, outside } = env();
    symlinkSync(outside, join(root, "link"));
    const abs = join(outside, "secret.ts");
    const f = flow({
      steps: [node("a", { path: abs }), node("b", { path: "x/../y.ts" }), node("c", { path: "link/nope/z.ts" })],
      links: [{ from: "a", to: "b", kind: "call", evidence: [{ repo: "app", path: "../e.ts", line: 1 }] }],
      entries: [{ step: "a", basis: "none" }],
      debug: {
        symptom: {
          source: "s",
          errorType: "e",
          message: "m",
          stackFiles: [
            { repo: "app", path: "src/a.ts" },
            { repo: "app", path: "link/secret.ts" },
          ],
        },
        errorStep: "a",
        causes: [{ step: "a", line: { repo: "app", path: "/etc/passwd", beforeLine: 3 }, name: "c", activitySeqs: [] }],
      },
    });
    const r = await sanitizeFlows([f], [], ctxOf(root));
    const out = r.flows[0]!;
    expect(out.steps[0]!.node!.path).toBe(abs);
    expect(out.debug!.symptom.stackFiles).toEqual([{ repo: "app", path: "src/a.ts" }]);
    expect(r.pathIssues).toEqual(
      new Set([`app\0${abs}`, "app\0x/../y.ts", "app\0link/nope/z.ts", "app\0../e.ts", "app\0/etc/passwd"]),
    );
    expect(r.warnings.some((w) => /stack file/.test(w))).toBe(true);
  });

  it("R108: a locator file slot that escapes through a symlink is a path issue, even when node.path is fine", async () => {
    const { root, outside } = env();
    symlinkSync(outside, join(root, "link"));
    const f = flow({
      steps: [node("a", { path: "src/a.ts", locator: "link/secret.ts#go" }), node("b", { kind: "endpoint", locator: "GET /x" })],
      entries: [{ step: "a", basis: "none" }],
    });
    const r = await sanitizeFlows([f], [], ctxOf(root));
    expect(r.pathIssues).toEqual(new Set(["app\0link/secret.ts"]));
  });

  it("R108: a send locator's file slot is checked and ./ stripped", async () => {
    const { root, outside } = env();
    symlinkSync(outside, join(root, "link"));
    const f = flow({
      steps: [
        node("a", { kind: "send", locator: "send:action:go@./src/a.ts#emit" }),
        node("b", { kind: "db_query", path: "link/secret.ts", locator: "link/secret.ts#q@db:users" }),
      ],
      entries: [{ step: "a", basis: "none" }],
    });
    const r = await sanitizeFlows([f], [], ctxOf(root));
    expect(r.flows[0]!.steps[0]!.node!.locator).toBe("send:action:go@src/a.ts#emit");
    expect(r.pathIssues).toEqual(new Set(["app\0link/secret.ts"]));
  });

  it("R108: a repo without a copy root makes its paths issues", async () => {
    const { root } = env();
    const f = flow({ steps: [node("a")], entries: [{ step: "a", basis: "none" }] });
    const r = await sanitizeFlows([f], [], { ...ctxOf(root), copyRoots: new Map() });
    expect(r.pathIssues).toEqual(new Set(["app\0src/a.ts"]));
  });
});

describe("sanitizeFlows R109", () => {
  it("R109: unknown basisActivitySeq is removed and the entry is rejected; unknown activitySeqs elements are removed", async () => {
    const { root } = env();
    const f = flow({
      steps: [node("a"), node("b")],
      entries: [
        { step: "a", basis: "session_activity", basisActivitySeq: 99 },
        { step: "b", basis: "session_activity", basisActivitySeq: 2 },
      ],
      debug: {
        symptom: { source: "s", errorType: "e", message: "m", activitySeq: 77 },
        errorStep: "a",
        causes: [{ step: "a", line: { repo: "app", path: "src/a.ts", line: 1 }, name: "c", activitySeqs: [1, 50, 3, 60] }],
      },
    });
    const r = await sanitizeFlows([f], [], ctxOf(root));
    const out = r.flows[0]!;
    expect(out.entries[0]).toEqual({ step: "a", basis: "session_activity" });
    expect(out.entries[1]!.basisActivitySeq).toBe(2);
    expect(r.rejectedEntries).toEqual(new Set(["0\0a"]));
    expect(out.debug!.symptom.activitySeq).toBeUndefined();
    expect(out.debug!.causes[0]!.activitySeqs).toEqual([1, 3]);
    expect(r.warnings).toContain("sanitize: removed 4 unknown activity seq references");
    expect(f.entries[0]!.basisActivitySeq).toBe(99);
  });

  it("R109: rejection follows the surviving duplicate entry, not the step ref", async () => {
    const { root } = env();
    const mk = (entries: Flow["entries"]) => flow({ steps: [node("a")], entries });
    const good = { step: "a", basis: "session_activity" as const, basisActivitySeq: 1 };
    const bad = { step: "a", basis: "session_activity" as const, basisActivitySeq: 99 };
    const r1 = await sanitizeFlows([mk([good, bad])], [], ctxOf(root));
    expect(r1.rejectedEntries.size).toBe(0);
    const r2 = await sanitizeFlows([mk([bad, good])], [], ctxOf(root));
    expect(r2.rejectedEntries).toEqual(new Set(["0\0a"]));
  });

  it("R109: a rejected entry removed by R110 (incoming link) is not in rejectedEntries", async () => {
    const { root } = env();
    const f = flow({
      steps: [node("a"), node("b")],
      links: [{ from: "a", to: "b", kind: "call", evidence: [] }],
      entries: [
        { step: "b", basis: "session_activity", basisActivitySeq: 99 },
        { step: "a", basis: "none" },
      ],
    });
    const r = await sanitizeFlows([f], [], ctxOf(root));
    expect(r.rejectedEntries.size).toBe(0);
  });

  it("R109: sessionTaskIndex not among instruction indexes becomes null", async () => {
    const { root } = env();
    const mk = (i: number) => flow({ sessionTaskIndex: i, steps: [node(`a${i}`)], entries: [{ step: `a${i}`, basis: "none" }] });
    const r = await sanitizeFlows([mk(1), mk(0), mk(9)], [], ctxOf(root));
    expect(r.flows.map((x) => x.sessionTaskIndex)).toEqual([1, null, null]);
    expect(r.warnings).toContain("sanitize: reset 2 invalid session task indexes");
  });
});

describe("sanitizeFlows R110", () => {
  it("R110: duplicate (from, to, kind) links keep the first", async () => {
    const { root } = env();
    const f = flow({
      steps: [node("a"), node("b")],
      links: [
        { from: "a", to: "b", kind: "call", evidence: [{ repo: "app", path: "src/a.ts", line: 1 }] },
        { from: "a", to: "b", kind: "call", evidence: [{ repo: "app", path: "src/a.ts", line: 2 }] },
        { from: "a", to: "b", kind: "register", evidence: [] },
      ],
      entries: [{ step: "a", basis: "none" }],
    });
    const r = await sanitizeFlows([f], [], ctxOf(root));
    expect(r.flows[0]!.links.map((l) => [l.kind, l.evidence[0]?.line])).toEqual([
      ["call", 1],
      ["register", undefined],
    ]);
    expect(r.warnings).toContain("sanitize: removed 1 duplicate links");
  });

  it("R110: one mapping per (flow, activity), preferring the first with a step", async () => {
    const { root } = env();
    const f = flow({ steps: [node("a")], entries: [{ step: "a", basis: "none" }] });
    const acts = [
      {
        seq: 1,
        kind: "read" as const,
        targets: [],
        summary: "s",
        mapping: [
          { flow: 0, step: null },
          { flow: 0, step: "a" },
          { flow: 0, step: "a" },
        ],
      },
      { seq: 2, kind: "read" as const, targets: [], summary: "s", mapping: [{ flow: 0, step: null }, { flow: 0, step: null }] },
    ];
    const r = await sanitizeFlows([f], acts, ctxOf(root));
    expect(r.activities[0]!.mapping).toEqual([{ flow: 0, step: "a" }]);
    expect(r.activities[1]!.mapping).toEqual([{ flow: 0, step: null }]);
    expect(acts[0]!.mapping).toHaveLength(3);
    expect(r.warnings).toContain("sanitize: removed 3 duplicate activity mappings");
  });

  it("R110: links into a child step keep only the owner's register link", async () => {
    const { root } = env();
    const f = flow({
      steps: [
        node("owner"),
        { ref: "grp", group: { name: "g", ownerRef: "owner" } },
        node("c1", { child: { groupRef: "grp", order: 0 } }),
        node("c2", { child: { groupRef: "grp", order: 1 } }),
        node("other"),
      ],
      links: [
        { from: "other", to: "c1", kind: "call", evidence: [] },
        { from: "owner", to: "c1", kind: "call", evidence: [] },
        { from: "owner", to: "c1", kind: "register", evidence: [] },
        { from: "c1", to: "c2", kind: "call", evidence: [] },
        { from: "owner", to: "c2", kind: "register", evidence: [] },
        { from: "c1", to: "other", kind: "call", evidence: [] },
      ],
      entries: [{ step: "owner", basis: "none" }],
    });
    const r = await sanitizeFlows([f], [], ctxOf(root));
    expect(r.flows[0]!.links.map((l) => `${l.from}>${l.to}:${l.kind}`)).toEqual([
      "owner>c1:register",
      "owner>c2:register",
      "c1>other:call",
    ]);
    expect(r.warnings).toContain("sanitize: removed 3 links into child steps");
  });

  it("R110: entries on steps with incoming links are removed; duplicate entries keep the first", async () => {
    const { root } = env();
    const f = flow({
      steps: [node("a"), node("b"), node("c")],
      links: [{ from: "a", to: "b", kind: "call", evidence: [] }],
      entries: [
        { step: "b", basis: "message" },
        { step: "a", basis: "stack" },
        { step: "a", basis: "none" },
        { step: "c", basis: "none" },
      ],
    });
    const r = await sanitizeFlows([f], [], ctxOf(root));
    expect(r.flows[0]!.entries).toEqual([
      { step: "a", basis: "stack" },
      { step: "c", basis: "none" },
    ]);
    expect(r.warnings).toContain("sanitize: removed 2 entries");
  });

  it("R110: when no entries remain, a basis-none entry is made per node step without incoming links (child steps excluded)", async () => {
    const { root } = env();
    const f = flow({
      steps: [
        node("a"),
        node("b"),
        { ref: "grp", group: { name: "g", ownerRef: "b" } },
        node("c", { child: { groupRef: "grp", order: 0 } }),
        node("d"),
      ],
      links: [
        { from: "a", to: "b", kind: "call", evidence: [] },
        { from: "b", to: "c", kind: "register", evidence: [] },
      ],
      entries: [{ step: "b", basis: "error_request" }],
    });
    const r = await sanitizeFlows([f], [], ctxOf(root));
    expect(r.flows[0]!.entries).toEqual([
      { step: "a", basis: "none" },
      { step: "d", basis: "none" },
    ]);
    expect(r.warnings).toContain("sanitize: added 2 entries");
  });

  it("R110: a clean flow gives no warnings", async () => {
    const { root } = env();
    const f = flow({ steps: [node("a")], entries: [{ step: "a", basis: "none" }] });
    const r = await sanitizeFlows([f], [], ctxOf(root));
    expect(r.warnings).toEqual([]);
    expect(r.flows).toEqual([f]);
  });
});
