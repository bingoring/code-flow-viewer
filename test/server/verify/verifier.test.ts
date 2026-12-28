import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { insertAnalysisRun, updateAnalysisPhase } from "../../../src/server/store/analysisStore";
import { migrate, openDatabase } from "../../../src/server/store/db";
import { loadFlowGraph, saveVerifiedRun } from "../../../src/server/store/mapStore";
import { insertWorkspace } from "../../../src/server/store/workspaceStore";
import { flowFiles } from "../../../src/server/analysis/resumeFiles";
import { readFileTexts, type FileText } from "../../../src/server/verify/fileTexts";
import { verifyRun } from "../../../src/server/verify/verifier";
import type { Flows } from "../../../src/server/analysis/merge";
import type { FileEdit, Hunk, RepoCodeState, SessionRead } from "../../../src/shared/api";
import { computeStepVerdicts } from "../../../src/shared/flowVerdicts";
import type { VerifiedRun } from "../../../src/server/verify/types";
import { materializeShop } from "../../helpers/exampleRepos";
import { scratch } from "../../helpers/scratch";

// The real node and link checks, with a hook that sees each call.
const judged = vi.hoisted(() => ({ nodes: 0, links: 0, onNode: () => {}, onLink: () => {} }));
vi.mock("../../../src/server/verify/nodes", async (original) => {
  const real = await original<typeof import("../../../src/server/verify/nodes")>();
  return { ...real, verifyNode: (...args: Parameters<typeof real.verifyNode>) => (judged.nodes++, judged.onNode(), real.verifyNode(...args)) };
});
vi.mock("../../../src/server/verify/links", async (original) => {
  const real = await original<typeof import("../../../src/server/verify/links")>();
  return { ...real, verifyLink: (...args: Parameters<typeof real.verifyLink>) => (judged.links++, judged.onLink(), real.verifyLink(...args)) };
});

const s = scratch();
beforeEach(() => void Object.assign(judged, { nodes: 0, links: 0, onNode: () => {}, onLink: () => {} }));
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
const run = async (flows: Flows, repos: RepoCodeState[], sess = session(), signal = live, activities: unknown[] = [], texts?: FileText[]) =>
  verifyRun({
    output: { flows, activities: activities as never, truncatedFields: [] },
    session: sess,
    repos,
    texts: texts ?? (await readFileTexts(flowFiles(flows), new Map(repos.map((r) => [r.repoKey, r.copyPath])), Infinity)),
    signal,
  });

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
    expect(warns[0]).toBe("같은 단계가 다른 위치 2곳에도 나와 flows[0].steps[0]의 위치를 썼습니다.");
    expect(warns[0]).not.toContain("export function");
    // Every step of every flow still points at that one node.
    expect(out.flows.flatMap((f) => f.steps.map((st) => st.nodeKey))).toEqual(Array(5).fill(out.nodes[0]!.key));
  });

  it("R122: the path is part of the position, and the warning names the place, never the locator", async () => {
    const { repos } = copy();
    const out = await run([flow({ steps: [step("s1", "alpha", 1), { ...step("s2", "alpha", 1), node: { ...step("s2", "alpha", 1).node!, path: "src/b.ts" } }] })], repos);
    expect(out.nodes).toHaveLength(1);
    expect(out.warnings.filter((w) => w.includes("다른 위치"))).toEqual(["같은 단계가 다른 위치 1곳에도 나와 flows[0].steps[0]의 위치를 썼습니다."]);
    // An unparsable locator is raw analyzer text (it can hold a source line): it never reaches a warning.
    const secret = "const apiToken = 'abc123'; // do not print";
    const bad = (ref: string, line: number): Step => ({ ref, node: { repo: "app", kind: "function", locator: secret, name: "x", path: "src/a.ts", lineStart: line, lineEnd: line, inputs: [], outputs: [] } });
    const out2 = await run([flow({ steps: [step("s0", "alpha", 1), bad("s1", 1), bad("s2", 2)] })], repos);
    const w = out2.warnings.filter((x) => x.includes("다른 위치"));
    expect(w).toEqual(["같은 단계가 다른 위치 1곳에도 나와 flows[0].steps[1]의 위치를 썼습니다."]);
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

  it("R172: a link keeps the place its evidence was claimed at, whatever the verdict", async () => {
    const { repos } = copy();
    const steps = [step("s1", "alpha", 1), step("s2", "beta", 2), step("s3", "gamma", 3), step("s4", "b", 1, 1, "src/b.ts"), step("s5", "missing", 2)];
    const at = (path: string, line: number) => [{ repo: "app", path, line }];
    const out = await run(
      [
        flow({
          steps,
          links: [
            { from: "s1", to: "s2", kind: "call", evidence: at("src/a.ts", 3) }, // settles on line 1
            { from: "s2", to: "s3", kind: "call", evidence: at("./src/a.ts", 40) },
            { from: "s1", to: "s3", kind: "call", evidence: at("src/b.ts", 1) },
            { from: "s5", to: "s3", kind: "call", evidence: at("src/a.ts", 2) },
            { from: "s1", to: "s2", kind: "contain", evidence: at("src/a.ts", 1) },
            { from: "s1", to: "s4", kind: "call", evidence: [] },
            { from: "s2", to: "s4", kind: "call", evidence: at("../outside.ts", 1) },
            { from: "s5", to: "s4", kind: "call", evidence: at("../outside.ts", 1) },
          ],
        }),
      ],
      repos,
    );
    expect(out.links.map((l) => [l.verdict.confirmed || l.verdict.reason, l.evidence?.line ?? null, l.claimed])).toEqual([
      [true, 1, { repoKey: "app", path: "src/a.ts", line: 3 }],
      ["evidence_outside_from", null, { repoKey: "app", path: "src/a.ts", line: 40 }],
      ["evidence_outside_from", null, { repoKey: "app", path: "src/b.ts", line: 1 }],
      ["from_unconfirmed", null, { repoKey: "app", path: "src/a.ts", line: 2 }],
      ["link_kind_mismatch", null, null],
      ["no_evidence", null, null],
      ["path_outside_copy", null, null],
      ["from_unconfirmed", null, null],
    ]);
  });

  it("R172: a repeated link pair keeps the claimed place of its first link, like the verdict", async () => {
    const { repos } = copy();
    const call = (from: string, to: string, line: number) => ({ from, to, kind: "call" as const, evidence: [{ repo: "app", path: "src/a.ts", line }] });
    const out = await run(
      [
        flow({ steps: [step("s1", "alpha", 1), step("s2", "beta", 2)], links: [call("s1", "s2", 1)] }),
        flow({ steps: [step("s3", "alpha", 1), step("s4", "beta", 2)], links: [call("s3", "s4", 40)] }),
      ],
      repos,
    );
    expect(out.links.map((l) => l.claimed?.line)).toEqual([1]);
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

  it("R124: later nodes and links are not judged after the abort", async () => {
    const { repos } = copy();
    const call = (from: string, to: string) => ({ from, to, kind: "call" as const, evidence: [{ repo: "app", path: "src/a.ts", line: 1 }] });
    const f = flow({ steps: [step("s1", "alpha", 1), step("s2", "beta", 2), step("s3", "gamma", 3)], links: [call("s1", "s2"), call("s1", "s3"), call("s2", "s3")] });
    const atNode = new AbortController();
    judged.onNode = () => atNode.abort();
    await expect(run([f], repos, session(), atNode.signal)).rejects.toThrow(/aborted/);
    expect([judged.nodes, judged.links]).toEqual([1, 0]);
    Object.assign(judged, { nodes: 0, onNode: () => {} });
    const atLink = new AbortController();
    judged.onLink = () => atLink.abort();
    await expect(run([f], repos, session(), atLink.signal)).rejects.toThrow(/aborted/);
    expect([judged.nodes, judged.links]).toEqual([3, 1]);
  });

  it("R124: a timer that fires during the run can cancel it between two nodes and between two links", async () => {
    const { repos } = copy();
    const total = 2000;
    const steps = Array.from({ length: total }, (_, i) => step(`s${i}`, `fn${i}`, 1));
    const links = steps.slice(1).map((st) => ({ from: "s0", to: st.ref, kind: "call" as const, evidence: [{ repo: "app", path: "src/a.ts", line: 1 }] }));
    // Every file is read by then, so only a pause of the run itself lets the timer fire.
    for (const phase of ["nodes", "links"] as const) {
      Object.assign(judged, { nodes: 0, links: 0, onNode: () => {}, onLink: () => {} });
      const c = new AbortController();
      const arm = () => void (judged[phase] === 2 && setTimeout(() => c.abort(), 0));
      if (phase === "nodes") judged.onNode = arm;
      else judged.onLink = arm;
      await expect(run([flow({ steps, links })], repos, session(), c.signal)).rejects.toThrow(/aborted/);
      expect(judged[phase]).toBeGreaterThanOrEqual(2);
      expect(judged[phase]).toBeLessThan(total - 1);
    }
  });
});

describe("verifyRun on plausible output that breaks the prompt's rules", () => {
  const RUN = "run-1";
  /** What the screen gets: the run stored in a scratch database and read back, with the step verdicts. */
  function stored(verified: VerifiedRun, sess: SessionRead) {
    const db = s.db(openDatabase(join(s.dir("cfv-vr-db-"), "cfv.db")));
    migrate(db);
    const workspaceId = insertWorkspace(db, { root: "/w", name: "w", registeredAt: "2026-01-01T00:00:00Z" });
    const sessionId = "11111111-1111-4111-8111-111111111111";
    insertAnalysisRun(db, { id: RUN, workspaceId, sessionId, sessionFile: "/f.jsonl", analyzerVersion: "1", model: null, batchSize: 20, concurrency: 2, startedAt: "2026-01-01T00:00:01Z" });
    updateAnalysisPhase(db, RUN, "verifying", { warnings: [] });
    saveVerifiedRun(db, { runId: RUN, workspaceId, sessionId, verified, complete: { sessionSnapshot: sess, output: { flows: [] }, finishedAt: "2026-01-01T00:00:09Z", durationMs: 1 } });
    const { id } = db.prepare("SELECT id FROM flows").get() as { id: number };
    const graph = loadFlowGraph(db, id)!;
    return { graph, verdicts: computeStepVerdicts(graph) };
  }

  it("R110/R118/R127: a filter chain, an entry on the failing endpoint and a consumer at the sender's line", async () => {
    const shop = materializeShop(s.realDir("cfv-vr-shop-"));
    // The worker repo is not registered: only the web and the API repo can be read.
    const repos = (["web", "api"] as const).map(
      (key): RepoCodeState => ({ repoKey: key, displayName: key, copyPath: shop[key], baseCopyPath: shop[key], usedTempWorktree: false, commit: "c", branch: "main", targetBranch: null, dirty: false }),
    );
    const lineOf = (repo: "web" | "api", path: string, needle: string): number => {
      const i = readFileSync(join(shop[repo], path), "utf8").split("\n").findIndex((l) => l.includes(needle));
      expect([needle, i >= 0]).toEqual([needle, true]);
      return i + 1;
    };
    const [CHECKOUT, ORDERS, SERVICE, AUTH, RATE] = ["src/pages/checkout.tsx", "src/routes/orders.ts", "src/orders/service.ts", "src/middleware/auth.ts", "src/middleware/rateLimit.ts"];
    const at = (ref: string, repo: "web" | "api", kind: NonNullable<Step["node"]>["kind"], locator: string, path: string, needle: string, more = 0, extra: Partial<Step> = {}): Step => {
      const lineStart = lineOf(repo, path, needle);
      return { ref, node: { repo, kind, locator, name: ref, path, lineStart, lineEnd: lineStart + more, inputs: [], outputs: [] }, ...extra };
    };
    const evidence = (repo: "web" | "api", path: string, needle: string) => [{ repo, path, line: lineOf(repo, path, needle) }];
    const f: Flow = {
      title: "결제 요청",
      sessionTaskIndex: 1,
      steps: [
        at("screen", "web", "screen", "screen:/checkout", CHECKOUT, "export default function CheckoutPage", 9),
        at("sendWeb", "web", "send", `send:http:POST /orders/{orderId}/pay@${CHECKOUT}#submitPayment`, CHECKOUT, "async function submitPayment", 3),
        at("epPay", "api", "endpoint", "POST /orders/:id/pay", ORDERS, "router.post('/:id/pay'", 3),
        { ref: "filters", group: { name: "필터", ownerRef: "epPay" } },
        at("requireUser", "api", "filter", `${AUTH}#requireUser`, AUTH, "export function requireUser", 0, { child: { groupRef: "filters", order: 0 } }),
        at("rateLimit", "api", "filter", `${RATE}#rateLimit`, RATE, "export function rateLimit", 0, { child: { groupRef: "filters", order: 1 } }),
        at("orderPay", "api", "function", `${SERVICE}#OrderService.pay`, SERVICE, "async pay(", 2),
        at("sendPay", "api", "send", `send:action:paymentRequested@${SERVICE}#OrderService.pay`, SERVICE, "action: 'paymentRequested'"),
        at("consumer", "api", "queue_action", "action:paymentRequested", SERVICE, "action: 'paymentRequested'"),
      ],
      links: [
        { from: "screen", to: "sendWeb", kind: "call", evidence: evidence("web", CHECKOUT, "submitPayment(orderId)") },
        { from: "sendWeb", to: "epPay", kind: "boundary", evidence: evidence("web", CHECKOUT, "method: 'POST'"), linkKey: { type: "http", value: "POST /orders/:id/pay" } },
        // The filters and the handler body as one chain instead of links from the endpoint.
        { from: "epPay", to: "requireUser", kind: "register", evidence: evidence("api", ORDERS, "router.post('/:id/pay'") },
        { from: "requireUser", to: "rateLimit", kind: "call", evidence: evidence("api", ORDERS, "router.post('/:id/pay'") },
        { from: "rateLimit", to: "orderPay", kind: "call", evidence: evidence("api", ORDERS, "orderService.pay(") },
        { from: "orderPay", to: "sendPay", kind: "contain", evidence: [] },
        { from: "sendPay", to: "consumer", kind: "boundary", evidence: evidence("api", SERVICE, "action: 'paymentRequested'"), linkKey: { type: "action", value: "paymentRequested" } },
      ],
      entries: [{ step: "epPay", basis: "error_request" }],
      debug: { symptom: { source: "log", errorType: "Error", message: "m", requestPath: "POST /orders/42/pay" }, errorStep: "epPay", causes: [] },
    };
    const sess = session();
    const out = await run([f], repos, sess);
    const { graph, verdicts } = stored(out, sess);
    const refOf = new Map(graph.steps.map((st) => [st.id, st.ref]));

    // The line that sends registers no consumer; every other place exists, and what is wrong is how the steps are connected.
    expect(graph.steps.filter((st) => st.node?.verdict.confirmed === false).map((st) => [st.ref, st.node!.verdict])).toEqual([["consumer", { confirmed: false, reason: "not_in_registration" }]]);
    const reasons = graph.links.flatMap((l) => (l.verdict.confirmed ? [] : [`${refOf.get(l.fromStepId)}>${refOf.get(l.toStepId)}: ${l.verdict.reason}`]));
    expect(reasons.sort()).toEqual(["rateLimit>orderPay: evidence_outside_from", "sendPay>consumer: not_in_registration"]);

    // The unconfirmed steps and the ratio, over the whole flow because no entry is the main path.
    const unconfirmed = Object.entries(verdicts.stepVerdicts).flatMap(([id, v]) => (v ? [] : [refOf.get(Number(id))]));
    expect(unconfirmed.sort()).toEqual(["consumer", "filters", "orderPay", "rateLimit"]);
    expect([verdicts.scope, verdicts.confirmedSteps, verdicts.countedSteps]).toEqual(["all", 5, 8]);

    // The entry moved from the endpoint to the first step, without the basis that was written on the endpoint.
    expect(graph.entries.map((e) => ({ ...e, stepId: refOf.get(e.stepId) }))).toEqual([{ stepId: "screen", role: "other", basis: "none", basisActivitySeq: null, basisVerdict: null, trigger: null }]);
    expect(out.warnings).toEqual([
      "하위 단계로 들어오는 연결 1개를 지웠습니다.",
      "진입 경로 1개를 지웠습니다.",
      "진입 경로 1개를 만들었습니다.",
      "어느 진입 경로에서도 도달하지 않는 단계가 3개 있습니다.",
    ]);
  });

  it("R118/R127 (2-7): the filters of the app are a group of the endpoint, and one below the mount lowers the ratio", async () => {
    const root = s.realDir("cfv-vr-app-");
    mkdirSync(join(root, "src"));
    const files: Record<string, string[]> = {
      "src/app.ts": ["import { requireUser, rateLimit, onError } from './filters';", "import orders from './orders';", "app.use(requireUser);", "app.use(rateLimit);", "app.use('/orders', orders);", "app.use(onError);"],
      "src/orders.ts": ["const router = Router();", "router.get('/:id', async (req, res) => {", "  res.json({});", "});", "export default router;"],
      "src/filters.ts": ["export const requireUser = (req, res, next) => next();", "export const rateLimit = (req, res, next) => next();", "export const onError = (err, req, res, next) => next(err);"],
    };
    for (const [path, lines] of Object.entries(files)) writeFileSync(join(root, path), `${lines.join("\n")}\n`);
    const repos: RepoCodeState[] = [{ repoKey: "api", displayName: "api", copyPath: root, baseCopyPath: root, usedTempWorktree: false, commit: "c", branch: "main", targetBranch: null, dirty: false }];
    const names = ["requireUser", "rateLimit", "onError"];
    const child = (name: string, order: number): Step => ({
      ref: name,
      node: { repo: "api", kind: "filter", locator: `src/filters.ts#${name}`, name, path: "src/filters.ts", lineStart: order + 1, lineEnd: order + 1, inputs: [], outputs: [] },
      child: { groupRef: "filters", order },
    });
    const endpoint: Step = { ref: "ep", node: { repo: "api", kind: "endpoint", locator: "GET /orders/:id", name: "ep", path: "src/orders.ts", lineStart: 2, lineEnd: 4, inputs: [], outputs: [] } };
    const f = flow({
      steps: [endpoint, { ref: "filters", group: { name: "필터", ownerRef: "ep" } }, ...names.map(child)],
      links: names.map((name) => ({ from: "ep", to: name, kind: "register", evidence: [{ repo: "api", path: "src/app.ts", line: files["src/app.ts"]!.findIndex((l) => l === `app.use(${name});`) + 1 }] })),
      entries: [{ step: "ep", basis: "none" }],
    });
    const sess = session();
    const { graph, verdicts } = stored(await run([f], repos, sess), sess);
    expect(graph.links.map((l) => [l.evidence, l.verdict])).toEqual([
      [{ repoKey: "api", path: "src/app.ts", line: 3 }, { confirmed: true }],
      [{ repoKey: "api", path: "src/app.ts", line: 4 }, { confirmed: true }],
      // R117: a filter in place two lines above does not hold this name.
      [null, { confirmed: false, reason: "string_missing" }],
    ]);
    expect([verdicts.confirmedSteps, verdicts.countedSteps]).toEqual([3, 4]);
  });
});

describe("the analyzer's own words (2-9)", () => {
  const told = (st: Step, over: object): Step => ({ ...st, node: { ...st.node!, ...over } });
  const OUT = "단계의 줄 범위 밖에 있는 줄 설명";

  it("R269: a node that comes again fills in the texts its first step left out, each on its own", async () => {
    const { repos } = copy();
    const out = await run(
      [
        flow({ steps: [step("s1", "alpha", 1), told(step("s2", "beta", 2), { role: "own" })] }),
        flow({ steps: [told(step("s3", "alpha", 1), { role: "first" }), told(step("s4", "beta", 2), { role: "later", notes: [{ line: 2, text: "note" }] })] }),
        flow({ steps: [told(step("s5", "alpha", 1), { role: "second", notes: [{ line: 1, text: "n" }] })] }),
      ],
      repos,
    );
    expect(out.nodes.map((n) => [n.name, n.role, n.notes])).toEqual([["alpha", "first", [{ line: 1, text: "n" }]], ["beta", "own", [{ line: 2, text: "note" }]]]);
  });

  it("R270: a note outside the stored place of its node is dropped and counted, also when its own step names another place", async () => {
    const { repos } = copy();
    const out = await run(
      [
        flow({
          steps: [
            told(step("s1", "alpha", 1), { notes: [{ line: 2, text: "below" }] }),
            told(step("s2", "alpha", 2, 3), { notes: [{ line: 3, text: "of the other place" }, { line: 1, text: "fits" }] }),
            told(step("s3", "gamma", 3), {}),
          ],
        }),
      ],
      repos,
    );
    expect(out.nodes.map((n) => n.notes)).toEqual([[{ line: 1, text: "fits" }], []]);
    expect(out.warnings.filter((w) => w.includes(OUT))).toEqual([`${OUT} 2개를 뺐습니다.`]);
  });

  it("R270: a note on a line of another file is not one of the stored place, even with a number that fits", async () => {
    const { repos } = copy();
    const other = told(step("s2", "alpha", 1), { path: "src/b.ts", notes: [{ line: 1, text: "in b" }] });
    const out = await run([flow({ steps: [step("s1", "alpha", 1), other] })], repos);
    expect(out.nodes[0]!.notes).toEqual([]);
    expect(out.warnings.some((w) => w.includes(OUT))).toBe(true);
  });

  it("R269: a link that comes again in another flow fills in the reason the first one left out", async () => {
    const { repos } = copy();
    const pair = (a: string, b: string, why?: string): Flow =>
      flow({ steps: [step(a, "alpha", 1), step(b, "beta", 2)], links: [{ from: a, to: b, kind: "call", evidence: [{ repo: "app", path: "src/a.ts", line: 1 }], ...(why ? { why } : {}) }] });
    const out = await run([pair("a1", "b1"), pair("a2", "b2", "first"), pair("a3", "b3", "second")], repos);
    expect(out.links.map((l) => [l.why, l.verdict.confirmed])).toEqual([["first", true]]);
  });

  it("R274, R275: the line of a trigger is kept when the file has it, and its file gets a state; otherwise the trigger stays alone", async () => {
    const { repos } = copy();
    const at = (path: string, line: number) => ({ kind: "schedule" as const, name: "nightly", line: { repo: "app", path, line } });
    const triggers = [at("src/b.ts", 1), at("src/b.ts", 2), at("src/none.ts", 1), { kind: "event" as const, name: "webhook" }, undefined, at("../x.ts", 1)];
    const steps = triggers.map((_, i) => step(`s${i}`, ["alpha", "beta", "gamma", "x", "y", "z"][i]!, 1));
    const out = await run([flow({ steps, entries: triggers.map((trigger, i) => ({ step: `s${i}`, basis: "none", ...(trigger ? { trigger } : {}) })) })], repos);
    const bare = { kind: "schedule", name: "nightly", line: null };
    expect(out.flows[0]!.entries.map((e) => e.trigger)).toEqual([{ ...bare, line: { repoKey: "app", path: "src/b.ts", line: 1 } }, bare, bare, { kind: "event", name: "webhook", line: null }, null, bare]);
    // One warning for all of them: past the end, no such file, outside the copy.
    expect(out.warnings.filter((w) => w.includes("외부 트리거"))).toEqual(["외부 트리거의 코드 줄 3개를 뺐습니다."]);
    expect(out.fileStates.find((f) => f.path === "src/b.ts")).toMatchObject({ state: "ok" });
  });

  /** Judges the flows in the code they were found in, then in what `after` leaves. */
  async function thenAndNow(flows: Flows, bench: ReturnType<typeof copy>, after: (write: (path: string, text: string) => void) => void) {
    const { root, repos } = bench;
    const roots = new Map([["app", root]]);
    const texts = await readFileTexts(flowFiles(flows), roots, Infinity);
    const seen = async () => {
      const out = await run(flows, repos, session(), live, [], texts);
      const why = (v: VerifiedRun["nodes"][number]["verdict"]): string => (v.confirmed ? "yes" : v.reason);
      const f = out.flows[0]!;
      return {
        nodes: out.nodes.map((n) => why(n.verdict)),
        links: out.links.map((l) => why(l.verdict)),
        notes: out.nodes.map((n) => n.notes.length),
        triggers: f.entries.map((e) => e.trigger?.line?.path ?? null),
        causes: (f.debug?.causes ?? []).map((c) => why(c.verdict)),
        warnings: out.warnings,
      };
    };
    const before = await seen();
    after((path, text) => writeFileSync(join(root, path), text));
    return [before, await seen()] as const;
  }

  it("R327: nothing is confirmed in a file that changed after the flows were found, and its notes and trigger lines go", async () => {
    const bench = copy();
    const trigger = (path: string) => ({ kind: "schedule" as const, name: "nightly", line: { repo: "app", path, line: 1 } });
    const cause = (path: string) => ({ step: "s1", line: { repo: "app", path, line: 1 }, name: "c", activitySeqs: [] });
    const flows = [
      flow({
        steps: [told(step("s1", "alpha", 1), { notes: [{ line: 1, text: "in a" }] }), told(step("s2", "b", 1, 1, "src/b.ts"), { notes: [{ line: 1, text: "in b" }] }), step("s3", "nobody", 2)],
        entries: [{ step: "s1", basis: "none", trigger: trigger("src/a.ts") }, { step: "s2", basis: "none", trigger: trigger("src/b.ts") }, { step: "s3", basis: "none" }],
        debug: { symptom: { source: "s", errorType: "e", message: "m" }, errorStep: "s1", causes: [cause("src/a.ts"), cause("src/b.ts")] },
      }),
    ];
    const [before, now] = await thenAndNow(flows, bench, (write) => write("src/a.ts", `${readFileSync(join(bench.root, "src/a.ts"), "utf8")}// below everything\n`));
    expect(before).toEqual({ nodes: ["yes", "yes", "symbol_missing"], links: [], notes: [1, 1, 0], triggers: ["src/a.ts", "src/b.ts", null], causes: ["yes", "yes"], warnings: [] });
    expect(now).toEqual({
      nodes: ["file_changed", "yes", "symbol_missing"], // what does not fit the code has its own reason
      links: [],
      notes: [0, 1, 0],
      triggers: [null, "src/b.ts", null],
      causes: ["file_changed", "yes"],
      warnings: ["분석을 시작한 뒤 바뀐 파일의 줄 설명 1개를 뺐습니다.", "외부 트리거의 코드 줄 1개를 뺐습니다."],
    });
  });

  // Each change leaves the names, the strings and the line numbers of the flow in place.
  const save = "\nfunction submit(o) {\n  save(o);\n}\n";
  it.each([
    ["the import leads to another file", `import { save } from "./b";${save}`, `import { save } from "./c";${save}`],
    ["the lines are in a comment", `//${save}//\n`, `/*${save}*/\n`],
    ["another function has the same lines", `function submit(o) {${save}}\n`, `function other(o) {${save}}\n`],
    ["another function calls it", `//${save}`, "//\nfunction submitted(o) { submit();\n  save(o);\n}\n"],
  ])("R327: no link is confirmed when %s", async (_, before, after) => {
    const bench = copy();
    writeFileSync(join(bench.root, "src/a.ts"), before);
    writeFileSync(join(bench.root, "src/b.ts"), "export function save() {}\n");
    const flows = [flow({ steps: [step("a", "submit", 2, 4), step("b", "save", 1, 1, "src/b.ts")], links: [{ from: "a", to: "b", kind: "call", evidence: [{ repo: "app", path: "src/a.ts", line: 3 }] }] })];
    const [was, now] = await thenAndNow(flows, bench, (write) => write("src/a.ts", after));
    expect(was).toMatchObject({ nodes: ["yes", "yes"], links: ["yes"] });
    expect(now).toMatchObject({ nodes: ["file_changed", "yes"], links: ["from_unconfirmed"] });
  });

  it.each([
    ["the called function is another one now", "call", "export function save() { return 1; }\n", "file_changed"],
    ["the called function has another name now", "call", "export function store() {}\n", "symbol_missing"],
    ["the handler is another one now", "register", "export function save() { return 1; }\n", "file_changed"],
  ] as const)("R327: a link into a file is not confirmed when %s", async (_, kind, after, node) => {
    const bench = copy();
    writeFileSync(join(bench.root, "src/a.ts"), 'import { save } from "./b";\nrouter.post("/pay", save);\nfunction submit(o) {\n  save(o);\n}\n');
    writeFileSync(join(bench.root, "src/b.ts"), "export function save() {}\n");
    const endpoint: Step = { ref: "a", node: { repo: "app", kind: "endpoint", locator: "POST /pay", name: "pay", path: "src/a.ts", lineStart: 2, lineEnd: 2, inputs: [], outputs: [] } };
    const evidence = [{ repo: "app", path: "src/a.ts", line: kind === "call" ? 4 : 2 }];
    const flows = [flow({ steps: [kind === "call" ? step("a", "submit", 3, 5) : endpoint, step("b", "save", 1, 1, "src/b.ts")], links: [{ from: "a", to: "b", kind, evidence }] })];
    const [was, now] = await thenAndNow(flows, bench, (write) => write("src/b.ts", after));
    expect(was).toMatchObject({ nodes: ["yes", "yes"], links: ["yes"] });
    expect(now).toMatchObject({ nodes: ["yes", node], links: ["file_changed"] });
  });

  it("R327: a send to a listener in a changed file says so, not that the listener is not registered", async () => {
    const bench = copy();
    writeFileSync(join(bench.root, "src/a.ts"), 'function pay() {\n  queue.send("paid");\n}\n');
    writeFileSync(join(bench.root, "src/b.ts"), 'worker.on("paid", handle);\n');
    const node = (kind: "send" | "queue_action", locator: string, path: string, line: number) => ({ repo: "app", kind, locator, name: "paid", path, lineStart: line, lineEnd: line, inputs: [], outputs: [] });
    const flows = [
      flow({
        steps: [{ ref: "s", node: node("send", "send:action:paid@src/a.ts#pay", "src/a.ts", 2) }, { ref: "q", node: node("queue_action", "action:paid", "src/b.ts", 1) }],
        links: [{ from: "s", to: "q", kind: "boundary", linkKey: { type: "action", value: "paid" }, evidence: [{ repo: "app", path: "src/a.ts", line: 2 }] }],
      }),
    ];
    const [was, now] = await thenAndNow(flows, bench, (write) => write("src/b.ts", 'worker.on("paid", handle);\n// more\n'));
    expect(was).toMatchObject({ nodes: ["yes", "yes"], links: ["yes"] });
    expect(now).toMatchObject({ nodes: ["yes", "file_changed"], links: ["file_changed"] });
  });

  it("R327: the link to an unnamed filter in a changed file says so, not that the filter is misplaced", async () => {
    const bench = copy();
    writeFileSync(join(bench.root, "src/a.ts"), 'import { orders } from "./b";\nconst app = express();\napp.use((req, res, next) => next());\napp.use("/orders", orders);\n');
    writeFileSync(join(bench.root, "src/b.ts"), 'export const orders = Router();\norders.get("/:id", (req, res) => res.json({}));\n');
    const node = (kind: "endpoint" | "filter", locator: string, path: string, line: number) => ({ repo: "app", kind, locator, name: "n", path, lineStart: line, lineEnd: line, inputs: [], outputs: [] });
    const flows = [
      flow({
        steps: [{ ref: "e", node: node("endpoint", "GET /orders/:id", "src/b.ts", 2) }, { ref: "f", node: node("filter", "src/a.ts#app.use#1", "src/a.ts", 3) }],
        links: [{ from: "e", to: "f", kind: "register", evidence: [{ repo: "app", path: "src/a.ts", line: 3 }] }],
      }),
    ];
    const file = readFileSync(join(bench.root, "src/a.ts"), "utf8");
    const [was, now] = await thenAndNow(flows, bench, (write) => write("src/a.ts", `${file}// more\n`));
    expect(was).toMatchObject({ nodes: ["yes", "yes"], links: ["yes"] });
    expect(now).toMatchObject({ nodes: ["yes", "file_changed"], links: ["file_changed"] });
    writeFileSync(join(bench.root, "src/a.ts"), file);
    const [, moved] = await thenAndNow(flows, bench, (write) => write("src/a.ts", file.replace(/(app\.use\(\(.*\n)(.*\n)/, "$1").concat('app.use("/orders", orders);\napp.use((req, res, next) => next());\n').replace(/app\.use\(\(.*\n/, "\n")));
    expect(moved).toMatchObject({ nodes: ["yes", "symbol_missing"], links: ["registration_misplaced"] });
  });

  it("R327: a send that is gone is not said to be in the function any more", async () => {
    const bench = copy();
    writeFileSync(join(bench.root, "src/a.ts"), 'function pay() {\n  check();\n  queue.send("paid");\n}\n');
    const send: Step = { ref: "q", node: { repo: "app", kind: "send", locator: "send:action:paid@src/a.ts#pay", name: "send", path: "src/a.ts", lineStart: 3, lineEnd: 3, inputs: [], outputs: [] } };
    const flows = [flow({ steps: [step("p", "pay", 1, 4), send], links: [{ from: "p", to: "q", kind: "contain", evidence: [] }] })];
    const [was, now] = await thenAndNow(flows, bench, (write) => write("src/a.ts", "function pay() {\n  check();\n  done();\n}\n"));
    expect(was).toMatchObject({ nodes: ["yes", "yes"], links: ["yes"] });
    expect(now).toMatchObject({ nodes: ["file_changed", "not_in_registration"], links: ["from_unconfirmed"] });
  });

  it("R327: a filter that another file adds is not confirmed when that file changed", async () => {
    const bench = copy();
    const app = (from: string): string => `import { auth } from "${from}";\nimport orders from "./b";\napp.use(auth);\napp.use("/orders", orders);\n`;
    writeFileSync(join(bench.root, "src/a.ts"), app("./c"));
    writeFileSync(join(bench.root, "src/b.ts"), 'const router = express.Router();\nrouter.post("/pay", (req, res) => {\n  res.end();\n});\nexport default router;\n');
    writeFileSync(join(bench.root, "src/c.ts"), "export function auth() {}\n");
    const endpoint: Step = { ref: "e", node: { repo: "app", kind: "endpoint", locator: "POST /orders/pay", name: "pay", path: "src/b.ts", lineStart: 2, lineEnd: 4, inputs: [], outputs: [] } };
    const filter: Step = { ref: "f", node: { repo: "app", kind: "filter", locator: "src/c.ts#auth", name: "auth", path: "src/c.ts", lineStart: 1, lineEnd: 1, inputs: [], outputs: [] } };
    const flows = [flow({ steps: [endpoint, filter], links: [{ from: "e", to: "f", kind: "register", evidence: [{ repo: "app", path: "src/a.ts", line: 3 }] }] })];
    const [was, now] = await thenAndNow(flows, bench, (write) => write("src/a.ts", app("./d")));
    expect(was).toMatchObject({ nodes: ["yes", "yes"], links: ["yes"] });
    expect(now).toMatchObject({ nodes: ["yes", "yes"], links: ["file_changed"] });
  });
});

describe("verifyRun on a run as a whole (R-1)", () => {
  const link = (from: string, to: string, line: number, path = "src/a.ts"): Flow["links"][number] => ({ from, to, kind: "call", evidence: [{ repo: "app", path, line }] });

  it("R367: a link that is claimed again with a line that holds is confirmed, in either order", async () => {
    const { root, repos } = copy();
    writeFileSync(join(root, "src", "a.ts"), "export function alpha() {\n  one();\n  two();\n  three();\n  four();\n  beta();\n}\nexport function beta() {}\n");
    const steps = [step("s1", "alpha", 1, 7), step("s2", "beta", 8)];
    const wrong = flow({ steps, links: [link("s1", "s2", 2)] });
    const right = flow({ steps, links: [link("s1", "s2", 6)] });
    for (const flows of [[wrong, right], [right, wrong]]) {
      const out = await run(flows, repos);
      expect.soft(out.links.map((l) => [l.verdict, l.evidence?.line])).toEqual([[{ confirmed: true }, 6]]);
    }
    expect((await run([wrong, wrong], repos)).links.map((l) => l.verdict.confirmed)).toEqual([false]);
  });

  it("R409: so is one that a flow claims twice, and it stays one link", async () => {
    const { root, repos } = copy();
    writeFileSync(join(root, "src", "a.ts"), "export function alpha() {\n  one();\n  two();\n  three();\n  four();\n  beta();\n}\nexport function beta() {}\n");
    const steps = [step("s1", "alpha", 1, 7), step("s2", "beta", 8)];
    const [wrong, right] = [link("s1", "s2", 2), link("s1", "s2", 6)];
    for (const links of [[wrong, right], [right, wrong], [wrong, wrong, right], [{ ...wrong, evidence: [] }, right]]) {
      const out = await run([flow({ steps, links })], repos);
      expect.soft(out.links.map((l) => [l.verdict, l.evidence?.line])).toEqual([[{ confirmed: true }, 6]]);
      expect.soft(out.flows[0]!.links).toHaveLength(1);
    }
    const out = await run([flow({ steps, links: [wrong, { ...wrong, evidence: [{ repo: "app", path: "src/a.ts", line: 3 }] }] })], repos);
    expect(out.links.map((l) => [l.verdict.confirmed, l.claimedLine])).toEqual([[false, 2]]);
  });

  it("R409: a link key of the later one counts too, and a place outside the copies does not", async () => {
    const { root, repos } = copy();
    writeFileSync(join(root, "src", "api.ts"), "export async function pay(id) {\n  await axios.post(`/orders/${id}/pay`);\n}\n");
    writeFileSync(join(root, "src", "r.ts"), "router.post('/orders/:id/pay', settle);\n");
    const at = (ref: string, kind: "send" | "endpoint", locator: string, path: string, line: number): Step => ({ ref, node: { repo: "app", kind, locator, name: ref, path, lineStart: line, lineEnd: line, inputs: [], outputs: [] } });
    const steps = [at("s1", "send", "send:http:POST /orders/:id/pay@src/api.ts#pay", "src/api.ts", 2), at("s2", "endpoint", "POST /orders/:id/pay", "src/r.ts", 1)];
    const to = (value: string, path = "src/api.ts"): Flow["links"][number] => ({ ...link("s1", "s2", 2, path), kind: "boundary", linkKey: { type: "http", value } });
    const verdicts = async (links: Flow["links"]) => (await run([flow({ steps, links })], repos)).links.map((l) => l.verdict.confirmed);
    expect.soft(await verdicts([to("POST /orders/:id/refund"), to("POST /orders/:id/pay")])).toEqual([true]);
    expect.soft(await verdicts([to("POST /orders/:id/refund"), to("POST /orders/:id/pay", "../api.ts")])).toEqual([false]);
  });

  it("R363: the spelling of a path does not make two files of one", async () => {
    const { root, repos } = copy();
    writeFileSync(join(root, "src", "api.ts"), "export async function pay(id) {\n  await axios.post(`/orders/${id}/pay`);\n}\n");
    for (const path of ["src/api.ts", "./src/api.ts", "src//api.ts", "src/./api.ts"]) {
      const at = (ref: string, kind: "send" | "endpoint", locator: string, p: string): Step => ({ ref, node: { repo: "app", kind, locator, name: ref, path: p, lineStart: 2, lineEnd: 2, inputs: [], outputs: [] } });
      const steps = [at("s1", "send", "send:http:POST /orders/:id/pay@src/api.ts#pay", "src/api.ts"), at("s2", "endpoint", "POST /orders/:id/pay", path)];
      const out = await run([flow({ steps, links: [{ ...link("s1", "s2", 2, "src/api.ts"), kind: "boundary", linkKey: { type: "http", value: "POST /orders/:id/pay" } }] })], repos);
      expect.soft([path, out.links[0]!.verdict.confirmed]).toEqual([path, false]);
      expect.soft([path, new Set(out.nodes.map((n) => n.path)).size]).toEqual([path, 1]);
    }
  });

  it.each([TypeError, RangeError, SyntaxError])("R366: a step or a link that cannot be judged is not confirmed, and the others are judged: %s", async (Unread) => {
    const { repos } = copy();
    const flows = [flow({ steps: [step("s1", "alpha", 1), step("s2", "beta", 2), step("s3", "gamma", 3)], links: [link("s1", "s2", 1), link("s1", "s3", 1)] })];
    let seen = 0;
    judged.onLink = () => {
      if (++seen === 1) throw new Unread("not read");
    };
    const out = await run(flows, repos);
    expect(out.links).toHaveLength(2);
    expect(out.links[0]!.verdict.confirmed).toBe(false);
    expect(out.warnings.join(" ")).toContain("확인하지 못한");
  });
});
