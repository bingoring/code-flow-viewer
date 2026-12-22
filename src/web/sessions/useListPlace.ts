// R237-R240: the page around ListPlaceKeeper: the rows of the session list, the events that tell where it is, and what
// takes the focus when the list comes back.
import { useCallback, useEffect, useLayoutEffect, useRef } from "react";
import { ListPlaceKeeper, newListMemory, type ListMemory, type ListView, type PressedLink } from "./listPlace";

const ROW = ".session";
const TITLE = "h3";
/** 「흐름 보기」: the one button of a row that names what it opens. */
const FLOWS_BUTTON = ".s-actions button[aria-controls]";

/** The memory of the page (R237). */
export const listMemory: ListMemory = newListMemory();

const PAGE: ListView = {
  *rows() {
    for (const el of document.querySelectorAll(ROW)) {
      const { top, bottom } = el.getBoundingClientRect();
      yield { row: el.querySelector(TITLE)!.id, top, bottom };
    }
  },
  edge: () => document.querySelector(".app-header")?.getBoundingClientRect().bottom ?? 0,
  y: () => window.scrollY,
  scrollTo: (y) => window.scrollTo(0, y),
};

/** R240: the link a click goes to and its row; null when it is in no row, undefined when the click does not lead away from here. */
export function linkPressed(e: MouseEvent): PressedLink | null | undefined {
  if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return undefined;
  const link = (e.target as Element).closest("a[href]");
  if (!link) return undefined;
  const title = link.closest(ROW)?.querySelector(TITLE);
  return title ? { row: title.id, href: link.getAttribute("href")! } : null;
}

/**
 * R240: what takes the focus on the way back. The flows of a row are read after it is drawn, so for one of them that is
 * the button in front of them. `at` is the row the list stands at, null at the top.
 */
export function focusOnReturn(root: Pick<Document, "getElementById">, pressed: PressedLink | null, at: string | null): HTMLElement | null {
  const row = pressed && root.getElementById(pressed.row)?.closest(ROW);
  if (!row) return at === null ? null : root.getElementById(at);
  const same = [...row.querySelectorAll<HTMLElement>("a[href]")].find((a) => a.getAttribute("href") === pressed.href);
  return same ?? row.querySelector<HTMLElement>(FLOWS_BUTTON) ?? row.querySelector<HTMLElement>(TITLE);
}

/** Notes the state and the place of the list as they change. What it returns puts the list back once it is drawn, and tells what is to take the focus. */
export function useListPlace({ filter, pages, openFlows }: Pick<ListMemory, "filter" | "pages" | "openFlows">): () => HTMLElement | null {
  const keeper = useRef<ListPlaceKeeper>(null);
  const resize = useRef<ResizeObserver>(null);
  useEffect(() => void Object.assign(listMemory, { filter, pages, openFlows }), [filter, pages, openFlows]);

  // Layout effects: the listeners go before the next screen is drawn and scrolls the page.
  useLayoutEffect(() => {
    const kept = (keeper.current = new ListPlaceKeeper(PAGE, listMemory));
    const watch = (resize.current = new ResizeObserver(() => kept.resized()));
    const onScroll = (): void => kept.scrolled();
    const onRelease = (): void => kept.release();
    const onClick = (e: MouseEvent): void => {
      const link = linkPressed(e);
      if (link !== undefined) kept.pressed(link);
    };
    const releases = ["wheel", "touchmove", "pointerdown", "keydown"] as const;
    window.addEventListener("scroll", onScroll, { passive: true });
    document.addEventListener("click", onClick, true);
    for (const type of releases) window.addEventListener(type, onRelease, { passive: true, capture: true });
    return () => {
      watch.disconnect();
      window.removeEventListener("scroll", onScroll);
      document.removeEventListener("click", onClick, true);
      for (const type of releases) window.removeEventListener(type, onRelease, true);
    };
  }, []);

  return useCallback(() => {
    const at = keeper.current?.restore();
    if (!at) return null;
    const list = document.querySelector(".session-list");
    if (list) resize.current?.observe(list);
    return focusOnReturn(document, listMemory.pressed, at.row);
  }, []);
}
