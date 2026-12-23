// R228, WCAG 2.4.3: when a change of a screen takes away the control that had the focus (a retry button that goes, a
// select that goes, a confirm that changes or closes, a card or a row that goes), the focus goes to the nearest heading
// around that control that is still drawn, else the screen's h1. Each screen names its containers and their headings
// (AroundTable): the settings their confirm, card and section, the session list its confirm, row and day. The choice is
// pure; the hook only records where the focus was and applies the choice after a change.
import { createContext, createElement, useCallback, useContext, useLayoutEffect, useRef, type FocusEvent, type ReactNode, type RefObject } from "react";
import { focusFell } from "./focusLoss";

/** What the choice needs of an element (an HTMLElement is one). */
export interface FocusNode {
  readonly isConnected: boolean;
  focus(): void;
  closest(selector: string): FocusNode | null;
  querySelector(selector: string): FocusNode | null;
}

/** The containers of a screen that a control can be in, innermost first, each with its heading. */
export type AroundTable = readonly (readonly [container: string, heading: string])[];

/** The headings around an element, innermost first (the element itself when it is one of them). */
export function anchorsAround(el: FocusNode, around: AroundTable): FocusNode[] {
  return around.flatMap(([container, heading]) => {
    const found = el.closest(container)?.querySelector(heading) ?? null;
    return found !== null ? [found] : [];
  });
}

/**
 * The nearest heading still drawn, else the screen's h1. `again` finds a heading that went but is drawn anew elsewhere: a
 * session that moved to another day (R190) is another element there, and still the nearest.
 */
export function fallbackOf<T extends Pick<FocusNode, "isConnected">>(anchors: readonly T[], h1: T | null, again: (gone: T) => T | null = () => null): T | null {
  for (const anchor of anchors) {
    const now = anchor.isConnected ? anchor : again(anchor);
    if (now !== null) return now;
  }
  return h1;
}

/** The heading with the id of one that went. */
const sameId = (gone: FocusNode): FocusNode | null => {
  const { id } = gone as unknown as HTMLElement;
  return id === "" ? null : (document.getElementById(id) as unknown as FocusNode | null);
};

/**
 * R228: after a blur. A control the user left while it is still drawn (a click on a blank place) is forgotten, so that
 * its going later calls no focus back. One taken away while it had the focus is kept for the check, and so is one still
 * the page's focus (`active`): the window lost the focus, and the user comes back to it.
 */
export function keptAfterBlur<L extends { el: Pick<FocusNode, "isConnected"> }>(last: L | null, blurred: Pick<FocusNode, "isConnected">, active: unknown): L | null {
  return last !== null && last.el === blurred && blurred.isConnected && active !== blurred ? null : last;
}

interface Keeper {
  onFocus(e: FocusEvent<HTMLElement>): void;
  onBlur(e: FocusEvent<HTMLElement>): void;
  /** After a change: gives the focus to the nearest heading when the control that had it went. */
  check(): void;
}

const KeeperContext = createContext<Keeper | null>(null);

/**
 * The screen's keeper: put `onFocus` and `onBlur` on its main and give `keeper` to its parts (FocusKeeper). `around` is
 * read once, so it is a constant of the screen.
 */
export function useFocusKeeper(h1: RefObject<HTMLElement | null>, around: AroundTable): Keeper {
  const last = useRef<{ el: HTMLElement; anchors: FocusNode[] } | null>(null);
  const onFocus = useCallback(
    (e: FocusEvent<HTMLElement>) => {
      const el = e.target;
      // The headings found are HTML elements (h2, h3, h4), which can take the focus.
      last.current = { el, anchors: anchorsAround(el as unknown as FocusNode, around) };
    },
    [around],
  );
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
    fallbackOf<FocusNode>(was.anchors, h1.current as unknown as FocusNode | null, sameId)?.focus();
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
