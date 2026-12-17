// What the session did for this flow (2-5 R152, R156, R164): the symptom and then every activity, left to right.
import { useMemo, type FocusEvent } from "react";
import type { FlowActivityDetail, FlowGraph } from "../../shared/api";
import { ACTIVITY_KIND_LABELS } from "../../shared/labels";
import type { Selection } from "./FlowScreen";
import { Icon } from "./icons";
import type { TimelineItem } from "./model";

export interface TimelineProps {
  /** Gives the symptom and the names of the steps. */
  flow: FlowGraph;
  items: TimelineItem[];
  /** Null until the session view comes, and when it could not be read. */
  details: FlowActivityDetail[] | null;
  otherActivities: number;
  unmappedEdits: number;
  selection: Selection | null;
  onSelect: (selection: Selection) => void;
}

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
  const times = new Map(details.map((d) => [d.seq, new Date(d.at)]));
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

export function Timeline({ flow, items, details, otherActivities, unmappedEdits, selection, onSelect }: TimelineProps) {
  const times = useMemo(() => timeLabels(items, details ?? []), [items, details]);
  const detailOf = useMemo(() => new Map(details?.map((d) => [d.seq, d])), [details]);
  const steps = useMemo(() => new Map(flow.steps.map((s) => [s.id, s])), [flow]);
  const nameOf = (stepId: number): string => {
    const step = steps.get(stepId)!;
    return step.node?.name ?? step.group!.name;
  };
  const selectedStepId = selection?.kind === "step" ? selection.stepId : null;
  const selectedSeq = selection?.kind === "activity" ? selection.seq : null;
  const { debug } = flow;

  return (
    <section className="timeline" aria-labelledby="timeline-title">
      <div className="timeline-head">
        <h2 className="timeline-title" id="timeline-title" tabIndex={-1}>세션이 한 일</h2>
        {otherActivities > 0 && <p>이 흐름과 이어지지 않은 작업 {otherActivities}개</p>}
        {unmappedEdits > 0 && <p>이 분석에 쓰지 않은 폴더의 수정 {unmappedEdits}개는 보이지 않음</p>}
      </div>
      {(debug || items.length > 0) && (
        <ol className="timeline-items" onFocus={showFocused}>
          {debug && (
            <li>
              <button type="button" className="activity" data-key="symptom" aria-pressed={selectedStepId === debug.errorStepId} onClick={() => onSelect({ kind: "step", stepId: debug.errorStepId })}>
                <span className="dot is-error"><Icon name="error" /></span>
                <span className="activity-name">{debug.symptom.errorType}</span>
                <span className="activity-meta">{debug.symptom.count !== undefined && `${debug.symptom.count}회 · `}{debug.symptom.source}</span>
              </button>
            </li>
          )}
          {items.map((item) => {
            const detail = detailOf.get(item.seq);
            const time = times.get(item.seq);
            return (
              <li key={item.seq}>
                <button
                  type="button"
                  className="activity"
                  data-key={`activity:${item.seq}`}
                  aria-pressed={item.stepId === null ? item.seq === selectedSeq : item.stepId === selectedStepId}
                  onClick={() => onSelect(selectionOf(item))}
                >
                  <Dot number={item.number} guess={item.match === "guess"} />
                  <span className="activity-name">{item.summary}</span>
                  <span className="activity-meta">
                    <Icon name={item.kind} />
                    {ACTIVITY_KIND_LABELS[item.kind]}{detail?.result === "error" && " 실패"} · {time && <><time dateTime={detail!.at}>{time}</time> · </>}
                    {item.match === "guess" && "추정 · "}{item.stepId === null ? "단계 없음" : nameOf(item.stepId)}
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
