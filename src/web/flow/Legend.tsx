// The legend of the marks (2-5 R155). It draws them with the components and styles of the diagram and the timeline, so it
// cannot say something else than they show. Only the buttons around them are left out.
import { useEffect, useRef, type ReactNode } from "react";
import { markStyle, Wire } from "./FlowEdge";
import { isFocusFree, keepFocus, leavesLegend } from "./focus";
import { Icon } from "./icons";
import type { Point } from "./layout";
import { ErrorTag, frameOf, Mark, Numbers, Stale } from "./StepCard";
import { Dot } from "./Timeline";
import type { Tone } from "./tones";

const LINE: Point[] = [[0, 12], [64, 12]];

const ROWS: { mark: ReactNode; text: string }[] = [
  { mark: <Frame seen />, text: "세션이 본 단계" },
  { mark: <Frame />, text: "분석기가 채운 단계" },
  { mark: <Frame seen error />, text: "에러가 난 단계" },
  { mark: <Mark mark="confirmed" />, text: "코드에서 확인된 단계" },
  { mark: <Mark mark="unconfirmed" />, text: "확인 안 된 단계" },
  { mark: <span className="legend-frame"><span className="card is-outside" /></span>, text: "외부 트리거: 코드 밖에서 시작해 확인할 수 없음" },
  { mark: <Line confirmed />, text: "확인된 연결" },
  { mark: <Line />, text: "확인 안 된 연결. 누르면 이유가 나옵니다" },
  { mark: <Line confirmed tone="in" />, text: "고른 단계로 들어오는 연결. 더 앞의 연결은 덜 굵음" },
  { mark: <Line confirmed tone="out" />, text: "고른 단계에서 나가는 연결. 더 뒤의 연결은 덜 굵음" },
  { mark: <Numbers numbers={[1]} max={1} />, text: "세션이 이 단계를 본 순서" },
  { mark: <><Dot number={1} guess />추정</>, text: "단계를 추정한 작업" },
  { mark: <><Stale stale="changed" /><Stale stale="changed" symbolOnly /></>, text: "분석 뒤에 파일이 바뀜" },
  { mark: <Mark mark="detached" />, text: "시작점에서 이어지지 않음" },
];

function Frame({ seen = false, error = false }: { seen?: boolean; error?: boolean }) {
  return <span className="legend-frame"><span className={frameOf({ seen, error })}>{error && <ErrorTag>에러</ErrorTag>}</span></span>;
}

function Line({ confirmed = false, tone }: { confirmed?: boolean; tone?: Tone["side"] }) {
  return (
    <span className="legend-line">
      <svg aria-hidden="true"><Wire points={LINE} confirmed={confirmed} tone={tone && { side: tone, near: true }} /></svg>
      {!confirmed && <span className="wire-mark" style={markStyle([32, 12])}><Icon name="question" /></span>}
    </span>
  );
}

export function LegendContent() {
  return (
    <ul className="legend-rows">
      {ROWS.map(({ mark, text }) => <li key={text}><span className="legend-mark">{mark}</span><span>{text}</span></li>)}
    </ul>
  );
}

/**
 * Closed from outside with Esc, which FlowScreen listens for (R164), and here with a press anywhere else or when something
 * else gets the focus. However it closes, the focus is on its button afterwards unless the user put it on something else.
 */
export function Legend({ open, onOpen }: { open: boolean; onOpen: (open: boolean) => void }) {
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const onPress = (e: MouseEvent): void => {
      if (root.current!.contains(e.target as Element)) return;
      onOpen(false);
      keepFocus(e);
    };
    const onFocus = (e: FocusEvent): void => {
      if (leavesLegend(root.current!, e.target as Element)) onOpen(false);
    };
    document.addEventListener("mousedown", onPress, true);
    document.addEventListener("focusin", onFocus);
    return () => {
      document.removeEventListener("mousedown", onPress, true);
      document.removeEventListener("focusin", onFocus);
      // A press on the texts of the legend puts the focus on `<main>`.
      const focused = document.activeElement;
      if (isFocusFree(focused) || root.current?.contains(focused)) button.current?.focus();
    };
  }, [open, onOpen]);

  return (
    <div ref={root}>
      <button type="button" className="flow-button" ref={button} aria-expanded={open} onClick={() => onOpen(!open)}>표시 설명</button>
      {open && <div className="legend-panel"><LegendContent /></div>}
    </div>
  );
}
