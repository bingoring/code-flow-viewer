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
    const warns = out.warnings.filter((w) => w.startsWith("verify:"));
    expect(warns).toHaveLength(1);
    expect(warns[0]).toContain("2 other positions");
    expect(warns[0]).not.toContain("export function");
    // Every step of every flow still points at that one node.
    expect(out.flows.flatMap((f) => f.steps.map((st) => st.nodeKey))).toEqual(Array(5).fill(out.nodes[0]!.key));
  });

  it("R122: the same position again adds no warning", async () => {
    const { repos } = copy();
    const out = await run([flow({ steps: [step("s1", "alpha", 1)] }), flow({ steps: [step("s2", "alpha", 1)] })], repos);
    expect(out.nodes).toHaveLength(1);
    expect(out.warnings.filter((w) => w.startsWith("verify:"))).toEqual([]);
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
    expect(out.warnings[0]).toMatch(/^sanitize: /);
    expect(out.warnings.at(-1)).toMatch(/^verify: /);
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
