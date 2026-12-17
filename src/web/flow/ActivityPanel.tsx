// One activity of the session (2-5 R159).
import type { FlowActivityDetail } from "../../shared/api";
import { ACTIVITY_KIND_LABELS } from "../../shared/labels";
import { NO_TIME } from "../../shared/noTime";
import { CardName, PanelHead, Section, SessionProblem, type PanelProps } from "./PanelParts";
import { stepOfActivity } from "./panelRows";
import { activityWords } from "./StepCard";

const RESULT_LABELS: Record<FlowActivityDetail["result"], string> = {
  ok: "성공",
  error: "실패",
  missing: "세션 기록에 결과가 없음",
};

const actorText = (actor: FlowActivityDetail["actor"]): string =>
  actor.kind === "main" ? "본 세션" : `서브에이전트(${actor.agentType ?? "세션 기록에 종류가 없음"})`;

const timeText = (at: string): string =>
  new Intl.DateTimeFormat("ko-KR", { month: "long", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(at));

export function ActivityPanel({ model, sessionView, onRetrySessionView, onSelect, onClose, titleRef, seq }: PanelProps & { seq: number }) {
  const item = model.timeline.find((t) => t.seq === seq)!;
  const { number, kind, summary, match } = item;
  const step = stepOfActivity(model, item);
  const view = sessionView?.kind === "ok" ? sessionView.value : null;
  const detail = view?.activities.find((a) => a.seq === seq);
  return (
    <>
      <PanelHead overline={`${activityWords([number])} · ${ACTIVITY_KIND_LABELS[kind]}`} title={summary} onClose={onClose} titleRef={titleRef} />
      {step && (
        <Section title="단계">
          <button type="button" className="panel-row" onClick={() => onSelect(step.target)}>
            <CardName card={step.card} />
            {match === "guess" && <span className="panel-note">추정</span>}
          </button>
        </Section>
      )}
      {view && !detail && <p>세션 기록에 이 작업이 없음</p>}
      {sessionView !== null && view === null && <SessionProblem onRetry={onRetrySessionView} />}
      {detail && (
        <>
          <dl className="panel-facts">
            <dt>시각</dt>
            <dd>{detail.at === NO_TIME ? "세션 기록에 시각이 없음" : <time dateTime={detail.at}>{timeText(detail.at)}</time>}</dd>
            <dt>도구</dt>
            <dd>{detail.toolName}</dd>
            <dt>행위자</dt>
            <dd>{actorText(detail.actor)}</dd>
            <dt>결과</dt>
            <dd className={detail.result === "error" ? "problem" : undefined}>{RESULT_LABELS[detail.result]}</dd>
          </dl>
          <Section title="입력 미리보기">
            <p className="panel-input code-name">{detail.inputPreview}</p>
          </Section>
        </>
      )}
    </>
  );
}
