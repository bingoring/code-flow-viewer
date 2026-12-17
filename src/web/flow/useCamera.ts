// Moves the view of the flow diagram (2-5 R163, R167). The numbers come from camera.ts; this decides when to move.
import { useEffect, useLayoutEffect, useRef, useState, type FocusEvent, type RefObject } from "react";
import { useReactFlow } from "@xyflow/react";
import { revealViewport, startViewport, type Size, type Viewport } from "./camera";
import type { Selection } from "./FlowScreen";
import { childBox, MARK_SIZE, markPoint, type Box, type FlowLayout } from "./layout";
import type { FlowModel } from "./model";

type Rect = Pick<Box, "x" | "y" | "width" | "height">;

/** What is drawn. */
export interface Scene {
  model: FlowModel;
  layout: FlowLayout;
  openGroups: ReadonlySet<number>;
}

const MOVE_MS = 150;

/** R163: the box of what is selected, in flow coordinates: a card, the line of a child step or the mark of a link. Null when it is not on the canvas. */
export function selectionBox(selection: Selection, { model, layout, openGroups }: Scene): Rect | null {
  if (selection.kind === "activity") return null;
  if (selection.kind === "wire") {
    const route = layout.routes.find((r) => `${r.from}>${r.to}` === selection.wireId);
    if (!route) return null;
    const [x, y] = markPoint(layout, route);
    return { x: x - MARK_SIZE / 2, y: y - MARK_SIZE / 2, width: MARK_SIZE, height: MARK_SIZE };
  }
  const cardId = model.cardOf.get(selection.stepId);
  const box = cardId === undefined ? undefined : layout.boxes.get(cardId);
  if (cardId === undefined || !box) return null;
  if (cardId === selection.stepId || !openGroups.has(cardId)) return box;
  return childBox(box, model.cards.find((c) => c.id === cardId)!.children.findIndex((c) => c.id === selection.stepId));
}

/** What a focusable element of the canvas stands for, from its data-key: `card:<id>`, `child:<id>` or `wire:<id>`. */
export function focusTarget(key: string): Selection {
  const id = key.slice(key.indexOf(":") + 1);
  return key.startsWith("wire:") ? { kind: "wire", wireId: id } : { kind: "step", stepId: Number(id) };
}

/** R163: where a flow opens: the error step, or the first card without one, inside the margins. */
export function firstView(scene: Scene, size: Size): Viewport {
  const { model, layout } = scene;
  const drawn = model.cards.filter((c) => layout.boxes.has(c.id));
  const card = drawn.find((c) => c.error) ?? drawn[0]!;
  const start = startViewport(layout.bounds, layout.boxes.get(card.id)!, size);
  const step = card.children.find((c) => c.error) ?? card;
  return revealViewport(selectionBox({ kind: "step", stepId: step.id }, scene)!, start, size) ?? start;
}

const sizeOf = (el: HTMLElement): Size => ({ width: el.clientWidth, height: el.clientHeight });

/**
 * R163. `start` is null until the canvas is in the page and has a size; the diagram is drawn from then on, so its first
 * frame is already in place. After that the view moves only for an event: another selection, a toggle that shows new
 * cards, a change of the selected box (its group opens), a new size, or focus. New card contents alone, such as the code
 * status that comes later, move nothing.
 */
export function useCamera(canvas: RefObject<HTMLDivElement | null>, scene: Scene, selection: Selection | null) {
  const flow = useReactFlow();
  const [start, setStart] = useState<Viewport | null>(null);
  const { model, layout } = scene;
  const box = selection && selectionBox(selection, scene);

  const reveal = (target: Rect | null, instantly: boolean): void => {
    const next = target && revealViewport(target, flow.getViewport(), sizeOf(canvas.current!));
    if (!next) return;
    const still = instantly || matchMedia("(prefers-reduced-motion: reduce)").matches;
    void flow.setViewport(next, still ? undefined : { duration: MOVE_MS, interpolate: "linear" });
  };

  useLayoutEffect(() => setStart(firstView(scene, sizeOf(canvas.current!))), []);

  const last = useRef({ selection, box, layout });
  useEffect(() => {
    const before = last.current;
    last.current = { selection, box, layout };
    const shown = model.cards.find((c) => layout.boxes.has(c.id) && !before.layout.boxes.has(c.id));
    const byKeyboard = document.activeElement?.matches(":focus-visible") ?? false;
    if (selection !== before.selection) reveal(box, byKeyboard);
    else if (shown) reveal(layout.boxes.get(shown.id)!, byKeyboard);
    else if (!isSameBox(box, before.box)) reveal(box, byKeyboard);
  }, [selection, layout]);

  const onResize = useRef<() => void>(() => {});
  useEffect(() => {
    onResize.current = () => reveal(box, false);
  });
  useEffect(() => {
    const observer = new ResizeObserver(() => onResize.current());
    observer.observe(canvas.current!);
    return () => observer.disconnect();
  }, []);

  const onFocus = (e: FocusEvent<HTMLElement>): void => {
    const key = e.target.closest<HTMLElement>("[data-key]")?.dataset.key;
    if (key && e.target.matches(":focus-visible")) reveal(selectionBox(focusTarget(key), scene), true);
  };

  return { start, onFocus };
}

function isSameBox(a: Rect | null, b: Rect | null): boolean {
  return a === b || (a !== null && b !== null && a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height);
}
