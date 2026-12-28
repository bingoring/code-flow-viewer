import { PassThrough } from "node:stream";
import type { FastifyInstance } from "fastify";
import type { ServerEvent } from "../../shared/api";

export const EVENT_STREAM_LIMIT = 16; // R180
export const HEARTBEAT_MS = 25_000; // R179
export const ANALYSIS_COALESCE_MS = 500; // R181
export const STREAM_BACKLOG_BYTES = 64 * 1024; // R321: an event is about 200 bytes, so a stream that is read never gets there

const RETRY = "retry: 3000\n\n"; // R178: the browser waits 3 s before it reconnects
const HEARTBEAT = ": \n\n"; // R179: a comment line

export interface EventHub {
  publish(e: ServerEvent, opts?: { terminal?: boolean }): void; // terminal: flush the run's pending event now (R181)
  /** R178, R180: registers the stream; a refusal when full or closed (the route answers 503). */
  open(): { stream: PassThrough; close(): void } | { refused: "too_many_streams" | "server_stopping" };
  readonly size: number;
  close(): void; // R182: ends every stream and refuses new ones
}

type Timer = ReturnType<typeof setTimeout>;

interface Stream {
  readonly stream: PassThrough;
  heartbeat: Timer | null;
  gone: boolean;
}

/** R181: per run, the last time an event went out, the event held for the window, and the window's timer. */
interface Coalesce {
  lastSentAt: number;
  pending: ServerEvent | null;
  timer: Timer | null;
}

const unref = (t: Timer): void => {
  (t as { unref?: () => void }).unref?.();
};

/**
 * R178-R182: the open event streams of the screens. publish is synchronous and never throws: a stream whose
 * write fails is dropped, and the others still get the event.
 */
export function createEventHub(opts: { now?: () => number; setTimer?: typeof setTimeout; clearTimer?: typeof clearTimeout } = {}): EventHub {
  const now = opts.now ?? (() => Date.now());
  const setTimer = opts.setTimer ?? setTimeout;
  const clearTimer = opts.clearTimer ?? clearTimeout;
  const streams = new Set<Stream>();
  const runs = new Map<string, Coalesce>();
  let closed = false;

  // R179: leaves the list and stops its timer; safe to call more than once.
  const drop = (s: Stream): void => {
    if (s.gone) return;
    s.gone = true;
    streams.delete(s);
    if (s.heartbeat !== null) clearTimer(s.heartbeat);
    s.heartbeat = null;
  };

  /** The response goes down with the stream; publish never throws. */
  const cut = (s: Stream): void => {
    drop(s);
    try {
      s.stream.destroy();
    } catch {
      // gone already
    }
  };

  // R179: false when the stream is gone, its write failed or its reader fell behind (R321); the stream is then dropped.
  const write = (s: Stream, text: string): boolean => {
    const { stream } = s;
    if (s.gone || stream.destroyed || stream.writableEnded) {
      drop(s);
      return false;
    }
    try {
      stream.write(text);
    } catch {
      cut(s);
      return false;
    }
    // R321: what waits on both sides of the stream (PassThrough) for a client that does not read. The browser connects again and reads everything (R185).
    if (stream.readableLength + stream.writableLength > STREAM_BACKLOG_BYTES) {
      cut(s);
      return false;
    }
    return true;
  };

  const end = (s: Stream): void => {
    drop(s);
    if (!s.stream.destroyed && !s.stream.writableEnded) s.stream.end();
  };

  // R178: one block per event; ids only.
  const send = (e: ServerEvent): void => {
    const text = `event: ${e.kind}\ndata: ${JSON.stringify(e.data)}\n\n`;
    for (const s of [...streams]) write(s, text);
  };

  const beat = (s: Stream): void => {
    const t = setTimer(() => {
      s.heartbeat = null;
      if (write(s, HEARTBEAT) && !s.gone) beat(s);
    }, HEARTBEAT_MS);
    unref(t);
    s.heartbeat = t;
  };

  return {
    publish(e, o) {
      if (closed) return;
      if (e.kind !== "analysis") {
        send(e);
        return;
      }
      const runId = e.data.runId;
      let st = runs.get(runId);
      // R181: an end state goes at once; what was held is older, so it is dropped.
      if (o?.terminal === true) {
        if (st?.timer) clearTimer(st.timer);
        runs.delete(runId);
        send(e);
        return;
      }
      if (st === undefined) {
        st = { lastSentAt: -Infinity, pending: null, timer: null };
        runs.set(runId, st);
      }
      const at = now();
      if (st.timer === null && at - st.lastSentAt >= ANALYSIS_COALESCE_MS) {
        st.lastSentAt = at;
        send(e);
        return;
      }
      st.pending = e; // the latest one wins
      if (st.timer === null) {
        const held = st;
        const wait = Math.min(ANALYSIS_COALESCE_MS, Math.max(0, ANALYSIS_COALESCE_MS - (at - held.lastSentAt)));
        held.timer = setTimer(() => {
          held.timer = null;
          const p = held.pending;
          held.pending = null;
          if (p === null) return;
          held.lastSentAt = now();
          send(p);
        }, wait);
        unref(held.timer);
      }
    },

    open() {
      if (closed) return { refused: "server_stopping" };
      if (streams.size >= EVENT_STREAM_LIMIT) return { refused: "too_many_streams" };
      const s: Stream = { stream: new PassThrough(), heartbeat: null, gone: false };
      // R179: the client went away (the server destroys the stream) or the stream failed.
      s.stream.on("close", () => drop(s));
      s.stream.on("error", () => drop(s));
      streams.add(s);
      s.stream.write(RETRY);
      beat(s);
      return { stream: s.stream, close: () => end(s) };
    },

    get size() {
      return streams.size;
    },

    close() {
      if (closed) return;
      closed = true;
      for (const st of runs.values()) if (st.timer !== null) clearTimer(st.timer);
      runs.clear();
      for (const s of [...streams]) end(s);
    },
  };
}

export const EVENTS_PATH = "/api/events";

/** R178-R180: GET /api/events. The app's hooks have already checked the Host and the cookie, and add the R21 headers. */
export function registerEventRoutes(app: FastifyInstance, hub: EventHub): void {
  // No HEAD route: a HEAD must not take one of the 16 streams.
  app.get(EVENTS_PATH, { exposeHeadRoute: false }, async (_request, reply) => {
    const opened = hub.open();
    if ("refused" in opened) return reply.code(503).send({ error: opened.refused });
    // R179: the response is over (the client went away, or the stream ended).
    reply.raw.once("close", opened.close);
    return reply.header("content-type", "text/event-stream; charset=utf-8").send(opened.stream);
  });
}
