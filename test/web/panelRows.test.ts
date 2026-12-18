import { describe, it, expect } from "vitest";
import { activitiesOf, causesElsewhere, endsOf, stepOfActivity, stepsBefore, stepsInside } from "../../src/web/flow/panelRows";
import { buildFlowModel, findCard } from "../../src/web/flow/model";
import { activity, cause, entry, flowGraph, group, link, shopGraph, step } from "../helpers/flowGraph";
import { editLine } from "../helpers/sessionView";

const modelOf = (flow: Parameters<typeof buildFlowModel>[0]) => buildFlowModel(flow, null);

describe("R157: rows of a step's panel", () => {
  it("R157: the causes on other steps lead to their own step", () => {
    const flow = flowGraph({
      steps: [step(1), step(2, "r", { error: true }), step(3)],
      entries: [entry(1, "main")],
      causes: [cause(3, editLine(0, 1)), cause(2, editLine(0, 2)), cause(1, editLine(0, 3), "line_out_of_range")],
    });
    const rows = causesElsewhere(flow.debug!, modelOf(flow));
    expect(rows.map(({ cause, card, target }) => [cause.name, card.name, target])).toEqual([
      ["cause 3", "f3", { kind: "step", stepId: 3 }],
      ["cause 1", "f1", { kind: "step", stepId: 1 }],
    ]);
  });

  it("R157: a step in front leads to the line it comes on, one from another entry comes last, and one without a line leads nowhere", () => {
    const flow = shopGraph({ links: [link(10, 10, "no_evidence")] });
    const model = modelOf(flow);
    const rows = stepsBefore(flow, model, 10);
    expect(rows.map(({ card, kind, target }) => [card.id, kind, target])).toEqual([
      [9, "서비스 경계", { kind: "wire", wireId: model.wires.find((w) => w.from === 9 && w.to === 10)!.id }],
      [10, "호출", null],
      [16, "다른 진입 경로", { kind: "wire", wireId: model.wires.find((w) => w.from === 16 && w.to === 10)!.id }],
    ]);
    expect(rows[1]!.verdict).toEqual({ confirmed: false, reason: "no_evidence" });
  });

  it("R157: the steps of a group lead to themselves, not to the group", () => {
    const card = findCard(modelOf(shopGraph()), 4)!;
    expect(stepsInside(card).map((r) => [r.card.name, r.target])).toEqual([
      ["requireUser", { kind: "step", stepId: 5 }],
      ["rateLimit", { kind: "step", stepId: 6 }],
      ["requireAdmin", { kind: "step", stepId: 7 }],
    ]);
  });

  it("R157: the activities of a step lead to their own panel, by the sequence number and not by the one that is shown", () => {
    const flow = flowGraph({ steps: [step(1), step(2)], entries: [entry(1, "main")], activities: [activity(12, 1), activity(15, 2), activity(19, 2, "guess")] });
    expect(activitiesOf(modelOf(flow), 2).map(({ item, target }) => [item.number, target])).toEqual([[2, { kind: "activity", seq: 15 }], [3, { kind: "activity", seq: 19 }]]);
  });
});

describe("R158, R159: ways to a step", () => {
  it("R158: the step in front and the next one, in this order", () => {
    const model = modelOf(shopGraph());
    const ends = endsOf(findCard(model, 8)!, findCard(model, 9)!);
    expect(ends.map(({ label, card, target }) => [label, card.id, target])).toEqual([["앞 단계 보기", 8, { kind: "step", stepId: 8 }], ["다음 단계 보기", 9, { kind: "step", stepId: 9 }]]);
  });

  it("R159: an activity leads to the step it belongs to, also to a group or to a step in one; without a step nowhere", () => {
    const flow = shopGraph({ activities: [activity(7, 4, "guess"), activity(8, 6)] });
    const model = modelOf(flow);
    const of = (seq: number) => stepOfActivity(model, model.timeline.find((t) => t.seq === seq)!);
    expect([of(2), of(7), of(8)].map((r) => [r!.card.id, r!.target])).toEqual([[13, { kind: "step", stepId: 13 }], [4, { kind: "step", stepId: 4 }], [6, { kind: "step", stepId: 6 }]]);
    expect(of(1)).toBeNull();
  });
});
