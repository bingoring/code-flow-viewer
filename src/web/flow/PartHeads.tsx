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
      {title.more > 0 && <span className="part-note">{moreEntries(title.more)}</span>}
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

export function JumpButtons({ parts, above, below, onShow }: { parts: LayoutPart[]; above: number | null; below: number | null; onShow: PartJumpsProps["onShow"] }) {
  /** The button with the focus and the part it leads to. It stays when the view has moved so that nobody needs it: the focus would be lost with it. */
  const [focused, setFocused] = useState<{ side: keyof typeof SIDES; index: number } | null>(null);
  const now = focused && { above, below }[focused.side];
  if (focused && now !== null && now !== focused.index) setFocused({ ...focused, index: now });
  return (["above", "below"] as const).map((side) => {
    const index = { above, below }[side] ?? (focused?.side === side ? focused.index : null);
    const part = index === null ? undefined : parts[index];
    if (index === null || !part) return null;
    const name = SIDES[side] + titleText(part.title);
    return (
      <button key={side} type="button" className={`flow-button part-jump is-${side}`} aria-label={name} title={name} onClick={() => onShow(index)} onFocus={() => setFocused({ side, index })} onBlur={() => setFocused(null)}>
        <Icon name="chevron" />
        <PartTitle title={part.title} />
      </button>
    );
  });
}
