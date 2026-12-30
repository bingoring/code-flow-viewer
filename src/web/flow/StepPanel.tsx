// A step of the flow in full, the most important part first (2-8 R254, 2-14 R479); a group has its verdict, its steps and its own activities.
import { useState, type ReactNode } from "react";
import type { FlowGraph, FlowGraphNode, FlowGraphStep, LineText, StepExplanation } from "../../shared/api";
import { STALE_LABELS } from "../../shared/labels";
import { NO_CODE, REASON_LABELS } from "../../shared/verdicts";
import { MetaRow } from "../MetaRow";
import { CodeBlock, type CodeSource } from "./CodeBlock";
import { editsForStep, type FlowCause } from "./edits";
import { How, Sources } from "./Explained";
import { Icon } from "./icons";
import type { CodeMark } from "./lineMarks";
import { findCard, isSameFile, stepReasons, type FlowCard } from "./model";
import { isInHunks } from "./causeLines";
import { marksAfterEdit, nextMarks, notesOf, stepsAfter, textMarks, type NextStep } from "./nextSteps";
import { CardName, Chips, PanelFrame, Reasons, Section, stateNow, VerdictFact, type PanelProps } from "./PanelParts";
import { causesElsewhere } from "./panelRows";
import { kindOf, Mark, seenText } from "./StepCard";
import { StepEdits } from "./StepEdits";
import { ChildSteps, SeenBy, StepsAfter, StepsBefore } from "./StepLists";
import { useWide } from "./useWide";

/** The code block of a step; null when there is no place to ask for. The causes that point at a line of the file are told there, where it goes on and what they do (R160, R249, R279). */
export function stepCode(node: FlowGraphNode, notes: LineText[], causes: FlowCause[], next: NextStep[], codeStatus: PanelProps["codeStatus"]): CodeSource | null {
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
      ...textMarks(notes),
    ],
    fileState: stateNow(codeStatus, node),
  };
}

/** `explanation`: null while the step has none. */
export function StepPanel({ stepId, explanation, ...props }: PanelProps & { stepId: number; explanation: StepExplanation | null }) {
  const { flow, model, repoName, codeStatus } = props;
  const step = flow.steps.find((s) => s.id === stepId)!;
  const card = findCard(model, stepId)!;
  const nodes = flow.steps.flatMap((s) => (s.node && (s.id === stepId || s.child?.groupStepId === stepId) ? [s.node] : []));
  const state = codeText(card, nodes, codeStatus);
  return (
    <PanelFrame {...props} title={<CardName card={card} />} facts={[`${repoName(card.lane)}의 ${kindOf(card)}`, <VerdictFact mark={card.mark} />, seenText(card), state]}>
      {step.node?.role && <p className="panel-role">{step.node.role}</p>}
      <How how={explanation?.how ?? null} />
      <Reasons reasons={stepReasons(flow, model, stepId)} />
      {step.node ? (
        <NodeSections {...props} step={step} node={step.node} explanation={explanation} />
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

/** R255: the code column is this wide or wider when before and after stand side by side. */
const SPLIT_FROM = 720;

/** R257: the code of a step that is folded below what was edited in it. It is not read before it is opened. */
function FoldedCode({ label, startsOpen, children }: { label: string; startsOpen: boolean; children: ReactNode }) {
  const [isOpen, setOpen] = useState(startsOpen);
  return (
    <details className="code-fold" open={isOpen} onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>{label}<Icon name="chevron" /></summary>
      {isOpen && children}
    </details>
  );
}

function NodeSections(props: PanelProps & { step: FlowGraphStep; node: FlowGraphNode; explanation: StepExplanation | null }) {
  const [column, wide] = useWide(SPLIT_FROM);
  const { flow, model, repoName, codeStatus, sessionView, onRetrySessionView, readSnippet, onSelect, full, step, node, explanation } = props;
  const view = sessionView?.kind === "ok" ? sessionView.value : null;
  const causes = flow.debug?.causes.filter((c) => c.stepId === step.id) ?? [];
  // A guessed activity is no sign that its edit belongs here.
  const matchedSeqs = flow.activities.filter((a) => a.stepId === step.id && a.verdict === "match").map((a) => a.seq);
  const edits = view ? editsForStep({ step, causes, view, matchedSeqs, codeBasis: flow.codeBasis }) : [];
  const next = stepsAfter(flow, model, step.id);
  const notes = notesOf(node, explanation);
  const onNext = (stepId: number): void => onSelect({ kind: "step", stepId });
  const code = stepCode(node, notes, causes, next, codeStatus);
  const block = code && <CodeBlock {...code} whole={full} readSnippet={readSnippet} onNext={onNext} />;
  const hasLines = code !== null || edits.some(({ edit }) => marksAfterEdit([], { edit, node, notes, codeBasis: flow.codeBasis }).some((m) => isInHunks(edit.hunks ?? [], m.line)));
  const showsEdit = edits.some(({ edit, main }) => main.length > 0 && isSameFile(edit, node));
  return (
    <>
      <div className="panel-code" ref={column}>
        {flow.debug?.errorStepId === step.id && <ErrorBox debug={flow.debug} model={model} onSelect={onSelect} />}
        <StepEdits
          model={model}
          repoName={repoName}
          onRetrySessionView={onRetrySessionView}
          node={node}
          notes={notes}
          causes={causes}
          edits={edits}
          next={next}
          onNext={onNext}
          codeBasis={flow.codeBasis}
          wide={wide}
          view={view}
          sessionView={sessionView}
        />
        {block && showsEdit ? (
          <FoldedCode label={full ? "파일 전체 보기" : "이 단계의 코드 보기"} startsOpen={code.marks.some((m) => m.kind === "cause")}>{block}</FoldedCode>
        ) : (
          <Section title="코드">{block ?? (!node.verdict.confirmed && <p>{REASON_LABELS[node.verdict.reason]}</p>)}</Section>
        )}
      </div>
      <div className="panel-more">
        {explanation && <Sources {...props} explanation={explanation} stepId={step.id} lane={node.repoKey} />}
        <StepsAfter {...props} steps={next} lane={node.repoKey} />
        <StepsBefore {...props} stepId={step.id} />
        <Values node={node} />
        <SeenBy {...props} stepId={step.id} />
        <Unchecked node={node} explanation={explanation} next={next} hasLines={hasLines} />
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
      <MetaRow className="error-facts" items={[symptom.count !== undefined && `${symptom.count}회`, symptom.source, symptom.requestPath]} />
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
    <div className="panel-values">
      {groups.map(({ title, values }) => (
        <Section key={title} title={title}>
          <Chips values={values} />
        </Section>
      ))}
    </div>
  );
}

/** What an explanation says beside its notes on the lines. */
const saysMore = (explanation: StepExplanation | null): boolean => explanation !== null && (explanation.how !== null || explanation.sources.length + explanation.missing.length > 0);

/** R280, R483: said once, at the end of the panel, of everything in it that nobody checked. `hasLines`: there is code, or a line of a diff, that the notes stand at. */
function Unchecked({ node, explanation, next, hasLines }: { node: FlowGraphNode; explanation: StepExplanation | null; next: NextStep[]; hasLines: boolean }) {
  const { role, inputs, outputs } = node;
  const hasTexts = role !== null || saysMore(explanation) || (hasLines && notesOf(node, explanation).length > 0) || next.some((n) => n.why !== null);
  const hasValues = inputs.length > 0 || outputs.length > 0;
  if (!hasTexts && !hasValues) return null;
  const what = !hasTexts ? "입력과 출력은 분석기가 적은 값이며" : hasValues ? "역할과 설명, 입력과 출력은 분석기가 적은 글이며" : "역할과 설명은 분석기가 적은 글이며";
  return <p className="panel-note">{what} 코드와 대조하지 않았습니다.</p>;
}
