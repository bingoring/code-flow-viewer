// Which lines of the diagram stand out for what is selected, and how (2-9 R262, R263). Pure.
import type { FlowGraph } from "../../shared/api";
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

  const joins = joinsOf(flow, model);
  const fromOutside = (starts: (t: FlowTrigger) => boolean): string[] => model.triggers.filter(starts).map((t) => wireIdOf(triggerWire(t)));
  const { stepId } = selection;
  if (selection.kind === "trigger") {
    put(fromOutside((t) => t.stepId === stepId), { side: "out", near: true });
    put(pathFrom(joins, stepId, "out").wires, { side: "out", near: false });
    return tones;
  }
  const { group } = flow.steps.find((s) => s.id === stepId)!;
  if (group === null) {
    const before = pathFrom(joins, stepId, "in");
    put(joins.filter((j) => j.to === stepId).flatMap((j) => j.wires), { side: "in", near: true });
    put(fromOutside((t) => t.stepId === stepId), { side: "in", near: true });
    put(joins.filter((j) => j.from === stepId).flatMap((j) => j.wires), { side: "out", near: true });
    put(before.wires, { side: "in", near: false });
    put(fromOutside((t) => before.steps.has(t.stepId)), { side: "in", near: false });
    put(pathFrom(joins, stepId, "out").wires, { side: "out", near: false });
    return tones;
  }
  // No link leads to a group itself: it stands between its owner and what follows the owner.
  const before = pathFrom(joins, group.ownerStepId, "in");
  put(model.wires.filter((w) => w.to === stepId).map((w) => w.id), { side: "in", near: true });
  put(fromOutside((t) => t.cardId === stepId), { side: "in", near: true });
  put(model.wires.filter((w) => w.from === stepId).map((w) => w.id), { side: "out", near: true });
  put(wiresToGroup(flow, model, stepId), { side: "in", near: false });
  put(before.wires, { side: "in", near: false });
  put(fromOutside((t) => before.steps.has(t.stepId)), { side: "in", near: false });
  put(pathFrom(joins, group.ownerStepId, "out").wires, { side: "out", near: false });
  return tones;
}

/** That one step leads to another, with the lines that show it. */
interface Join {
  from: number;
  to: number;
  wires: string[];
}

/** Every link, and every step inside a group with its owner: it comes from there also when no link says so (R263). */
function joinsOf(flow: FlowGraph, model: FlowModel): Join[] {
  const ownerOf = new Map(flow.steps.flatMap((s) => (s.group ? [[s.id, s.group.ownerStepId] as const] : [])));
  return [
    ...flow.links.map((l, i) => ({ from: l.fromStepId, to: l.toStepId, wires: model.linkWires[i]! })),
    ...flow.steps.flatMap(({ id, child }) => (child ? [{ from: ownerOf.get(child.groupStepId)!, to: id, wires: wiresToGroup(flow, model, child.groupStepId) }] : [])),
  ];
}

/** The lines of all that leads to a step, or that it leads to, the nearest first, and the steps on the way with the step itself. */
function pathFrom(joins: Join[], stepId: number, side: Tone["side"]): { steps: Set<number>; wires: string[] } {
  const steps = new Set([stepId]);
  const wires: string[] = [];
  // A Set loop also visits what is added on the way.
  for (const id of steps) {
    for (const j of joins) {
      if ((side === "in" ? j.to : j.from) !== id) continue;
      wires.push(...j.wires);
      steps.add(side === "in" ? j.from : j.to);
    }
  }
  return { steps, wires };
}

/** The lines from an owner through its groups in front of this one, up to this one. */
function wiresToGroup(flow: FlowGraph, { wires }: FlowModel, groupId: number): string[] {
  const { ownerStepId } = flow.steps.find((s) => s.id === groupId)!.group!;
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
