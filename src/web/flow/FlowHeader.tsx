// The header of the flow screen (2-5 R130, R132, R151, R153): what went wrong, how much is confirmed and what to know first.
import type { Ref } from "react";
import type { AnalysisRunDetail, CodeStatusResponse, FlowGraph, FlowListItem } from "../../shared/api";
import type { JsonOutcome } from "../api";
import { Icon } from "./icons";
import type { CardScope } from "./layout";
import { Legend } from "./Legend";
import type { FlowModel } from "./model";
import { ErrorTag } from "./StepCard";

export interface FlowHeaderProps {
  flow: FlowGraph;
  /** Null when it could not be read. */
  run: AnalysisRunDetail | null;
  model: FlowModel;
  /** Null until it comes. */
  codeStatus: JsonOutcome<CodeStatusResponse> | null;
  /** Of a superseded flow: the latest flows of its session; null until they come and when they could not be read. */
  latestFlows: FlowListItem[] | null;
  showOther: boolean;
  showDetached: boolean;
  onShowOther: (show: boolean) => void;
  onShowDetached: (show: boolean) => void;
  legendOpen: boolean;
  onLegendOpen: (open: boolean) => void;
  headingRef?: Ref<HTMLHeadingElement>;
}

export function FlowHeader({ flow, run, model, codeStatus, latestFlows, showOther, showDetached, onShowOther, onShowDetached, legendOpen, onLegendOpen, headingRef }: FlowHeaderProps) {
  const hasCards = (scope: CardScope): boolean => model.cards.some((c) => c.scope === scope);
  const warnings = run && run.warnings.length > 0 && <Warnings texts={run.warnings} />;
  return (
    <header className="flow-header">
      <div className="flow-heading">
        <h1 className="flow-title" ref={headingRef} tabIndex={-1}>{flow.title}</h1>
        {flow.debug && <p className="flow-symptom"><ErrorTag>{flow.debug.symptom.errorType}</ErrorTag> {flow.debug.symptom.message}</p>}
      </div>
      <div className="flow-facts">
        <span className="flow-ratio"><strong>{model.ratio.confirmed}/{model.ratio.counted}</strong> 단계 확인됨</span>
        <ScopeToggle label="다른 진입 경로" count={model.otherEntries} hasCards={hasCards("other")} show={showOther} onShow={onShowOther} />
        <ScopeToggle label="떨어진 단계" count={model.detachedSteps} hasCards={hasCards("detached")} show={showDetached} onShow={onShowDetached} />
        {run === null && <span className="flow-note">실행 정보를 불러오지 못함</span>}
        {/* Always there, so that a screen reader announces the text that comes into it later. */}
        <span className="flow-note" role="status">{codeNote(codeStatus)}</span>
        <Legend open={legendOpen} onOpen={onLegendOpen} />
      </div>
      {flow.status === "superseded" && <Superseded latestFlows={latestFlows ?? []} />}
      {flow.codeBasis === "current_fallback" ? (
        <div className="flow-band">
          <p><Icon name="warning" /><strong>세션의 수정이 이 코드에 없습니다.</strong> 지금 코드로 분석했습니다.</p>
          {warnings}
        </div>
      ) : warnings}
    </header>
  );
}

function codeNote(codeStatus: FlowHeaderProps["codeStatus"]): string | null {
  if (codeStatus === null) return null;
  if (codeStatus.kind !== "ok") return "코드가 바뀌었는지 확인하지 못함";
  return codeStatus.value.comparedWithDefault ? "기본 사본과 비교함" : null;
}

/** R153: shows the cards of a scope. Text when no card waits for it: all of them are on the screen already. */
function ScopeToggle({ label, count, hasCards, show, onShow }: { label: string; count: number; hasCards: boolean; show: boolean; onShow: (show: boolean) => void }) {
  if (count === 0) return null;
  const text = `${label} ${count}개`;
  if (!hasCards) return <span className="flow-note">{text}</span>;
  return <button type="button" className="flow-button" aria-pressed={show} onClick={() => onShow(!show)}>{text}</button>;
}

/** R132 */
function Superseded({ latestFlows }: { latestFlows: FlowListItem[] }) {
  return (
    <div className="flow-superseded">
      <p>이 세션을 다시 분석한 결과가 있습니다.</p>
      {latestFlows.length > 0 && <ul>{latestFlows.map((f) => <li key={f.id}><a href={`#/flows/${f.id}`}>{f.title}</a></li>)}</ul>}
    </div>
  );
}

/** R153: the warnings of the whole run, as they were stored. */
function Warnings({ texts }: { texts: string[] }) {
  return (
    <details className="flow-warnings">
      <summary>분석 경고 {texts.length}개</summary>
      <p>이 분석 전체의 경고입니다. 다른 흐름의 것도 들어 있습니다.</p>
      <ul>{texts.map((text, i) => <li key={i}>{text}</li>)}</ul>
    </details>
  );
}
