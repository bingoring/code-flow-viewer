import { describe, it, expect, vi } from "vitest";
import { isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  AppHeader,
  AppHeaderView,
  HEADER_SIZE_PROPERTY,
  headerSizeValue,
  LIVE_TEXT,
  liveMessageOf,
  RETRY_FOCUS_ORDER,
  retryFocusTarget,
  retryKeepingFocus,
  watchHeaderSize,
  type FocusRoot,
} from "../../src/web/AppHeader";
import { NO_SESSION_TEXT } from "../../src/web/format";
import type { Route } from "../../src/web/route";
import { LiveConnection, LiveProvider, useLiveState, useReread, useRetryNow, useServerEvent, type EventSourceLike, type LiveState } from "../../src/web/serverEvents";

const SESSIONS: Route = { page: "sessions" };
const LIVE: LiveState = { kind: "live" };
const draw = (live: LiveState, route: Route = SESSIONS) => renderToStaticMarkup(<AppHeaderView route={route} live={live} onRetry={() => {}} />);
const barOf = (html: string) => html.slice(0, html.indexOf("</div>") + "</div>".length);
const bandOf = (html: string) => /<div class="live-band"[^>]*>.*?<\/div>/.exec(html)?.[0] ?? null;

const STATES: Record<string, LiveState> = {
  off: { kind: "off" },
  first: { kind: "connecting", errors: 0, attempt: 0 },
  again: { kind: "connecting", errors: 1, attempt: 0 },
  live: LIVE,
  checking: { kind: "checking", attempt: 0 },
  stopped: { kind: "stopped", retryInMs: 5_000, attempt: 1 },
  offline: { kind: "offline", attempt: 0 },
  no_session: { kind: "no_session" },
};

describe("R174: the common header", () => {
  it("R174: the name of the app links to the session list, and the nav named 「화면」 has 「세션」 and 「설정」", () => {
    expect(barOf(draw(LIVE))).toBe(
      '<header class="app-header"><div class="app-bar"><a class="app-name" href="#/">code-flow-viewer</a>' +
        '<nav class="app-nav" aria-label="화면"><ul><li><a href="#/" aria-current="page">세션</a></li><li><a href="#/settings">설정</a></li></ul></nav>' +
        '<p class="live" data-state="live"><span class="live-text">실시간 갱신 중</span></p></div>',
    );
  });

  it("R174: the screen it is on is the current page; the progress screen is neither", () => {
    const current = (route: Route) => [...draw(LIVE, route).matchAll(/<a href="[^"]*" aria-current="page">([^<]*)<\/a>/g)].map((m) => m[1]);
    expect(current({ page: "sessions" })).toEqual(["세션"]);
    expect(current({ page: "settings" })).toEqual(["설정"]);
    expect(current({ page: "analysis", runId: "0f8e2c4a-1b3d-4e5f-8a9b-c0d1e2f3a4b5" })).toEqual([]);
  });

  it("R183: under the provider the header draws the state of the one connection; static drawing runs useLiveState, and a component with the other hooks draws (their effects do not run)", () => {
    const listeners = new Map<string, (ev: { data?: unknown }) => void>();
    const source: EventSourceLike = { readyState: 0, addEventListener: (type, l) => void listeners.set(type, l), close: () => {} };
    const conn = new LiveConnection({
      createSource: () => source,
      fetchStatus: () => new Promise(() => {}),
      visibility: { isVisible: () => true, onChange: () => () => {} },
      setTimer: () => 0,
      clearTimer: () => {},
    });
    conn.start();
    listeners.get("open")!({});
    function Probe() {
      useServerEvent("analysis", () => {});
      useReread(() => {});
      useRetryNow();
      return <p className="probe-state">{useLiveState().kind}</p>;
    }
    const html = renderToStaticMarkup(<LiveProvider connection={conn}><AppHeader route={SESSIONS} /><Probe /></LiveProvider>);
    conn.stop();
    expect(html).toContain('<p class="live" data-state="live"><span class="live-text">실시간 갱신 중</span></p>');
    expect(html).toContain('<p class="probe-state">live</p>');
  });

  it("R174: without a connection the header is drawn, and says nothing of the stream", () => {
    const html = renderToStaticMarkup(<AppHeader route={SESSIONS} />);
    expect(html).toContain('<p class="live" data-state="off"></p>');
    expect(html).not.toContain("live-band");
  });
});

describe("R183: the live state in the header", () => {
  it("R183: which words each state shows, and where (F12, F17)", () => {
    const table: [string, ReturnType<typeof liveMessageOf>][] = [
      ["off", null],
      ["first", null], // the first connection says nothing
      ["again", "reconnecting"],
      ["live", "live"],
      ["checking", "reconnecting"],
      ["stopped", "stopped"],
      ["offline", "offline"],
      ["no_session", "no_session"],
    ];
    for (const [name, message] of table) expect([name, liveMessageOf(STATES[name]!)]).toEqual([name, message]);
  });

  it("R183: the words are those of the rules", () => {
    expect(LIVE_TEXT).toEqual({
      live: "실시간 갱신 중",
      reconnecting: "다시 연결하는 중",
      stopped: "실시간 갱신이 멈췄습니다.",
      offline: "서버에 연결할 수 없습니다. 열기 명령(/code-flow-viewer:open)을 다시 실행하세요.",
      no_session: NO_SESSION_TEXT,
    });
  });

  it("R183: live and reconnecting are words in the bar, with no band", () => {
    for (const [name, text] of [["live", "실시간 갱신 중"], ["again", "다시 연결하는 중"], ["checking", "다시 연결하는 중"]] as const) {
      const html = draw(STATES[name]!);
      expect([name, /<p class="live" data-state="(\w+)"><span class="live-text">([^<]*)<\/span><\/p>/.exec(html)?.slice(1)]).toEqual([name, [STATES[name]!.kind, text]]);
      expect([name, bandOf(html)]).toEqual([name, null]);
    }
  });

  it("R183: off and the first connection show no words and no band", () => {
    for (const name of ["off", "first"]) {
      const html = draw(STATES[name]!);
      expect(html).toContain(`<p class="live" data-state="${STATES[name]!.kind}"></p>`);
      expect(bandOf(html)).toBeNull();
    }
  });

  it("R183: stopped is said in the band below the bar, with the button 「다시 연결」", () => {
    const html = draw(STATES.stopped!);
    expect(html).toContain('<p class="live" data-state="stopped"></p>');
    expect(bandOf(html)).toBe('<div class="live-band" data-state="stopped"><p>실시간 갱신이 멈췄습니다.</p><button type="button" class="secondary small">다시 연결</button></div>');
  });

  it("R183: no server is said in the band with the button, and the command wraps as one piece", () => {
    const band = bandOf(draw(STATES.offline!));
    expect(band).toBe(
      '<div class="live-band" data-state="offline"><p>서버에 연결할 수 없습니다. 열기 명령<span class="keep">(/code-flow-viewer:open)을</span> 다시 실행하세요.</p>' +
        '<button type="button" class="secondary small">다시 연결</button></div>',
    );
  });

  it("R184: no session is said in the band, with no button: connecting again cannot help (F12)", () => {
    const html = draw(STATES.no_session!);
    const band = bandOf(html);
    expect(band).toBe('<div class="live-band" data-state="no_session"><p>화면을 열려면 열기 명령<span class="keep">(/code-flow-viewer:open)을</span> 실행하세요.</p></div>');
    expect(band!.replace(/<[^>]*>/g, "")).toBe(NO_SESSION_TEXT);
    expect(html).not.toContain("<button");
  });

  it("R183: the words in the header are no live region", () => {
    for (const s of Object.values(STATES)) expect(draw(s)).not.toMatch(/role=|aria-live/);
  });

  it("R184: the button reconnects at once", () => {
    const onRetry = vi.fn();
    const button = find(AppHeaderView({ route: SESSIONS, live: STATES.stopped!, onRetry }), (e) => e.type === "button");
    (button.props as { onClick: () => void }).onClick();
    expect(onRetry).toHaveBeenCalledOnce();
  });

  it("R184: when 「다시 연결」 goes with its band, the focus moves first to what stays: the h1 of the screen, else its tab, else the name", () => {
    expect(RETRY_FOCUS_ORDER).toEqual(['main h1[tabindex="-1"]', '.app-nav a[aria-current="page"]', ".app-name"]);
    const root = (present: string[]): FocusRoot & { asked: string[] } => {
      const asked: string[] = [];
      return { asked, querySelector: (s) => (asked.push(s), present.includes(s) ? { focus: () => {}, name: s } as never : null) };
    };
    const nameOf = (r: FocusRoot) => (retryFocusTarget(r) as { name?: string } | null)?.name ?? null;
    expect(nameOf(root([...RETRY_FOCUS_ORDER]))).toBe('main h1[tabindex="-1"]');
    expect(nameOf(root(['.app-nav a[aria-current="page"]', ".app-name"]))).toBe('.app-nav a[aria-current="page"]');
    expect(nameOf(root([".app-name"]))).toBe(".app-name");
    expect(nameOf(root([]))).toBeNull();
  });

  it("R184: the targets are in the drawn header: the current tab, and the name of the app", () => {
    expect(draw(STATES.stopped!)).toContain('<a href="#/" aria-current="page">세션</a>');
    expect(draw(STATES.stopped!, { page: "analysis", runId: "0f8e2c4a-1b3d-4e5f-8a9b-c0d1e2f3a4b5" })).toContain('<a class="app-name" href="#/">');
  });

  it("R184: the focus moves before the connection is asked again, so it never falls to the body", () => {
    const log: string[] = [];
    retryKeepingFocus({ querySelector: (s) => (s === ".app-name" ? { focus: () => void log.push("focus") } : null) }, () => log.push("retry"));
    expect(log).toEqual(["focus", "retry"]);
    retryKeepingFocus({ querySelector: () => null }, () => log.push("retry"));
    expect(log).toEqual(["focus", "retry", "retry"]);
  });

  it("R392: the header is watched for the focus, since the band also goes by itself when the connection opens again", () => {
    const [onFocus, onBlur] = [() => {}, () => {}];
    const header = AppHeaderView({ route: SESSIONS, live: STATES.stopped!, onRetry: () => {}, onFocus, onBlur });
    expect(header.props).toMatchObject({ onFocus, onBlur });
  });

  it("R392: while it tries again by itself, the band and its button are as they were", () => {
    const was = draw(STATES.stopped!);
    for (const s of [{ kind: "connecting", errors: 0, attempt: 1, waited: true }, { kind: "connecting", errors: 1, attempt: 1, waited: true }, { kind: "checking", attempt: 1, waited: true }] as const) expect(draw(s)).toBe(was);
  });

  it("R190: no 「·」 in the header, in any state", () => {
    for (const s of Object.values(STATES)) for (const route of [SESSIONS, { page: "settings" } as Route]) expect(draw(s, route)).not.toContain("·");
  });
});

/** The first host element in the tree of a view that matches. */
function find(node: ReactNode, match: (e: ReactElement) => boolean): ReactElement {
  const walk = (n: ReactNode): ReactElement | null => {
    if (Array.isArray(n)) {
      for (const c of n) {
        const r = walk(c);
        if (r) return r;
      }
      return null;
    }
    if (!isValidElement(n)) return null;
    if (match(n)) return n;
    return walk((n.props as { children?: ReactNode }).children);
  };
  const found = walk(node);
  if (!found) throw new Error("no element");
  return found;
}

describe("R174: the sticky header gives the page its height to scroll below (WCAG 2.4.11)", () => {
  it("R174: the height in whole pixels, rounded up so that nothing peeks out under the header", () => {
    expect(HEADER_SIZE_PROPERTY).toBe("--header-block-size");
    expect([headerSizeValue(53), headerSizeValue(101.2), headerSizeValue(155.9)]).toEqual(["53px", "102px", "156px"]);
  });

  it("R174: the root carries the header's height while it is there; on leaving the observer stops and the height goes", () => {
    const set: [string, string][] = [];
    const removed: string[] = [];
    const style = { setProperty: (name: string, value: string) => void set.push([name, value]), removeProperty: (name: string) => void removed.push(name) };
    let report: ((size: number) => void) | null = null;
    const observed: unknown[] = [];
    let disconnected = 0;
    const header = { tagName: "HEADER" } as unknown as Element;
    const stop = watchHeaderSize(header, style, (cb) => {
      report = cb;
      return { observe: (el) => void observed.push(el), disconnect: () => void disconnected++ };
    });
    expect(observed).toEqual([header]);
    report!(53);
    report!(154.4); // the band came: two lines and a button
    expect(set).toEqual([
      ["--header-block-size", "53px"],
      ["--header-block-size", "155px"],
    ]);
    stop();
    expect([disconnected, removed]).toEqual([1, ["--header-block-size"]]);
  });
});
