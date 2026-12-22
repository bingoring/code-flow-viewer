// Which lines of the diagram lead into the selected step and out of it. By the links and not by the ends of the lines:
// an owner's groups stand between its card and its next steps (R140), so a link of the owner can run over several lines.
import { createContext } from "react";

/** Wire id to "in" or "out", with " is-far" behind it for what does not touch the selected step. */
export const Tones = createContext(new Map());

/** The lines a link runs over: through the groups of its owner, up to the group a child step is in. */
function linesOf(flow, model, link) {
  const step = (id) => flow.steps.find((s) => s.id === id);
  const target = model.cardOf.get(link.toStepId);
  const chain = [model.cardOf.get(link.fromStepId)];
  if (!step(link.fromStepId).child) {
    for (const s of flow.steps) {
      if (s.group?.ownerStepId !== link.fromStepId) continue;
      if (chain.includes(target)) break;
      chain.push(s.id);
    }
  }
  if (!chain.includes(target)) chain.push(target);
  return chain.slice(1).map((to, i) => `${chain[i]}>${to}`);
}

/** reach: "next" is the links of the step alone, "whole" everything in front of it and behind it alike, "both" the same with the links of the step bold. */
export function tonesOf(flow, model, selection, reach) {
  const near = tonesUpTo(flow, model, selection, false);
  if (reach === "next") return near;
  const far = tonesUpTo(flow, model, selection, true);
  if (reach === "whole") return far;
  return new Map([...far].map(([id, tone]) => [id, near.get(id) ?? `${tone} is-far`]));
}

function tonesUpTo(flow, model, selection, whole) {
  const tones = new Map();
  if (selection?.kind !== "step") return tones;
  const put = (ids, tone) => ids.forEach((id) => tones.has(id) || tones.set(id, tone));
  const group = flow.steps.find((s) => s.id === selection.stepId)?.group;
  if (group) {
    for (const w of model.wires) {
      if (w.to === selection.stepId) put([w.id], "in");
      if (w.from === selection.stepId) put([w.id], "out");
    }
  }
  const walk = (start, from, to, tone) => {
    const seen = new Set([start]);
    for (const id of seen) for (const l of flow.links) if (l[from] === id) { put(linesOf(flow, model, l), tone); if (whole) seen.add(l[to]); }
  };
  const inside = group ? flow.steps.filter((s) => s.child?.groupStepId === selection.stepId).map((s) => s.id) : [selection.stepId];
  if (!group || whole) for (const id of group ? [group.ownerStepId] : inside) { walk(id, "toStepId", "fromStepId", "in"); walk(id, "fromStepId", "toStepId", "out"); }
  return tones;
}
