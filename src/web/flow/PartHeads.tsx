// The titles of the parts of a flow, and the buttons that go to a part that is out of sight (2-13 R439~R444).
import { useLayoutEffect, useState, type RefObject } from "react";
import { useViewport } from "@xyflow/react";
import { NODE_KIND_LABELS } from "../../shared/labels";
import type { Size } from "./camera";
import { Icon } from "./icons";
import type { LayoutPart } from "./layout";
import { DETACHED_TITLE, edgeParts, moreEntries, PART_HEAD, TITLE_START, titleHeight, titleText } from "./parts";

/** R439: the words of a title. */
export function PartTitle({ title }: { title: LayoutPart["title"] }) {
  if (!title) return <span className="part-name">{DETACHED_TITLE}</span>;
  return (
    <>
      <span className="part-note">{TITLE_START}</span>
      <span className={title.kind ? "part-name is-code" : "part-name"}>{title.name}</span>
      {title.kind && <span className="part-note">{NODE_KIND_LABELS[title.kind]}</span>}
      {title.more > 0 && <span className="part-note is-more">{moreEntries(title.more)}</span>}
    </>
  );
}

/** R440: they stay at the left edge like the names of the lanes and end where the first lane of their part begins. */
export function PartTitles({ parts }: { parts: LayoutPart[] }) {
  const { y, zoom } = useViewport();
  const height = titleHeight(zoom);
  return parts.map((p) => (
    <div key={p.first} className="part-head" style={{ transform: `translateY(${(p.y + PART_HEAD) * zoom + y - height}px)`, height }}><PartTitle title={p.title} /></div>
  ));
}

const SIDES = { above: "위 묶음으로 가기: ", below: "아래 묶음으로 가기: " };

export interface PartJumpsProps {
  parts: LayoutPart[];
  canvas: RefObject<HTMLDivElement | null>;
  onShow: (index: number) => void;
}

/**
 * R443, R444. The size of the canvas is watched here and not in the camera: a panel that is dragged would otherwise draw
 * the whole diagram again at every step.
 */
export function PartJumps({ parts, canvas, onShow }: PartJumpsProps) {
  const viewport = useViewport();
  const [size, setSize] = useState<Size>({ width: 0, height: 0 });
  useLayoutEffect(() => {
    const el = canvas.current!;
    const observer = new ResizeObserver(() => setSize({ width: el.clientWidth, height: el.clientHeight }));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  return <JumpButtons parts={parts} {...edgeParts(parts, viewport, size)} onShow={onShow} />;
}

type Side = keyof typeof SIDES;
type Edges = Record<Side, number | null>;
/** A button and the part it leads to. */
interface Jump {
  side: Side;
  index: number;
}

/** R444: the buttons to draw, the one above first. The one with the focus stays when the view has moved so that nobody needs it: the focus would be lost with it. */
export function jumpsOf(edges: Edges, focused: Jump | null, count: number): Jump[] {
  return (["above", "below"] as const).flatMap((side) => {
    const index = edges[side] ?? (focused?.side === side ? focused.index : null);
    return index === null || index >= count ? [] : [{ side, index }];
  });
}

export function JumpButtons({ parts, above, below, onShow }: { parts: LayoutPart[]; onShow: PartJumpsProps["onShow"] } & Edges) {
  /** The button with the focus and the part it led to last. */
  const [focused, setFocused] = useState<Jump | null>(null);
  const jumps = jumpsOf({ above, below }, focused, parts.length);
  const now = jumps.find((j) => j.side === focused?.side);
  if (focused && now && now.index !== focused.index) setFocused(now);
  return jumps.map(({ side, index }) => {
    const part = parts[index]!;
    const name = SIDES[side] + titleText(part.title);
    return (
      <button key={side} type="button" className={`flow-button part-jump is-${side}`} aria-label={name} title={name} onClick={() => onShow(index)} onFocus={() => setFocused({ side, index })} onBlur={() => setFocused(null)}>
        <Icon name="chevron" />
        <PartTitle title={part.title} />
      </button>
    );
  });
}
