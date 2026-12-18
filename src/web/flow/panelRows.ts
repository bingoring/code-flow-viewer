// The rows and buttons of the panel that select something else (2-5 R157~R159): what each is about and where it leads.
import type { FlowGraph } from "../../shared/api";
import { LINK_KIND_LABELS } from "../../shared/labels";
import type { Verdict } from "../../shared/verdicts";
import type { FlowCause } from "./edits";
import type { Selection } from "./FlowScreen";
import { findCard, incomingLinks, type FlowCard, type FlowModel, type TimelineItem } from "./model";

export interface StepRow {
  card: FlowCard;
  target: Selection;
}

const rowOf = (card: FlowCard): StepRow => ({ card, target: { kind: "step", stepId: card.id } });

/** The causes of the error that are on other steps than the error itself. */
export const causesElsewhere = ({ errorStepId, causes }: NonNullable<FlowGraph["debug"]>, model: FlowModel): (StepRow & { cause: FlowCause })[] =>
  causes.filter((c) => c.stepId !== errorStepId).map((cause) => ({ cause, ...rowOf(findCard(model, cause.stepId)!) }));

export const stepsInside = (group: FlowCard): StepRow[] => group.children.map(rowOf);

export interface StepBefore {
  card: FlowCard;
  /** The kind of the link, or that it comes from another entry. */
  kind: string;
  verdict: Verdict;
  /** The line the link is on. Null for a link of a step to itself: it has no line and so no panel (R140). */
  target: Selection | null;
}

export const stepsBefore = (flow: FlowGraph, model: FlowModel, stepId: number): StepBefore[] =>
  incomingLinks(flow, model, stepId).map(({ link, wireId, outside }) => ({
    card: findCard(model, link.fromStepId)!,
    kind: outside ? "다른 진입 경로" : LINK_KIND_LABELS[link.kind],
    verdict: link.verdict,
    target: wireId === null ? null : { kind: "wire", wireId },
  }));

/** The activities of a step, guesses too. Unlike in the timeline each leads to its own panel. */
export const activitiesOf = (model: FlowModel, stepId: number): { item: TimelineItem; target: Selection }[] =>
  model.timeline.filter((t) => t.stepId === stepId).map((item) => ({ item, target: { kind: "activity", seq: item.seq } }));

export const endsOf = (from: FlowCard, to: FlowCard): (StepRow & { label: string })[] => [
  { label: "앞 단계 보기", ...rowOf(from) },
  { label: "다음 단계 보기", ...rowOf(to) },
];

/** The step an activity belongs to. */
export const stepOfActivity = (model: FlowModel, { stepId }: Pick<TimelineItem, "stepId">): StepRow | null =>
  stepId === null ? null : rowOf(findCard(model, stepId)!);
