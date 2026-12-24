// What 2-14 would change in the flow screen, as replacements in the bundle. Every "from" must be there exactly once.
export const PATCHES = {
  "StepPanel.tsx": [
    ['import { useWide } from "./useWide";', 'import { useWide } from "./useWide";\nimport { explainedMarks, How, Sources } from "@mock/Explained.jsx";'],
    ["...textMarks(node),", "...((node as any).explained ? explainedMarks(node) : textMarks(node)),"],
    ['{step.node?.role && <p className="panel-role">{step.node.role}</p>}', '{step.node?.role && <p className="panel-role">{step.node.role}</p>}\n      {step.node && <How node={step.node} />}'],
    ['<StepsAfter {...props} steps={next} lane={node.repoKey} />', '<Sources {...props} />\n        <StepsAfter {...props} steps={next} lane={node.repoKey} />'],
  ],
  "LineNotes.tsx": [
    ['import { Mark } from "./StepCard";', 'import { Mark } from "./StepCard";\nimport { Words } from "@mock/Explained.jsx";'],
    ["설명 </span>{mark.text}</span>", "설명 </span><Words text={mark.text} /></span>"],
  ],
  "FlowHeader.tsx": [
    ['import type { ToggledScope } from "./screenState";', 'import type { ToggledScope } from "./screenState";\nimport { ExplainState } from "@mock/Explained.jsx";'],
    ["{!covered && <Legend", "<ExplainState />\n        {!covered && <Legend"],
  ],
};
