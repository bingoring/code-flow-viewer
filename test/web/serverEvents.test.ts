// R183-R185: the live connection, without a DOM. The source, the visibility, the timers and the status check are fakes.
import { describe, it, expect, vi } from "vitest";
import {
  checkServer,
  LiveConnection,
  nextLiveState,
  OFFLINE_RECHECK_MS,
  RETRY_DELAYS_MS,
  STATUS_CHECK_TIMEOUT_MS,
  type EventSourceLike,
  type LiveInput,
  type LiveState,
} from "../../src/web/serverEvents";

const OFF: LiveState = { kind: "off" };
const LIVE: LiveState = { kind: "live" };
const NO_SESSION: LiveState = { kind: "no_session" };
const connecting = (errors: number, attempt = 0): LiveState => ({ kind: "connecting", errors, attempt });
const checking = (attempt = 0): LiveState => ({ kind: "checking", attempt });
const offline = (attempt = 0): LiveState => ({ kind: "offline", attempt });
const stopped = (attempt: number): LiveState => ({ kind: "stopped", attempt, retryInMs: RETRY_DELAYS_MS[Math.min(attempt - 1, 2)]! });

const OPEN: LiveInput = { type: "open" };
const ERROR_CONNECTING: LiveInput = { type: "error", readyState: 0 };
const ERROR_CLOSED: LiveInput = { type: "error", readyState: 2 };
const status = (outcome: "ok" | "unauthorized" | "network"): LiveInput => ({ type: "status_checked", outcome });
const HIDDEN: LiveInput = { type: "hidden" };
const VISIBLE: LiveInput = { type: "visible" };
const RETRY: LiveInput = { type: "retry_now" };
const WAIT_OVER: LiveInput = { type: "wait_over" };
/** The same state while it tries again by itself. */
const waited = (s: LiveState): LiveState => ({ ...s, waited: true }) as LiveState;
const ALL_INPUTS: LiveInput[] = [OPEN, ERROR_CONNECTING, ERROR_CLOSED, status("ok"), status("unauthorized"), status("network"), HIDDEN, VISIBLE, RETRY, WAIT_OVER];

const NOTHING = { reread: false, openSource: false, closeSource: false, checkStatus: false, checkAfterMs: null };

describe("R183, R184: nextLiveState, every row of the table", () => {
  it("R183: a visible document opens the source", () => {
    expect(nextLiveState(OFF, VISIBLE)).toEqual({ ...NOTHING, state: connecting(0), openSource: true });
  });

  it("R185: every open asks the screens to read again, the first one too", () => {
    expect(nextLiveState(connecting(0), OPEN)).toEqual({ ...NOTHING, state: LIVE, reread: true });
    expect(nextLiveState(connecting(1, 2), OPEN)).toEqual({ ...NOTHING, state: LIVE, reread: true });
    expect(nextLiveState(LIVE, OPEN)).toEqual({ ...NOTHING, state: LIVE, reread: true });
  });

  it("R184: an error while connecting is left to the browser once", () => {
    expect(nextLiveState(LIVE, ERROR_CONNECTING)).toEqual({ ...NOTHING, state: connecting(1) });
    expect(nextLiveState(connecting(0), ERROR_CONNECTING)).toEqual({ ...NOTHING, state: connecting(1) });
    expect(nextLiveState(connecting(0, 2), ERROR_CONNECTING)).toEqual({ ...NOTHING, state: connecting(1, 2) });
  });

  it("R184: the second error without an open closes the source and checks the status", () => {
    expect(nextLiveState(connecting(1), ERROR_CONNECTING)).toEqual({ ...NOTHING, state: checking(), closeSource: true, checkStatus: true });
    expect(nextLiveState(connecting(1, 2), ERROR_CONNECTING)).toEqual({ ...NOTHING, state: checking(2), closeSource: true, checkStatus: true });
  });

  it("R184: a closed source checks the status at once", () => {
    expect(nextLiveState(connecting(0), ERROR_CLOSED)).toEqual({ ...NOTHING, state: checking(), closeSource: true, checkStatus: true });
    expect(nextLiveState(connecting(1, 1), ERROR_CLOSED)).toEqual({ ...NOTHING, state: checking(1), closeSource: true, checkStatus: true });
    expect(nextLiveState(LIVE, ERROR_CLOSED)).toEqual({ ...NOTHING, state: checking(), closeSource: true, checkStatus: true });
  });

  it("R184: 401 is no session, and nothing waits", () => {
    expect(nextLiveState(checking(), status("unauthorized"))).toEqual({ ...NOTHING, state: NO_SESSION });
    expect(nextLiveState(offline(1), status("unauthorized"))).toEqual({ ...NOTHING, state: NO_SESSION });
  });

  it("R184: a network failure is offline, checked again after 10 s", () => {
    expect(OFFLINE_RECHECK_MS).toBe(10_000);
    expect(nextLiveState(checking(), status("network"))).toEqual({ ...NOTHING, state: offline(), checkAfterMs: 10_000 });
    expect(nextLiveState(offline(2), status("network"))).toEqual({ ...NOTHING, state: offline(2), checkAfterMs: 10_000 });
  });

  it("R184: a server that answers is stopped, and opens again after 5, 10, 30 and then 30 s", () => {
    expect(RETRY_DELAYS_MS).toEqual([5_000, 10_000, 30_000]);
    expect(nextLiveState(checking(0), status("ok")).state).toEqual({ kind: "stopped", attempt: 1, retryInMs: 5_000 });
    expect(nextLiveState(checking(1), status("ok")).state).toEqual({ kind: "stopped", attempt: 2, retryInMs: 10_000 });
    expect(nextLiveState(checking(2), status("ok")).state).toEqual({ kind: "stopped", attempt: 3, retryInMs: 30_000 });
    expect(nextLiveState(checking(3), status("ok")).state).toEqual({ kind: "stopped", attempt: 4, retryInMs: 30_000 });
    expect(nextLiveState(offline(0), status("ok"))).toEqual({ ...NOTHING, state: stopped(1) });
  });

  it("R184: the end of the wait and the button open the source at once, keeping the count of attempts", () => {
    expect(nextLiveState(stopped(2), RETRY)).toEqual({ ...NOTHING, state: connecting(0, 2), openSource: true });
    expect(nextLiveState(offline(1), RETRY)).toEqual({ ...NOTHING, state: connecting(0, 1), openSource: true });
    expect(nextLiveState(stopped(2), WAIT_OVER)).toEqual({ ...NOTHING, state: waited(connecting(0, 2)), openSource: true });
  });

  it("R392: a try of its own is known as one until it opens or fails, and the button ends that", () => {
    const trying = waited(connecting(0, 1));
    expect(nextLiveState(trying, OPEN).state).toEqual(LIVE);
    const once = nextLiveState(trying, ERROR_CONNECTING).state;
    expect(once).toEqual(waited(connecting(1, 1)));
    const checked = nextLiveState(once, ERROR_CONNECTING).state;
    expect(checked).toEqual(waited(checking(1)));
    expect(nextLiveState(checked, status("ok")).state).toEqual(stopped(2));
    expect(nextLiveState(checked, status("network")).state).toEqual(offline(1));
    // A source that has not failed yet is connecting now; after an error the browser waits, and a new one does not (R184).
    expect(nextLiveState(trying, RETRY)).toEqual({ ...NOTHING, state: connecting(0, 1) });
    expect(nextLiveState(once, RETRY)).toEqual({ ...NOTHING, state: connecting(0, 1), openSource: true });
    // While it reads the status there is no source to end: a new one is opened at once, as from the stop.
    expect(nextLiveState(checked, RETRY)).toEqual({ ...NOTHING, state: connecting(0, 1), openSource: true });
  });

  it("R184: no session is the end, whatever comes", () => {
    for (const input of ALL_INPUTS) expect([input, nextLiveState(NO_SESSION, input)]).toEqual([input, { ...NOTHING, state: NO_SESSION }]);
  });

  it("R183: hiding the document closes the source and stops the waits, in every state but no session", () => {
    expect(nextLiveState(connecting(1), HIDDEN)).toEqual({ ...NOTHING, state: OFF, closeSource: true });
    expect(nextLiveState(LIVE, HIDDEN)).toEqual({ ...NOTHING, state: OFF, closeSource: true });
    for (const s of [checking(), stopped(1), offline(), OFF]) expect([s, nextLiveState(s, HIDDEN)]).toEqual([s, { ...NOTHING, state: OFF }]);
  });

  it("R184: two errors without an open lead to the status check, after the browser's own reconnect", () => {
    const first = nextLiveState(connecting(0), ERROR_CONNECTING);
    const second = nextLiveState(first.state, ERROR_CONNECTING);
    expect(first.checkStatus).toBe(false);
    expect(second).toEqual({ ...NOTHING, state: checking(), closeSource: true, checkStatus: true });
  });

  it("R184: the waits of a whole cycle are 5, 10, 30, 30 s, and an open starts the count again", () => {
    let s: LiveState = connecting(0);
    const waits: number[] = [];
    for (let i = 0; i < 4; i++) {
      s = nextLiveState(s, ERROR_CONNECTING).state;
      s = nextLiveState(s, ERROR_CONNECTING).state;
      s = nextLiveState(s, status("ok")).state;
      if (s.kind !== "stopped") throw new Error(s.kind);
      waits.push(s.retryInMs);
      s = nextLiveState(s, WAIT_OVER).state;
    }
    expect(waits).toEqual([5_000, 10_000, 30_000, 30_000]);
    s = nextLiveState(s, OPEN).state;
    s = nextLiveState(s, ERROR_CLOSED).state;
    expect(nextLiveState(s, status("ok")).state).toEqual(stopped(1));
  });

  it("R184: a pair the table does not name changes nothing (late answers, events of a closed source)", () => {
    const named = (s: LiveState, i: LiveInput): boolean => {
      if (s.kind === "no_session" || i.type === "hidden") return true;
      if (s.kind === "off") return i.type === "visible";
      if (s.kind === "connecting" || s.kind === "live") return i.type === "open" || i.type === "error";
      if (s.kind === "checking") return i.type === "status_checked";
      if (s.kind === "offline") return i.type === "status_checked" || i.type === "retry_now";
      return i.type === "retry_now" || i.type === "wait_over"; // stopped
    };
    for (const s of [OFF, connecting(0), connecting(1, 1), LIVE, checking(1), stopped(1), offline(1)]) {
      for (const input of ALL_INPUTS) {
        if (named(s, input)) continue;
        expect([s, input, nextLiveState(s, input)]).toEqual([s, input, { ...NOTHING, state: s }]);
      }
    }
  });
});

// ---- fakes for the outer layer ----

class FakeSource implements EventSourceLike {
  readyState = 0;
  closed = false;
  readonly listeners = new Map<string, ((ev: { data?: unknown }) => void)[]>();
  constructor(readonly url: string) {}
  addEventListener(type: string, listener: (ev: { data?: unknown }) => void): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }
  close(): void {
    this.closed = true;
    this.readyState = 2;
  }
  /** Fires as the browser would; a closed source fires nothing. */
  fire(type: string, ev: { data?: unknown } = {}): void {
    for (const l of this.listeners.get(type) ?? []) l(ev);
  }
  open(): void {
    this.readyState = 1;
    this.fire("open");
  }
  fail(readyState: 0 | 2): void {
    this.readyState = readyState;
    this.fire("error");
  }
}

function setup(opts: { visible?: boolean } = {}) {
  const sources: FakeSource[] = [];
  const checks: ((outcome: "ok" | "unauthorized" | "network") => void)[] = [];
  const timers: { id: number; fn: () => void; ms: number; cleared: boolean; fired: boolean }[] = [];
  let visible = opts.visible ?? true;
  const visibilityListeners = new Set<() => void>();
  const conn = new LiveConnection({
    createSource: (url) => {
      const s = new FakeSource(url);
      sources.push(s);
      return s;
    },
    fetchStatus: () => new Promise((resolve) => checks.push(resolve)),
    visibility: {
      isVisible: () => visible,
      onChange: (cb) => {
        visibilityListeners.add(cb);
        return () => visibilityListeners.delete(cb);
      },
    },
    setTimer: (fn, ms) => {
      const t = { id: timers.length + 1, fn, ms, cleared: false, fired: false };
      timers.push(t);
      return t.id;
    },
    clearTimer: (id) => {
      const t = timers.find((x) => x.id === id);
      if (t) t.cleared = true;
    },
  });
  const pending = () => timers.filter((t) => !t.cleared && !t.fired);
  return {
    conn,
    sources,
    checks,
    timers,
    pending,
    /** Runs the one timer that is due. */
    fireTimer() {
      const due = pending();
      if (due.length !== 1) throw new Error(`${due.length} timers pending`);
      due[0]!.fired = true;
      due[0]!.fn();
    },
    setVisible(v: boolean) {
      visible = v;
      for (const cb of [...visibilityListeners]) cb();
    },
    visibilityListeners,
    last: () => sources[sources.length - 1]!,
    open: () => sources.filter((s) => !s.closed),
  };
}

/** Lets the answer of a fake status check reach the connection. */
const settle = () => new Promise<void>((r) => setImmediate(r));

describe("R183: LiveConnection opens one source per tab, only while the document is seen", () => {
  it("R183: opens one source when first visible, closes it when hidden, opens a new one when seen again", () => {
    const t = setup();
    t.conn.start();
    expect(t.sources).toHaveLength(1);
    expect(t.last().url).toBe("/api/events");
    expect(t.conn.state).toEqual(connecting(0));
    t.setVisible(false);
    expect(t.sources[0]!.closed).toBe(true);
    expect(t.conn.state).toEqual(OFF);
    t.setVisible(true);
    expect(t.sources).toHaveLength(2);
    expect(t.open()).toEqual([t.sources[1]]);
    t.conn.stop();
  });

  it("R183: two subscriptions share the one source, and each gets the data of its kind", () => {
    const t = setup();
    const got: unknown[][] = [[], [], []];
    const offA = t.conn.subscribe("analysis", (d) => got[0]!.push(d));
    t.conn.subscribe("analysis", (d) => got[1]!.push(d));
    t.conn.subscribe("workspace", (d) => got[2]!.push(d));
    expect(t.sources).toHaveLength(0);
    t.conn.start();
    expect(t.sources).toHaveLength(1);
    t.last().open();
    const data = { runId: "0f8e2c4a-1b3d-4e5f-8a9b-c0d1e2f3a4b5", workspaceId: 1, sessionId: "5a1b2c3d-0000-4000-8000-000000000001" };
    t.last().fire("analysis", { data: JSON.stringify(data) });
    expect(got).toEqual([[data], [data], []]);
    offA();
    t.last().fire("workspace", { data: '{"workspaceId":1}' });
    t.last().fire("analysis", { data: JSON.stringify(data) });
    expect(got).toEqual([[data], [data, data], [{ workspaceId: 1 }]]);
    // A subscription after the start needs no source of its own.
    t.conn.subscribe("status", () => {});
    expect(t.sources).toHaveLength(1);
    t.conn.stop();
  });

  it("R183: data that is no JSON reaches no handler", () => {
    const t = setup();
    const got: unknown[] = [];
    t.conn.subscribe("status", (d) => got.push(d));
    t.conn.start();
    t.last().open();
    t.last().fire("status", { data: "{not json" });
    t.last().fire("status", {});
    expect(got).toEqual([]);
    t.conn.stop();
  });

  it("R183: start, stop and start again leave exactly one open source and one visibility listener", () => {
    const t = setup();
    t.conn.start();
    t.conn.start();
    expect(t.sources).toHaveLength(1);
    t.conn.stop();
    expect(t.open()).toEqual([]);
    expect(t.visibilityListeners.size).toBe(0);
    expect(t.conn.state).toEqual(OFF);
    t.conn.start();
    expect(t.sources).toHaveLength(2);
    expect(t.open()).toEqual([t.sources[1]]);
    expect(t.visibilityListeners.size).toBe(1);
    t.conn.stop();
  });

  it("R183: the events of a source that was closed change nothing", () => {
    const t = setup();
    const rereads: number[] = [];
    t.conn.onReread(() => rereads.push(1));
    t.conn.start();
    const first = t.last();
    t.setVisible(false);
    first.fire("open");
    first.fire("error");
    expect(t.conn.state).toEqual(OFF);
    expect(rereads).toEqual([]);
    t.setVisible(true);
    first.fire("open"); // still the old one
    expect(t.conn.state).toEqual(connecting(0));
    t.last().open();
    expect(rereads).toEqual([1]);
    t.conn.stop();
  });
});

describe("R184: LiveConnection when the stream fails", () => {
  it("R184, R392: the button pressed while the browser waits after an error puts a new source in the place of the one that waits", async () => {
    const t = setup();
    t.conn.start();
    t.last().fail(2);
    t.checks[0]!("ok");
    await settle();
    t.fireTimer();
    t.last().fail(0);
    t.conn.retryNow();
    expect(t.sources).toHaveLength(3);
    expect(t.open()).toEqual([t.sources[2]]);
    t.last().open();
    expect(t.conn.state).toEqual(LIVE);
    t.conn.stop();
  });

  it("R184: two errors in a row and a status check that fails on the network: offline, and checked again after 10 s", async () => {
    const t = setup();
    t.conn.start();
    t.last().fail(0);
    expect(t.conn.state).toEqual(connecting(1));
    expect(t.checks).toHaveLength(0);
    t.last().fail(0);
    expect(t.last().closed).toBe(true);
    expect(t.conn.state).toEqual(checking());
    expect(t.checks).toHaveLength(1);
    t.checks[0]!("network");
    await settle();
    expect(t.conn.state).toEqual(offline());
    expect(t.pending().map((x) => x.ms)).toEqual([10_000]);
    t.fireTimer();
    expect(t.checks).toHaveLength(2);
    expect(t.conn.state).toEqual(offline());
    // The server is back but the stream is not yet: wait, then a new source.
    t.checks[1]!("ok");
    await settle();
    expect(t.conn.state).toEqual(stopped(1));
    expect(t.pending().map((x) => x.ms)).toEqual([5_000]);
    expect(t.sources).toHaveLength(1);
    t.fireTimer();
    expect(t.sources).toHaveLength(2);
    expect(t.conn.state).toEqual(waited(connecting(0, 1)));
    // Pressed while the check of that try is on its way: a source is opened at once, and the answer counts no more.
    t.last().fail(2);
    expect([t.conn.state, t.checks.length]).toEqual([waited(checking(1)), 3]);
    t.conn.retryNow();
    expect([t.conn.state, t.checks.length, t.sources.length]).toEqual([connecting(0, 1), 3, 3]);
    t.checks[2]!("network");
    await settle();
    expect(t.conn.state).toEqual(connecting(0, 1));
    t.last().fail(2);
    t.checks[3]!("ok");
    await settle();
    expect(t.conn.state).toEqual(stopped(2));
    t.conn.stop();
  });

  it("R183: hiding the page while offline or stopped drops the waiting timer, and showing it again opens a source at once", async () => {
    for (const answer of ["network", "ok"] as const) {
      const t = setup();
      t.conn.start();
      t.last().fail(2);
      t.checks[0]!(answer);
      await settle();
      expect([answer, t.conn.state]).toEqual([answer, answer === "network" ? offline() : stopped(1)]);
      expect([answer, t.pending()]).toEqual([answer, [expect.objectContaining({ ms: answer === "network" ? 10_000 : 5_000 })]]);
      t.setVisible(false);
      expect([answer, t.conn.state, t.pending()]).toEqual([answer, OFF, []]);
      t.setVisible(true);
      expect([answer, t.sources.length, t.conn.state]).toEqual([answer, 2, connecting(0)]);
      t.conn.stop();
    }
  });

  it("R184: 401 on the status never opens again, not on hide and show, not on the button", async () => {
    const t = setup();
    t.conn.start();
    t.last().fail(2);
    t.checks[0]!("unauthorized");
    await settle();
    expect(t.conn.state).toEqual(NO_SESSION);
    expect(t.pending()).toEqual([]);
    t.setVisible(false);
    t.setVisible(true);
    t.conn.retryNow();
    expect(t.sources).toHaveLength(1);
    expect(t.checks).toHaveLength(1);
    expect(t.conn.state).toEqual(NO_SESSION);
    t.conn.stop();
  });

  it("R184: the waits after a server that answers are 5, 10, 30, 30 s, and the next failure after an open waits 5 s again", async () => {
    const t = setup();
    t.conn.start();
    const waits: number[] = [];
    for (let i = 0; i < 4; i++) {
      t.last().fail(2);
      t.checks[t.checks.length - 1]!("ok");
      await settle();
      waits.push(...t.pending().map((x) => x.ms));
      t.fireTimer();
    }
    expect(waits).toEqual([5_000, 10_000, 30_000, 30_000]);
    expect(t.open()).toEqual([t.last()]);
    t.last().open();
    t.last().fail(2);
    t.checks[t.checks.length - 1]!("ok");
    await settle();
    expect(t.pending().map((x) => x.ms)).toEqual([5_000]);
    t.conn.stop();
    expect(t.pending()).toEqual([]);
  });

  it("R184: the button opens at once and drops the wait", async () => {
    const t = setup();
    t.conn.start();
    t.last().fail(2);
    t.checks[0]!("ok");
    await settle();
    expect(t.pending()).toHaveLength(1);
    t.conn.retryNow();
    expect(t.pending()).toEqual([]);
    expect(t.sources).toHaveLength(2);
    expect(t.conn.state).toEqual(connecting(0, 1));
    t.conn.stop();
  });

  it("R184: an answer that comes after the tab was hidden opens nothing", async () => {
    const t = setup();
    t.conn.start();
    t.last().fail(2);
    t.setVisible(false);
    t.checks[0]!("ok");
    await settle();
    expect(t.conn.state).toEqual(OFF);
    expect(t.pending()).toEqual([]);
    expect(t.sources).toHaveLength(1);
    t.conn.stop();
  });

  it("R184: the late answer of an older check is not taken for the newer one", async () => {
    const t = setup();
    t.conn.start();
    t.last().fail(2);
    t.setVisible(false);
    t.setVisible(true);
    t.last().fail(2);
    expect(t.checks).toHaveLength(2);
    t.checks[0]!("unauthorized"); // the check before the hide
    await settle();
    expect(t.conn.state).toEqual(checking());
    t.checks[1]!("network");
    await settle();
    expect(t.conn.state).toEqual(offline());
    t.conn.stop();
  });

  it("R184: a status check that throws is a network failure", async () => {
    const t = setup();
    const conn = new LiveConnection({
      createSource: (url) => {
        const s = new FakeSource(url);
        t.sources.push(s);
        return s;
      },
      fetchStatus: () => Promise.reject(new Error("boom")),
      visibility: { isVisible: () => true, onChange: () => () => {} },
      setTimer: () => 1,
      clearTimer: () => {},
    });
    conn.start();
    t.last().fail(2);
    await settle();
    expect(conn.state).toEqual(offline());
    conn.stop();
  });
});

describe("R185: LiveConnection asks the screens to read again", () => {
  it("R185: a tab started hidden opens when seen, and its first open asks for a read; so does every later open", () => {
    const t = setup({ visible: false });
    const rereads: number[] = [];
    const off = t.conn.onReread(() => rereads.push(rereads.length));
    t.conn.start();
    expect(t.sources).toHaveLength(0);
    expect(t.conn.state).toEqual(OFF);
    t.setVisible(true);
    expect(t.sources).toHaveLength(1);
    expect(rereads).toEqual([]);
    t.last().open();
    expect(rereads).toEqual([0]);
    t.last().fail(0); // the browser reconnects by itself
    t.last().open();
    expect(rereads).toEqual([0, 1]);
    off();
    t.last().fail(0);
    t.last().open();
    expect(rereads).toEqual([0, 1]);
    t.conn.stop();
  });

  it("R183: the state handlers hear every change until they leave", () => {
    const t = setup();
    const seen: LiveState[] = [];
    const off = t.conn.onState((s) => seen.push(s));
    t.conn.start();
    t.last().open();
    off();
    t.setVisible(false);
    expect(seen).toEqual([connecting(0), LIVE]);
    t.conn.stop();
  });
});

describe("R184: the status check of the browser", () => {
  const fakeFetch = (answer: number | "throw", body = "") => {
    const calls: [string, RequestInit | undefined][] = [];
    const fn = async (url: string, init?: RequestInit) => {
      calls.push([url, init]);
      if (answer === "throw") throw new TypeError("Failed to fetch");
      return new Response(body, { status: answer });
    };
    return { fn, calls };
  };

  it("R184: 401 is no session, a network failure is network, any other answer of our server means that it is there", async () => {
    const ours = '{"app":"code-flow-viewer","version":"v"}';
    const cases = [
      [401, "", "unauthorized"], [200, ours, "ok"], [503, '{"error":"server_stopping"}', "ok"], [500, '{"error":"internal"}', "ok"], ["throw", "", "network"],
      // Another program under the port of a server that ended (R395).
      [200, "<!doctype html><title>x</title>", "network"], [200, '{"app":"other"}', "network"], [200, "null", "network"], [404, '{"error":"not_found"}', "network"], [502, "bad gateway", "network"],
    ] as const;
    for (const [answer, body, outcome] of cases) {
      const f = fakeFetch(answer, body);
      expect([answer, body, await checkServer(f.fn)]).toEqual([answer, body, outcome]);
      expect(f.calls).toEqual([["/api/status", { credentials: "same-origin", headers: { "x-cfv-page": "" }, signal: expect.any(AbortSignal) }]]);
    }
  });

  it("R184: a status check without an answer in 10 s counts as the network, so the header does not stay in checking", async () => {
    expect(STATUS_CHECK_TIMEOUT_MS).toBe(10_000);
    const clock = new AbortController();
    const timeout = vi.spyOn(AbortSignal, "timeout").mockReturnValue(clock.signal);
    try {
      const hanging = (_url: string, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => init?.signal?.addEventListener("abort", () => reject(init.signal!.reason)));
      const outcome = checkServer(hanging);
      expect(timeout).toHaveBeenCalledWith(STATUS_CHECK_TIMEOUT_MS);
      clock.abort(new DOMException("The operation timed out.", "TimeoutError"));
      expect(await outcome).toBe("network");
    } finally {
      timeout.mockRestore();
    }
  });
});
