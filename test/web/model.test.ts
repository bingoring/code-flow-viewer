import { describe, it, expect } from "vitest";
import { buildFlowModel, hasMainEntry, incomingLinks, isFlowFile, repoNameOf, stepReasons, visibleFlow, visitOrder, type FlowCard, type FlowModel } from "../../src/web/flow/model";
import { computeStepVerdicts } from "../../src/shared/flowVerdicts";
import type { AnalysisRunDetail, CodeStatusFile, CodeStatusResponse } from "../../src/shared/api";
import { activity, cause, child, entry, flowGraph, group, link, shopGraph, step } from "../helpers/flowGraph";

/** Every card and child line of the model by step id. */
const byId = (m: FlowModel): Map<number, FlowCard> => new Map(m.cards.flatMap((c) => [c, ...c.children]).map((c) => [c.id, c]));
const scopes = (m: FlowModel) => Object.fromEntries([...byId(m)].map(([id, c]) => [id, c.scope]));
const marks = (m: FlowModel) => Object.fromEntries([...byId(m)].map(([id, c]) => [id, c.mark]));
/** "from>to" with "?" for an unconfirmed wire. */
const wires = (m: FlowModel) => m.wires.map((w) => `${w.id}${w.confirmed ? "" : "?"}`);
const wire = (m: FlowModel, id: string) => m.wires.find((w) => w.id === id);

const codeStatus = (...files: [repoKey: string, path: string, state: CodeStatusFile["state"]][]): CodeStatusResponse => ({
  comparedWithDefault: false,
  files: files.map(([repoKey, path, state]) => ({ repoKey, path, state })),
});

describe("R139: card scopes and marks", () => {
  it("R139: in the shop the payment path is main, the three subscription steps are other and an unreached step is detached", () => {
    const m = buildFlowModel(shopGraph({ steps: [step(17, "worker")] }), null);
    const s = scopes(m);
    for (let id = 1; id <= 13; id++) expect([id, s[id]]).toEqual([id, "main"]);
    for (const id of [14, 15, 16]) expect([id, s[id]]).toEqual([id, "other"]);
    expect(s[17]).toBe("detached");
    const k = marks(m);
    expect([k[7], k[4], k[17]]).toEqual(["unconfirmed", "unconfirmed", "detached"]);
    for (const id of [1, 2, 3, 5, 6, 8, 9, 10, 11, 12, 13, 14, 15, 16]) expect([id, k[id]]).toEqual([id, "confirmed"]);
    expect([m.otherEntries, m.detachedSteps]).toEqual([1, 1]);
    expect(m.ratio).toEqual({ confirmed: 11, counted: 12 });
  });

  it("R139: a step shared by two other entries is confirmed when one of them confirms it", () => {
    // main 1; other 2 -(failed)-> 4 ; other 3 -> 4
    const flow = flowGraph({
      steps: [step(1), step(2), step(3), step(4)],
      links: [link(2, 4, "string_missing"), link(3, 4)],
      entries: [entry(1, "main"), entry(2, "other"), entry(3, "other")],
    });
    expect(computeStepVerdicts(flow, 2).stepVerdicts[4]).toBe(false);
    const m = buildFlowModel(flow, null);
    expect(byId(m).get(4)).toMatchObject({ scope: "other", mark: "confirmed" });
    expect(m.otherEntries).toBe(2);
  });

  it("R139: a group shared by two other entries gets its mark from its children's final marks, not from either entry", () => {
    // Owner 4 with group 5 (6, 7). Entry 2 confirms only child 6, entry 3 only child 7.
    const flow = flowGraph({
      steps: [step(1), step(2), step(3), step(4), group(5, 4), child(6, 5, 0), child(7, 5, 1)],
      links: [link(2, 4), link(3, 4), link(2, 6), link(3, 7)],
      entries: [entry(1, "main"), entry(2, "other"), entry(3, "other")],
    });
    expect([2, 3].map((e) => computeStepVerdicts(flow, e).stepVerdicts[5])).toEqual([false, false]);
    const k = marks(buildFlowModel(flow, null));
    expect([k[6], k[7], k[5]]).toEqual(["confirmed", "confirmed", "confirmed"]);
  });

  it("R139: a group of another entry without children, or with an unconfirmed child, is unconfirmed", () => {
    const flow = flowGraph({
      steps: [step(1), step(2), group(3, 2), group(4, 2), child(5, 4, 0), child(6, 4, 1)],
      links: [link(2, 5)],
      entries: [entry(1, "main"), entry(2, "other")],
    });
    const k = marks(buildFlowModel(flow, null));
    expect([k[3], k[4], k[5], k[6]]).toEqual(["unconfirmed", "unconfirmed", "confirmed", "unconfirmed"]);
  });

  it("R139: without a main entry every card is main, there are no other entries or detached steps, and marks are the verdicts", () => {
    // Entry 1 -> 2; 3 -> 4 is reached by no entry.
    const flow = flowGraph({
      steps: [step(1), step(2), step(3), step(4)],
      links: [link(1, 2, "string_missing"), link(3, 4)],
      entries: [entry(1, "other")],
    });
    const m = buildFlowModel(flow, null);
    expect(scopes(m)).toEqual({ 1: "main", 2: "main", 3: "main", 4: "main" });
    expect(marks(m)).toEqual({ 1: "confirmed", 2: "unconfirmed", 3: "unconfirmed", 4: "confirmed" });
    expect([m.otherEntries, m.detachedSteps]).toEqual([0, 0]);
    expect(m.ratio).toEqual({ confirmed: 2, counted: 4 });
    expect([hasMainEntry(flow), hasMainEntry(shopGraph())]).toEqual([false, true]);
  });

  it("R139: cards that an always-shown card leads to are always shown and stay detached", () => {
    // Child 3 of group 2 has no link from its owner 1; 3 -> 4 -> 5 hangs on it. Owner 5 has the group 6 (7, 9).
    const flow = flowGraph({
      steps: [step(1), group(2, 1), child(3, 2, 0), step(4), step(5), group(6, 5), child(7, 6, 0), child(9, 6, 1), step(8)],
      links: [link(3, 4), link(4, 5), link(5, 7, null, "register")],
      entries: [entry(1, "main")],
    });
    const m = buildFlowModel(flow, null);
    for (const id of [4, 5, 6, 7, 9]) expect([id, byId(m).get(id)]).toMatchObject([id, { scope: "main", mark: "detached" }]);
    expect(byId(m).get(3)).toMatchObject({ scope: "main", mark: "unconfirmed" });
    expect(byId(m).get(8)).toMatchObject({ scope: "detached", mark: "detached" });
    expect(m.detachedSteps).toBe(5); // 4, 5, 7, 8, 9: the group 6 is not counted
  });

  it("R139: a step of another entry that an always-shown card leads to is always shown and keeps its own mark", () => {
    const flow = flowGraph({
      steps: [step(1), group(2, 1), child(3, 2, 0), step(4), step(5)],
      links: [link(3, 5), link(4, 5, "string_missing")],
      entries: [entry(1, "main"), entry(4, "other")],
    });
    const m = buildFlowModel(flow, null);
    expect(byId(m).get(4)).toMatchObject({ scope: "other", mark: "confirmed" });
    expect(byId(m).get(5)).toMatchObject({ scope: "main", mark: "unconfirmed" });
    expect(m.detachedSteps).toBe(0);
  });

  /** The counted steps of the main path and of each other entry that no card on the screen shows, with the given toggles. */
  const countedButHidden = (flow: ReturnType<typeof flowGraph>, m: FlowModel, show = { showOther: false, showDetached: false }) => {
    const shown = visibleFlow(m, show).cards.flatMap((c) => [c, ...c.children]).map((c) => c.id);
    const others = show.showOther ? flow.entries.filter((e) => e.role === "other") : [];
    const counted = [computeStepVerdicts(flow), ...others.map((e) => computeStepVerdicts(flow, e.stepId))].flatMap((v) => Object.keys(v.stepVerdicts).map(Number));
    return counted.filter((id) => !shown.includes(id));
  };

  it("R139: a group whose child is the start of the main path is on that path, although nothing leads to its owner", () => {
    // Owner 1 with the group 2 (3); the flow starts at 3 and goes on to 4.
    const parts = { steps: [step(1), group(2, 1), child(3, 2, 0)], entries: [entry(3, "main")] };
    const withNext = flowGraph({ ...parts, steps: [...parts.steps, step(4)], links: [link(3, 4)] });
    const m = buildFlowModel(withNext, null);
    expect(scopes(m)).toEqual({ 1: "detached", 2: "main", 3: "main", 4: "main" });
    expect(marks(m)).toEqual({ 1: "detached", 2: "confirmed", 3: "confirmed", 4: "confirmed" });
    expect([m.ratio, m.detachedSteps]).toEqual([{ confirmed: 2, counted: 2 }, 1]);
    expect(countedButHidden(withNext, m)).toEqual([]);

    const alone = flowGraph(parts);
    const n = buildFlowModel(alone, null);
    expect(byId(n).get(2)).toMatchObject({ scope: "main", mark: "confirmed" });
    expect(visibleFlow(n, { showOther: false, showDetached: false }).cards.map((c) => c.id)).toEqual([2]);
    expect(countedButHidden(alone, n)).toEqual([]);
  });

  it("R139: a group whose child is another entry comes with the other entries and not with the detached steps", () => {
    // Main 1; owner 2, which nothing leads to, with the group 3 (4, 5); the other entry 4 goes on to 6. Nothing leads to 5.
    const flow = flowGraph({
      steps: [step(1), step(2), group(3, 2), child(4, 3, 0), child(5, 3, 1), step(6)],
      links: [link(4, 6)],
      entries: [entry(1, "main"), entry(4, "other")],
    });
    const m = buildFlowModel(flow, null);
    expect(scopes(m)).toEqual({ 1: "main", 2: "detached", 3: "other", 4: "other", 5: "other", 6: "other" });
    expect(marks(m)).toEqual({ 1: "confirmed", 2: "detached", 3: "unconfirmed", 4: "confirmed", 5: "detached", 6: "confirmed" });
    expect(countedButHidden(flow, m)).toEqual([]);
    expect(countedButHidden(flow, m, { showOther: true, showDetached: false })).toEqual([]);
  });

  it("R139: a group that another entry reaches, with the start of the main path inside, is on the main path", () => {
    const flow = flowGraph({ steps: [step(1), group(2, 1), child(3, 2, 0)], entries: [entry(1, "other"), entry(3, "main")] });
    expect(scopes(buildFlowModel(flow, null))).toEqual({ 1: "other", 2: "main", 3: "main" });
  });

  it("R139: a group that nothing reaches stays detached, with its children", () => {
    const m = buildFlowModel(flowGraph({ steps: [step(1), step(2), group(3, 2), child(4, 3, 0)], links: [link(2, 4)], entries: [entry(1, "main")] }), null);
    for (const id of [3, 4]) expect([id, byId(m).get(id)]).toMatchObject([id, { scope: "detached", mark: "detached" }]);
  });

  it("R139: the confirmed cards and child lines among the counted steps add up to the ratio", () => {
    const main = [step(1), step(2), step(3), group(4, 3), child(5, 4, 0), child(6, 4, 1), child(7, 4, 2), step(8, "r", { reason: "symbol_missing" }), step(9)];
    const links = [link(1, 2), link(2, 3, "string_missing"), link(3, 5), link(3, 6, "no_evidence"), link(3, 8), link(8, 9), link(7, 10), link(11, 12)];
    for (const role of ["main", "other"] as const) {
      const flow = flowGraph({ steps: [...main, step(10), step(11), step(12)], links, entries: [entry(1, role), entry(11, "other")] });
      const m = buildFlowModel(flow, null);
      const counted = computeStepVerdicts(flow).stepVerdicts;
      const cards = [...byId(m).values()].filter((c) => c.kind !== "group" && c.id in counted);
      expect(cards).toHaveLength(m.ratio.counted);
      expect(cards.filter((c) => c.mark === "confirmed")).toHaveLength(m.ratio.confirmed);
    }
  });
});

describe("R140: cards and wires", () => {
  it("R140: the shop's cards, child lines and wires, with the group between its owner and the owner's next step", () => {
    const flow = shopGraph();
    const m = buildFlowModel(flow, null);
    expect(m.cards.map((c) => c.id)).toEqual([1, 2, 3, 4, 8, 9, 10, 11, 12, 13, 14, 15, 16]);
    expect(m.cards.find((c) => c.id === 4)).toMatchObject({ kind: "group", name: "필터", lane: "api" });
    expect(m.cards.find((c) => c.id === 4)!.children.map((c) => [c.id, c.kind, c.name])).toEqual([[5, "filter", "requireUser"], [6, "filter", "rateLimit"], [7, "filter", "requireAdmin"]]);
    expect(m.cards[0]).toMatchObject({ id: 1, kind: "screen", name: "/checkout", lane: "web", children: [] });
    expect(wires(m).sort()).toEqual(["1>2", "2>3", "3>4?", "4>8", "8>9", "9>10", "10>11", "11>12", "12>13", "14>15", "15>16", "16>10"].sort());
    expect(wire(m, "3>4")).toEqual({ id: "3>4", from: 3, to: 4, links: [2, 3, 4], confirmed: false });
    expect(wire(m, "4>8")).toEqual({ id: "4>8", from: 4, to: 8, links: [5], confirmed: true });
    expect([m.cardOf.get(7), m.cardOf.get(4), m.cardOf.get(8)]).toEqual([4, 4, 8]);
    expect(m.cardOf.size).toBe(flow.steps.length);
  });

  it("R140: an owner with two groups is a chain, and a link to a child goes into the wire that enters the child's group", () => {
    const flow = flowGraph({
      steps: [step(1), group(2, 1), child(3, 2, 0), group(4, 1), child(5, 4, 0), child(6, 4, 1), step(7)],
      links: [link(1, 3), link(1, 5), link(1, 6), link(1, 7)],
      entries: [entry(1, "main")],
    });
    const m = buildFlowModel(flow, null);
    expect(wires(m)).toEqual(["1>2", "2>4", "4>7"]);
    expect(m.wires.map((w) => w.links)).toEqual([[0], [1, 2], [3]]);
  });

  it("R140: a link out of a child step leaves from its own group card, not from the last group", () => {
    const flow = flowGraph({
      steps: [step(1), group(2, 1), child(3, 2, 0), group(4, 1), child(5, 4, 0), step(6)],
      links: [link(1, 3), link(1, 5), link(3, 6)],
      entries: [entry(1, "main")],
    });
    expect(wires(buildFlowModel(flow, null))).toEqual(["1>2", "2>4", "2>6"]);
  });

  it("R140: the groups of a child step follow the child's group card, and its next steps leave from that card", () => {
    const flow = flowGraph({
      steps: [step(1), group(2, 1), child(3, 2, 0), group(4, 3), child(5, 4, 0), step(6)],
      links: [link(1, 3), link(3, 5), link(3, 6)],
      entries: [entry(1, "main")],
    });
    expect(wires(buildFlowModel(flow, null))).toEqual(["1>2", "2>4", "2>6"]);
  });

  it("R140: the wire into a group holds every link to its children, wherever the link comes from", () => {
    const flow = flowGraph({
      steps: [step(1), group(2, 1), child(3, 2, 0), child(4, 2, 1), step(5)],
      links: [link(1, 3), link(5, 3), link(3, 4, "string_missing"), link(1, 5)],
      entries: [entry(1, "main")],
    });
    const m = buildFlowModel(flow, null);
    expect(wires(m)).toEqual(["1>2?", "2>5"]);
    expect(m.wires[0]!.links).toEqual([0, 1, 2]);
  });

  it("R140: two links between the same cards are one wire, confirmed only when both are", () => {
    const two = (reason: "no_evidence" | null) =>
      buildFlowModel(flowGraph({ steps: [step(1), step(2)], links: [link(1, 2), link(1, 2, reason, "register")], entries: [entry(1, "main")] }), null).wires;
    expect(two(null)).toEqual([{ id: "1>2", from: 1, to: 2, links: [0, 1], confirmed: true }]);
    expect(two("no_evidence")).toEqual([{ id: "1>2", from: 1, to: 2, links: [0, 1], confirmed: false }]);
  });

  it("R140: a chain wire without links has no links and is unconfirmed", () => {
    const flow = flowGraph({ steps: [step(1), group(2, 1), child(3, 2, 0)], entries: [entry(1, "main")] });
    expect(buildFlowModel(flow, null).wires).toEqual([{ id: "1>2", from: 1, to: 2, links: [], confirmed: false }]);
  });

  it("R140: a link to the step itself has no wire, also for an owner and for a child step", () => {
    const flow = flowGraph({
      steps: [step(1), group(2, 1), child(3, 2, 0), step(4)],
      links: [link(1, 3), link(1, 1, "string_missing"), link(3, 3, "string_missing"), link(4, 4)],
      entries: [entry(1, "main")],
    });
    const m = buildFlowModel(flow, null);
    expect(wires(m)).toEqual(["1>2"]);
    expect(m.wires[0]!.links).toEqual([0]);
  });

  it("R140: child lines follow the order in the group, not the order in the flow, and a group's lane is its owner's repo", () => {
    const flow = flowGraph({
      steps: [group(2, 1), child(3, 2, 1, "auth"), child(4, 2, 0, "auth"), step(1, "api")],
      links: [link(1, 3), link(1, 4)],
      entries: [entry(1, "main")],
    });
    const g = buildFlowModel(flow, null).cards.find((c) => c.id === 2)!;
    expect(g.lane).toBe("api");
    expect(g.children.map((c) => [c.id, c.lane])).toEqual([[4, "auth"], [3, "auth"]]);
  });
});

describe("R141: visit order and lanes", () => {
  it("R141: breadth first from the main entry, children right behind their owner, then other entries, then the rest in flow order", () => {
    expect(visitOrder(shopGraph({ steps: [step(18, "api"), step(17, "api")], links: [link(17, 18)] }))).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 18, 17]);
    // 1 -> 5, 2 ; 5 -> 3 ; 2 -> 4: both next steps of 1 come before theirs.
    const flow = flowGraph({
      steps: [step(1), step(2), step(3), step(4), step(5)],
      links: [link(1, 5), link(1, 2), link(5, 3), link(2, 4)],
      entries: [entry(1, "main")],
    });
    expect(visitOrder(flow)).toEqual([1, 5, 2, 3, 4]);
  });

  it("R141: children come in their group's order and their links are followed", () => {
    const flow = flowGraph({
      steps: [step(1), step(2), step(3), child(5, 4, 1), child(6, 4, 0), group(4, 1), step(7)],
      links: [link(1, 2), link(5, 7), link(2, 3)],
      entries: [entry(1, "main")],
    });
    expect(visitOrder(flow)).toEqual([1, 4, 6, 5, 2, 7, 3]);
  });

  it("R141: the main entry goes first wherever it stands, and without one the entries go in their order", () => {
    const parts = { steps: [step(1), step(2), step(3), step(4)], links: [link(1, 2), link(3, 4)] };
    expect(visitOrder(flowGraph({ ...parts, entries: [entry(1, "other"), entry(3, "main")] }))).toEqual([3, 4, 1, 2]);
    expect(visitOrder(flowGraph({ ...parts, entries: [entry(3, "other"), entry(1, "other")] }))).toEqual([3, 4, 1, 2]);
  });

  it("R141: an unreached owner keeps its group and children behind it even when the flow lists them first", () => {
    const flow = flowGraph({
      steps: [step(1), child(4, 3, 0), group(3, 2), step(2), step(5)],
      entries: [entry(1, "main")],
    });
    expect(visitOrder(flow)).toEqual([1, 2, 3, 4, 5]);
  });

  it("R141: lanes start with the repos of the main cards; a repo of another entry or of child steps does not come between them", () => {
    // Visited: 1 api, group 2, child 3 auth, child 4 lib, 5 worker, then the other entry 6 auth.
    const flow = flowGraph({
      steps: [step(6, "auth"), step(1, "api"), group(2, 1), child(3, 2, 0, "auth"), child(4, 2, 1, "lib"), step(5, "worker")],
      links: [link(1, 3), link(1, 4), link(1, 5), link(6, 5)],
      entries: [entry(6, "other"), entry(1, "main")],
    });
    expect(visitOrder(flow)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(buildFlowModel(flow, null).lanes).toEqual(["api", "worker", "auth"]);
    expect(buildFlowModel(shopGraph(), null).lanes).toEqual(["web", "api", "worker"]);
  });

  it("R141: the repo of another entry's card comes after the main ones even when the card is visited between them", () => {
    // 3 -> 11 goes into a group of the other entry 9, so its next step 12 is visited before 7. The server drops such a
    // link (2-4 R110), but the order of the lanes does not depend on that.
    const flow = flowGraph({
      steps: [step(1, "api"), group(2, 1), child(3, 2, 0, "api"), step(5, "api"), step(6, "api"), step(7, "worker"), step(9, "api"), group(10, 9), child(11, 10, 0, "api"), step(12, "auth")],
      links: [link(1, 5), link(5, 6), link(6, 7), link(3, 11), link(9, 11), link(11, 12)],
      entries: [entry(1, "main"), entry(9, "other")],
    });
    expect(visitOrder(flow)).toEqual([1, 2, 3, 5, 11, 6, 12, 7, 9, 10]);
    const m = buildFlowModel(flow, null);
    expect(byId(m).get(12)!.scope).toBe("other");
    expect(m.lanes).toEqual(["api", "worker", "auth"]);
  });

  it("R141: a card that is always shown because a main card leads to it counts as a main card for the lanes", () => {
    // Visited: 1, group 2, child 3 (no link from its owner), 5, then 4 behind child 3, then 6 behind 5.
    const flow = flowGraph({
      steps: [step(1, "api"), group(2, 1), child(3, 2, 0, "api"), step(4, "auth"), step(5, "api"), step(6, "worker")],
      links: [link(1, 5), link(3, 4), link(5, 6)],
      entries: [entry(1, "main")],
    });
    expect(visitOrder(flow)).toEqual([1, 2, 3, 5, 4, 6]);
    expect(buildFlowModel(flow, null).lanes).toEqual(["api", "auth", "worker"]);
  });

  it("R141: an empty flow gives an empty model", () => {
    const m = buildFlowModel(flowGraph({}), null);
    expect(m).toEqual({ lanes: [], cards: [], wires: [], linkWires: [], triggers: [], entries: [], timeline: [], otherEntries: 0, detachedSteps: 0, ratio: { confirmed: 0, counted: 0 }, cardOf: new Map() });
  });
});

describe("R148, R151, R152: what cards and the timeline show", () => {
  const groupOf = (kids: Parameters<typeof child>[4][], status: CodeStatusResponse | null = null, seqs: ReturnType<typeof activity>[] = []) =>
    byId(
      buildFlowModel(
        flowGraph({ steps: [step(1, "r", { seen: true }), group(2, 1), ...kids.map((o, i) => child(3 + i, 2, i, "r", o))], entries: [entry(1, "main")], activities: seqs }),
        status,
      ),
    ).get(2)!;

  it("R148: a card is seen and an error as its step is; a group is seen only when it has children and all of them are", () => {
    const c = byId(buildFlowModel(shopGraph(), null));
    expect(c.get(13)).toMatchObject({ seen: true, error: true });
    expect(c.get(12)).toMatchObject({ seen: false, error: false });
    expect(groupOf([{ seen: true }, { seen: true }]).seen).toBe(true);
    expect(groupOf([{ seen: true }, { seen: false }]).seen).toBe(false);
    expect(groupOf([]).seen).toBe(false);
  });

  it("R148: a group with an error step among its children is an error", () => {
    expect(groupOf([{}, { error: true }]).error).toBe(true);
    expect(groupOf([{}, {}]).error).toBe(false);
  });

  it("R151: a step's file state gives its stale mark; same, unknown and unlisted files give none", () => {
    const flow = flowGraph({ steps: [1, 2, 3, 4, 5, 6].map((id) => step(id, "api", { path: `f${id}.ts` })), entries: [entry(1, "main")] });
    const status = codeStatus(["api", "f1.ts", "changed"], ["api", "f2.ts", "missing"], ["api", "f3.ts", "repo_missing"], ["api", "f4.ts", "same"], ["api", "f5.ts", "unknown"], ["web", "f6.ts", "changed"]);
    expect([...byId(buildFlowModel(flow, status)).values()].map((c) => c.stale)).toEqual(["changed", "missing", "repo_missing", null, null, null]);
    expect([...byId(buildFlowModel(flow, null)).values()].map((c) => c.stale)).toEqual([null, null, null, null, null, null]);
  });

  it("R151: a group has its children's stale mark, and changed when they differ", () => {
    const kids = [{ path: "a.ts" }, { path: "b.ts" }, { path: "c.ts" }];
    expect(groupOf(kids, codeStatus(["r", "a.ts", "same"], ["r", "b.ts", "same"])).stale).toBeNull();
    expect(groupOf(kids, codeStatus(["r", "a.ts", "same"], ["r", "b.ts", "missing"], ["r", "c.ts", "missing"])).stale).toBe("missing");
    expect(groupOf(kids, codeStatus(["r", "a.ts", "repo_missing"], ["r", "b.ts", "missing"])).stale).toBe("changed");
  });

  it("R152: the timeline numbers the flow's activities from 1 in seq order, whatever their order in the response", () => {
    const flow = flowGraph({
      steps: [step(1)],
      entries: [entry(1, "main")],
      activities: [activity(40, 1, "match", { kind: "edit", summary: "fix" }), activity(7), activity(12, 1, "guess", { kind: "search", summary: "look" })],
    });
    expect(buildFlowModel(flow, null).timeline).toEqual([
      { number: 1, seq: 7, kind: "read", summary: "activity 7", stepId: null, match: null },
      { number: 2, seq: 12, kind: "search", summary: "look", stepId: 1, match: "guess" },
      { number: 3, seq: 40, kind: "edit", summary: "fix", stepId: 1, match: "match" },
    ]);
    expect(flow.activities.map((a) => a.seq)).toEqual([40, 7, 12]);
  });

  it("R152: cards carry the timeline numbers of matches only, and a group those of its children, ascending", () => {
    const g = groupOf([{}, {}], null, [activity(1, 4), activity(2, 3, "guess"), activity(3), activity(4, 3), activity(5, 4), activity(6, 1)]);
    expect(g.children.map((c) => c.numbers)).toEqual([[4], [1, 5]]);
    expect(g.numbers).toEqual([1, 4, 5]);
    expect(byId(buildFlowModel(shopGraph(), null)).get(13)!.numbers).toEqual([2, 3]);
    expect(byId(buildFlowModel(shopGraph({ activities: [activity(4, 12, "guess")] }), null)).get(12)!.numbers).toEqual([]);
  });
});

describe("R150: step reasons", () => {
  const reasonsOf = (flow: ReturnType<typeof flowGraph>) => {
    const m = buildFlowModel(flow, null);
    return (id: number) => stepReasons(flow, m, id);
  };

  it("R150: a confirmed step and a confirmed group have no reason", () => {
    const of = reasonsOf(flowGraph({ steps: [step(1), group(2, 1), child(3, 2, 0)], links: [link(1, 3)], entries: [entry(1, "main")] }));
    expect([of(1), of(2), of(3)]).toEqual([[], [], []]);
  });

  it("R150: an unconfirmed place gives its own reason, whatever the links say", () => {
    const of = reasonsOf(flowGraph({ steps: [step(1), step(2, "r", { reason: "symbol_missing" })], links: [link(1, 2, "string_missing")], entries: [entry(1, "main")] }));
    expect(of(2)).toEqual(["적힌 위치에 이름이 없음"]);
  });

  it("R150: a confirmed place without a confirmed link gives the links' reasons behind 「들어오는 연결: 」, each wording once", () => {
    expect(reasonsOf(shopGraph())(7)).toEqual(["들어오는 연결: 근거 줄에 문자열 없음"]);
    const of = reasonsOf(
      flowGraph({
        steps: [step(1), step(2), step(3)],
        links: [link(1, 2), link(1, 3, "string_missing"), link(2, 3, "string_missing"), link(2, 3, "no_evidence", "register")],
        entries: [entry(1, "main")],
      }),
    );
    expect(of(3)).toEqual(["들어오는 연결: 근거 줄에 문자열 없음, 분석기가 근거를 대지 않음"]);
  });

  it("R150: only links inside the step's own calculation scope count", () => {
    // Main 1 -(failed)-> 2. Other 3 -> 2 confirmed and 3 -(failed)-> 4. Nobody reaches 5 -> 2 and 5 -> 4.
    const of = reasonsOf(
      flowGraph({
        steps: [step(1), step(2), step(3), step(4), step(5)],
        links: [link(1, 2, "string_missing"), link(3, 2, "no_evidence"), link(3, 4, "not_in_registration"), link(5, 2), link(5, 4, "no_evidence")],
        entries: [entry(1, "main"), entry(3, "other")],
      }),
    );
    expect(of(2)).toEqual(["들어오는 연결: 근거 줄에 문자열 없음"]);
    expect(of(4)).toEqual(["들어오는 연결: 등록 문장에 없음"]);
  });

  it("R150: a step shared by two other entries gives the reasons of both", () => {
    const of = reasonsOf(
      flowGraph({
        steps: [step(1), step(2), step(3), step(4)],
        links: [link(2, 4, "string_missing"), link(3, 4, "no_evidence")],
        entries: [entry(1, "main"), entry(2, "other"), entry(3, "other")],
      }),
    );
    expect(of(4)).toEqual(["들어오는 연결: 근거 줄에 문자열 없음, 분석기가 근거를 대지 않음"]);
  });

  it("R150: without an incoming link the reason says so", () => {
    const of = reasonsOf(flowGraph({ steps: [step(1), group(2, 1), child(3, 2, 0)], entries: [entry(1, "main")] }));
    expect(of(3)).toEqual(["앞 단계에서 오는 연결이 없음"]);
    // Without a main entry a step that no entry reaches is judged like the rest (deviation 5).
    expect(reasonsOf(flowGraph({ steps: [step(1), step(2)], entries: [entry(1, "other")] }))(2)).toEqual(["앞 단계에서 오는 연결이 없음"]);
  });

  it("R150: a group counts its unconfirmed children or says it has none", () => {
    expect(reasonsOf(shopGraph())(4)).toEqual(["하위 단계 1개가 확인 안 됨"]);
    const of = reasonsOf(flowGraph({ steps: [step(1), group(2, 1), group(3, 1), child(4, 3, 0), child(5, 3, 1), child(6, 3, 2)], links: [link(1, 5)], entries: [entry(1, "main")] }));
    expect(of(2)).toEqual(["하위 단계가 없음"]);
    expect(of(3)).toEqual(["하위 단계 2개가 확인 안 됨"]);
  });

  it("R150: a detached step is not connected to the start; behind a counted step, that step is not", () => {
    // Child 3 is counted but has no link from its owner: 3 -> 4 -> 5. Nobody leads to 6. 7 owns the group 8.
    const of = reasonsOf(
      flowGraph({
        steps: [step(1), group(2, 1), child(3, 2, 0), step(4), step(5), step(6), step(7), group(8, 7)],
        links: [link(3, 4), link(4, 5)],
        entries: [entry(1, "main")],
      }),
    );
    expect(of(4)).toEqual(["앞 단계가 시작점에서 이어지지 않음"]);
    for (const id of [5, 6, 7, 8]) expect([id, of(id)]).toEqual([id, ["시작점에서 이어지지 않음"]]);
  });

  it("R150: a detached step with an unconfirmed place gives the place's reason separately", () => {
    const of = reasonsOf(flowGraph({ steps: [step(1), step(2, "r", { reason: "file_missing" })], entries: [entry(1, "main")] }));
    expect(of(2)).toEqual(["시작점에서 이어지지 않음", "파일 없음"]);
  });
});

describe("R139: what the toggles show", () => {
  const m = buildFlowModel(shopGraph({ steps: [step(17, "worker"), step(18, "worker")], links: [link(17, 18)] }), null);
  const main = [1, 2, 3, 4, 8, 9, 10, 11, 12, 13];
  const shown = (showOther: boolean, showDetached: boolean) => {
    const v = visibleFlow(m, { showOther, showDetached });
    return { cards: v.cards.map((c) => c.id), wires: v.wires.map((w) => w.id) };
  };

  it("R139: without a toggle only the main path, and only the lines between its cards", () => {
    const v = shown(false, false);
    expect(v.cards).toEqual(main);
    expect(v.wires).toEqual(["3>4", "1>2", "2>3", "4>8", "8>9", "9>10", "10>11", "11>12", "12>13"]);
  });

  it("R139: each toggle adds its own cards, in visit order, and the lines that now have both ends", () => {
    expect(shown(true, false).cards).toEqual([...main, 14, 15, 16]);
    expect(shown(true, false).wires).toEqual(expect.arrayContaining(["14>15", "15>16", "16>10"]));
    expect(shown(true, false).wires).not.toContain("17>18");
    expect(shown(false, true).cards).toEqual([...main, 17, 18]);
    expect(shown(false, true).wires).toContain("17>18");
    expect(shown(true, true).cards).toEqual(m.cards.map((c) => c.id));
  });

  it("R139: a flow without a main path shows every card", () => {
    const flow = flowGraph({ steps: [step(1), step(2), step(3)], links: [link(1, 2)], entries: [entry(1, "other")] });
    expect(visibleFlow(buildFlowModel(flow, null), { showOther: false, showDetached: false }).cards.map((c) => c.id)).toEqual([1, 2, 3]);
  });
});

describe("R130: repo names", () => {
  const run = { codeState: { repos: [{ repoKey: "example.com/acme/api", displayName: "example-api" }] } } as unknown as AnalysisRunDetail;

  it("R130: the display name of the run, else the last piece of the key", () => {
    expect(repoNameOf(run)("example.com/acme/api")).toBe("example-api");
    expect(repoNameOf(run)("example.com/acme/web")).toBe("web");
    expect(repoNameOf(null)("example.com/acme/api")).toBe("api");
    expect(repoNameOf({ ...run, codeState: null })("local")).toBe("local");
  });

  it("R130: a repo without a remote has a hash as its key: the start of it stands for the name that the run would give", () => {
    const key = "root:29aeddedc44d0123456789abcdef0123456789ab";
    expect(repoNameOf(null)(key)).toBe("레포 29aedde");
    expect(repoNameOf({ codeState: { repos: [{ repoKey: key, displayName: "example-api" }] } } as unknown as AnalysisRunDetail)(key)).toBe("example-api");
  });
});

describe("R157: incoming links of a step", () => {
  const incoming = (flow: ReturnType<typeof flowGraph>, stepId: number) =>
    incomingLinks(flow, buildFlowModel(flow, null), stepId).map((i) => [i.link.fromStepId, i.wireId, i.outside]);

  it("R157: each with the line that holds it, in flow order", () => {
    expect(incoming(shopGraph(), 13)).toEqual([[12, "12>13", false]]);
    // The link of the owner to its next step runs on the line that leaves its group.
    expect(incoming(shopGraph(), 8)).toEqual([[3, "4>8", false]]);
    expect(incoming(shopGraph(), 7)).toEqual([[3, "3>4", false]]);
    expect(incoming(shopGraph(), 1)).toEqual([]);
  });

  it("R157: links from outside the calculation scope come last and are told apart", () => {
    const first = shopGraph();
    // The link of the other entry path stands first in the flow.
    const flow = { ...first, links: [...first.links].reverse() };
    expect(incoming(flow, 10)).toEqual([[9, "9>10", false], [16, "16>10", true]]);
  });

  it("R157: for a step of another entry path its own path is the scope", () => {
    const flow = shopGraph({ steps: [step(20, "api")], links: [link(20, 16)] });
    expect(incoming(flow, 16)).toEqual([[15, "15>16", false], [20, "20>16", true]]);
  });

  it("R157: a detached step has no scope, and without a main path every step is in it", () => {
    const detached = shopGraph({ steps: [step(20, "api"), step(21, "api")], links: [link(20, 21)] });
    expect(incoming(detached, 21)).toEqual([[20, "20>21", false]]);
    const open = flowGraph({ steps: [step(1), step(2), step(3)], links: [link(1, 3), link(2, 3)], entries: [entry(1, "other")] });
    expect(incoming(open, 3)).toEqual([[1, "1>3", false], [2, "2>3", false]]);
  });

  it("R140: a link of a step to itself has no line", () => {
    expect(incoming(flowGraph({ steps: [step(1)], links: [link(1, 1)], entries: [entry(1, "main")] }), 1)).toEqual([[1, null, false]]);
  });
});

describe("R158: files of the flow", () => {
  it("R158: those of its steps, of the evidence of its links and of its causes in the code; a place the analyzer only named does not count", () => {
    const at = (path: string, repoKey = "r") => ({ repoKey, path, line: 1 });
    const flow = flowGraph({
      steps: [step(1, "r", { error: true }), step(2)],
      links: [{ ...link(1, 2), evidence: at("src/evidence.ts") }, link(1, 2, "string_missing", "call", at("src/claimed.ts"))],
      causes: [cause(1, { kind: "state", ...at("src/state.ts") }), cause(1, { kind: "unresolved", repoKey: "r", path: "src/gone.ts", beforeLine: 1 })],
    });
    const known = (path: string, repoKey = "r") => isFlowFile(flow, { repoKey, path });
    expect(["src/f1.ts", "src/f2.ts", "src/evidence.ts", "src/state.ts"].map((p) => known(p))).toEqual([true, true, true, true]);
    expect(["src/claimed.ts", "src/gone.ts"].map((p) => known(p))).toEqual([false, false]);
    expect(known("src/f1.ts", "other")).toBe(false);
  });
});
