// What 2-13 would change in the flow screen, as replacements in the bundle. Every "from" must be there exactly once.
export const PATCHES = {
  "model.ts": [
    ['import { computeStepVerdicts', 'import { layoutParts } from "@mock/parts.mjs";\nimport { computeStepVerdicts'],
    ["return layoutFlow([OUTSIDE_LANE, ...model.lanes], boxes, [...triggers.map(triggerWire), ...wires]);", "return layoutParts(layoutFlow, [OUTSIDE_LANE, ...model.lanes], boxes, [...triggers.map(triggerWire), ...wires], model) as FlowLayout;"],
    ["    timeline,\n    otherEntries", "    entries: flow.entries.map((e) => ({ cardId: cardOf.get(e.stepId)!, title: { name: e.trigger?.name ?? index.byId.get(e.stepId)!.node!.name, kind: e.trigger ? null : index.byId.get(e.stepId)!.node!.kind } })),\n    timeline,\n    otherEntries"],
  ],
  // No empty room above or below a flow that is taller than the canvas.
  "camera.ts": [
    ["? centered : size.height / 2 - (focusBox.y + focusBox.height / 2) * zoom;", "? centered : Math.min(8 - bounds.y * zoom, Math.max(size.height - MARGIN - (bounds.y + bounds.height) * zoom, size.height / 2 - (focusBox.y + focusBox.height / 2) * zoom));"],
  ],
  "FlowCanvas.tsx": [
    ['import { useCamera } from "./useCamera";', 'import { useCamera } from "./useCamera";\nimport { PartJumps, PartTitles } from "@mock/PartHeads.jsx";'],
    ["<Lanes lanes={layout.lanes} repoName={repoName} />", "<Lanes lanes={layout.lanes} parts={(layout as any).parts} repoName={repoName} />\n                <PartJumps parts={(layout as any).parts} onMove={onUserMove} />"],
    ["function Lanes({ lanes, repoName }: { lanes: FlowLayout[\"lanes\"];", "function Lanes({ lanes, parts, repoName }: { parts: any[]; lanes: any[];"],
    ["<div key={l.key} className=\"lane\"", "<div key={`${l.part} ${l.key}`} className=\"lane\""],
    ["repoName(l.key)}</span>\n        </div>\n      ))}", "repoName(l.key)}</span>\n        </div>\n      ))}\n      <PartTitles parts={parts} />"],
  ],
};
