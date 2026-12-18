// R174, R183: the header of the session list, the progress screen and the settings: the name, the two screens and the
// state of the live connection. The words of the state are no live region: read at every change they would be noise.
import { useCallback, type ReactNode } from "react";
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

/** R183, R184 (business-logic-model §3.1): what the header says. The first connection and `off` say nothing. */
export function liveMessageOf(s: LiveState): LiveMessage | null {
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

export function retryFocusTarget(root: FocusRoot): Focusable | null {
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

const DOCUMENT_ROOT: FocusRoot = { querySelector: (selector) => document.querySelector<HTMLElement>(selector) };

export function AppHeader({ route }: { route: Route }) {
  const live = useLiveState();
  const retry = useRetryNow();
  const onRetry = useCallback(() => retryKeepingFocus(DOCUMENT_ROOT, retry), [retry]);
  return <AppHeaderView route={route} live={live} onRetry={onRetry} />;
}

export function AppHeaderView({ route, live, onRetry }: { route: Route; live: LiveState; onRetry: () => void }) {
  const message = liveMessageOf(live);
  const band = message !== null && IN_BAND.has(message);
  return (
    <header className="app-header">
      <div className="app-bar">
        <a className="app-name" href="#/">code-flow-viewer</a>
        <nav className="app-nav" aria-label="화면">
          <ul>
            <li><a href="#/" aria-current={route.page === "sessions" ? "page" : undefined}>세션</a></li>
            <li><a href="#/settings" aria-current={route.page === "settings" ? "page" : undefined}>설정</a></li>
          </ul>
        </nav>
        <p className="live" data-state={live.kind}>{message !== null && !band && <span className="live-text">{LIVE_TEXT[message]}</span>}</p>
      </div>
      {message !== null && band && (
        <div className="live-band" data-state={live.kind}>
          <p>{keepCommand(LIVE_TEXT[message])}</p>
          {WITH_RETRY.has(message) && <button type="button" className="secondary small" onClick={onRetry}>다시 연결</button>}
        </div>
      )}
    </header>
  );
}
