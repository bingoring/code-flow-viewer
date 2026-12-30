// The header of the flow screen (2-5 R130, R132, R151, R153; 2-14 R484): what went wrong, how much is confirmed and what to know first.
import type { RefObject } from "react";
import type { AnalysisDetailResponse, CodeStatusResponse, FlowGraph, FlowListItem } from "../../shared/api";
import { failedAtOf, type JsonOutcome } from "../api";
import { ReadFailed } from "../ReadFailed";
import type { FlowPart } from "./data";
import { ExplainConfirm } from "./ExplainConfirm";
import { ExplainState, type Explaining } from "./Explaining";
import { Icon } from "./icons";
import { Legend } from "./Legend";
import type { FlowModel } from "./model";
import { RetryButton, type RetryButtonProps } from "./RetryButton";
import type { ToggledScope } from "./screenState";
import { ErrorTag } from "./StepCard";

export interface FlowHeaderProps {
  flow: FlowGraph;
  /** Null while it is read again. */
  run: JsonOutcome<AnalysisDetailResponse> | null;
  model: FlowModel;
  /** Null until it comes, and while it is read again. */
  codeStatus: JsonOutcome<CodeStatusResponse> | null;
  /** Of a superseded flow: the latest flows of its session; null until they come and when they could not be read. */
  latestFlows: FlowListItem[] | null;
  explaining: Explaining;
  showOther: boolean;
  showDetached: boolean;
  onShow: (scope: ToggledScope, show: boolean) => void;
  /** Reads a part again that could not be read (R130). */
  onRetry: (part: FlowPart) => void;
  legendOpen: boolean;
  onLegendOpen: (open: boolean) => void;
  /** R244: the diagram is below the panel, and with it what the toggles and the legend are about. */
  covered?: boolean;
  headingRef?: RefObject<HTMLHeadingElement | null>;
}

const isFailed = (outcome: JsonOutcome<unknown> | null): boolean => outcome !== null && outcome.kind !== "ok";

export function FlowHeader({ flow, run, model, codeStatus, latestFlows, explaining, showOther, showDetached, onShow, onRetry, legendOpen, onLegendOpen, covered = false, headingRef }: FlowHeaderProps) {
  const texts = run?.kind === "ok" ? run.value.analysis.warnings : [];
  const warnings = texts.length > 0 && <Warnings texts={texts} />;
  const retry = (part: FlowPart) => (): void => {
    // The button disappears; keep keyboard focus on an element that stays.
    headingRef?.current?.focus();
    onRetry(part);
  };
  return (
    <header className="flow-header">
      <div className="flow-heading">
        {/* R174: the way back, above the title (as on the progress screen). */}
        <a className="crumb" href="#/">세션 목록</a>
        <h1 className="flow-title" ref={headingRef} tabIndex={-1}>{flow.title}</h1>
        {flow.debug && <p className="flow-symptom"><ErrorTag>{flow.debug.symptom.errorType}</ErrorTag> {flow.debug.symptom.message}</p>}
      </div>
      <div className="flow-facts">
        <span className="flow-ratio"><strong>{model.ratio.confirmed}/{model.ratio.counted}</strong> 단계 확인됨</span>
        <ScopeToggle scope="other" label="다른 진입 경로" count={model.otherEntries} show={showOther} model={model} onShow={onShow} covered={covered} />
        <ScopeToggle scope="detached" label="떨어진 단계" count={model.detachedSteps} show={showDetached} model={model} onShow={onShow} covered={covered} />
        <PartNote text={isFailed(run) ? "실행 정보를 불러오지 못함" : null} read={run} what="실행 정보" onRetry={retry("run")} />
        <PartNote text={codeNote(codeStatus)} read={codeStatus} what="코드가 바뀌었는지 확인" onRetry={retry("codeStatus")} />
        <ExplainState explaining={explaining} onRetry={retry("explanations")} />
        {!covered && <Legend open={legendOpen} onOpen={onLegendOpen} />}
      </div>
      {explaining.isOpen && (
        <ExplainConfirm
          flowId={flow.id}
          runId={flow.runId}
          onBusy={explaining.onBusy}
          onClose={explaining.onToggle}
          onStarted={explaining.onStarted}
          onFocus={explaining.onFocus}
          onBlur={explaining.onBlur}
          onDrawn={explaining.onDrawn}
        />
      )}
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

/** R130: what the header says about a part of the flow, with a way to read it again when it failed. */
function PartNote({ text, read, what, onRetry }: { text: string | null; read: JsonOutcome<unknown> | null } & RetryButtonProps) {
  return (
    <span className="flow-part">
      {/* Always there, so that a screen reader announces the text that comes into it later. The button is no part of that text. */}
      <span className="flow-note" role="status">{text !== null && <ReadFailed text={text} at={failedAtOf(read)} />}</span>
      {isFailed(read) && <RetryButton what={what} onRetry={onRetry} />}
    </span>
  );
}

function codeNote(codeStatus: FlowHeaderProps["codeStatus"]): string | null {
  if (codeStatus === null) return null;
  if (codeStatus.kind !== "ok") return "코드가 바뀌었는지 확인하지 못함";
  return codeStatus.value.comparedWithDefault ? "기본 사본과 비교함" : null;
}

/** R153: shows the cards of a scope. Text when no card waits for it, as all of them are on the screen already, and when no card can be seen. */
function ScopeToggle({ scope, label, count, show, model, onShow, covered }: { scope: ToggledScope; label: string; count: number; show: boolean; covered: boolean } & Pick<FlowHeaderProps, "model" | "onShow">) {
  if (count === 0) return null;
  const text = `${label} ${count}개`;
  if (covered || !model.cards.some((c) => c.scope === scope)) return <span className="flow-note">{text}</span>;
  return <button type="button" className="flow-button" aria-pressed={show} onClick={() => onShow(scope, !show)}>{text}</button>;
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
