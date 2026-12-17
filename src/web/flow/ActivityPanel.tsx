// One activity of the session (2-5 R159).
import type { FlowActivityDetail } from "../../shared/api";
import { ACTIVITY_KIND_LABELS } from "../../shared/labels";
import { PanelHead, SessionProblem, type PanelProps } from "./PanelParts";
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

export function ActivityPanel({ model, sessionView, onRetrySessionView, onClose, titleRef, seq }: PanelProps & { seq: number }) {
  const { number, kind, summary } = model.timeline.find((t) => t.seq === seq)!;
  const view = sessionView?.kind === "ok" ? sessionView.value : null;
  const detail = view?.activities.find((a) => a.seq === seq);
  return (
    <>
      <PanelHead overline={`${activityWords([number])} · ${ACTIVITY_KIND_LABELS[kind]}`} title={summary} onClose={onClose} titleRef={titleRef} />
      {sessionView !== null && view === null && <SessionProblem onRetry={onRetrySessionView} />}
      {detail && (
        <>
          <dl className="panel-facts">
            <dt>시각</dt>
            <dd><time dateTime={detail.at}>{timeText(detail.at)}</time></dd>
            <dt>도구</dt>
            <dd>{detail.toolName}</dd>
            <dt>행위자</dt>
            <dd>{actorText(detail.actor)}</dd>
            <dt>결과</dt>
            <dd className={detail.result === "error" ? "problem" : undefined}>{RESULT_LABELS[detail.result]}</dd>
          </dl>
          <section>
            <h3>입력 미리보기</h3>
            <p className="panel-input">{detail.inputPreview}</p>
          </section>
        </>
      )}
    </>
  );
}
