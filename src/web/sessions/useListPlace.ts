// R237-R240: the page around ListPlaceKeeper: the rows of the session list, the events that tell where it is, and what
// takes the focus when the list comes back.
import { useCallback, useEffect, useLayoutEffect, useRef } from "react";
import { parseRoute } from "../route";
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
  end: () => document.documentElement.clientHeight,
  y: () => window.scrollY,
  scrollTo: (y) => window.scrollTo(0, y),
  // On the body: Chromium goes on anchoring when only the root element has it.
  anchoring: (on) => void (document.body.style.overflowAnchor = on ? "" : "none"),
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
 * the button in front of them until then. `at` is the row the list stands at, null at the top.
 */
export function focusOnReturn(root: Pick<Document, "getElementById">, pressed: PressedLink | null, at: string | null): HTMLElement | null {
  const row = pressed && root.getElementById(pressed.row)?.closest(ROW);
  if (!row) return at === null ? null : root.getElementById(at);
  const same = [...row.querySelectorAll<HTMLElement>("a[href]")].find((a) => a.getAttribute("href") === pressed.href);
  // The flows of older analyses are folded when the list is drawn anew, and what is folded away takes no focus.
  same?.closest("details")?.setAttribute("open", "");
  return same ?? row.querySelector<HTMLElement>(FLOWS_BUTTON) ?? row.querySelector<HTMLElement>(TITLE);
}

/** Notes the state and the place of the list as they change. What it returns puts the list back once it is drawn, and tells what is to take the focus. */
export function useListPlace({ filter, pages, openFlows }: Pick<ListMemory, "filter" | "pages" | "openFlows">): () => HTMLElement | null {
  const keeper = useRef<ListPlaceKeeper>(null);
  const resize = useRef<ResizeObserver>(null);
  /** What took the focus on the way back, and the row the list stood at. */
  const returned = useRef<{ to: HTMLElement; at: string | null }>(null);
  useEffect(() => void Object.assign(listMemory, { filter, pages, openFlows }), [filter, pages, openFlows]);

  // Layout effects: the listeners go before the next screen is drawn and scrolls the page.
  useLayoutEffect(() => {
    const kept = (keeper.current = new ListPlaceKeeper(PAGE, listMemory));
    const watch = (resize.current = new ResizeObserver(() => {
      const last = returned.current;
      // R240: the flows of the row are there now. The focus goes on to the link unless the user has done something.
      if (!kept.resized() || last === null || document.activeElement !== last.to) return;
      const to = focusOnReturn(document, listMemory.pressed, last.at);
      if (to === null || to === last.to) return;
      to.focus({ preventScroll: true });
      last.to = to;
    }));
    // The browser's back and forward scroll the page for the next screen while this one is still drawn. The address has changed by then.
    const onScroll = (): void => {
      if (parseRoute(location.hash).page === "sessions") kept.scrolled();
    };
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
      kept.release();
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
    const to = focusOnReturn(document, listMemory.pressed, at.row);
    returned.current = to && { to, at: at.row };
    return to;
  }, []);
}
