// Step verdict computation (2-4 R127). Pure: shared by the server and the screen.
import type { FlowGraph } from "./api";

export interface StepVerdicts {
  scope: "main" | "all" | "entry";
  stepVerdicts: Record<number, boolean>;
  confirmedSteps: number;
  countedSteps: number;
}

type Flow = Pick<FlowGraph, "steps" | "links" | "entries">;

export function computeStepVerdicts(flow: Flow, entryStepId?: number): StepVerdicts {
  const stepById = new Map(flow.steps.map((s) => [s.id, s]));
  const outgoing = new Map<number, number[]>();
  for (const l of flow.links) {
    const list = outgoing.get(l.fromStepId);
    if (list) list.push(l.toStepId);
    else outgoing.set(l.fromStepId, [l.toStepId]);
  }

  // Steps reachable from the given starts over flow links, plus group steps whose owner is in scope.
  const scopeOf = (starts: number[]): Set<number> => {
    const seen = new Set<number>();
    const queue: number[] = [];
    for (const s of starts) {
      if (stepById.has(s) && !seen.has(s)) {
        seen.add(s);
        queue.push(s);
      }
    }
    for (const from of queue) {
      for (const to of outgoing.get(from) ?? []) {
        if (stepById.has(to) && !seen.has(to)) {
          seen.add(to);
          queue.push(to);
        }
      }
    }
    for (const s of flow.steps) {
      if (s.group && seen.has(s.group.ownerStepId)) seen.add(s.id);
    }
    return seen;
  };

  const verdictIn = (scope: Set<number>, entrySet: Set<number>): Map<number, boolean> => {
    const v = new Map<number, boolean>();
    for (const id of scope) {
      const step = stepById.get(id);
      if (!step?.node) continue;
      if (!step.node.verdict.confirmed) v.set(id, false);
      else if (entrySet.has(id)) v.set(id, true);
      else {
        v.set(
          id,
          flow.links.some((l) => l.toStepId === id && scope.has(l.fromStepId) && l.verdict.confirmed),
        );
      }
    }
    for (const id of scope) {
      const step = stepById.get(id);
      if (!step?.group) continue;
      const kids = flow.steps.filter((k) => k.child?.groupStepId === id && scope.has(k.id));
      v.set(id, kids.length > 0 && kids.every((k) => v.get(k.id) === true));
    }
    return v;
  };

  const mainEntry = flow.entries.find((e) => e.role === "main");
  const entryIds = mainEntry ? [mainEntry.stepId] : flow.entries.map((e) => e.stepId);
  const mainScope = scopeOf(entryIds);
  let scope = mainScope;
  let verdicts = verdictIn(mainScope, new Set(entryIds));
  let kind: StepVerdicts["scope"] = mainEntry ? "main" : "all";

  if (entryStepId !== undefined) {
    const otherScope = scopeOf([entryStepId]);
    const other = verdictIn(otherScope, new Set([entryStepId]));
    for (const id of otherScope) {
      if (mainScope.has(id) && verdicts.has(id)) other.set(id, verdicts.get(id)!);
    }
    scope = otherScope;
    verdicts = other;
    kind = "entry";
  }

  const stepVerdicts: Record<number, boolean> = {};
  let confirmedSteps = 0;
  let countedSteps = 0;
  for (const id of scope) {
    const v = verdicts.get(id);
    if (v === undefined) continue;
    stepVerdicts[id] = v;
    if (stepById.get(id)?.group) continue;
    countedSteps++;
    if (v) confirmedSteps++;
  }
  return { scope: kind, stepVerdicts, confirmedSteps, countedSteps };
}
