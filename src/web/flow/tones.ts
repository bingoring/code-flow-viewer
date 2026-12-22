// Which lines of the diagram stand out for what is selected, and how (2-9 R262, R263). Pure.
import type { FlowGraph, FlowGraphStep } from "../../shared/api";
import type { Selection } from "./FlowScreen";
import { wireIdOf } from "./layout";
import { triggerWire, type FlowModel, type FlowTrigger } from "./model";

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
  if (selection?.kind !== "step" && selection?.kind !== "trigger") return NONE;
  const tones = new Map<string, Tone>();
  const put = (wireIds: string[], tone: Tone): void => {
    for (const id of wireIds) if (!tones.has(id)) tones.set(id, tone);
  };
  const along = (links: number[], tone: Tone): void => links.forEach((i) => put(model.linkWires[i]!, tone));

  const fromOutside = (starts: (t: FlowTrigger) => boolean): string[] => model.triggers.filter(starts).map((t) => wireIdOf(triggerWire(t)));
  const { stepId } = selection;
  if (selection.kind === "trigger") {
    put(fromOutside((t) => t.stepId === stepId), { side: "out", near: true });
    put(pathFrom(flow, model, stepId, "out").wires, { side: "out", near: false });
    return tones;
  }
  const { group, child } = stepOf(flow, stepId);
  if (group === null) {
    const before = pathFrom(flow, model, stepId, "in");
    along(linksOf(flow, stepId, "in"), { side: "in", near: true });
    if (child) put(wiresToGroup(flow, model, child.groupStepId), { side: "in", near: true });
    put(fromOutside((t) => t.stepId === stepId), { side: "in", near: true });
    along(linksOf(flow, stepId, "out"), { side: "out", near: true });
    put(before.wires, { side: "in", near: false });
    put(fromOutside((t) => before.steps.has(t.stepId)), { side: "in", near: false });
    put(pathFrom(flow, model, stepId, "out").wires, { side: "out", near: false });
    return tones;
  }
  // No link leads to a group itself: it stands between its owner and what follows the owner.
  const before = pathFrom(flow, model, group.ownerStepId, "in");
  put(model.wires.filter((w) => w.to === stepId).map((w) => w.id), { side: "in", near: true });
  put(fromOutside((t) => t.cardId === stepId), { side: "in", near: true });
  put(model.wires.filter((w) => w.from === stepId).map((w) => w.id), { side: "out", near: true });
  put(wiresToGroup(flow, model, stepId), { side: "in", near: false });
  put(before.wires, { side: "in", near: false });
  put(fromOutside((t) => before.steps.has(t.stepId)), { side: "in", near: false });
  put(pathFrom(flow, model, group.ownerStepId, "out").wires, { side: "out", near: false });
  return tones;
}

const stepOf = (flow: FlowGraph, id: number): FlowGraphStep => flow.steps.find((s) => s.id === id)!;

/** The indexes of the links into a step or out of it. */
function linksOf({ links }: FlowGraph, stepId: number, side: Tone["side"]): number[] {
  return links.flatMap((l, i) => ((side === "in" ? l.toStepId : l.fromStepId) === stepId ? [i] : []));
}

/** The lines of all links that lead to a step, or that it leads to, the nearest first, and the steps on the way with the step itself. */
function pathFrom(flow: FlowGraph, model: FlowModel, stepId: number, side: Tone["side"]): { steps: Set<number>; wires: string[] } {
  const steps = new Set([stepId]);
  const wires: string[] = [];
  // A Set loop also visits what is added on the way.
  for (const id of steps) {
    for (const i of linksOf(flow, id, side)) {
      wires.push(...model.linkWires[i]!);
      steps.add(side === "in" ? flow.links[i]!.fromStepId : flow.links[i]!.toStepId);
    }
    // What is inside a group comes from its owner, also when no link says so.
    const groupId = side === "in" ? stepOf(flow, id).child?.groupStepId : undefined;
    if (groupId === undefined) continue;
    wires.push(...wiresToGroup(flow, model, groupId));
    steps.add(stepOf(flow, groupId).group!.ownerStepId);
  }
  return { steps, wires };
}

/** The lines from an owner through its groups in front of this one, up to this one. */
function wiresToGroup(flow: FlowGraph, { wires }: FlowModel, groupId: number): string[] {
  const { ownerStepId } = stepOf(flow, groupId).group!;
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
