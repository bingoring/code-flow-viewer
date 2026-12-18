// R228, WCAG 2.4.3: when a change of the settings takes away the control that had the focus (a retry button that goes, a
// select that goes, a confirm that changes or closes, a card that is deleted), the focus goes to the nearest heading
// around that control that is still drawn: the confirm's h4, the card's h3, the section's h2, else the screen's h1. The
// choice is pure; the hook only records where the focus was and applies the choice after a change.
import { createContext, createElement, useCallback, useContext, useLayoutEffect, useRef, type FocusEvent, type ReactNode, type RefObject } from "react";
import { focusFell } from "../focusLoss";

/** What the choice needs of an element (an HTMLElement is one). */
export interface FocusNode {
  readonly isConnected: boolean;
  focus(): void;
  closest(selector: string): FocusNode | null;
  querySelector(selector: string): FocusNode | null;
}

/** The containers of the settings that a control can be in, innermost first, each with its heading. */
const AROUND: readonly (readonly [container: string, heading: string])[] = [
  [".confirm", "h4"],
  [".ws", "h3"],
  [".set-sec", "h2"],
];

/** The headings around an element, innermost first (the element itself when it is one of them). */
export function anchorsAround(el: FocusNode): FocusNode[] {
  return AROUND.flatMap(([container, heading]) => {
    const found = el.closest(container)?.querySelector(heading) ?? null;
    return found !== null ? [found] : [];
  });
}

/** The nearest heading still drawn, else the screen's h1. */
export function fallbackOf<T extends Pick<FocusNode, "isConnected">>(anchors: readonly T[], h1: T | null): T | null {
  return anchors.find((a) => a.isConnected) ?? h1;
}

/**
 * R228: after a blur. A control the user left while it is still drawn (a click on a blank place) is forgotten, so that
 * its going later calls no focus back. One taken away while it had the focus is kept for the check, and so is one still
 * the page's focus (`active`): the window lost the focus, and the user comes back to it.
 */
export function keptAfterBlur<L extends { el: Pick<FocusNode, "isConnected"> }>(last: L | null, blurred: Pick<FocusNode, "isConnected">, active: unknown): L | null {
  return last !== null && last.el === blurred && blurred.isConnected && active !== blurred ? null : last;
}

/**
 * R214: the heading of a workspace just registered takes the focus when its card is drawn. `after`: the reads started
 * before the registration; a read started after it (`applied` greater) that came without the card drops the wish, so
 * that a later read does not take the focus from wherever the user went.
 */
export function registerFocusStep(pending: { id: number; after: number } | null, now: { drawn: boolean; applied: number }): "focus" | "drop" | "wait" {
  if (pending === null) return "wait";
  if (now.drawn) return "focus";
  return now.applied > pending.after ? "drop" : "wait";
}

interface Keeper {
  onFocus(e: FocusEvent<HTMLElement>): void;
  onBlur(e: FocusEvent<HTMLElement>): void;
  /** After a change: gives the focus to the nearest heading when the control that had it went. */
  check(): void;
}

const KeeperContext = createContext<Keeper | null>(null);

/** The screen's keeper: put `onFocus` and `onBlur` on its main and give `keeper` to its parts (FocusKeeper). */
export function useFocusKeeper(h1: RefObject<HTMLElement | null>): Keeper {
  const last = useRef<{ el: HTMLElement; anchors: FocusNode[] } | null>(null);
  const onFocus = useCallback((e: FocusEvent<HTMLElement>) => {
    const el = e.target;
    // The headings found are HTML elements (h2, h3, h4), which can take the focus.
    last.current = { el, anchors: anchorsAround(el as unknown as FocusNode) };
  }, []);
  const onBlur = useCallback((e: FocusEvent<HTMLElement>) => {
    const el = e.target;
    // Once the blur settles: some browsers blur a control as it is taken away, which is connected until then.
    queueMicrotask(() => {
      last.current = keptAfterBlur(last.current, el, document.activeElement);
    });
  }, []);
  const check = useCallback(() => {
    const was = last.current;
    if (was === null || was.el.isConnected || !focusFell()) return;
    last.current = null;
    fallbackOf(was.anchors, h1.current)?.focus();
  }, [h1]);
  // One object for the life of the screen, so that its parts do not draw again because of it.
  const keeper = useRef<Keeper>({ onFocus, onBlur, check });
  return keeper.current;
}

export function FocusKeeper({ keeper, children }: { keeper: Keeper; children?: ReactNode }) {
  return createElement(KeeperContext.Provider, { value: keeper }, children);
}

/** A part whose own change can take a control away checks after each of its drawings (the screen checks after its own). */
export function useKeepFocus(): void {
  const keeper = useContext(KeeperContext);
  useLayoutEffect(() => keeper?.check());
}
