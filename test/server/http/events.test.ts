import { connect, type AddressInfo } from "node:net";
import { getDefaultHighWaterMark, setDefaultHighWaterMark, type PassThrough } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ServerEvent } from "../../../src/shared/api";
import { buildApp, type App, type AppDeps } from "../../../src/server/http/app";
import { ANALYSIS_COALESCE_MS, createEventHub, EVENT_STREAM_LIMIT, HEARTBEAT_MS, STREAM_BACKLOG_BYTES, type EventHub } from "../../../src/server/http/events";
import { OpenTokens, WebSessions } from "../../../src/server/http/openTokens";
import { KEY } from "../../helpers/appSession";
import { openEventStream, type EventStreamClient } from "../../helpers/eventStream";
import { waitFor } from "../../helpers/wait";

const SEC = { "content-security-policy": "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'", "x-frame-options": "DENY", "x-content-type-options": "nosniff", "referrer-policy": "no-referrer" };
const RETRY = "retry: 3000\n\n";

const run = (runId: string, sessionId = "s-1"): ServerEvent => ({ kind: "analysis", data: { runId, workspaceId: 1, sessionId } });
const block = (e: ServerEvent): string => `event: ${e.kind}\ndata: ${JSON.stringify(e.data)}\n\n`;

describe("EventHub (R179, R181)", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  /** Everything the stream holds now; the readable side is never piped in these tests. */
  const take = (s: PassThrough): string => {
    let out = "";
    for (let c = s.read() as Buffer | null; c !== null; c = s.read() as Buffer | null) out += c.toString("utf8");
    return out;
  };
  const opened = (hub: EventHub) => {
    const h = hub.open();
    if ("refused" in h) throw new Error(h.refused);
    return h;
  };

  it("R179: a comment line comes every 25 s; a closed or destroyed stream leaves the list and its timer stops", async () => {
    vi.useFakeTimers();
    const hub = createEventHub();
    const a = opened(hub);
    const b = opened(hub);
    expect(take(a.stream)).toBe(RETRY);
    expect(take(b.stream)).toBe(RETRY);
    expect(hub.size).toBe(2);

    vi.advanceTimersByTime(HEARTBEAT_MS - 1);
    expect(take(a.stream)).toBe("");
    vi.advanceTimersByTime(1);
    expect(take(a.stream)).toBe(": \n\n");
    vi.advanceTimersByTime(HEARTBEAT_MS);
    expect(take(a.stream)).toBe(": \n\n");
    expect(take(b.stream)).toBe(": \n\n: \n\n");

    // The client went away: the server destroys the stream ('close' comes on the next tick).
    b.stream.destroy();
    await new Promise((r) => process.nextTick(r));
    expect(hub.size).toBe(1);
    a.close();
    a.close(); // a second close is a no-op
    expect(hub.size).toBe(0);
    expect(a.stream.writableEnded).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("R179: a stream whose write fails is dropped; publish never throws and the others still get the event", () => {
    vi.useFakeTimers();
    const hub = createEventHub();
    const bad = opened(hub);
    const good = opened(hub);
    take(good.stream);
    bad.stream.write = () => {
      throw new Error("write failed");
    };
    const e: ServerEvent = { kind: "workspace", data: { workspaceId: 3 } };
    expect(() => hub.publish(e)).not.toThrow();
    expect(hub.size).toBe(1);
    expect(take(good.stream)).toBe(block(e));
    // A stream that already ended is dropped instead of written to.
    good.stream.end();
    expect(() => hub.publish(e)).not.toThrow();
    expect(hub.size).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("R181: five events of one run 100 ms apart: the first at once, then one every 500 ms with the latest value", () => {
    vi.useFakeTimers();
    const hub = createEventHub();
    const h = opened(hub);
    take(h.stream);
    // Events of one run carry the same ids; the session id differs here only to tell them apart.
    const events = [1, 2, 3, 4, 5].map((n) => run("r1", `s-${n}`));
    hub.publish(events[0]!);
    expect(take(h.stream)).toBe(block(events[0]!));
    for (const e of events.slice(1)) {
      vi.advanceTimersByTime(100);
      hub.publish(e);
      expect(take(h.stream)).toBe("");
    }
    vi.advanceTimersByTime(ANALYSIS_COALESCE_MS - 400 - 1); // t = 499
    expect(take(h.stream)).toBe("");
    vi.advanceTimersByTime(1); // t = 500
    expect(take(h.stream)).toBe(block(events[4]!));

    // More events keep the pace: one every 500 ms, never two inside the window.
    const later = [6, 7, 8, 9, 10, 11].map((n) => run("r1", `s-${n}`));
    const got: string[] = [];
    for (const e of later) {
      vi.advanceTimersByTime(100);
      hub.publish(e);
      got.push(take(h.stream));
    }
    vi.advanceTimersByTime(ANALYSIS_COALESCE_MS);
    got.push(take(h.stream));
    // s-6..s-9 (t = 600..900) wait for t = 1000, when s-9 is the latest; s-10 (t = 1000) and s-11 (t = 1100) wait for t = 1500.
    expect(got).toEqual(["", "", "", "", block(later[3]!), "", block(later[5]!)]);
    vi.advanceTimersByTime(10 * ANALYSIS_COALESCE_MS);
    expect(take(h.stream)).toBe("");
    h.close();
  });

  it("R181: a terminal event drops what is held and goes at once; runs are not merged; status, workspace and settings go at once", () => {
    vi.useFakeTimers();
    const hub = createEventHub();
    const h = opened(hub);
    take(h.stream);

    const first = run("r1", "s-1");
    const held = run("r1", "s-2");
    const end = run("r1", "s-3");
    hub.publish(first);
    vi.advanceTimersByTime(100);
    hub.publish(held);
    vi.advanceTimersByTime(100);
    hub.publish(end, { terminal: true });
    expect(take(h.stream)).toBe(block(first) + block(end));
    vi.advanceTimersByTime(10 * ANALYSIS_COALESCE_MS);
    expect(take(h.stream)).toBe("");
    expect(vi.getTimerCount()).toBe(1); // only the heartbeat

    // Two runs at the same moment: each one's first event goes at once.
    const a = run("ra");
    const b = run("rb");
    hub.publish(a);
    hub.publish(b);
    expect(take(h.stream)).toBe(block(a) + block(b));

    const others: ServerEvent[] = [
      { kind: "status", data: {} },
      { kind: "status", data: {} },
      { kind: "workspace", data: { workspaceId: 2 } },
      { kind: "workspace", data: { workspaceId: 2 } },
      { kind: "settings", data: {} },
    ];
    for (const e of others) hub.publish(e);
    expect(take(h.stream)).toBe(others.map(block).join(""));
    h.close();
  });

  it("R181: two runs in one window each hold their own latest event, and send it at their own pace", () => {
    vi.useFakeTimers();
    const hub = createEventHub();
    const h = opened(hub);
    take(h.stream);
    const a = [1, 2, 3].map((n) => run("ra", `a-${n}`));
    const b = [1, 2, 3].map((n) => run("rb", `b-${n}`));
    hub.publish(a[0]!); // t = 0
    vi.advanceTimersByTime(200);
    hub.publish(b[0]!); // t = 200
    expect(take(h.stream)).toBe(block(a[0]!) + block(b[0]!));
    vi.advanceTimersByTime(100);
    for (const e of [a[1]!, b[1]!, a[2]!, b[2]!]) hub.publish(e); // t = 300
    expect(take(h.stream)).toBe("");
    vi.advanceTimersByTime(200); // t = 500: the window of ra
    expect(take(h.stream)).toBe(block(a[2]!));
    vi.advanceTimersByTime(200); // t = 700: the window of rb
    expect(take(h.stream)).toBe(block(b[2]!));

    // One run ends while both hold an event: only its own is dropped.
    hub.publish(a[0]!);
    hub.publish(b[0]!);
    hub.publish(a[1]!, { terminal: true });
    expect(take(h.stream)).toBe(block(a[1]!));
    vi.advanceTimersByTime(ANALYSIS_COALESCE_MS);
    expect(take(h.stream)).toBe(block(b[0]!));
    h.close();
  });

  it("R321: a stream nobody reads is cut once 64 KiB wait in it; the others go on, and one that is read never gets there", async () => {
    vi.useFakeTimers();
    const hub = createEventHub();
    const stuck = opened(hub);
    const read = opened(hub);
    const e: ServerEvent = { kind: "workspace", data: { workspaceId: 1 } };
    const size = Buffer.byteLength(block(e));
    const fits = Math.floor((STREAM_BACKLOG_BYTES - RETRY.length) / size);
    let got = take(read.stream);
    for (let i = 0; i < fits; i++) {
      hub.publish(e);
      got += take(read.stream);
    }
    expect([hub.size, stuck.stream.destroyed]).toEqual([2, false]);
    hub.publish(e);
    got += take(read.stream);
    expect([hub.size, stuck.stream.destroyed]).toEqual([1, true]);
    // Ten times the limit has no effect on the one that is read.
    for (let i = 0; i < 10 * fits; i++) {
      hub.publish(e);
      got += take(read.stream);
    }
    expect(got).toBe(RETRY + block(e).repeat(11 * fits + 1));
    expect(hub.size).toBe(1);
    expect(vi.getTimerCount()).toBe(1); // the heartbeat of the one left
    read.close();
  });

  it("R321: what waits on both sides of a stream counts, where one side alone takes less than the limit", () => {
    vi.useFakeTimers();
    const before = getDefaultHighWaterMark(false);
    setDefaultHighWaterMark(false, 16 * 1024); // the size on Windows
    try {
      const hub = createEventHub();
      const { stream } = opened(hub);
      const e: ServerEvent = { kind: "workspace", data: { workspaceId: 1 } };
      const fits = Math.floor((STREAM_BACKLOG_BYTES - RETRY.length) / Buffer.byteLength(block(e)));
      // The event between the two sides counts on both.
      for (let i = 0; i < fits - 1; i++) hub.publish(e);
      expect([hub.size, stream.readableLength < STREAM_BACKLOG_BYTES / 2]).toEqual([1, true]);
      for (let i = 0; i < 2; i++) hub.publish(e);
      expect([hub.size, stream.destroyed]).toEqual([0, true]);
    } finally {
      setDefaultHighWaterMark(false, before);
    }
  });

  it("R180, R182: close ends every stream, clears held events and timers, and refuses new streams and events", () => {
    vi.useFakeTimers();
    const hub = createEventHub();
    const a = opened(hub);
    const b = opened(hub);
    take(a.stream);
    take(b.stream);
    hub.publish(run("r1", "s-1"));
    hub.publish(run("r1", "s-2")); // held
    take(a.stream);
    hub.close();
    expect(hub.size).toBe(0);
    expect(a.stream.writableEnded).toBe(true);
    expect(b.stream.writableEnded).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
    hub.publish({ kind: "status", data: {} });
    expect(take(a.stream)).toBe("");
    expect(hub.open()).toEqual({ refused: "server_stopping" });
    hub.close(); // idempotent
  });
});

describe("GET /api/events (R178, R179, R180)", () => {
  let app: App | null = null;
  let hub: EventHub;
  let port = 0;
  const clients: Array<{ destroy(): void }> = [];

  afterEach(async () => {
    for (const c of clients.splice(0)) c.destroy();
    hub?.close();
    await app?.close();
    app = null;
  });

  async function start(): Promise<AppDeps> {
    hub = createEventHub();
    const deps: AppDeps = {
      key: KEY, port: () => port, tokens: new OpenTokens(), sessions: new WebSessions(), stopping: () => false,
      health: () => ({ app: "code-flow-viewer", version: "v", instanceId: "i", pid: 1, port, startedAt: "s", busy: false }),
      status: () => ({ app: "code-flow-viewer", version: "v", instanceId: "i", startedAt: "s", dataDir: "/d", schemaVersion: 1, sessionStartEvents: 0, probeRunning: false, lastProbe: null, activeRun: null }),
      assets: new Map(), probe: { run: vi.fn() }, onStopRequested: vi.fn(), log: () => {},
      events: hub,
    };
    app = buildApp(deps);
    await app.listen({ port: 0, host: "127.0.0.1" });
    port = (app.server.address() as AddressInfo).port;
    return deps;
  }

  type Client = EventStreamClient;
  const get = async (screen?: ReturnType<typeof screenOf>): Promise<Client> => {
    const c = await openEventStream(port, screen);
    clients.push(c);
    return c;
  };
  const screenOf = (deps: AppDeps) => ({ cookie: `cfv_session=${deps.sessions.create()}`, "x-cfv-page": deps.sessions.pageKey });

  it("R178: 401 without a cookie; with one, an open event stream with the R21 headers, retry first, then each event as one block at once", async () => {
    const deps = await start();
    const anon = await get();
    expect(anon.status).toBe(401);
    expect(await anon.ended).toBe(true);
    expect(JSON.parse(anon.text())).toEqual({ error: "no_session" });
    expect(hub.size).toBe(0);

    const c = await get(screenOf(deps));
    expect(c.status).toBe(200);
    expect(c.headers["content-type"]).toBe("text/event-stream; charset=utf-8");
    expect(c.headers["cache-control"]).toBe("no-store");
    expect(c.headers).toMatchObject(SEC);
    expect(await waitFor(() => c.text() === RETRY, 2000, 5)).toBe(true);
    expect(hub.size).toBe(1);

    const e: ServerEvent = { kind: "analysis", data: { runId: "r1", workspaceId: 1, sessionId: "s-1" } };
    hub.publish(e);
    expect(await waitFor(() => c.text().length > RETRY.length, 2000, 5)).toBe(true);
    expect(c.text()).toBe(RETRY + "event: analysis\ndata: {\"runId\":\"r1\",\"workspaceId\":1,\"sessionId\":\"s-1\"}\n\n");
    const w: ServerEvent = { kind: "workspace", data: { workspaceId: 7 } };
    hub.publish(w);
    expect(await waitFor(() => c.text().endsWith(block(w)), 2000, 5)).toBe(true);
    expect(c.text()).toBe(RETRY + block(e) + block(w));
    // The open stream is a request in the handler pipeline; the 401 above is not (R182).
    expect(await waitFor(() => app!.inFlight() === 1, 2000, 5)).toBe(true);
  });

  it("R179: when the client goes away the stream leaves the hub and the request is no longer in flight", async () => {
    const deps = await start();
    const c = await get(screenOf(deps));
    expect(await waitFor(() => c.text() === RETRY, 2000, 5)).toBe(true);
    expect(hub.size).toBe(1);
    c.destroy();
    expect(await waitFor(() => hub.size === 0 && app!.inFlight() === 0, 2000, 5)).toBe(true);
    // Later events go nowhere and do not throw.
    expect(() => hub.publish({ kind: "status", data: {} })).not.toThrow();
  });

  it("R321: a client that stops reading is disconnected and gives its place back; the server keeps no more than its share", async () => {
    const deps = await start();
    const socket = connect(port, "127.0.0.1");
    clients.push(socket);
    socket.on("error", () => {});
    socket.write(`GET /api/events HTTP/1.1\r\nhost: 127.0.0.1:${port}\r\ncookie: ${screenOf(deps).cookie}\r\nx-cfv-page: ${deps.sessions.pageKey}\r\n\r\n`);
    expect(await waitFor(() => hub.size === 1, 2000, 5)).toBe(true);
    socket.pause();
    // The socket buffers of the machine take the first part, so this goes on until they are full.
    const e: ServerEvent = { kind: "workspace", data: { workspaceId: 1 } };
    let sent = 0;
    while (hub.size === 1 && sent < 400_000) {
      for (let i = 0; i < 500; i++, sent++) hub.publish(e);
      await new Promise((r) => setImmediate(r));
    }
    expect(hub.size).toBe(0);
    expect(await waitFor(() => app!.inFlight() === 0, 2000, 5)).toBe(true);
    // The place is free, and a client that comes back gets its events.
    const back = await get(screenOf(deps));
    expect(await waitFor(() => back.text() === RETRY, 2000, 5)).toBe(true);
    hub.publish(e);
    expect(await waitFor(() => back.text() === RETRY + block(e), 2000, 5)).toBe(true);
  });

  it("R180: 16 streams at most (the 17th is 503 too_many_streams); after close every stream ends and new ones are 503 server_stopping", async () => {
    const deps = await start();
    const screen = screenOf(deps);
    const open: Client[] = [];
    for (let i = 0; i < EVENT_STREAM_LIMIT; i++) open.push(await get(screen));
    expect(open.every((c) => c.status === 200)).toBe(true);
    expect(await waitFor(() => open.every((c) => c.text() === RETRY), 2000, 5)).toBe(true);
    expect(hub.size).toBe(EVENT_STREAM_LIMIT);

    const extra = await get(screen);
    expect(extra.status).toBe(503);
    expect(await extra.ended).toBe(true);
    expect(JSON.parse(extra.text())).toEqual({ error: "too_many_streams" });
    expect(extra.headers).toMatchObject({ ...SEC, "cache-control": "no-store" });
    expect(hub.size).toBe(EVENT_STREAM_LIMIT);

    hub.close();
    expect(await Promise.all(open.map((c) => c.ended))).toEqual(open.map(() => true));
    expect(hub.size).toBe(0);
    const late = await get(screen);
    expect(late.status).toBe(503);
    expect(await late.ended).toBe(true);
    expect(JSON.parse(late.text())).toEqual({ error: "server_stopping" });
    expect(await waitFor(() => app!.inFlight() === 0, 2000, 5)).toBe(true);
  });
});
