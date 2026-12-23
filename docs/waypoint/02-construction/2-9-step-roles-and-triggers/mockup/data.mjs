// The mock data of 2-8 with the texts of the analyzer that 2-9 would store. ?flow=b is the flow that starts outside the code.
import { FLOWS, OUTSIDE } from "../../2-8-flow-screen-polish/mockup/data/index.mjs";

export const Q = new URLSearchParams(location.search);
/** How far the lines are emphasized: see tonesOf. */
export const REACH = Q.get("reach") ?? "both";

const { graph, run, status, view, code, claims } = FLOWS[Q.get("flow") ?? "a"];
const { codeState } = run.value.analysis;
const withOutside = { ...codeState, repos: [...codeState.repos, { ...codeState.repos[0], repoKey: OUTSIDE, displayName: "코드 밖" }] };

export const DATA = {
  graph, status, view, code,
  run: { kind: "ok", value: { ...run.value, analysis: { ...run.value.analysis, codeState: withOutside } } },
};

// ?noline: the line that shows the link is in the file of the next step.
if (Q.has("noline")) {
  const link = graph.flow.links.find((l) => l.fromStepId === 2);
  link.evidence = link.claimed = { ...link.evidence, repoKey: graph.flow.steps.find((s) => s.id === 3).node.repoKey, path: "src/routes/orders.ts", line: 10 };
}

const nodeOf = (id) => graph.flow.steps.find((s) => s.id === Number(id)).node;
export const CLAIMS = {
  roles: claims.roles,
  why: { "2-3": "결제는 서버에서만 시작할 수 있다", ...claims.why },
  // By the place of the step, as the code block knows it.
  notes: Object.fromEntries(Object.entries(claims.notes ?? {}).map(([id, notes]) => [`${nodeOf(id).path}:${nodeOf(id).lineStart}`, notes])),
  trigger: claims.trigger && { ...claims.trigger, saw: claims.trigger.basis },
};
