import { describe, it, expect, afterEach } from "vitest";
import { mkdirSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { scratch } from "../../helpers/scratch";
import { MergeError, mergeAnalysisResults, validateBatchOutput, validateFlowOutput } from "../../../src/server/analysis/merge";
import type { ActivityBatchOutput, FlowCallOutput } from "../../../src/shared/analyzerSchema";
import type { FileEdit } from "../../../src/shared/api";

const s = scratch();
afterEach(() => s.cleanup());

const repos = [{ repoKey: "shop", copyPath: "/copies/shop" }];
type Flow = FlowCallOutput["flows"][number];

const node = (ref: string, repo = "shop") => ({
  ref,
  node: { repo, kind: "function" as const, locator: ref, name: ref, path: "a.ts", lineStart: 1, lineEnd: 2, inputs: [], outputs: [] },
});
const flow = (over: Partial<Flow> = {}): Flow => ({
  title: "t",
  sessionTaskIndex: 1,
  steps: [node("a"), node("b")],
  links: [{ from: "a", to: "b", kind: "call", evidence: [{ repo: "shop", path: "a.ts", line: 1 }] }],
  entries: [{ step: "a", basis: "none" }],
  ...over,
});
const check = (flows: Flow[]) => validateFlowOutput(flows, repos);
const err = (flows: Flow[]): string => {
  const r = check(flows);
  if (r.ok) throw new Error("expected failure");
  return r.error;
};

describe("validateFlowOutput", () => {
  it("R96: rejects duplicate step ref across flows, unknown repo, dangling group.ownerRef/step/groupRef, group-targeted link/entry, empty entries on non-empty steps, and cycle", () => {
    expect(check([flow()]).ok).toBe(true);
    expect(err([flow(), flow()])).toMatch(/duplicate step ref/);
    expect(err([flow({ steps: [node("a", "nope"), node("b")] })])).toMatch(/unknown repo/);
    expect(err([flow({ links: [{ from: "a", to: "b", kind: "call", evidence: [{ repo: "nope", path: "a", line: 1 }] }] })])).toMatch(/unknown repo/);
    const grp = { ref: "g", group: { name: "g", ownerRef: "a" } };
    expect(check([flow({ steps: [node("a"), node("b"), grp] })]).ok).toBe(true);
    expect(err([flow({ steps: [node("a"), { ref: "g", group: { name: "g", ownerRef: "zz" } }] })])).toMatch(/ownerRef/);
    expect(err([flow({ steps: [node("a"), grp, { ...node("c"), child: { groupRef: "a", order: 0 } }] })])).toMatch(/groupRef/);
    expect(err([flow({ steps: [node("a"), grp, { ...node("c"), child: { groupRef: "gone", order: 0 } }] })])).toMatch(/groupRef/);
    const withGroup = [node("a"), node("b"), grp];
    expect(err([flow({ steps: withGroup, links: [{ from: "a", to: "g", kind: "call", evidence: [] }] })])).toMatch(/link\.to/);
    expect(err([flow({ steps: withGroup, links: [{ from: "zz", to: "a", kind: "call", evidence: [] }] })])).toMatch(/link\.from/);
    expect(err([flow({ steps: withGroup, entries: [{ step: "g", basis: "none" }] })])).toMatch(/entry\.step/);
    expect(err([flow({ entries: [] })])).toMatch(/entries/);
    expect(check([flow({ steps: [], links: [], entries: [] })]).ok).toBe(true);
    const dbg = (errorStep: string, step: string) => ({
      symptom: { source: "s", errorType: "e", message: "m" },
      errorStep,
      causes: [{ step, line: { repo: "shop", path: "a.ts", line: 1 }, name: "c", activitySeqs: [] }],
    });
    expect(err([flow({ debug: dbg("zz", "a") })])).toMatch(/errorStep/);
    expect(err([flow({ debug: dbg("a", "zz") })])).toMatch(/cause\.step/);
    const loop = [
      { from: "a", to: "b", kind: "call" as const, evidence: [] },
      { from: "b", to: "a", kind: "call" as const, evidence: [] },
    ];
    expect(err([flow({ links: loop })])).toMatch(/cycle/);
    expect(err([flow({ links: [{ from: "a", to: "a", kind: "call", evidence: [] }] })])).toMatch(/cycle/);
    // a diamond is not a cycle
    const diamond = [node("a"), node("b"), node("c"), node("d")];
    const e = [["a", "b"], ["a", "c"], ["b", "d"], ["c", "d"]].map(([from, to]) => ({ from: from!, to: to!, kind: "call" as const, evidence: [] }));
    expect(check([flow({ steps: diamond, links: e })]).ok).toBe(true);
  });

  it("R96: normalizes repo copy path to repoKey", () => {
    const r = check([
      flow({
        steps: [node("a", "/copies/shop/"), node("b")],
        links: [{ from: "a", to: "b", kind: "call", evidence: [{ repo: "/copies/shop", path: "a.ts", line: 1 }] }],
        debug: {
          symptom: { source: "s", errorType: "e", message: "m", stackFiles: [{ repo: "/copies/shop", path: "a.ts" }] },
          errorStep: "a",
          causes: [{ step: "a", line: { repo: "/copies/shop", path: "a.ts", beforeLine: 3 }, name: "c", activitySeqs: [] }],
        },
      }),
    ]);
    if (!r.ok) throw new Error(r.error);
    const f = r.value[0]!;
    expect(f.steps[0]!.node!.repo).toBe("shop");
    expect(f.links[0]!.evidence[0]!.repo).toBe("shop");
    expect(f.debug!.symptom.stackFiles![0]!.repo).toBe("shop");
    expect(f.debug!.causes[0]!.line.repo).toBe("shop");
  });

  it("R274: the line of a trigger gets the repoKey, and an unknown repo in it does not fail the result", () => {
    const withLine = (repo: string) => flow({ entries: [{ step: "a", basis: "none", trigger: { kind: "schedule", name: "nightly", line: { repo, path: "a.ts", line: 1 } } }] });
    const repoOf = (f: Flow) => {
      const r = check([f]);
      return r.ok && r.value[0]!.entries[0]!.trigger?.line?.repo;
    };
    expect(repoOf(withLine("/copies/shop/"))).toBe("shop");
    expect(repoOf(withLine("nope"))).toBe("nope");
    const bare = { kind: "event", name: "webhook" } as const;
    expect(check([flow({ entries: [{ step: "a", basis: "none", trigger: bare }] })])).toMatchObject({ ok: true, value: [{ entries: [{ trigger: bare }] }] });
  });

  it("R96: normalizes a temp worktree's baseCopyPath to the repoKey (flow and batch outputs)", () => {
    const wtRepos = [{ repoKey: "shop", copyPath: "/data/worktrees/run-0", baseCopyPath: "/copies/shop" }];
    const r = validateFlowOutput([flow({ steps: [node("a", "/copies/shop/"), node("b", "/data/worktrees/run-0")] })], wtRepos);
    if (!r.ok) throw new Error(r.error);
    expect(r.value[0]!.steps.map((st) => st.node!.repo)).toEqual(["shop", "shop"]);
    const b = validateBatchOutput({ activities: [act(1, { targets: [{ repo: "/copies/shop", path: "a.ts" }] })] }, [1], [], wtRepos);
    if (!b.ok) throw new Error(b.error);
    expect(b.value.activities[0]!.targets[0]!.repo).toBe("shop");
  });
});

const act = (seq: number, over: Partial<ActivityBatchOutput["activities"][number]> = {}) => ({
  seq,
  kind: "read" as const,
  targets: [],
  summary: "s",
  mapping: [],
  ...over,
});

describe("validateBatchOutput", () => {
  const flows = [flow()];
  const v = (acts: ActivityBatchOutput["activities"], seqs: number[], f = flows) => validateBatchOutput({ activities: acts }, seqs, f, repos);

  it("R97: rejects missing/duplicate/extra seq or invalid (flow, step), allows empty mapping when flows is empty, and normalizes target repo paths", () => {
    expect(v([act(1), act(2)], [1, 2]).ok).toBe(true);
    expect(v([act(1)], [1, 2])).toMatchObject({ ok: false });
    expect(v([act(1), act(1)], [1, 2])).toMatchObject({ ok: false });
    expect(v([act(1), act(2), act(3)], [1, 2])).toMatchObject({ ok: false });
    expect(v([act(1, { mapping: [{ flow: 1, step: null }] })], [1])).toMatchObject({ ok: false });
    expect(v([act(1, { mapping: [{ flow: 0, step: "zz" }] })], [1])).toMatchObject({ ok: false });
    expect(v([act(1, { mapping: [{ flow: 0, step: "a" }, { flow: 0, step: null }] })], [1]).ok).toBe(true);
    expect(v([act(1, { targets: [{ repo: "nope", path: "a" }] })], [1])).toMatchObject({ ok: false });
    expect(v([act(1, { mapping: [{ flow: 0, step: null }] })], [1], [])).toMatchObject({ ok: false });
    expect(v([act(1)], [1], []).ok).toBe(true);
    expect(v([], [], []).ok).toBe(true);
    const r = v([act(1, { targets: [{ repo: "/copies/shop", path: "a.ts" }] })], [1]);
    if (!r.ok) throw new Error(r.error);
    expect(r.value.activities[0]!.targets[0]!.repo).toBe("shop");
    expect(v([act(1, { kind: "edit", targets: [{ repo: "shop", path: "../x" }] })], [1])).toMatchObject({ ok: false });
  });

  it("R97: drops edit targets outside the repo copy or at the repo root (no failure), keeps in-copy targets, and still rejects relative .. paths", () => {
    const wtRepos = [{ repoKey: "shop", copyPath: "/data/worktrees/run-0", baseCopyPath: "/copies/shop" }];
    const edit = (path: string, kind: "edit" | "read" = "edit") => act(1, { kind, targets: [{ repo: "shop", path }] });
    const targets = (path: string, kind: "edit" | "read" = "edit") => {
      const r = validateBatchOutput({ activities: [edit(path, kind)] }, [1], [], wtRepos);
      if (!r.ok) throw new Error(r.error);
      return r.value.activities[0]!.targets.map((t) => t.path);
    };
    // dropped: absolute outside every copy, traversal out of the copy, the repo root itself
    expect(targets("/etc/passwd")).toEqual([]);
    expect(targets("/copies/shop/../other/a.ts")).toEqual([]);
    expect(targets("/copies/shop")).toEqual([]);
    expect(targets("/data/worktrees/run-0/")).toEqual([]);
    expect(targets(".")).toEqual([]);
    // kept: in the base copy, in the worktree, relative
    expect(targets("/copies/shop/src/a.ts")).toEqual(["/copies/shop/src/a.ts"]);
    expect(targets("/data/worktrees/run-0/src/a.ts")).toEqual(["/data/worktrees/run-0/src/a.ts"]);
    expect(targets("src/a.ts")).toEqual(["src/a.ts"]);
    // non-edit activities are not filtered
    expect(targets("/etc/passwd", "read")).toEqual(["/etc/passwd"]);
    // relative .. stays a (retryable) rejection
    expect(validateBatchOutput({ activities: [edit("src/../../x.ts")] }, [1], [], wtRepos)).toMatchObject({ ok: false });
  });
});

const baseEdit = (path: string): FileEdit => ({
  path,
  activitySeqs: [1],
  before: { state: "known", text: "a" },
  after: { state: "known", text: "b" },
  source: "edit_input",
  hunks: [],
  afterRanges: [],
  shellMentionAfterLastEdit: false,
  diffTimedOut: false,
});

describe("mergeAnalysisResults", () => {
  it("R98: resolves edit activity relative target path against baseCopyPath, rejects .. traversal, and appends none-source FileEdit when missing", async () => {
    const root = s.realDir("cfv-merge-");
    const base = join(root, "base");
    mkdirSync(join(base, "src"), { recursive: true });
    const link = join(root, "link");
    symlinkSync(base, link);
    const copies = [{ repoKey: "shop", copyPath: join(root, "wt"), baseCopyPath: link }];
    const existing = baseEdit(join(base, "src/known.ts"));
    const run = (acts: ActivityBatchOutput["activities"][]) =>
      mergeAnalysisResults({
        flows: [],
        batches: acts.map((activities) => ({ activities })),
        sessionFileEdits: [existing],
        repoCopies: copies,
        truncatedFields: [{ path: "p", originalLength: 3 }],
      });
    const edit = (seq: number, path: string) => act(seq, { kind: "edit", targets: [{ repo: "shop", path }] });

    const r = await run([[edit(4, "src/known.ts"), edit(3, "src/new.ts")], [edit(2, "src/new.ts"), act(1, { kind: "run" })]]);
    expect(r.output.activities.map((a) => a.seq)).toEqual([1, 2, 3, 4]);
    expect(r.output.truncatedFields).toEqual([{ path: "p", originalLength: 3 }]);
    expect(r.fileEdits).toHaveLength(2);
    expect(r.fileEdits[0]).toBe(existing);
    expect(r.fileEdits[1]).toEqual({
      path: join(base, "src/new.ts"),
      activitySeqs: [2, 3],
      before: { state: "unknown", reason: "no_base" },
      after: { state: "unknown", reason: "no_base" },
      source: "none",
      hunks: null,
      afterRanges: null,
      shellMentionAfterLastEdit: false,
      diffTimedOut: false,
    });
    // non-edit activities add nothing
    expect((await run([[act(1, { kind: "read", targets: [{ repo: "shop", path: "src/other.ts" }] })]])).fileEdits).toHaveLength(1);

    await expect(run([[edit(1, "../outside.ts")]])).rejects.toBeInstanceOf(MergeError);
    await expect(run([[edit(1, "src/../../outside.ts")]])).rejects.toBeInstanceOf(MergeError);
    // targets the validation drops are skipped by merge too, not thrown
    for (const p of ["/elsewhere/outside.ts", join(base, "..", "outside.ts"), base, join(root, "wt"), "."]) {
      expect((await run([[edit(1, p)]])).fileEdits).toHaveLength(1);
    }
  });

  it("R98: drops an edit target whose folder is a symlink inside the copy that points outside it", async () => {
    const root = s.realDir("cfv-merge-");
    const base = join(root, "base");
    const outside = join(root, "outside");
    mkdirSync(join(base, "src"), { recursive: true });
    mkdirSync(outside);
    symlinkSync(outside, join(base, "src/out"));
    const r = await mergeAnalysisResults({
      flows: [],
      batches: [{ activities: [act(1, { kind: "edit", targets: [{ repo: "shop", path: "src/out/x.ts" }, { repo: "shop", path: "src/out/newdir/y.ts" }, { repo: "shop", path: "src/in.ts" }] })] }],
      sessionFileEdits: [],
      repoCopies: [{ repoKey: "shop", copyPath: base, baseCopyPath: base }],
      truncatedFields: [],
    });
    expect(r.fileEdits.map((e) => e.path)).toEqual([join(base, "src/in.ts")]);
    expect(r.output.activities[0]!.targets).toEqual([{ repo: "shop", path: "src/in.ts" }]);
  });
});
