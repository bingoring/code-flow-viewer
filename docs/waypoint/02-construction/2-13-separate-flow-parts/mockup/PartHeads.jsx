// The titles of the parts, and for the nearest part that is out of sight a button at that edge of the canvas that goes there.
import { useEffect, useRef, useState } from "react";
import { useReactFlow, useViewport } from "@xyflow/react";
import { NODE_KIND_LABELS } from "../../../../../src/shared/labels";
import { Icon } from "../../../../../src/web/flow/icons";
import { SPLIT } from "./parts.mjs";

const Title = ({ title }) =>
  title ? (
    <>
      <span className="part-from">시작</span>
      <span className={title.kind ? "part-name is-code" : "part-name"}>{title.name}</span>
      {title.kind && <span className="part-kind">{NODE_KIND_LABELS[title.kind]}</span>}
    </>
  ) : <span className="part-name">시작점에서 이어지지 않는 단계</span>;

export function PartTitles({ parts }) {
  const { y, zoom } = useViewport();
  if (SPLIT !== "head") return null;
  return parts.map((p) => <div key={p.no} className="part-head" style={{ transform: `translateY(${p.y * zoom + y}px)`, height: Math.max(28, 48 * zoom) }}><Title title={p.title} /></div>);
}

/** Room a title needs to be seen, and what stays free above a part after a jump. */
const SEEN = 40;
export function PartJumps({ parts, onMove }) {
  const { y, zoom, x } = useViewport();
  const { setViewport } = useReactFlow();
  const probe = useRef(null);
  const [height, setHeight] = useState(0);
  useEffect(() => {
    const canvas = probe.current?.closest(".flow-canvas");
    if (!canvas) return;
    const seen = new ResizeObserver(() => setHeight(canvas.clientHeight));
    seen.observe(canvas);
    return () => seen.disconnect();
  }, []);
  if (SPLIT !== "head" || parts.length < 2) return null;
  const top = (p) => p.y * zoom + y;
  const below = height === 0 ? undefined : parts.find((p) => top(p) > height - SEEN);
  const above = parts.findLast((p, i) => i < parts.length - 1 && top(parts[i + 1]) < SEEN);
  const go = (p) => () => { onMove({}); void setViewport({ x, zoom, y: 8 - p.y * zoom }, { duration: 150 }); };
  return (
    <>
      <span ref={probe} hidden />
      {above && <button type="button" className="flow-button part-jump is-above" onClick={go(above)}><Icon name="chevron" /><span className="visually-hidden">위 묶음으로 가기: </span><Title title={above.title} /></button>}
      {below && <button type="button" className="flow-button part-jump is-below" onClick={go(below)}><Icon name="chevron" /><span className="visually-hidden">아래 묶음으로 가기: </span><Title title={below.title} /></button>}
    </>
  );
}
