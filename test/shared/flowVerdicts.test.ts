import { describe, it, expect } from "vitest";
import { computeStepVerdicts } from "../../src/shared/flowVerdicts";
import type { FlowGraph, FlowGraphLink, FlowGraphStep } from "../../src/shared/api";
import type { ReasonCode } from "../../src/shared/verdicts";

type Flow = Pick<FlowGraph, "steps" | "links" | "entries">;
const ok = { confirmed: true } as const;
const bad = (reason: ReasonCode = "string_missing") => ({ confirmed: false, reason }) as const;

function node(id: number, confirmed = true, extra: Partial<FlowGraphStep> = {}): FlowGraphStep {
  return {
    id,
    ref: `s${id}`,
    node: {
      key: `k${id}`, repoKey: "r", kind: "function", locator: `f${id}`, name: `f${id}`,
      path: `src/f${id}.ts`, lineStart: 1, lineEnd: 2, registrationEnd: null,
      inputs: [], outputs: [], role: null, notes: [], verdict: confirmed ? ok : bad("symbol_missing"),
    },
    group: null, child: null, isError: false, sessionSeen: false, ...extra,
  };
}
function group(id: number, ownerStepId: number): FlowGraphStep {
  return { id, ref: `g${id}`, node: null, group: { name: `g${id}`, ownerStepId }, child: null, isError: false, sessionSeen: false };
}
function kid(id: number, groupStepId: number, confirmed = true): FlowGraphStep {
  return node(id, confirmed, { child: { groupStepId, order: id } });
}
function link(from: number, to: number, confirmed = true, kind: FlowGraphLink["kind"] = "call"): FlowGraphLink {
  return {
    fromStepId: from, toStepId: to, kind, evidence: null, claimed: null, linkKey: null, why: null,
    verdict: confirmed ? ok : bad("not_in_registration"),
  };
}
const entry = (stepId: number, role: "main" | "other") => ({
  stepId, role, basis: "session" as never, basisActivitySeq: null, basisVerdict: null, trigger: null,
});

describe("R127: computeStepVerdicts", () => {
  it("R127: a failed boundary on the payment side leaves only the worker action unconfirmed", () => {
    // 1 route(entry) -> 2 handler -> 3 publish -(failed boundary)-> 4 action -> 5 charge
    const flow: Flow = {
      steps: [node(1), node(2), node(3), node(4), node(5)],
      links: [link(1, 2), link(2, 3), link(3, 4, false, "boundary" as never), link(4, 5)],
      entries: [entry(1, "main")],
    };
    const r = computeStepVerdicts(flow);
    expect(r.scope).toBe("main");
    expect(r.stepVerdicts).toEqual({ 1: true, 2: true, 3: true, 4: false, 5: true });
    expect(r.confirmedSteps).toBe(4);
    expect(r.countedSteps).toBe(5);
  });

  it("R127: without a main path, computes from all entries with scope all", () => {
    const flow: Flow = {
      steps: [node(1), node(2), node(3), node(4)],
      links: [link(1, 2), link(3, 4, false)],
      entries: [entry(1, "other"), entry(3, "other")],
    };
    const r = computeStepVerdicts(flow);
    expect(r.scope).toBe("all");
    expect(r.stepVerdicts).toEqual({ 1: true, 2: true, 3: true, 4: false });
  });

  it("R127: an entry step uses its node verdict as is", () => {
    const flow: Flow = { steps: [node(1, false)], links: [], entries: [entry(1, "main")] };
    expect(computeStepVerdicts(flow).stepVerdicts).toEqual({ 1: false });
  });

  it("R127: an unconfirmed node is unconfirmed even with a confirmed incoming link", () => {
    const flow: Flow = { steps: [node(1), node(2, false)], links: [link(1, 2)], entries: [entry(1, "main")] };
    expect(computeStepVerdicts(flow).stepVerdicts[2]).toBe(false);
  });

  it("R127: entryStepId shows another path; steps shared with the main path keep the main verdict", () => {
    // main 1 -> 2 -(failed)-> 3 ; other 4 -> 3 (confirmed) ; 4 -> 5
    const flow: Flow = {
      steps: [node(1), node(2), node(3), node(4), node(5)],
      links: [link(1, 2), link(2, 3, false), link(4, 3), link(4, 5)],
      entries: [entry(1, "main"), entry(4, "other")],
    };
    const r = computeStepVerdicts(flow, 4);
    expect(r.scope).toBe("entry");
    // 3 is shared with the main scope, where it is unconfirmed (from 2 only counts there)
    expect(r.stepVerdicts).toEqual({ 4: true, 3: false, 5: true });
    expect(r.countedSteps).toBe(3);
    expect(r.confirmedSteps).toBe(2);
  });

  it("R127: a group is confirmed when all children are, and joins scope through its owner", () => {
    // 1 owner(entry) -> 3,4 children of group 2
    const flow: Flow = {
      steps: [node(1), group(2, 1), kid(3, 2), kid(4, 2)],
      links: [link(1, 3), link(1, 4)],
      entries: [entry(1, "main")],
    };
    const r = computeStepVerdicts(flow);
    expect(r.stepVerdicts).toEqual({ 1: true, 2: true, 3: true, 4: true });
    expect(r.countedSteps).toBe(3);
    expect(r.confirmedSteps).toBe(3);
  });

  it("R127: a group with an unconfirmed child is unconfirmed", () => {
    const flow: Flow = {
      steps: [node(1), group(2, 1), kid(3, 2), kid(4, 2, false)],
      links: [link(1, 3), link(1, 4)],
      entries: [entry(1, "main")],
    };
    const r = computeStepVerdicts(flow);
    expect(r.stepVerdicts[2]).toBe(false);
    expect(r.stepVerdicts[3]).toBe(true);
    expect(r.stepVerdicts[4]).toBe(false);
  });

  it("R127: a child without a link from the owner is in scope, unconfirmed and counted", () => {
    // Filters written as a chain: 1 -> 3, and 3 -> 4 was removed, so nothing reaches child 4. Step 6 hangs on child 4 only.
    const flow: Flow = {
      steps: [node(1), group(2, 1), kid(3, 2), kid(4, 2), node(5), node(6)],
      links: [link(1, 3), link(1, 5), link(4, 6)],
      entries: [entry(1, "main"), entry(5, "other")],
    };
    const r = computeStepVerdicts(flow);
    expect(r.stepVerdicts).toEqual({ 1: true, 2: false, 3: true, 4: false, 5: true });
    expect([r.confirmedSteps, r.countedSteps]).toEqual([3, 4]);
    // The group of a step that is out of scope stays out with its children.
    expect(computeStepVerdicts(flow, 5).stepVerdicts).toEqual({ 5: true });
  });

  it("R127: the group of a child without a link is in scope too, whatever the order of the steps", () => {
    const flow: Flow = { steps: [group(5, 3), kid(6, 5), node(1), group(2, 1), kid(3, 2)], links: [], entries: [entry(1, "main")] };
    const r = computeStepVerdicts(flow);
    expect(r.stepVerdicts).toEqual({ 1: true, 2: false, 3: false, 5: false, 6: false });
    expect([r.confirmedSteps, r.countedSteps]).toEqual([1, 3]);
  });

  it("R127: without a main path the scope is the whole flow, also the steps no entry reaches", () => {
    const flow: Flow = { steps: [node(1), node(2), node(3), node(4)], links: [link(1, 2), link(3, 4)], entries: [entry(1, "other")] };
    const r = computeStepVerdicts(flow);
    expect(r.scope).toBe("all");
    expect(r.stepVerdicts).toEqual({ 1: true, 2: true, 3: false, 4: true });
    expect([r.confirmedSteps, r.countedSteps]).toEqual([3, 4]);
    // With a main path the steps it does not reach stay out.
    const main = computeStepVerdicts({ ...flow, entries: [entry(1, "main")] });
    expect(main.stepVerdicts).toEqual({ 1: true, 2: true });
    expect([main.confirmedSteps, main.countedSteps]).toEqual([2, 2]);
  });

  it("R127: a group without children is unconfirmed and not counted", () => {
    const flow: Flow = { steps: [node(1), group(2, 1)], links: [], entries: [entry(1, "main")] };
    const r = computeStepVerdicts(flow);
    expect(r.stepVerdicts).toEqual({ 1: true, 2: false });
    expect(r.countedSteps).toBe(1);
    expect(r.confirmedSteps).toBe(1);
  });

  it("R127: a group whose owner is out of scope is not in the result", () => {
    const flow: Flow = {
      steps: [node(1), node(5), group(2, 5), kid(3, 2)],
      links: [link(5, 3)],
      entries: [entry(1, "main")],
    };
    expect(computeStepVerdicts(flow).stepVerdicts).toEqual({ 1: true });
  });

  it("R127: a confirmed link from outside the scope is not counted", () => {
    // 1(entry) -> 2 ; 9 (not reachable) -> 2 confirmed, but 1 -> 2 is unconfirmed
    const flow: Flow = {
      steps: [node(1), node(2), node(9)],
      links: [link(1, 2, false), link(9, 2, true)],
      entries: [entry(1, "main")],
    };
    const r = computeStepVerdicts(flow);
    expect(r.stepVerdicts).toEqual({ 1: true, 2: false });
  });

  it("R127: one confirmed incoming link in scope is enough", () => {
    const flow: Flow = {
      steps: [node(1), node(2), node(3)],
      links: [link(1, 2), link(1, 3, false), link(2, 3)],
      entries: [entry(1, "main")],
    };
    expect(computeStepVerdicts(flow).stepVerdicts[3]).toBe(true);
  });
});
