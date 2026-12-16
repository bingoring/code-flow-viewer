import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { verifyRun } from "../../../src/server/verify/verifier";
import type { Flows } from "../../../src/server/analysis/merge";
import type { FileEdit, Hunk, RepoCodeState, SessionRead } from "../../../src/shared/api";
import { scratch } from "../../helpers/scratch";

const s = scratch();
afterEach(() => s.cleanup());

type Flow = Flows[number];
type Step = Flow["steps"][number];

function copy() {
  const root = s.realDir("cfv-vr-copy-");
  mkdirSync(join(root, "src"));
  writeFileSync(join(root, "src", "a.ts"), "export function alpha() { beta(); }\nexport function beta() {}\nexport function gamma() {}\n");
  writeFileSync(join(root, "src", "b.ts"), "export const b = 1;\n");
  const repos: RepoCodeState[] = [
    { repoKey: "app", displayName: "app", copyPath: root, baseCopyPath: root, usedTempWorktree: false, commit: "c", branch: "main", targetBranch: null, dirty: false },
  ];
  return { root, repos };
}

const step = (ref: string, name: string, lineStart: number, lineEnd = lineStart, path = "src/a.ts"): Step => ({
  ref,
  node: { repo: "app", kind: "function", locator: `${path}#${name}`, name, path, lineStart, lineEnd, inputs: [], outputs: [] },
});
const flow = (over: Partial<Flow> & { steps: Step[] }): Flow => ({ title: "t", sessionTaskIndex: 1, links: [], entries: [{ step: over.steps[0]!.ref, basis: "none" }], ...over });

function session(fileEdits: FileEdit[] = [], activities: { seq: number }[] = []): SessionRead {
  return {
    summary: {},
    instructions: [{ index: 1, at: null, source: "user", text: "t", preview: "t" }],
    activities: activities.map((a) => ({ seq: a.seq, input: {} })),
    fileEdits,
    info: {},
  } as unknown as SessionRead;
}

const live = new AbortController().signal;
const run = (flows: Flows, repos: RepoCodeState[], sess = session(), signal = live, activities: unknown[] = []) =>
  verifyRun({ output: { flows, activities: activities as never, truncatedFields: [] }, session: sess, repos, signal });

describe("verifyRun", () => {
  it("R122: a node key on several steps is one node from the first step, with one warning counting the other positions", async () => {
    const { repos } = copy();
    const out = await run(
      [
        flow({ steps: [step("s1", "alpha", 1), step("s2", "alpha", 3)] }),
        flow({ steps: [step("s3", "alpha", 1), step("s4", "alpha", 2), step("s5", "alpha", 3)] }),
      ],
      repos,
    );
    expect(out.nodes).toHaveLength(1);
    expect(out.nodes[0]).toMatchObject({ name: "alpha", lineStart: 1, lineEnd: 1, verdict: { confirmed: true } });
    const warns = out.warnings.filter((w) => w.includes("다른 위치"));
    expect(warns).toHaveLength(1);
    expect(warns[0]).toBe("같은 노드가 다른 위치 2곳에도 나와 flows[0].steps[0]의 위치를 썼습니다.");
    expect(warns[0]).not.toContain("export function");
    // Every step of every flow still points at that one node.
    expect(out.flows.flatMap((f) => f.steps.map((st) => st.nodeKey))).toEqual(Array(5).fill(out.nodes[0]!.key));
  });

  it("R122: the path is part of the position, and the warning names the place, never the locator", async () => {
    const { repos } = copy();
    const out = await run([flow({ steps: [step("s1", "alpha", 1), { ...step("s2", "alpha", 1), node: { ...step("s2", "alpha", 1).node!, path: "src/b.ts" } }] })], repos);
    expect(out.nodes).toHaveLength(1);
    expect(out.warnings.filter((w) => w.includes("다른 위치"))).toEqual(["같은 노드가 다른 위치 1곳에도 나와 flows[0].steps[0]의 위치를 썼습니다."]);
    // An unparsable locator is raw analyzer text (it can hold a source line): it never reaches a warning.
    const secret = "const apiToken = 'abc123'; // do not print";
    const bad = (ref: string, line: number): Step => ({ ref, node: { repo: "app", kind: "function", locator: secret, name: "x", path: "src/a.ts", lineStart: line, lineEnd: line, inputs: [], outputs: [] } });
    const out2 = await run([flow({ steps: [step("s0", "alpha", 1), bad("s1", 1), bad("s2", 2)] })], repos);
    const w = out2.warnings.filter((x) => x.includes("다른 위치"));
    expect(w).toEqual(["같은 노드가 다른 위치 1곳에도 나와 flows[0].steps[1]의 위치를 썼습니다."]);
    expect(out2.warnings.join("\n")).not.toContain("apiToken");
  });

  it("R122: the same position again adds no warning", async () => {
    const { repos } = copy();
    const out = await run([flow({ steps: [step("s1", "alpha", 1)] }), flow({ steps: [step("s2", "alpha", 1)] })], repos);
    expect(out.nodes).toHaveLength(1);
    expect(out.warnings.filter((w) => w.includes("다른 위치"))).toEqual([]);
  });

  it("R122: a link key pair is judged once from the first link; every flow link points at that entry", async () => {
    const { repos } = copy();
    const good = { kind: "call" as const, evidence: [{ repo: "app", path: "src/a.ts", line: 1 }] };
    const out = await run(
      [
        flow({ steps: [step("s1", "alpha", 1), step("s2", "beta", 2)], links: [{ from: "s1", to: "s2", ...good }] }),
        // The same pair again, with no evidence: judged on its own it would be no_evidence.
        flow({ steps: [step("s3", "alpha", 1), step("s4", "beta", 2)], links: [{ from: "s3", to: "s4", kind: "call", evidence: [] }, { from: "s3", to: "s4", kind: "contain", evidence: [] }] }),
      ],
      repos,
    );
    expect(out.links).toHaveLength(2);
    expect(out.links[0]).toMatchObject({ kind: "call", verdict: { confirmed: true }, claimedLine: 1 });
    expect(out.links[1]).toMatchObject({ kind: "contain" });
    expect(out.flows[0]!.links).toEqual([{ fromRef: "s1", toRef: "s2", linkIdx: 0 }]);
    expect(out.flows[1]!.links).toEqual([
      { fromRef: "s3", toRef: "s4", linkIdx: 0 },
      { fromRef: "s3", toRef: "s4", linkIdx: 1 },
    ]);
  });

  it("R122: the first link of a pair keeps its link key", async () => {
    const { repos } = copy();
    const ev = [{ repo: "app", path: "src/a.ts", line: 1 }];
    const out = await run(
      [
        flow({ steps: [step("s1", "alpha", 1), step("s2", "beta", 2)], links: [{ from: "s1", to: "s2", kind: "boundary", evidence: ev, linkKey: { type: "action", value: "first" } }] }),
        flow({ steps: [step("s3", "alpha", 1), step("s4", "beta", 2)], links: [{ from: "s3", to: "s4", kind: "boundary", evidence: ev, linkKey: { type: "action", value: "second" } }] }),
      ],
      repos,
    );
    expect(out.links).toHaveLength(1);
    expect(out.links[0]!.linkKey).toEqual({ type: "action", value: "first" });
  });

  it("R108/R118: a link evidence path outside the copy is path_outside_copy and leaves no file state", async () => {
    const { repos } = copy();
    const out = await run(
      [flow({ steps: [step("s1", "alpha", 1), step("s2", "beta", 2)], links: [{ from: "s1", to: "s2", kind: "call", evidence: [{ repo: "app", path: "../outside.ts", line: 1 }] }] })],
      repos,
    );
    expect(out.links[0]!.verdict).toEqual({ confirmed: false, reason: "path_outside_copy" });
    expect(out.fileStates.map((f) => f.path)).not.toContain("../outside.ts");
  });

  it("R112: file states come after all verdicts, one row per file read, with the blob hash", async () => {
    const { repos } = copy();
    const out = await run(
      [flow({ steps: [step("s1", "alpha", 1), step("s2", "x", 1, 1, "src/missing.ts")], links: [] })],
      repos,
    );
    expect(out.fileStates).toEqual([
      { repoKey: "app", path: "src/a.ts", state: "ok", blobSha1: expect.stringMatching(/^[0-9a-f]{40}$/) },
      { repoKey: "app", path: "src/missing.ts", state: "missing", blobSha1: null },
    ]);
  });

  it("R121: a cause's fileEditIndex is an index into the session that was passed", async () => {
    const { root, repos } = copy();
    const edit = (path: string, hunks: Hunk[] | null): FileEdit => ({
      path,
      activitySeqs: [1],
      before: { state: "unknown", reason: "no_base" },
      after: { state: "unknown", reason: "no_base" },
      source: "edit_input",
      hunks,
      afterRanges: null,
      shellMentionAfterLastEdit: false,
      diffTimedOut: false,
    });
    const hunk: Hunk = { oldStart: 10, oldLines: 2, newStart: 10, newLines: 2, lines: [" x", "-y"] };
    const edits = [edit(join(root, "src/b.ts"), null), edit(join(root, "src/a.ts"), [hunk])];
    const f = flow({
      steps: [step("s1", "alpha", 1)],
      debug: { symptom: { source: "s", errorType: "e", message: "m" }, errorStep: "s1", causes: [{ step: "s1", line: { repo: "app", path: "src/a.ts", beforeLine: 11 }, name: "c", activitySeqs: [] }] },
    });
    const out = await run([f], repos, session(edits));
    expect(out.flows[0]!.debug!.causes[0]).toMatchObject({ line: { kind: "edit", fileEditIndex: 1, beforeLine: 11 }, verdict: { confirmed: true } });
  });

  it("R124: zero flows is a normal run and the activities are still judged", async () => {
    const { repos } = copy();
    const out = await run([], repos, session([], [{ seq: 1 }]), live, [{ seq: 1, kind: "read", summary: "s", targets: [], mapping: [] }]);
    expect(out).toMatchObject({ nodes: [], links: [], flows: [], fileStates: [] });
    expect(out.activities).toEqual([{ seq: 1, kind: "read", summary: "s", targets: [], mappings: [] }]);
  });

  it("R124: sanitize warnings come first in the run warnings", async () => {
    const { repos } = copy();
    const out = await run(
      [flow({ steps: [step("s1", "alpha", 1), step("s2", "alpha", 3)], entries: [{ step: "s1", basis: "session_activity", basisActivitySeq: 99 }] })],
      repos,
    );
    expect(out.warnings[0]).toBe("없는 작업 순번 참조 1개를 지웠습니다.");
    expect(out.warnings.at(-1)).toContain("다른 위치 1곳");
    expect(out.flows[0]!.entries[0]!.basisVerdict).toBe("rejected");
  });

  it("R124: an aborted signal stops verification, before it starts and between verdicts", async () => {
    const { repos } = copy();
    const c = new AbortController();
    c.abort();
    await expect(run([flow({ steps: [step("s1", "alpha", 1)] })], repos, session(), c.signal)).rejects.toThrow(/aborted/);
    let reads = 0;
    const flipping = { get aborted() { return ++reads > 2; } } as unknown as AbortSignal;
    await expect(run([flow({ steps: [step("s1", "alpha", 1), step("s2", "beta", 2), step("s3", "gamma", 3)] })], repos, session(), flipping)).rejects.toThrow(/aborted/);
  });
});

describe("verifyRun against stored nodes and links (R122)", () => {
  /** a.ts is long enough for lines 1..60. */
  function longCopy() {
    const c = copy();
    writeFileSync(join(c.root, "src", "a.ts"), Array.from({ length: 60 }, (_, i) => (i === 9 || i === 39 ? "export function alpha() {}" : `// ${i}`)).join("\n") + "\n");
    return c;
  }
  const readAct = (seq: number, lineStart: number, lineEnd: number, flowIndex: number, stepRef: string) => ({
    seq, kind: "read", summary: "s", targets: [{ repo: "app", path: "src/a.ts", lineStart, lineEnd }], mapping: [{ flow: flowIndex, step: stepRef }],
  });
  const sess = (n: number) => ({ ...session(), activities: Array.from({ length: n }, (_, i) => ({ seq: i + 1, input: { file_path: "/x/src/a.ts" } })) }) as unknown as SessionRead;

  it("R122: an activity is matched against the stored position of a repeated node, not the step's own", async () => {
    const { repos } = longCopy();
    const out = await run(
      [flow({ steps: [step("s1", "alpha", 10, 20)] }), flow({ steps: [step("s3", "alpha", 40, 50)] })],
      repos,
      sess(2),
      live,
      [readAct(1, 12, 13, 1, "s3"), readAct(2, 42, 45, 1, "s3")],
    );
    expect(out.nodes[0]).toMatchObject({ lineStart: 10, lineEnd: 20 });
    expect(out.activities.map((a) => a.mappings[0]!.verdict)).toEqual(["match", "guess"]);
  });

  it("R122: a stack basis is judged on the stored path of a repeated node", async () => {
    const { repos } = copy();
    const second: Step = { ...step("s3", "alpha", 1), node: { ...step("s3", "alpha", 1).node!, path: "src/b.ts" } };
    const out = await run(
      [
        flow({ steps: [step("s1", "alpha", 1)] }),
        flow({ steps: [second], entries: [{ step: "s3", basis: "stack" }], debug: { symptom: { source: "s", errorType: "e", message: "m", stackFiles: [{ repo: "app", path: "src/b.ts" }] }, errorStep: "s3", causes: [] } }),
      ],
      repos,
    );
    expect(out.nodes[0]!.path).toBe("src/a.ts");
    expect(out.flows[1]!.entries[0]).toMatchObject({ basis: "stack", basisVerdict: "rejected" });
  });

  it("R122: a message basis is judged on the link key of the first link of a pair", async () => {
    const { repos } = copy();
    const ev = [{ repo: "app", path: "src/a.ts", line: 1 }];
    const boundary = (key: string) => ({ from: "x", to: "y", kind: "boundary" as const, evidence: ev, linkKey: { type: "action" as const, value: key } });
    const out = await run(
      [
        flow({ steps: [step("s1", "alpha", 1), step("s2", "beta", 2)], links: [{ ...boundary("first"), from: "s1", to: "s2" }] }),
        flow({
          steps: [step("s3", "alpha", 1), step("s4", "beta", 2)],
          links: [{ ...boundary("second"), from: "s3", to: "s4" }],
          entries: [{ step: "s3", basis: "message" }],
          debug: { symptom: { source: "s", errorType: "e", message: "m", messageAction: "second" }, errorStep: "s3", causes: [] },
        }),
      ],
      repos,
    );
    expect(out.links[0]!.linkKey).toEqual({ type: "action", value: "first" });
    expect(out.flows[1]!.entries[0]).toMatchObject({ basis: "message", basisVerdict: "rejected" });
  });

  it("R124: the sanitized activities are judged, not the raw ones", async () => {
    const { repos } = copy();
    const act = { seq: 1, kind: "read", summary: "s", targets: [], mapping: [{ flow: 0, step: null }, { flow: 0, step: "s1" }] };
    const out = await run([flow({ steps: [step("s1", "alpha", 1)] })], repos, sess(1), live, [act]);
    expect(out.activities[0]!.mappings).toEqual([{ flowIndex: 0, stepRef: "s1", verdict: "guess" }]);
  });

  it("R124: the assembled steps keep groups, children and error steps; base-copy targets and cause paths are judged", async () => {
    const c = copy();
    const base = s.realDir("cfv-vr-base-");
    mkdirSync(join(base, "src"));
    const repos: RepoCodeState[] = [{ ...c.repos[0]!, baseCopyPath: base }];
    const owner = step("s1", "alpha", 1);
    const child: Step = { ...step("s2", "beta", 2), child: { groupRef: "g1", order: 0 } };
    const group: Step = { ref: "g1", group: { name: "묶음", ownerRef: "s1" } };
    const err: Step = { ...step("s3", "gamma", 3), isError: true };
    const f = flow({
      steps: [owner, group, child, err],
      links: [{ from: "s1", to: "s2", kind: "register", evidence: [] }],
      debug: {
        symptom: { source: "s", errorType: "e", message: "m" },
        errorStep: "s3",
        causes: [{ step: "s3", line: { repo: "app", path: "../escape.ts", line: 1 }, name: "c", activitySeqs: [] }],
      },
    });
    const act = { seq: 1, kind: "read", summary: "s", targets: [{ repo: "app", path: join(base, "src/a.ts"), lineStart: 1, lineEnd: 1 }], mapping: [{ flow: 0, step: "s1" }] };
    const out = await run([f], repos, { ...session(), activities: [{ seq: 1, input: { file_path: join(base, "src/a.ts") } }] } as unknown as SessionRead, live, [act]);
    const key = out.nodes.find((n) => n.name === "alpha")!.key;
    const keyOf = (name: string) => out.nodes.find((n) => n.name === name)!.key;
    expect(out.flows[0]!.steps).toEqual([
      { ref: "s1", nodeKey: key, group: null, child: null, isError: false },
      { ref: "g1", nodeKey: null, group: { name: "묶음", ownerRef: "s1" }, child: null, isError: false },
      { ref: "s2", nodeKey: keyOf("beta"), group: null, child: { groupRef: "g1", order: 0 }, isError: false },
      { ref: "s3", nodeKey: keyOf("gamma"), group: null, child: null, isError: true },
    ]);
    // The absolute base-copy path became the repo-relative path and matched the node.
    expect(out.activities[0]!.targets[0]).toMatchObject({ path: "src/a.ts", mentioned: true });
    expect(out.activities[0]!.mappings[0]!.verdict).toBe("match");
    expect(out.flows[0]!.debug!.causes[0]!.verdict).toEqual({ confirmed: false, reason: "path_outside_copy" });
  });

  it("R124: an abort is seen before the link verdict as well", async () => {
    const { repos } = copy();
    let reads = 0;
    // Checks: entry (1), node s1 (2), node s2 (3), link (4): only the fourth one reports the abort.
    const oneShot = { get aborted() { return ++reads === 4; } } as unknown as AbortSignal;
    const f = flow({ steps: [step("s1", "alpha", 1), step("s2", "beta", 2)], links: [{ from: "s1", to: "s2", kind: "call", evidence: [{ repo: "app", path: "src/a.ts", line: 1 }] }] });
    await expect(run([f], repos, session(), oneShot)).rejects.toThrow(/aborted/);
    expect(reads).toBe(4);

    // A run that is not aborted checks once before each verdict: entry, 2 nodes, 1 link, activities, and entries and causes of the flow.
    let checks = 0;
    const counting = { get aborted() { checks++; return false; } } as unknown as AbortSignal;
    await run([f], repos, session(), counting);
    expect(checks).toBe(7);
  });
});
