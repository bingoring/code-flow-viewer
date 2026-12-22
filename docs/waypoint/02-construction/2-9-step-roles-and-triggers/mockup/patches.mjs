// What 2-9 would change in the flow screen, as replacements in the bundle. Every "from" must be there exactly once.
export const PATCHES = {
  "FlowEdge.tsx": [
    ['import type { FlowModel, FlowWire } from "./model";', 'import type { FlowModel, FlowWire } from "./model";\nimport { Tones } from "@mock/paths.mjs";'],
    ["return <Wire {...data!} selected={useContext(SelectedWire) === id} />;", "return <Wire {...data!} selected={useContext(SelectedWire) === id} tone={useContext(Tones).get(id)} />;"],
    ["export function Wire({ points, confirmed, selected }: { points: Point[]; confirmed: boolean; selected?: boolean }) {", "export function Wire({ points, confirmed, selected, tone }: any) {"],
    ['!confirmed && "is-unsure", selected && "is-selected"]', '!confirmed && "is-unsure", selected && "is-selected", tone && `is-${tone}`]'],
  ],
  "FlowCanvas.tsx": [
    ['import { useCamera } from "./useCamera";', 'import { useCamera } from "./useCamera";\nimport { Tones, tonesOf } from "@mock/paths.mjs";\nimport { REACH } from "@mock/data.mjs";'],
    ["const selectedStepId = selection?.kind", "const tones = useMemo(() => tonesOf(flow, model, selection, REACH), [flow, model, selection]);\n  const selectedStepId = selection?.kind"],
    ["<SelectedWire value={selectedWireId}>", "<Tones value={tones}><SelectedWire value={selectedWireId}>"],
    ["</SelectedWire>", "</SelectedWire></Tones>"],
  ],
  // The line from the trigger comes down past the name of the lane below, not through it.
  "FlowScreen.tsx": [
    ["return layoutFlow(model.lanes, boxes, wires);", "const l = layoutFlow(model.lanes, boxes, wires);\n    return { ...l, routes: l.routes.map((r) => (r.from === 100 ? { ...r, points: r.points.map(([x, y]) => [x + 112, y] as [number, number]) } : r)) };"],
  ],
  "WirePanel.tsx": [
    ['import { kindOf, titleOf } from "./StepCard";', 'import { kindOf, titleOf } from "./StepCard";\nimport { CLAIMS } from "@mock/data.mjs";\nconst Why = ({ link: l }: { link: FlowGraphLink }) => (l.verdict.confirmed && CLAIMS.why[`${l.fromStepId}-${l.toStepId}`] ? <p className="panel-role">{CLAIMS.why[`${l.fromStepId}-${l.toStepId}`]}</p> : null);'],
    ["<Reasons reasons={verdictOf(only.verdict).reasons} />", "<Reasons reasons={verdictOf(only.verdict).reasons} />\n        <Why link={only} />"],
    ["<Reasons reasons={verdictOf(link.verdict).reasons} />\n          </div>", "<Reasons reasons={verdictOf(link.verdict).reasons} />\n          </div>\n          <Why link={link} />"],
  ],
  // The trigger stands in the mock data as a step with the id 100. In the product it is no step.
  "model.ts": [
    ["ratio: { confirmed: main.confirmedSteps, counted: main.countedSteps },", "ratio: ((n) => ({ confirmed: main.confirmedSteps - n, counted: main.countedSteps - n }))(flow.steps.filter((s) => s.id === 100).length),"],
  ],
  "StepCard.tsx": [
    ["(card.kind === \"group\" ? GROUP_LABEL : NODE_KIND_LABELS[card.kind]);", "(card.id === 100 ? \"외부 트리거\" : card.kind === \"group\" ? GROUP_LABEL : NODE_KIND_LABELS[card.kind]);"],
  ],
  "nextSteps.ts": [
    ['import { usesNoEvidence } from "../../shared/evidence";', 'import { usesNoEvidence } from "../../shared/evidence";\nimport { CLAIMS } from "@mock/data.mjs";'],
    ["return { card: findCard(model, l.toStepId)!, verdict: l.verdict,", "return { why: CLAIMS.why[`${l.fromStepId}-${l.toStepId}`] ?? (nodeOf(l.toStepId)!.kind === \"filter\" ? CLAIMS.roles[l.toStepId] : undefined), card: findCard(model, l.toStepId)!, verdict: l.verdict,"],
    ["  card: FlowCard;\n  /** Of the link", "  why?: string;\n  card: FlowCard;\n  /** Of the link"],
    ["steps.flatMap(({ card, verdict, line }) => (line === null ? [] : [{ kind: \"next\", line, card, verdict }]));", "steps.flatMap(({ card, verdict, line, why }) => (line === null ? [] : [{ kind: \"next\", line, card, verdict, why } as any]));"],
  ],
  "lineMarks.ts": [
    ['const ORDER: CodeMark["kind"][] = ["cause", "evidence", "next"];', 'const ORDER: any[] = ["cause", "evidence", "next", "note"];'],
    ["return ORDER.find((kind) => told.includes(kind)) ?? null;", 'return ORDER.find((kind) => kind !== "note" && told.includes(kind)) ?? null;'],
  ],
  "LineNotes.tsx": [
    ["function Note({ mark }: { mark: Exclude<CodeMark, NextMark> }) {", "function Note({ mark }: { mark: any }) {\n  if (mark.kind === \"note\") return <span className=\"line-note\"><span>{mark.text}</span></span>;"],
    ["function Next({ mark: { card, verdict }, onNext }: { mark: NextMark; onNext: OnNext }) {", "function Next({ mark: { card, verdict, why }, onNext }: any) {"],
    ["{!verdict.confirmed && <> <span>확인 안 됨: {REASON_LABELS[verdict.reason]}</span></>}", "{!verdict.confirmed ? <> <span>확인 안 됨: {REASON_LABELS[verdict.reason as never]}</span></> : why && <> <span>{why}</span></>}"],
  ],
  "StepPanel.tsx": [
    ['import { useWide } from "./useWide";', 'import { useWide } from "./useWide";\nimport { CLAIMS } from "@mock/data.mjs";\nimport { TriggerPanel } from "@mock/TriggerPanel.jsx";'],
    ["...nextMarks(next),", "...nextMarks(next),\n      ...(CLAIMS.notes[`${path}:${lineStart}`] ?? []).map((n: any) => ({ kind: \"note\", ...n })),"],
    ["const step = flow.steps.find((s) => s.id === stepId)!;", "if (stepId === 100) return <TriggerPanel {...props} />;\n  const step = flow.steps.find((s) => s.id === stepId)!;"],
    ["<Reasons reasons={stepReasons(flow, model, stepId)} />", "{CLAIMS.roles[stepId] && <p className=\"panel-role\">{CLAIMS.roles[stepId]}</p>}\n      <Reasons reasons={stepReasons(flow, model, stepId)} />"],
    ['<p className="panel-note">분석기가 적은 값이며 코드와 대조하지 않았습니다.</p>', ""],
    ["<SeenBy {...props} stepId={step.id} />\n      </div>\n    </>", "<SeenBy {...props} stepId={step.id} />\n        <p className=\"panel-note\">역할과 줄 아래 설명, 입력과 출력은 분석기가 적은 글이며 코드와 대조하지 않았습니다.</p>\n      </div>\n    </>"],
  ],
  "StepLists.tsx": [
    ['import { Dot, timeLabels } from "./Timeline";', 'import { Dot, timeLabels } from "./Timeline";\nimport { CLAIMS } from "@mock/data.mjs";'],
    // Why a step is called stands below its line in the code. Without a line in this file it stands here.
    ["{steps.map(({ card, verdict, line }, i) => (", "{steps.map(({ card, verdict, line, why }, i) => ("],
    ["{!verdict.confirmed && <><HiddenComma /><Mark mark=\"unconfirmed\" /></>}", "{!verdict.confirmed && <><HiddenComma /><Mark mark=\"unconfirmed\" /></>}\n              {line === null && verdict.confirmed && why && <span className=\"row-role\">{why}</span>}"],
    ["<li key={i} className=\"panel-pair\">", "<li key={i} className={id === 100 ? \"panel-pair is-outside\" : \"panel-pair\"}>"],
    ["<span className=\"link-name\">{kind} 연결</span><Mark mark={verdict.mark} />", "{id === 100 ? <span className=\"panel-note\">코드 밖</span> : <><span className=\"link-name\">{kind} 연결</span><Mark mark={verdict.mark} /></>}"],
  ],
  "Legend.tsx": [
    ["{ mark: <Numbers numbers={[1]} max={1} />", "{ mark: <Path tone=\"in\" />, text: \"고른 단계로 들어오는 연결\" },\n  { mark: <Path tone=\"out\" />, text: \"고른 단계에서 나가는 연결\" },\n  { mark: <span className=\"legend-frame legend-pill\" />, text: \"외부 트리거: 코드 밖에서 시작해 확인할 수 없음\" },\n  { mark: <Numbers numbers={[1]} max={1} />"],
    ["export function LegendContent() {", "function Path({ tone }: { tone: string }) {\n  return <span className=\"legend-line\"><svg aria-hidden=\"true\"><Wire points={LINE} confirmed tone={tone} /></svg></span>;\n}\n\nexport function LegendContent() {"],
  ],
};
