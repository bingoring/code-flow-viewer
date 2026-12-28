// R183-R185: the one live connection of a tab. The transitions are a pure function; LiveConnection owns the EventSource, the
// timers and the visibility, all injected so that it is tested without a DOM; the hooks only wrap it for React.
import { createContext, createElement, useCallback, useContext, useEffect, useRef, useSyncExternalStore, type ReactNode } from "react";
import { SERVER_EVENT_KINDS, type ServerEvent } from "../shared/api";
import { pageHeaders } from "./pageKey";

/**
 * `attempt` counts the times since the last open that the server answered the status check while the stream would not open;
 * it sets the wait before the next source (R184). It survives the connecting and checking in between, and an open ends it.
 * `waited`: tried again by itself after the wait of `stopped`. The live updates are still stopped until it opens, and the
 * header goes on saying so (R392).
 */
export type LiveState =
  | { kind: "off" } // the document is hidden, or not started
  | { kind: "connecting"; errors: number; attempt: number; waited?: true } // first connection or browser reconnect; errors since the last open (R184: 2 -> check status)
  | { kind: "live" }
  | { kind: "checking"; attempt: number; waited?: true } // the source is closed and GET /api/status is in flight
  | { kind: "stopped"; retryInMs: number; attempt: number } // status answered (R184): 5 s, 10 s, 30 s...
  | { kind: "offline"; attempt: number } // /api/status failed on the network; checks again after 10 s
  | { kind: "no_session" }; // /api/status gave 401; terminal (hidden/visible do not leave it)

/** `retry_now` is the button 「다시 연결」; `wait_over` is the end of the wait in `stopped`, which connects the same way (R184). */
export type LiveInput =
  | { type: "open" }
  | { type: "error"; readyState: 0 | 2 }
  | { type: "status_checked"; outcome: "ok" | "unauthorized" | "network" }
  | { type: "hidden" }
  | { type: "visible" }
  | { type: "retry_now" }
  | { type: "wait_over" };

export interface LiveStep {
  state: LiveState;
  /** R185: every open asks the screens to read again. */
  reread: boolean;
  openSource: boolean;
  closeSource: boolean;
  checkStatus: boolean;
  /** Check the status again after this long (offline). */
  checkAfterMs: number | null;
}

export const RETRY_DELAYS_MS: readonly number[] = [5_000, 10_000, 30_000];
export const OFFLINE_RECHECK_MS = 10_000;
export const EVENTS_URL = "/api/events";

const OFF: LiveState = { kind: "off" };

const step = (state: LiveState, does: Partial<Omit<LiveStep, "state">> = {}): LiveStep => ({
  state,
  reread: false,
  openSource: false,
  closeSource: false,
  checkStatus: false,
  checkAfterMs: null,
  ...does,
});

/** R183, R184: pure transition (business-logic-model §3.1). A pair the table does not name keeps the state and does nothing. */
export function nextLiveState(s: LiveState, input: LiveInput): LiveStep {
  const stay = step(s);
  if (s.kind === "no_session") return stay;
  if (input.type === "hidden") return step(OFF, { closeSource: s.kind === "connecting" || s.kind === "live" });
  switch (s.kind) {
    case "off":
      return input.type === "visible" ? step({ kind: "connecting", errors: 0, attempt: 0 }, { openSource: true }) : stay;
    case "connecting":
    case "live": {
      if (input.type === "open") return step({ kind: "live" }, { reread: true });
      // R392: pressed while it already tries by itself: the band goes, as at any press. After an error the browser waits
      // before its next try, so a new source takes the place of the one that waits.
      if (input.type === "retry_now" && s.kind === "connecting" && s.waited) return step({ kind: "connecting", errors: 0, attempt: s.attempt }, { openSource: s.errors > 0 });
      if (input.type !== "error") return stay;
      const attempt = s.kind === "connecting" ? s.attempt : 0;
      const waited = s.kind === "connecting" && s.waited ? { waited: s.waited } : {};
      const errors = s.kind === "connecting" ? s.errors + 1 : 1;
      // CLOSED: the browser gave up. CONNECTING twice without an open: the server may be gone.
      if (input.readyState === 2 || errors >= 2) return step({ kind: "checking", attempt, ...waited }, { closeSource: true, checkStatus: true });
      return step({ kind: "connecting", errors, attempt, ...waited });
    }
    case "checking":
    case "offline":
      if (input.type === "status_checked") {
        if (input.outcome === "unauthorized") return step({ kind: "no_session" });
        if (input.outcome === "network") return step({ kind: "offline", attempt: s.attempt }, { checkAfterMs: OFFLINE_RECHECK_MS });
        const attempt = s.attempt + 1;
        return step({ kind: "stopped", attempt, retryInMs: RETRY_DELAYS_MS[Math.min(attempt, RETRY_DELAYS_MS.length) - 1]! });
      }
      // While it checks, the button is there only when it tries by itself (R392).
      if ((s.kind === "offline" || s.waited) && input.type === "retry_now") return step({ kind: "connecting", errors: 0, attempt: s.attempt }, { openSource: true });
      return stay;
    case "stopped":
      if (input.type === "wait_over") return step({ kind: "connecting", errors: 0, attempt: s.attempt, waited: true }, { openSource: true });
      return input.type === "retry_now" ? step({ kind: "connecting", errors: 0, attempt: s.attempt }, { openSource: true }) : stay;
  }
}

/** What LiveConnection needs of an EventSource; the browser's own is one. */
export interface EventSourceLike {
  readonly readyState: number;
  addEventListener(type: string, listener: (ev: { data?: unknown }) => void): void;
  close(): void;
}

export interface LiveDeps {
  createSource(url: string): EventSourceLike;
  fetchStatus(): Promise<"ok" | "unauthorized" | "network">;
  visibility: { isVisible(): boolean; onChange(cb: () => void): () => void };
  setTimer(fn: () => void, ms: number): unknown;
  clearTimer(handle: unknown): void;
}

type Kind = ServerEvent["kind"];

/** The outer layer: owns the one EventSource of the tab, its timer and the visibility (R183). */
export class LiveConnection {
  #state: LiveState = OFF;
  #source: EventSourceLike | null = null;
  #timer: { handle: unknown } | null = null;
  /** The status check whose answer still counts; a newer check or another state makes an older answer stale. */
  #check = 0;
  #unwatch: (() => void) | null = null;
  readonly #handlers = new Map<Kind, Set<(data: unknown) => void>>();
  readonly #rereads = new Set<() => void>();
  readonly #watchers = new Set<(s: LiveState) => void>();

  constructor(private readonly deps: LiveDeps) {}

  get state(): LiveState {
    return this.#state;
  }

  start(): void {
    if (this.#unwatch !== null) return;
    const { visibility } = this.deps;
    this.#unwatch = visibility.onChange(() => this.#dispatch({ type: visibility.isVisible() ? "visible" : "hidden" }));
    if (visibility.isVisible()) this.#dispatch({ type: "visible" });
  }

  /** Closes everything; a later start begins anew. */
  stop(): void {
    if (this.#unwatch === null) return;
    this.#unwatch();
    this.#unwatch = null;
    this.#closeSource();
    this.#clearTimer();
    this.#check++;
    this.#setState(OFF);
  }

  /** R184: the button 「다시 연결」. */
  retryNow(): void {
    this.#dispatch({ type: "retry_now" });
  }

  subscribe(kind: Kind, handler: (data: unknown) => void): () => void {
    let set = this.#handlers.get(kind);
    if (!set) this.#handlers.set(kind, (set = new Set()));
    const own = (data: unknown) => handler(data); // the same handler twice is two subscriptions
    set.add(own);
    return () => void set.delete(own);
  }

  onReread(handler: () => void): () => void {
    const own = () => handler();
    this.#rereads.add(own);
    return () => void this.#rereads.delete(own);
  }

  onState(handler: (s: LiveState) => void): () => void {
    const own = (s: LiveState) => handler(s);
    this.#watchers.add(own);
    return () => void this.#watchers.delete(own);
  }

  #dispatch(input: LiveInput): void {
    const r = nextLiveState(this.#state, input);
    if (r.closeSource) this.#closeSource();
    const changed = r.state !== this.#state;
    if (changed) {
      this.#clearTimer();
      this.#check++;
    }
    this.#state = r.state;
    if (r.openSource) this.#openSource();
    if (r.checkStatus) this.#runCheck();
    if (changed && r.state.kind === "stopped") this.#setTimer(r.state.retryInMs, () => this.#dispatch({ type: "wait_over" }));
    if (r.checkAfterMs !== null) this.#setTimer(r.checkAfterMs, () => this.#runCheck());
    if (changed) for (const w of [...this.#watchers]) w(r.state);
    if (r.reread) for (const h of [...this.#rereads]) h();
  }

  #setState(state: LiveState): void {
    if (state === this.#state) return;
    this.#state = state;
    for (const w of [...this.#watchers]) w(state);
  }

  #openSource(): void {
    this.#closeSource();
    const source = this.deps.createSource(EVENTS_URL);
    this.#source = source;
    // A closed source fires nothing in the browser; the check keeps a fake or a late event from counting either.
    const mine = () => this.#source === source;
    source.addEventListener("open", () => mine() && this.#dispatch({ type: "open" }));
    source.addEventListener("error", () => mine() && this.#dispatch({ type: "error", readyState: source.readyState === 2 ? 2 : 0 }));
    for (const kind of SERVER_EVENT_KINDS) source.addEventListener(kind, (ev) => mine() && this.#deliver(kind, ev.data));
  }

  #closeSource(): void {
    this.#source?.close();
    this.#source = null;
  }

  #deliver(kind: Kind, raw: unknown): void {
    if (typeof raw !== "string") return;
    let data: unknown;
    try {
      data = JSON.parse(raw);
    } catch {
      return;
    }
    for (const h of [...(this.#handlers.get(kind) ?? [])]) h(data);
  }

  #runCheck(): void {
    const id = ++this.#check;
    this.deps
      .fetchStatus()
      .catch(() => "network" as const)
      .then((outcome) => {
        if (id === this.#check) this.#dispatch({ type: "status_checked", outcome });
      });
  }

  #setTimer(ms: number, fn: () => void): void {
    this.#clearTimer();
    const timer = { handle: null as unknown };
    timer.handle = this.deps.setTimer(() => {
      if (this.#timer === timer) this.#timer = null;
      fn();
    }, ms);
    this.#timer = timer;
  }

  #clearTimer(): void {
    if (this.#timer !== null) this.deps.clearTimer(this.#timer.handle);
    this.#timer = null;
  }
}

/** R184: a status check without an answer in this time counts as the network: it is checked again after OFFLINE_RECHECK_MS. */
export const STATUS_CHECK_TIMEOUT_MS = 10_000;

/**
 * R184: GET /api/status for the connection: 401 is no session, a failed request is the network, an answer of our server,
 * its 5xx too, is a server. That of another program is the network: it has got the port of a server that ended (R395).
 * A request that hangs ends at STATUS_CHECK_TIMEOUT_MS as the network, so the header never stays in `checking`.
 */
export async function checkServer(fetchFn: (url: string, init?: RequestInit) => Promise<Pick<Response, "status" | "json">> = (url, init) => fetch(url, init)): Promise<"ok" | "unauthorized" | "network"> {
  try {
    const res = await fetchFn("/api/status", { credentials: "same-origin", headers: pageHeaders(), signal: AbortSignal.timeout(STATUS_CHECK_TIMEOUT_MS) });
    if (res.status === 401) return "unauthorized";
    const body = (await res.json()) as { app?: unknown; error?: unknown } | null;
    return body?.app === "code-flow-viewer" || (res.status >= 500 && typeof body?.error === "string") ? "ok" : "network";
  } catch {
    return "network";
  }
}

// ---- React: thin wrappers around the one connection ----

const LiveContext = createContext<LiveConnection | null>(null);

/** Gives every screen the tab's one connection (R183). Without one, the state is `off` and no event comes. */
export function LiveProvider({ connection, children }: { connection: LiveConnection | null; children?: ReactNode }) {
  return createElement(LiveContext.Provider, { value: connection }, children);
}

export function useLiveState(): LiveState {
  const conn = useContext(LiveContext);
  const subscribe = useCallback((cb: () => void) => (conn ? conn.onState(cb) : () => {}), [conn]);
  const get = (): LiveState => conn?.state ?? OFF;
  return useSyncExternalStore(subscribe, get, get);
}

/** Calls the handler with the data of every event of the kind. The handler sits in a ref, so drawing again keeps the subscription. */
export function useServerEvent(kind: Kind, handler: (data: unknown) => void): void {
  const conn = useContext(LiveContext);
  const ref = useRef(handler);
  useEffect(() => {
    ref.current = handler;
  });
  useEffect(() => conn?.subscribe(kind, (data) => ref.current(data)), [conn, kind]);
}

/** R185: calls the handler on every open of the stream, the first one too. */
export function useReread(handler: () => void): void {
  const conn = useContext(LiveContext);
  const ref = useRef(handler);
  useEffect(() => {
    ref.current = handler;
  });
  useEffect(() => conn?.onReread(() => ref.current()), [conn]);
}

/** R184: opens the stream at once (the button 「다시 연결」). */
export function useRetryNow(): () => void {
  const conn = useContext(LiveContext);
  return useCallback(() => conn?.retryNow(), [conn]);
}
