// Moves the view of the flow diagram (2-5 R163, R167). The numbers come from camera.ts; this decides when to move.
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type FocusEvent, type RefObject } from "react";
import { useReactFlow } from "@xyflow/react";
import { isInView, revealViewport, startViewport, type Rect, type Size, type Viewport } from "./camera";
import type { Selection } from "./FlowScreen";
import { childBox, MARK_SIZE, markPoint, wireIdOf, type Box, type FlowLayout, type LayoutPart } from "./layout";
import type { FlowModel } from "./model";
import { broughtIn, cardsInOrder, headRect, partView, showClear } from "./parts";

/** What is drawn. */
export interface Scene {
  model: FlowModel;
  layout: FlowLayout;
  openGroups: ReadonlySet<number>;
}

const MOVE_MS = 150;

/** R163: the box of what is selected, in flow coordinates: a card, the line of a child step, the mark of a link or the card of a trigger. Null when it is not on the canvas. */
export function selectionBox(selection: Selection, { model, layout, openGroups }: Scene): Rect | null {
  if (selection.kind === "activity") return null;
  if (selection.kind === "wire") {
    const route = layout.routes.find((r) => wireIdOf(r) === selection.wireId);
    if (!route) return null;
    const [x, y] = markPoint(layout, route);
    return { x: x - MARK_SIZE / 2, y: y - MARK_SIZE / 2, width: MARK_SIZE, height: MARK_SIZE };
  }
  if (selection.kind === "trigger") return layout.boxes.get(model.triggers.find((t) => t.stepId === selection.stepId)!.id) ?? null;
  const cardId = model.cardOf.get(selection.stepId);
  const box = cardId === undefined ? undefined : layout.boxes.get(cardId);
  if (cardId === undefined || !box) return null;
  if (cardId === selection.stepId || !openGroups.has(cardId)) return box;
  return childBox(box, model.cards.find((c) => c.id === cardId)!.children.findIndex((c) => c.id === selection.stepId));
}

/** What a focusable element of the canvas stands for, from its data-key: `card:<id>`, `child:<id>`, `trigger:<step id>` or `wire:<id>`. */
export function focusTarget(key: string): Selection {
  const id = key.slice(key.indexOf(":") + 1);
  if (key.startsWith("wire:")) return { kind: "wire", wireId: id };
  return { kind: key.startsWith("trigger:") ? "trigger" : "step", stepId: Number(id) };
}

/** R163: what there is to see first: the error step, or the first card without one, with the card it is in and the index of its part. */
function mainStep(scene: Scene): { card: Box; step: Rect; part: number } {
  const { model, layout } = scene;
  const drawn = cardsInOrder(model, layout);
  const card = drawn.find((c) => c.error) ?? drawn[0]!;
  const step = card.children.find((c) => c.error) ?? card;
  return { card: layout.boxes.get(card.id)!, step: selectionBox({ kind: "step", stepId: step.id }, scene)!, part: layout.parts.findIndex((p) => p.cards.includes(card.id)) };
}

/**
 * The view after each of the boxes has come inside the margins, one after the other, and before the last one the title of
 * the part `head` (-1 for none): without room for all the last box is. That one also keeps clear of the buttons that go
 * to other parts (2-13 R443).
 */
function showing(boxes: Rect[], now: Viewport, size: Size, parts: LayoutPart[], head: number): Viewport {
  const last = boxes.at(-1)!;
  const before = [...boxes.slice(0, -1), ...(head < 0 ? [] : [headRect(parts, head, last, now.zoom, size)])];
  return showClear(parts, last, before.reduce((view, box) => revealViewport(box, view, size) ?? view, now), size, head);
}

/** R163, R441: where a flow opens: its main step inside the margins, with the title of its part if there is one and room for it. */
export function firstView(scene: Scene, size: Size): Viewport {
  const { card, step, part } = mainStep(scene);
  const { bounds, parts } = scene.layout;
  const start = startViewport(bounds, card, size, parts.length > 0);
  return showing([step], start, size, parts, part);
}

const isEmpty = (size: Size): boolean => size.width === 0 || size.height === 0;

/**
 * R163: the view that shows the boxes, with the title of the part `head`; without room for all of them it is the last box that is inside. When they are inside
 * right now this is `now` and not "no move": a slide to somewhere else may be running, and it has to stop here before it
 * carries them out. Null for a canvas without a size.
 */
export function viewShowing(boxes: Rect[], now: Viewport, size: Size, parts: LayoutPart[], head = -1): Viewport | null {
  return isEmpty(size) ? null : showing(boxes, now, size, parts, head);
}

/** What decides about the view when the canvas gets another size. */
export interface Look {
  scene: Scene;
  selection: Selection | null;
  /** The data-key of the element with the keyboard focus, when it is on the canvas. */
  focusKey: string | null;
  /** Whether the user has moved the view, selected, focused or opened something or brought cards in with a toggle since the flow opened. */
  acted: boolean;
  /** Null as long as nothing is drawn, for want of a size. */
  now: Viewport | null;
}

/**
 * R163: the view after the canvas got the size `size`, or null to leave it. Until the user acts this is the first view
 * again; afterwards the focused element stays inside (WCAG 2.4.11), or without one what is selected. A selected activity
 * is nowhere on the canvas: the main step stands for it when no card at all is left in view.
 */
export function viewAfterResize({ scene, selection, focusKey, acted, now }: Look, size: Size): Viewport | null {
  if (isEmpty(size)) return null;
  if (now === null || !acted) return firstView(scene, size);
  const target = focusKey === null ? selection : focusTarget(focusKey);
  if (!target) return null;
  const isCardInView = (): boolean => [...scene.layout.boxes.values()].some((b) => isInView(b, now, size));
  const box = selectionBox(target, scene) ?? (isCardInView() ? null : mainStep(scene).step);
  return box && viewShowing([box], now, size, scene.layout.parts);
}

const sizeOf = (el: HTMLElement): Size => ({ width: el.clientWidth, height: el.clientHeight });

/** The data-key of the element with the keyboard focus, when it is inside `canvas`. */
function focusedKey(canvas: HTMLElement): string | null {
  const el = document.activeElement;
  return el instanceof HTMLElement && canvas.contains(el) && el.matches(":focus-visible") ? (el.dataset.key ?? null) : null;
}

/** R167: what the keyboard does moves the view at once. */
const isByKeyboard = (): boolean => document.activeElement?.matches(":focus-visible") ?? false;

/**
 * R163. `start` is null until the canvas has a size; the diagram is drawn from then on, so its first frame is already in
 * place. After that the view moves only for an event: another selection, a toggle that shows new cards, a change of the
 * selected box (its group opens), a new size, or focus. New card contents alone, such as the code status that comes
 * later, move nothing. While the canvas is `held` (the panel is dragged or lies on it, R243, R244) a new size moves
 * nothing either; that is made up for once when it is let go.
 */
export function useCamera(canvas: RefObject<HTMLDivElement | null>, scene: Scene, selection: Selection | null, held: boolean) {
  const flow = useReactFlow();
  const [start, setStart] = useState<Viewport | null>(null);
  const acted = useRef(false);
  const { model, layout, openGroups } = scene;
  const box = selection && selectionBox(selection, scene);

  const move = (to: Viewport, instantly: boolean): void => {
    const still = instantly || matchMedia("(prefers-reduced-motion: reduce)").matches;
    void flow.setViewport(to, still ? undefined : { duration: MOVE_MS, interpolate: "linear" });
  };
  const reveal = (targets: (Rect | null)[], instantly: boolean, head?: number): void => {
    const boxes = targets.filter((t) => t !== null);
    const now = flow.getViewport();
    const to = boxes.length === 0 ? null : viewShowing(boxes, now, sizeOf(canvas.current!), layout.parts, head);
    if (to) move(to, instantly || to === now);
  };

  const last = useRef({ selection, box, layout, openGroups });
  useEffect(() => {
    const before = last.current;
    last.current = { selection, box, layout, openGroups };
    const shown = broughtIn(model, layout, before.layout);
    if (selection !== before.selection || openGroups !== before.openGroups || shown) acted.current = true;
    const byKeyboard = isByKeyboard();
    if (selection !== before.selection) reveal([box], byKeyboard);
    // The new cards move others: what is selected stays inside too if there is room.
    else if (shown) reveal([box, layout.boxes.get(shown.cardId)!], byKeyboard, shown.part); // R445
    else if (!isSameBox(box, before.box)) reveal([box], byKeyboard);
  }, [selection, layout]);

  const onResize = useRef<() => void>(() => {});
  const missed = useRef(false);
  useLayoutEffect(() => {
    onResize.current = () => {
      missed.current = held;
      if (held) return;
      const focusKey = focusedKey(canvas.current!);
      const now = start && flow.getViewport();
      const to = viewAfterResize({ scene, selection, focusKey, acted: acted.current, now }, sizeOf(canvas.current!));
      if (!to) return;
      if (start) move(to, isByKeyboard() || !acted.current);
      else setStart(to);
    };
  });
  useLayoutEffect(() => {
    onResize.current();
    const observer = new ResizeObserver(() => onResize.current());
    observer.observe(canvas.current!);
    return () => observer.disconnect();
  }, []);

  useLayoutEffect(() => {
    if (!held && missed.current) onResize.current();
  }, [held]);

  /** Whether the focus comes from showPart, which has placed the view already. */
  const placed = useRef(false);
  const onFocus = (e: FocusEvent<HTMLElement>): void => {
    const { key } = e.target.dataset;
    if (!key) return;
    acted.current = true;
    if (!placed.current && e.target.matches(":focus-visible")) reveal([selectionBox(focusTarget(key), scene)], true);
  };

  /** R443: goes to a part: its title at the top, and the focus on its first card. */
  const showPart = (index: number): void => {
    acted.current = true;
    const { first } = layout.parts[index]!;
    const box = selectionBox(focusTarget(first), scene)!;
    move(partView(layout.parts, index, box, flow.getViewport(), sizeOf(canvas.current!)), isByKeyboard());
    placed.current = true;
    canvas.current!.querySelector<HTMLElement>(`[data-key="${first}"]`)?.focus({ preventScroll: true });
    placed.current = false;
  };

  /** For React Flow's move events, which have no event of the browser when the camera itself moved the view. */
  const onUserMove = useCallback((e: object | null): void => {
    if (e) acted.current = true;
  }, []);

  return { start, onFocus, onUserMove, showPart };
}

function isSameBox(a: Rect | null, b: Rect | null): boolean {
  return a === b || (a !== null && b !== null && a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height);
}
