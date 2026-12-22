// A step of the flow in full, the most important part first (2-8 R254); a group has its verdict, its steps and its own activities.
import type { FlowGraph, FlowGraphNode, FlowGraphStep } from "../../shared/api";
import { STALE_LABELS } from "../../shared/labels";
import { REASON_LABELS, type ReasonCode } from "../../shared/verdicts";
import { CodeBlock, type CodeSource } from "./CodeBlock";
import { editsForStep, type FlowCause } from "./edits";
import type { CodeMark } from "./lineMarks";
import { findCard, isSameFile, stepReasons, type FlowCard } from "./model";
import { nextMarks, stepsAfter, type NextStep } from "./nextSteps";
import { CardName, Chips, PanelFrame, Reasons, Section, stateNow, VerdictFact, type PanelProps } from "./PanelParts";
import { causesElsewhere } from "./panelRows";
import { kindOf, Mark, seenText } from "./StepCard";
import { StepEdits } from "./StepEdits";
import { ChildSteps, SeenBy, StepsAfter, StepsBefore } from "./StepLists";

/** R161: without a place in the repo there is no code to ask for. */
const NO_CODE: readonly ReasonCode[] = ["path_outside_copy", "locator_invalid", "repo_missing"];

/** The code block of a step; null when there is no place to ask for. The causes that point at a line of the file are told there, and where it goes on (R160, R249). */
export function stepCode(node: FlowGraphNode, causes: FlowCause[], next: NextStep[], codeStatus: PanelProps["codeStatus"]): CodeSource | null {
  const { verdict, repoKey, path, lineStart, lineEnd } = node;
  if (!verdict.confirmed && NO_CODE.includes(verdict.reason)) return null;
  return {
    file: { repoKey, path },
    place: path,
    range: { from: lineStart, to: lineEnd },
    around: 1,
    marks: [
      ...causes.flatMap(({ name, line, verdict }): CodeMark[] => (line.kind === "state" && isSameFile(line, node) ? [{ kind: "cause", line: line.line, name, confirmed: verdict.confirmed }] : [])),
      ...nextMarks(next),
    ],
    fileState: stateNow(codeStatus, node),
  };
}

export function StepPanel({ stepId, ...props }: PanelProps & { stepId: number }) {
  const { flow, model, repoName, codeStatus } = props;
  const step = flow.steps.find((s) => s.id === stepId)!;
  const card = findCard(model, stepId)!;
  const nodes = flow.steps.flatMap((s) => (s.node && (s.id === stepId || s.child?.groupStepId === stepId) ? [s.node] : []));
  const state = codeText(card, nodes, codeStatus);
  return (
    <PanelFrame {...props} title={<CardName card={card} />} facts={[`${repoName(card.lane)}의 ${kindOf(card)}`, <VerdictFact mark={card.mark} />, seenText(card), state]}>
      <Reasons reasons={stepReasons(flow, model, stepId)} />
      {step.node ? (
        <NodeSections {...props} step={step} node={step.node} />
      ) : (
        <>
          <div className="panel-code"><ChildSteps {...props} card={card} /></div>
          <div className="panel-more"><SeenBy {...props} stepId={stepId} /></div>
        </>
      )}
    </PanelFrame>
  );
}

/** R151: what happened to the code since the analysis, for a group to the code of its steps. Nothing is said while that is not known yet. */
function codeText(card: FlowCard, nodes: FlowGraphNode[], codeStatus: PanelProps["codeStatus"]): string | null {
  if (card.stale) return STALE_LABELS[card.stale];
  return nodes.some((n) => stateNow(codeStatus, n) === "unknown") ? "코드가 바뀌었는지 확인하지 못함" : null;
}

function NodeSections(props: PanelProps & { step: FlowGraphStep; node: FlowGraphNode }) {
  const { flow, model, repoName, codeStatus, sessionView, onRetrySessionView, readSnippet, onSelect, step, node } = props;
  const view = sessionView?.kind === "ok" ? sessionView.value : null;
  const failed = sessionView !== null && view === null;
  const causes = flow.debug?.causes.filter((c) => c.stepId === step.id) ?? [];
  // A guessed activity is no sign that its edit belongs here.
  const matchedSeqs = flow.activities.filter((a) => a.stepId === step.id && a.verdict === "match").map((a) => a.seq);
  const edits = view ? editsForStep({ step, causes, view, matchedSeqs, codeBasis: flow.codeBasis }) : [];
  const next = stepsAfter(flow, model, step.id);
  const onNext = (stepId: number): void => onSelect({ kind: "step", stepId });
  const code = stepCode(node, causes, next, codeStatus);
  return (
    <>
      <div className="panel-code">
        {flow.debug?.errorStepId === step.id && <ErrorBox debug={flow.debug} model={model} onSelect={onSelect} />}
        <StepEdits
          model={model}
          repoName={repoName}
          onRetrySessionView={onRetrySessionView}
          node={node}
          causes={causes}
          edits={edits}
          next={next}
          onNext={onNext}
          codeBasis={flow.codeBasis}
          view={view}
          failed={failed}
        />
        <Section title="코드">
          {code ? <CodeBlock {...code} readSnippet={readSnippet} onNext={onNext} /> : !node.verdict.confirmed && <p>{REASON_LABELS[node.verdict.reason]}</p>}
        </Section>
      </div>
      <div className="panel-more">
        <StepsAfter {...props} steps={next} lane={node.repoKey} />
        <StepsBefore {...props} stepId={step.id} />
        <Values node={node} />
        <SeenBy {...props} stepId={step.id} />
      </div>
    </>
  );
}

function ErrorBox({ debug, model, onSelect }: { debug: NonNullable<FlowGraph["debug"]> } & Pick<PanelProps, "model" | "onSelect">) {
  const { symptom } = debug;
  return (
    <section className="error-box">
      <h3>에러</h3>
      <p><strong>{symptom.errorType}</strong> {symptom.message}</p>
      <p className="error-facts">
        {symptom.count !== undefined && <span>{symptom.count}회</span>}
        <span>{symptom.source}</span>
        {symptom.requestPath !== undefined && <span>{symptom.requestPath}</span>}
      </p>
      {causesElsewhere(debug, model).map(({ cause, card, target }, i) => (
        <button key={i} type="button" className="panel-row" onClick={() => onSelect(target)}>
          <span>원인: {cause.name} → <CardName card={card} /></span>
          {!cause.verdict.confirmed && <Mark mark="unconfirmed" />}
        </button>
      ))}
    </section>
  );
}

function Values({ node: { kind, inputs, outputs } }: { node: FlowGraphNode }) {
  const groups = [{ title: "입력", values: inputs }, { title: kind === "send" ? "보내는 값" : "출력", values: outputs }].filter((g) => g.values.length > 0);
  if (groups.length === 0) return null;
  return (
    <div>
      <div className="panel-values">
        {groups.map(({ title, values }) => (
          <Section key={title} title={title}>
            <Chips values={values} />
          </Section>
        ))}
      </div>
      <p className="panel-note">분석기가 적은 값이며 코드와 대조하지 않았습니다.</p>
    </div>
  );
}
