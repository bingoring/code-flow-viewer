// Which lines of the diagram stand out for what is selected, and how (2-9 R262, R263). Pure.
import type { FlowGraph } from "../../shared/api";
import type { Selection } from "./FlowScreen";
import type { FlowModel } from "./model";

export interface Tone {
  /** Whether the line leads to what is selected or away from it. */
  side: "in" | "out";
  /** A link of the selected step itself runs along it, not only the path beyond. */
  near: boolean;
}

export type LineTones = ReadonlyMap<string, Tone>;

const NONE: LineTones = new Map();

/** By the id of the line. The first tone a line gets is its own, so the order here is the one of R262. */
export function tonesOf(flow: FlowGraph, model: FlowModel, selection: Selection | null): LineTones {
  if (selection?.kind !== "step") return NONE;
  const tones = new Map<string, Tone>();
  const put = (wireIds: string[], tone: Tone): void => {
    for (const id of wireIds) if (!tones.has(id)) tones.set(id, tone);
  };
  const along = (links: number[], tone: Tone): void => links.forEach((i) => put(model.linkWires[i]!, tone));

  const { stepId } = selection;
  const group = flow.steps.find((s) => s.id === stepId)!.group;
  if (group === null) {
    along(linksOf(flow, stepId, "in"), { side: "in", near: true });
    along(linksOf(flow, stepId, "out"), { side: "out", near: true });
    along(pathFrom(flow, stepId, "in"), { side: "in", near: false });
    along(pathFrom(flow, stepId, "out"), { side: "out", near: false });
    return tones;
  }
  // No link leads to a group itself: it stands between its owner and what follows the owner.
  put(model.wires.filter((w) => w.to === stepId).map((w) => w.id), { side: "in", near: true });
  put(model.wires.filter((w) => w.from === stepId).map((w) => w.id), { side: "out", near: true });
  put(wiresToGroup(flow, model, stepId, group.ownerStepId), { side: "in", near: false });
  along(pathFrom(flow, group.ownerStepId, "in"), { side: "in", near: false });
  along(pathFrom(flow, group.ownerStepId, "out"), { side: "out", near: false });
  return tones;
}

/** The indexes of the links into a step or out of it. */
function linksOf({ links }: FlowGraph, stepId: number, side: Tone["side"]): number[] {
  return links.flatMap((l, i) => ((side === "in" ? l.toStepId : l.fromStepId) === stepId ? [i] : []));
}

/** The indexes of all links that lead to a step, or that it leads to, the nearest first. */
function pathFrom(flow: FlowGraph, stepId: number, side: Tone["side"]): number[] {
  const steps = new Set([stepId]);
  const path: number[] = [];
  // A Set loop also visits what is added on the way.
  for (const id of steps) {
    for (const i of linksOf(flow, id, side)) {
      path.push(i);
      steps.add(side === "in" ? flow.links[i]!.fromStepId : flow.links[i]!.toStepId);
    }
  }
  return path;
}

/** The lines from an owner through its groups in front of this one, up to this one. */
function wiresToGroup(flow: FlowGraph, { wires }: FlowModel, groupId: number, ownerStepId: number): string[] {
  const groups = new Set(flow.steps.filter((s) => s.group?.ownerStepId === ownerStepId).map((s) => s.id));
  const ids: string[] = [];
  let at: number | undefined = groupId;
  while (at !== undefined && groups.has(at)) {
    groups.delete(at);
    const wire = wires.find((w) => w.to === at);
    if (wire) ids.push(wire.id);
    at = wire?.from;
  }
  return ids;
}
