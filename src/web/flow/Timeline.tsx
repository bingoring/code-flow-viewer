// What the session did for this flow (2-5 R152, R156, R164): the symptom and then every activity, left to right.
import { useMemo, useRef, type FocusEvent } from "react";
import type { FlowActivityDetail, FlowGraph, SessionViewResponse } from "../../shared/api";
import { ACTIVITY_KIND_LABELS } from "../../shared/labels";
import { NO_TIME } from "../../shared/noTime";
import { failedAtOf, type JsonOutcome } from "../api";
import { HiddenComma } from "../MetaRow";
import { ReadFailed } from "../ReadFailed";
import type { Selection } from "./FlowScreen";
import { Icon } from "./icons";
import type { TimelineItem } from "./model";
import { SESSION_FAILED_TEXT } from "./PanelParts";
import { RetryButton } from "./RetryButton";

export interface TimelineProps {
  /** Gives the symptom and the names of the steps. */
  flow: FlowGraph;
  items: TimelineItem[];
  /** The times, the results and what is not shown here. Null until it comes. */
  sessionView: JsonOutcome<SessionViewResponse> | null;
  onRetrySessionView: () => void;
  selection: Selection | null;
  /** With the data-key of the item that was pressed (R164). */
  onSelect: (selection: Selection, openerKey: string) => void;
  /** Whether the panel lies on it (R244). */
  covered?: boolean;
}

export const TIMELINE_TITLE_ID = "timeline-title";

/** R156: what a press on an activity selects: its step, matched or guessed, or itself without one. */
export function selectionOf({ stepId, seq }: Pick<TimelineItem, "stepId" | "seq">): Selection {
  return stepId === null ? { kind: "activity", seq } : { kind: "step", stepId };
}

/**
 * R152: the clock time of each item by its seq, with the date in front where the day is not that of the item before.
 * An item whose time is not known has no entry. The time zone is the browser's unless given.
 */
export function timeLabels(items: Pick<TimelineItem, "seq">[], details: Pick<FlowActivityDetail, "seq" | "at">[], timeZone?: string): Map<number, string> {
  const clock = new Intl.DateTimeFormat("ko-KR", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone });
  const date = new Intl.DateTimeFormat("ko-KR", { month: "long", day: "numeric", timeZone });
  const times = new Map(details.filter((d) => d.at !== NO_TIME).map((d) => [d.seq, new Date(d.at)]));
  const labels = new Map<number, string>();
  let before: string | null = null;
  for (const { seq } of items) {
    const at = times.get(seq);
    if (!at || Number.isNaN(at.getTime())) continue;
    const day = date.format(at);
    labels.set(seq, before === null || day === before ? clock.format(at) : `${day} ${clock.format(at)}`);
    before = day;
  }
  return labels;
}

/** R152: the circle of an activity; dashed when its step is a guess. */
export function Dot({ number, guess }: { number: number; guess: boolean }) {
  return <span className={guess ? "dot is-guess" : "dot"}>{number}</span>;
}

/** R164: Tab leaves an item that is cut by the edge where it is. Only for the keyboard: a pressed item stays under the pointer. */
function showFocused({ target }: FocusEvent<HTMLElement>): void {
  if (target.matches(":focus-visible")) target.scrollIntoView({ block: "nearest", inline: "nearest" });
}

export function Timeline({ flow, items, sessionView, onRetrySessionView, selection, onSelect, covered = false }: TimelineProps) {
  const title = useRef<HTMLHeadingElement>(null);
  const view = sessionView?.kind === "ok" ? sessionView.value : null;
  const failed = sessionView !== null && view === null;
  const details = view?.activities;
  const times = useMemo(() => timeLabels(items, details ?? []), [items, details]);
  const detailOf = useMemo(() => new Map(details?.map((d) => [d.seq, d])), [details]);
  const steps = useMemo(() => new Map(flow.steps.map((s) => [s.id, s])), [flow]);
  const nameOf = (stepId: number): string => {
    const step = steps.get(stepId)!;
    return step.node?.name ?? step.group!.name;
  };
  const selectedStepId = selection?.kind === "step" ? selection.stepId : null;
  // A group stands for its steps too, as its card shows their numbers.
  const selectedSteps = new Set(flow.steps.filter((s) => s.id === selectedStepId || s.child?.groupStepId === selectedStepId).map((s) => s.id));
  const selectedSeq = selection?.kind === "activity" ? selection.seq : null;
  const { debug } = flow;

  const onRetry = (): void => {
    // The button disappears; keep keyboard focus on an element that stays.
    title.current?.focus();
    onRetrySessionView();
  };

  return (
    <section className="timeline" inert={covered} aria-labelledby={TIMELINE_TITLE_ID}>
      <div className="timeline-head">
        <h2 className="timeline-title" id={TIMELINE_TITLE_ID} ref={title} tabIndex={-1}>세션이 한 일</h2>
        {view !== null && view.otherActivities > 0 && <p>이 흐름과 이어지지 않은 작업 {view.otherActivities}개</p>}
        {view !== null && view.unmappedEdits > 0 && <p>이 분석에 쓰지 않은 폴더의 수정 {view.unmappedEdits}개는 보이지 않음</p>}
        {/* R130: without it a failed activity looks like one that worked. Always there, so that a screen reader announces the text. */}
        <p className="problem" role="status">{failed && <ReadFailed text={SESSION_FAILED_TEXT} at={failedAtOf(sessionView)} />}</p>
        {failed && <RetryButton what="세션 기록" onRetry={onRetry} />}
      </div>
      {(debug || items.length > 0) && (
        <ol className="timeline-items" onFocus={showFocused}>
          {debug && (
            <li>
              <button type="button" className="activity" data-key="symptom" aria-pressed={selectedSteps.has(debug.errorStepId)} onClick={() => onSelect({ kind: "step", stepId: debug.errorStepId }, "symptom")}>
                <span className="dot is-error"><Icon name="error" /></span>
                <span className="activity-name">{debug.symptom.errorType}</span>
                <span className="activity-meta">
                  {debug.symptom.count !== undefined && <><span>{debug.symptom.count}회</span><HiddenComma /></>}
                  <span className="may-cut">{debug.symptom.source}</span>
                </span>
              </button>
            </li>
          )}
          {items.map((item) => {
            const detail = detailOf.get(item.seq);
            const time = times.get(item.seq);
            const key = `activity:${item.seq}`;
            return (
              <li key={item.seq}>
                <button
                  type="button"
                  className="activity"
                  data-key={key}
                  aria-pressed={item.seq === selectedSeq || (item.stepId !== null && selectedSteps.has(item.stepId))}
                  onClick={() => onSelect(selectionOf(item), key)}
                >
                  <Dot number={item.number} guess={item.match === "guess"} />
                  <span className="activity-name">{item.summary}</span>
                  <span className="activity-meta">
                    <span><Icon name={item.kind} />{ACTIVITY_KIND_LABELS[item.kind]}{detail?.result === "error" && " 실패"}</span><HiddenComma />
                    {time && <><span><time dateTime={detail!.at}>{time}</time></span><HiddenComma /></>}
                    {item.match === "guess" && <><span>추정</span><HiddenComma /></>}
                    {item.stepId === null ? <span>단계 없음</span> : <span className="may-cut">{nameOf(item.stepId)}</span>}
                  </span>
                </button>
              </li>
            );
          })}
        </ol>
      )}
      {items.length === 0 && <p className="timeline-empty">이 흐름과 이어진 세션 작업이 없습니다.</p>}
    </section>
  );
}
