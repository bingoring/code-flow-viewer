// R174, R183: the header of the session list, the progress screen and the settings: the name, the two screens and the
// state of the live connection. The words of the state are no live region: read at every change they would be noise.
import { useCallback, useEffect, useLayoutEffect, useRef, type FocusEvent, type ReactNode, type Ref } from "react";
import { useFocusKeeper } from "./focusKeeper";
import { NO_SESSION_TEXT } from "./format";
import type { Route } from "./route";
import { useLiveState, useRetryNow, type LiveState } from "./serverEvents";

export type LiveMessage = "live" | "reconnecting" | "stopped" | "offline" | "no_session";

export const LIVE_TEXT: Record<LiveMessage, string> = {
  live: "실시간 갱신 중",
  reconnecting: "다시 연결하는 중",
  stopped: "실시간 갱신이 멈췄습니다.",
  offline: "서버에 연결할 수 없습니다. 열기 명령(/code-flow-viewer:open)을 다시 실행하세요.",
  no_session: NO_SESSION_TEXT,
};

/**
 * R183, R184 (business-logic-model §3.1): what the header says. The first connection and `off` say nothing. R392: while it
 * tries again by itself it still says that the updates have stopped, so the band and the focus on its button stay.
 */
export function liveMessageOf(s: LiveState): LiveMessage | null {
  if ((s.kind === "connecting" || s.kind === "checking") && s.waited) return "stopped";
  switch (s.kind) {
    case "off":
      return null;
    case "connecting":
      return s.errors > 0 ? "reconnecting" : null;
    case "checking":
      return "reconnecting";
    case "live":
    case "stopped":
    case "offline":
    case "no_session":
      return s.kind;
  }
}

/** Said in the band below the bar, not in it (too long for the bar). */
const IN_BAND: ReadonlySet<LiveMessage> = new Set(["stopped", "offline", "no_session"]);
/** Connecting again cannot help without a session (R184). */
const WITH_RETRY: ReadonlySet<LiveMessage> = new Set(["stopped", "offline"]);

/** R183: the command and its particle wrap as one piece. */
const COMMAND = "(/code-flow-viewer:open)을";
function keepCommand(text: string): ReactNode {
  const at = text.indexOf(COMMAND);
  if (at < 0) return text;
  return (
    <>
      {text.slice(0, at)}
      <span className="keep">{COMMAND}</span>
      {text.slice(at + COMMAND.length)}
    </>
  );
}

/** Something on the page that can take the focus. */
export interface Focusable {
  focus(): void;
}
export interface FocusRoot {
  querySelector(selector: string): Focusable | null;
}

/**
 * R184: pressing 「다시 연결」 makes the state `connecting`, and the band goes with its button. Before that the focus moves
 * to what stays: the h1 of the screen (tabIndex=-1, R173), else the screen's tab in the nav, else the name of the app.
 */
export const RETRY_FOCUS_ORDER = ['main h1[tabindex="-1"]', '.app-nav a[aria-current="page"]', ".app-name"] as const;

export function retryFocusTarget<T extends Focusable>(root: { querySelector(selector: string): T | null }): T | null {
  for (const selector of RETRY_FOCUS_ORDER) {
    const found = root.querySelector(selector);
    if (found) return found;
  }
  return null;
}

/** Keeps keyboard focus on an element that stays, then asks the connection to open again. */
export function retryKeepingFocus(root: FocusRoot, retry: () => void): void {
  retryFocusTarget(root)?.focus();
  retry();
}

const DOCUMENT_ROOT = { querySelector: (selector: string) => document.querySelector<HTMLElement>(selector) };

/**
 * R228, R392: the band also goes on its own, when the connection opens again. The focus on its button then goes to the same
 * place, without scrolling: the user did nothing and may be reading far down the page.
 */
const WHERE_FOCUS_GOES = {
  get current(): Focusable | null {
    const target = retryFocusTarget(DOCUMENT_ROOT);
    return target && { focus: () => target.focus({ preventScroll: true }) };
  },
};

/**
 * R174, WCAG 2.4.11: the custom property the page's scroll padding reads (app.css). The header is sticky and its band
 * takes one line or three, so its height is measured rather than assumed.
 */
export const HEADER_SIZE_PROPERTY = "--header-block-size";

/** The header's height as the property's value: whole pixels, rounded up so that nothing peeks out under it. */
export const headerSizeValue = (blockSize: number): string => `${Math.ceil(blockSize)}px`;

export interface SizeObserverLike {
  observe(target: Element): void;
  disconnect(): void;
}
export interface StyleTarget {
  setProperty(name: string, value: string): void;
  removeProperty(name: string): unknown;
}

/** Keeps HEADER_SIZE_PROPERTY on the root at the header's height while it is there; what it returns stops and removes it. */
export function watchHeaderSize(header: Element, style: StyleTarget, observe: (report: (blockSize: number) => void) => SizeObserverLike): () => void {
  const observer = observe((size) => style.setProperty(HEADER_SIZE_PROPERTY, headerSizeValue(size)));
  observer.observe(header);
  return () => {
    observer.disconnect();
    style.removeProperty(HEADER_SIZE_PROPERTY);
  };
}

/** The browser's ResizeObserver, reporting the border box (the header's bottom border is part of what covers the page). */
const resizeObserverOf = (report: (blockSize: number) => void): SizeObserverLike =>
  new ResizeObserver((entries) => {
    const entry = entries[entries.length - 1];
    if (!entry) return;
    const box = entry.borderBoxSize?.[0];
    report(box ? box.blockSize : entry.target.getBoundingClientRect().height);
  });

export function AppHeader({ route }: { route: Route }) {
  const live = useLiveState();
  const retry = useRetryNow();
  const onRetry = useCallback(() => retryKeepingFocus(DOCUMENT_ROOT, retry), [retry]);
  const header = useRef<HTMLElement>(null);
  const keeper = useFocusKeeper(WHERE_FOCUS_GOES, []);
  useLayoutEffect(() => keeper.check());
  useEffect(() => {
    const el = header.current;
    if (el === null || typeof ResizeObserver === "undefined") return;
    return watchHeaderSize(el, document.documentElement.style, resizeObserverOf);
  }, []);
  return <AppHeaderView route={route} live={live} onRetry={onRetry} headerRef={header} onFocus={keeper.onFocus} onBlur={keeper.onBlur} />;
}

export interface AppHeaderViewProps {
  route: Route;
  live: LiveState;
  onRetry: () => void;
  headerRef?: Ref<HTMLElement>;
  /** R228: where the focus is in the header (useFocusKeeper). */
  onFocus?(e: FocusEvent<HTMLElement>): void;
  onBlur?(e: FocusEvent<HTMLElement>): void;
}

export function AppHeaderView({ route, live, onRetry, headerRef, onFocus, onBlur }: AppHeaderViewProps) {
  const message = liveMessageOf(live);
  const band = message !== null && IN_BAND.has(message);
  const shown = message === "stopped" ? message : live.kind;
  return (
    <header className="app-header" ref={headerRef} onFocus={onFocus} onBlur={onBlur}>
      <div className="app-bar">
        <a className="app-name" href="#/">code-flow-viewer</a>
        <nav className="app-nav" aria-label="화면">
          <ul>
            <li><a href="#/" aria-current={route.page === "sessions" ? "page" : undefined}>세션</a></li>
            <li><a href="#/settings" aria-current={route.page === "settings" ? "page" : undefined}>설정</a></li>
          </ul>
        </nav>
        <p className="live" data-state={shown}>{message !== null && !band && <span className="live-text">{LIVE_TEXT[message]}</span>}</p>
      </div>
      {message !== null && band && (
        <div className="live-band" data-state={shown}>
          <p>{keepCommand(LIVE_TEXT[message])}</p>
          {WITH_RETRY.has(message) && <button type="button" className="secondary small" onClick={onRetry}>다시 연결</button>}
        </div>
      )}
    </header>
  );
}
