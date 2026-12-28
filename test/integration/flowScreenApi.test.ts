import { describe, it, expect, afterAll, afterEach, beforeAll, vi } from "vitest";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { main, startDemo, stopDemo, USAGE, type DemoName } from "../../scripts/demo/main";
import { screenHeaders } from "../helpers/appSession";
import type { FakeScenario } from "../helpers/fakeClaude";
import { scratch } from "../helpers/scratch";
import { runShop, type AnalysisRun, type ShopRun } from "../helpers/shopRun";
import { EXPLAIN_LIMITS } from "../../src/shared/explainSchema";
import { computeStepVerdicts } from "../../src/shared/flowVerdicts";
import { buildFlowModel, layoutOf } from "../../src/web/flow/model";
import type { CodeSnippetResponse, CodeStatusResponse, FlowExplanationsResponse, FlowGraphResponse, FlowGraphStep, FlowListResponse, SessionViewResponse } from "../../src/shared/api";

// The APIs of the flow screen (2-5) on whole analyses, and the states of `pnpm demo` that the browser checks rely on.

const sessionView = (run: AnalysisRun) => run.get<SessionViewResponse>(`/api/flows/${run.flowId}/session-view`);
const codeStatus = (run: AnalysisRun) => run.get<CodeStatusResponse>(`/api/flows/${run.flowId}/code-status`);

function stepOf(run: AnalysisRun, ref: string): FlowGraphStep & { node: NonNullable<FlowGraphStep["node"]> } {
  const step = run.graph.flow.steps.find((s) => s.ref === ref);
  if (!step?.node) throw new Error(`no node step ${ref}`);
  return { ...step, node: step.node };
}

/** The code of a step as the screen asks for it. */
function codeOf(run: AnalysisRun, ref: string): Promise<CodeSnippetResponse> {
  const { repoKey, path, lineStart, lineEnd } = stepOf(run, ref).node;
  const query = new URLSearchParams({ repo: repoKey, path, from: String(lineStart), to: String(lineEnd) });
  return run.get<CodeSnippetResponse>(`/api/flows/${run.flowId}/code?${query}`);
}

describe("the flow of the shop", () => {
  let run: ShopRun;
  beforeAll(async () => void (run = await runShop()));
  afterAll(() => run?.stop());

  it("R134, R135: the session view has the flow's three activities and the edit with the cause line, without a path of the machine", async () => {
    const view = await sessionView(run);
    expect(view.activities.map((a) => [a.seq, a.toolName, a.result])).toEqual([
      [1, "mcp__errtrack__search_issues", "ok"],
      [2, "Bash", "ok"],
      [3, "Edit", "ok"],
    ]);
    expect([view.otherActivities, view.unmappedEdits]).toEqual([0, 0]);

    const cause = run.graph.flow.debug!.causes[0]!.line;
    if (cause.kind !== "edit") throw new Error("the cause is not an edit line");
    expect(view.edits).toHaveLength(1);
    const edit = view.edits[0]!;
    expect(edit).toMatchObject({ index: cause.fileEditIndex, repoKey: stepOf(run, "parse").node.repoKey, path: "src/gateway-response.ts", activitySeqs: [3], noDiff: null, omittedLines: 0 });
    const hunk = edit.hunks!.find((h) => h.oldStart <= cause.beforeLine && cause.beforeLine < h.oldStart + h.oldLines)!;
    const before = hunk.lines.filter((l) => !l.startsWith("+"));
    expect(before[cause.beforeLine - hunk.oldStart]).toBe("-  if (body.status === 'APPROVED') {");
    expect(hunk.lines).toContain("+  if (body.status === 'approved') {");
    expect(JSON.stringify(view.edits)).not.toContain(run.shop.worker);
  });

  it("R136, R137, R138: the error step's code is what was analyzed; another file or too many lines are refused", async () => {
    const code = await codeOf(run, "parse");
    const { lineStart, lineEnd } = stepOf(run, "parse").node;
    if (code.content !== "analyzed") throw new Error(`content is ${code.content}`);
    expect(code.from).toBe(lineStart);
    expect(code.lines).toHaveLength(lineEnd - lineStart + 1);
    expect(code.lines).toContain("  if (body.status === 'approved') {");

    const { repoKey, path } = stepOf(run, "parse").node;
    const ask = (query: Record<string, string>) => run.call("GET", `/api/flows/${run.flowId}/code?${new URLSearchParams({ repo: repoKey, path, from: "1", to: "1", ...query })}`);
    expect((await ask({ path: "src/worker.ts" })).status).toBe(404); // in the repo, not in the flow
    expect((await ask({ to: "401" })).status).toBe(400);
  });

  it("R123: the same session can be analyzed again, and the flow before becomes superseded", async () => {
    const again = await run.analyzeAgain();
    expect(again.runId).not.toBe(run.runId);
    expect(again.flowId).not.toBe(run.flowId);
    expect((await run.get<FlowGraphResponse>(`/api/flows/${run.flowId}`)).flow.status).toBe("superseded");
    expect((await run.get<FlowGraphResponse>(`/api/flows/${again.flowId}`)).flow.status).toBe("latest");
  });
});

describe("the run helpers", () => {
  const s = scratch();
  afterEach(() => s.cleanup());
  const homeOf = (web: string) => dirname(dirname(web)); // <home>/shop/example-web
  /** The listening sockets of this process; a closed one is gone a moment later. */
  const noServer = () => expect.poll(() => process.getActiveResourcesInfo().filter((r) => r === "TCPServerWrap")).toEqual([]);

  it("R171: openUrl gives an address that signs in and leads to the flow, and webDir is the screen it opens", async () => {
    const webDir = s.dir("cfv-web-");
    writeFileSync(join(webDir, "index.html"), "<!doctype html><title>the screen</title>");
    const run = await runShop({ webDir });
    try {
      const url = new URL(await run.openUrl(run.flowId));
      expect(url.hash).toBe(`#/flows/${run.flowId}`);
      const opened = await fetch(url, { redirect: "manual" });
      const page = await opened.text();
      expect(page).toContain("the screen");
      expect(screenHeaders(opened.headers.get("set-cookie"), page)["x-cfv-page"]).toMatch(/^[A-Za-z0-9_-]{43}$/);
    } finally {
      await run.stop();
    }
  });

  it("R171: stop leaves no server and no folder", async () => {
    const run = await runShop({ worktree: true });
    try {
      expect(existsSync(homeOf(run.shop.web))).toBe(true);
      expect((await run.call("GET", "/api/status")).status).toBe(200);
    } finally {
      await run.stop(); // also when a check above fails, so that neither the server nor the folder is left
    }
    await noServer();
    expect(existsSync(homeOf(run.shop.web))).toBe(false);
  });

  it("R171: a failure before or in the analysis leaves no server and no folder, and says why", async () => {
    const web: string[] = [];
    await expect(runShop({ extend: ({ shop }) => { web.push(shop.web); throw new Error("bad parts"); } })).rejects.toThrow("bad parts");
    await expect(runShop({ extend: ({ shop, flow }) => { web.push(shop.web); flow.entries[0]!.step = "nowhere"; } })).rejects.toThrow(/failed \(schema_mismatch\).*nowhere/);
    await noServer();
    expect(web).toHaveLength(2);
    expect(web.filter((d) => existsSync(homeOf(d)))).toEqual([]);
  });

  it("R171: an aborted start does not wait for the analysis, and leaves no server and no folder", async () => {
    const cut = new AbortController();
    let web = "";
    const start = runShop({ signal: cut.signal, extend: ({ shop }) => { web = shop.web; cut.abort(); } });
    await expect(start).rejects.toThrow("aborted");
    await noServer();
    expect(existsSync(homeOf(web))).toBe(false);
  });
});

// Every state here is something a browser check of the screen looks for: a demo that loses one would let the check pass
// on a screen that never drew it.

/** Starts a demo for the tests of a describe block. */
function demo(name: DemoName): () => AnalysisRun {
  let run: AnalysisRun | null = null;
  beforeAll(async () => void (run = await startDemo(name)));
  afterAll(() => run?.stop());
  return () => run!;
}

// A text the checks of the server drop would be missing on the screen without a word (2-14 R460 to R463).
describe.each(["normal", "outside", "explained"] as const)("the explanations of demo %s", (name) => {
  const run = demo(name);

  it("R171, R474: every text that is made up for the demo reaches the screen", async () => {
    const { explanations: said } = JSON.parse(readFileSync(join(run().home, ".fake-claude.json"), "utf8")) as Required<Pick<FakeScenario, "explanations">>;
    const { explanations, steps, job } = await run().get<FlowExplanationsResponse>(`/api/flows/${run().flowId}/explanations`);
    expect(job).toEqual({ status: "done", covers: true, failureCode: null });
    expect(steps).toEqual({ total: explanations.length, done: explanations.length, skipped: 0 });
    const names = new Map(run().graph.flow.steps.flatMap((s) => (s.node ? [[s.node.key, s.node.name]] : [])));
    const shown = Object.fromEntries(explanations.map(({ nodeKey, how, notes, sources, missing }) => [names.get(nodeKey)!, { how, notes, sources: sources.map(({ name, path, line, text }) => ({ name, path, line, text })), missing }]));
    for (const [step, { how = null, notes = [], sources = [], missing = [] }] of Object.entries(said) as [string, Record<string, unknown[]>][]) {
      expect([step, shown[step]]).toEqual([step, { how, notes, sources: (sources as { repo: string }[]).map(({ repo: _, ...rest }) => rest), missing }]);
    }
    // One step at least has none, as after a real analysis.
    expect(explanations.some((e) => e.how === null)).toBe(true);
  });
});

describe("demo explained", () => {
  const run = demo("explained");

  it("2-14: a step with as much as can be said of one, code of another repo, and a part that nothing leads to", async () => {
    const { explanations } = await run().get<FlowExplanationsResponse>(`/api/flows/${run().flowId}/explanations`);
    const renew = explanations.find((e) => e.nodeKey === stepOf(run(), "renew").node.key)!;
    expect([renew.notes.length, renew.sources.length, renew.missing.length]).toEqual([EXPLAIN_LIMITS.notes, EXPLAIN_LIMITS.sources, EXPLAIN_LIMITS.missing]);
    expect(new Set(renew.sources.map((s) => s.repoKey)).size).toBe(2);
    const { steps, links } = run().graph.flow;
    const { id } = steps.find((s) => s.ref === "closed")!;
    expect(links.filter((l) => l.fromStepId === id || l.toStepId === id)).toEqual([]);
    expect(steps.map((s) => [s.ref, s.node!.verdict.confirmed])).toEqual(steps.map((s) => [s.ref, true]));
  });
});

describe("demo normal", () => {
  const run = demo("normal");

  it("R157: every step has input and output values", () => {
    const nodes = run().graph.flow.steps.flatMap((s) => (s.node ? [{ ref: s.ref, values: [s.node.inputs.length, s.node.outputs.length] }] : []));
    expect(nodes).toHaveLength(17);
    expect(nodes.filter((n) => n.values.includes(0))).toEqual([]);
  });

  it("R272: the analyzer's words are on most steps and links, and its lines are lines of their steps", () => {
    const { flow } = run().graph;
    expect(flow.steps.filter((s) => s.node?.role === null).map((s) => s.ref)).toEqual(["sendPay", "sendSub"]);
    expect(flow.links.filter((l) => l.why !== null)).toHaveLength(11);
    expect(flow.steps.flatMap((s) => (s.node ? s.node.notes.map((n) => [s.ref, n.line >= s.node!.lineStart && n.line <= s.node!.lineEnd]) : []))).toEqual([["epPay", true], ["handler", true], ["parse", true]]);
    expect(run().analysis.warnings).toEqual([]);
  });

  it("R134, R152: the timeline has an activity on a child step, five on the error step, one guess, one that failed and one without a step; one more is not of this flow", async () => {
    const { activities } = run().graph.flow;
    const view = await sessionView(run());
    const failed = view.activities.filter((a) => a.result === "error").map((a) => a.seq);
    expect(activities.map((a) => [a.seq, a.verdict, a.stepId === null ? null : run().graph.flow.steps.find((s) => s.id === a.stepId)!.ref])).toEqual([
      [1, null, null],
      [2, "match", "parse"],
      [3, "match", "parse"],
      [4, "match", "requireUser"],
      [5, "guess", "handler"],
      [6, "match", "charge"],
      [7, null, null],
      // 8 is mapped to no flow: the numbers of the timeline are not the sequence numbers from here on.
      [9, "match", "charge"],
      [10, "match", "parse"],
      [11, "match", "parse"],
      [12, "match", "parse"],
    ]);
    expect(stepOf(run(), "requireUser").child).not.toBeNull();
    expect(failed).toEqual([6]);
    expect([view.otherActivities, view.unmappedEdits]).toEqual([1, 0]);
  });

  it("R135, R160: a subagent made one activity, an edit of a step's file that has no diff", async () => {
    const { activities, edits } = await sessionView(run());
    expect(activities.filter((a) => a.actor.kind !== "main").map((a) => [a.seq, a.toolName, a.actor])).toEqual([[9, "Edit", { kind: "subagent", agentType: "general-purpose" }]]);
    const { repoKey, path } = stepOf(run(), "charge").node;
    expect(edits.filter((e) => e.noDiff !== null)).toEqual([
      { index: 1, repoKey, path, activitySeqs: [9], hunks: null, afterRanges: null, omittedLines: 0, cutLines: false, noDiff: "unknown_content", shellMentionAfterLastEdit: false },
    ]);
  });

  it("R157, R160: the error step's own cause is in the edit, and a second cause is on a step before it", async () => {
    const { causes, errorStepId } = run().graph.flow.debug!;
    const handler = stepOf(run(), "handler");
    expect(errorStepId).toBe(stepOf(run(), "parse").id);
    expect(causes.map((c) => [c.stepId, c.line.kind, c.verdict.confirmed])).toEqual([
      [errorStepId, "edit", true],
      [handler.id, "state", true],
    ]);
    const line = causes[1]!.line;
    if (line.kind !== "state") throw new Error("the second cause is not a line of the code");
    expect(line.path).toBe(handler.node.path);
    expect(line.line).toBeGreaterThanOrEqual(handler.node.lineStart);
    expect(line.line).toBeLessThanOrEqual(handler.node.lineEnd);
    const { edits } = await sessionView(run());
    expect(edits.filter((e) => e.noDiff === null).map((e) => [e.path, e.shellMentionAfterLastEdit])).toEqual([["src/gateway-response.ts", false]]);
  });

  it("R151, R153: nothing else is wrong: the code is unchanged and requireAdmin is the only unconfirmed step", async () => {
    const status = await codeStatus(run());
    expect([status.comparedWithDefault, status.files.filter((f) => f.state !== "same")]).toEqual([false, []]);
    const { confirmedSteps, countedSteps } = run().graph.verdicts;
    expect([run().graph.flow.codeBasis, run().analysis.warnings, confirmedSteps, countedSteps]).toEqual(["session_copy", [], 13, 14]);
  });
});

describe("demo outside", () => {
  const run = demo("outside");

  it("R281, R284: two paths start outside the code: the main one with the line that says so, the other without a line", () => {
    const { flow } = run().graph;
    const job = stepOf(run(), "nightly").node;
    expect(flow.entries.map((e) => [flow.steps.find((s) => s.id === e.stepId)!.ref, e.role, e.trigger])).toEqual([
      ["nightly", "main", { kind: "schedule", name: "매일 새벽 예약 실행", line: { repoKey: job.repoKey, path: job.path, line: job.lineStart - 1 } }],
      ["action", "other", { kind: "event", name: "재정산 요청 메시지", line: null }],
    ]);
    expect(run().analysis.warnings).toEqual([]);
  });

  it("R276: every step and link is confirmed, and the triggers are not among them", () => {
    const { flow, verdicts } = run().graph;
    expect([flow.steps.length, verdicts.confirmedSteps, verdicts.countedSteps]).toEqual([7, 5, 5]);
    expect(flow.links.filter((l) => !l.verdict.confirmed)).toEqual([]);
  });

  it("R272, R275: the words of the analyzer are there, and the line of the trigger can be read", async () => {
    const { flow } = run().graph;
    expect(flow.steps.filter((s) => s.node?.role === null).map((s) => s.ref)).toEqual(["action"]);
    expect(flow.links.filter((l) => l.why === null)).toHaveLength(1);
    expect(flow.steps.flatMap((s) => s.node?.notes ?? [])).toHaveLength(2);
    const { repoKey, path, line } = flow.entries[0]!.trigger!.line!;
    const code = await run().get<CodeSnippetResponse>(`/api/flows/${run().flowId}/code?${new URLSearchParams({ repo: repoKey, path, from: String(line), to: String(line) })}`);
    expect(code).toMatchObject({ content: "analyzed", lines: ["/** Runs once a night at 02:00. The schedule is kept on the server, not in this repo. */"] });
  });
});

describe("demo parts", () => {
  const run = demo("parts");

  it("R448: two entries of equal weight, so neither is the main one, and no line leads from the steps of one to those of the other", () => {
    const { flow } = run().graph;
    const refOf = (id: number): string => flow.steps.find((s) => s.id === id)!.ref;
    expect(flow.entries.map((e) => [refOf(e.stepId), e.role, e.basis, e.trigger?.name ?? null])).toEqual([
      ["nightly", "other", "session_activity", "매일 새벽 예약 실행"],
      ["daily", "other", "session_activity", null],
    ]);
    expect(flow.entries.map((e) => Object.keys(computeStepVerdicts(flow, e.stepId).stepVerdicts).map((id) => refOf(Number(id))).sort())).toEqual([
      ["nightly", "payout", "records", "save", "settle"],
      ["daily", "filters", "find", "requireAdmin", "requireUser"],
    ]);
    expect(run().analysis.warnings).toEqual([]);
  });

  it("R448: the screen shows them as two parts, each with its title", () => {
    const layout = layoutOf(buildFlowModel(run().graph.flow, null), { openGroups: new Set(), showOther: false, showDetached: false });
    expect(layout.parts.map((p) => p.title)).toEqual([{ name: "매일 새벽 예약 실행", kind: null, more: 0 }, { name: "GET /reports/daily/:day", kind: "endpoint", more: 0 }]);
  });

  it("R448: the parts are in two repos, and the second one has the only unconfirmed link: its filter is taken by the router's other name", () => {
    const { flow } = run().graph;
    expect(flow.links.filter((l) => !l.verdict.confirmed).map((l) => [l.fromStepId, l.toStepId])).toEqual([[stepOf(run(), "daily").id, stepOf(run(), "requireUser").id]]);
    expect(new Set(flow.steps.flatMap((s) => s.node?.repoKey ?? [])).size).toBe(2);
    expect(stepOf(run(), "find").node.role).not.toBeNull();
  });
});

describe("demo gaps", () => {
  const run = demo("gaps");

  it("R150, R158, R172: the payment's boundary link is unconfirmed, with the place the analyzer named", () => {
    const { flow } = run().graph;
    const [sendPay, action] = [stepOf(run(), "sendPay"), stepOf(run(), "action")];
    const link = flow.links.find((l) => l.fromStepId === sendPay.id && l.toStepId === action.id)!;
    expect(link).toMatchObject({ kind: "boundary", verdict: { confirmed: false, reason: "evidence_outside_from" }, evidence: null, claimed: { repoKey: sendPay.node.repoKey, path: sendPay.node.path } });
    expect(link.claimed!.line).toBeGreaterThan(sendPay.node.lineEnd);
    expect(run().graph.verdicts.stepVerdicts[action.id]).toBe(false);
  });

  it("R139, R149: one step is detached: no entry of the flow leads to it", () => {
    const { flow } = run().graph;
    const main = flow.entries.find((e) => e.role === "main");
    expect(main).toBeDefined();
    const reached = new Set(flow.entries.flatMap((e) => Object.keys(computeStepVerdicts(flow, e.role === "main" ? undefined : e.stepId).stepVerdicts)));
    expect(flow.steps.filter((s) => !reached.has(String(s.id))).map((s) => s.ref)).toEqual(["detached"]);
    expect(stepOf(run(), "detached").node.verdict).toEqual({ confirmed: true });
  });

  it("R151, R161: after the analysis one API file changed and one is gone; both still show the analyzed code", async () => {
    const { repoKey } = stepOf(run(), "orderPay").node;
    const api = (await codeStatus(run())).files.filter((f) => f.repoKey === repoKey && f.state !== "same");
    expect(api.map((f) => [f.path, f.state]).sort()).toEqual([
      ["src/middleware/rateLimit.ts", "missing"],
      ["src/orders/service.ts", "changed"],
    ]);
    const changed = await codeOf(run(), "orderPay");
    expect(changed).toMatchObject({ content: "analyzed" });
    expect(JSON.stringify(changed)).toContain("amount: 1000");
    expect(await codeOf(run(), "rateLimit")).toMatchObject({ content: "analyzed" });
  });

  it("R151, R161: the session's worktree is gone, so the worker is compared with its default copy, which lacks the fix", async () => {
    const { repoKey } = stepOf(run(), "parse").node;
    expect(run().graph.flow.codeBasis).toBe("session_copy");
    const status = await codeStatus(run());
    expect(status.comparedWithDefault).toBe(true);
    const worker = status.files.filter((f) => f.repoKey === repoKey);
    expect(worker.length).toBeGreaterThan(1);
    expect(worker.filter((f) => f.state !== "same").map((f) => [f.path, f.state])).toEqual([["src/gateway-response.ts", "changed"]]);
    // The fix was never committed, so git does not have it: only the file as it is now can be shown.
    const code = await codeOf(run(), "parse");
    expect(code).toMatchObject({ content: "current" });
    expect(JSON.stringify(code)).toContain("=== 'APPROVED'");
  });
});

describe("demo fallback", () => {
  const run = demo("fallback");

  it("R153, R160: the session's edit is not in the analyzed code", async () => {
    expect(run().graph.flow.codeBasis).toBe("current_fallback");
    expect(run().analysis.warnings.some((w) => w.startsWith("세션의 수정이 이 코드에 없음"))).toBe(true);
    const code = await codeOf(run(), "parse");
    expect(code).toMatchObject({ content: "analyzed" });
    expect(JSON.stringify(code)).toContain("=== 'APPROVED'");
    const { edits } = await sessionView(run());
    expect(edits.flatMap((e) => e.hunks!.flatMap((h) => h.lines))).toContain("+  if (body.status === 'approved') {");
  });

  it("R132: the flow that opens is superseded, and the session has a later one", async () => {
    expect((await run().get<FlowGraphResponse>(`/api/flows/${run().flowId}`)).flow.status).toBe("superseded");
    const { flows } = await run().get<FlowListResponse>(`/api/workspaces/${run().workspaceId}/sessions/${run().sessionId}/flows`);
    const latest = flows.filter((f) => f.status === "latest");
    expect(latest).toHaveLength(1);
    expect(latest[0]!.id).not.toBe(run().flowId);
  });
});

describe("demo big", () => {
  const run = demo("big");

  it("R169: 100 steps in three repos with at least four groups, all in the scope of one main entry", () => {
    const { flow, verdicts } = run().graph;
    expect(flow.codeBasis).toBe("session_copy");
    expect(flow.steps).toHaveLength(100);
    expect(new Set(flow.steps.flatMap((s) => (s.node ? [s.node.repoKey] : []))).size).toBe(3);
    const groups = flow.steps.filter((s) => s.group);
    expect(groups.length).toBeGreaterThanOrEqual(4);
    expect(groups.filter((g) => !flow.steps.some((s) => s.child?.groupStepId === g.id))).toEqual([]);
    expect([verdicts.scope, verdicts.countedSteps, verdicts.confirmedSteps]).toEqual(["main", 96, 88]);
  });

  it("R149, R169: eight links are unconfirmed, two in each repo and two between repos", () => {
    const { flow } = run().graph;
    const repoOf = new Map(flow.steps.map((s) => [s.id, s.node?.repoKey]));
    const open = flow.links.filter((l) => !l.verdict.confirmed);
    expect(open).toHaveLength(8);
    const inside = open.filter((l) => repoOf.get(l.fromStepId) === repoOf.get(l.toStepId));
    expect([...Map.groupBy(inside, (l) => repoOf.get(l.fromStepId)).values()].map((l) => l.length)).toEqual([2, 2, 2]);
    expect(open.filter((l) => !inside.includes(l)).map((l) => l.linkKey?.type).sort()).toEqual(["action", "http"]);
    // The unconfirmed steps are the ones these links lead to: every step itself is in its place.
    expect(new Set(open.map((l) => l.toStepId)).size).toBe(8);
    expect(flow.steps.filter((s) => s.node && !s.node.verdict.confirmed)).toEqual([]);
  });

  it("R152, R160: six reads and an edit match steps, and the error's cause is in the edit", async () => {
    const { flow } = run().graph;
    expect(flow.activities.map((a) => [a.kind, a.verdict])).toEqual([...Array.from({ length: 6 }, () => ["read", "match"]), ["edit", "match"]]);
    expect(flow.debug!.causes.map((c) => [c.line.kind, c.verdict.confirmed])).toEqual([["edit", true]]);
    const { edits } = await sessionView(run());
    expect(edits.map((e) => [e.activitySeqs, e.hunks!.length])).toEqual([[[7], 1]]);
    expect((await codeStatus(run())).files.filter((f) => f.state !== "same")).toEqual([]);
  });
});

it("R171: a demo that could not be stopped says so, with the folder that can be left", async () => {
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    expect(await stopDemo({ home: "/tmp/demo-home", stop: async () => {} })).toBe(true);
    expect(error).not.toHaveBeenCalled();
    expect(await stopDemo({ home: "/tmp/demo-home", stop: () => Promise.reject(new Error("busy")) })).toBe(false);
    expect(error.mock.calls.flat().join("\n")).toBe("데모를 멈추지 못했습니다: busy\n남아 있을 수 있는 임시 폴더: /tmp/demo-home");
  } finally {
    error.mockRestore();
  }
});

it("R171: pnpm demo refuses a demo it does not know, without starting anything", async () => {
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    expect(await main(["nope"], "/nowhere")).toBe(1);
    expect(error.mock.calls).toEqual([[USAGE]]);
  } finally {
    error.mockRestore();
  }
});
