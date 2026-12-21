import { describe, it, expect } from "vitest";
import type { ServerEvent } from "../../src/shared/api";
import {
  mergeProgressScopes,
  mergeSessionListScopes,
  mergeSettingsScopes,
  ReloadQueue,
  reloadPlanOf,
  serverEventOf,
  type ProgressScope,
  type SessionListScope,
  type SettingsScope,
} from "../../src/web/reload";

/** A promise the test settles itself. */
function deferred() {
  let resolve!: () => void;
  let reject!: (e: Error) => void;
  const promise = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** Lets the promise callbacks that are due run. */
const settle = () => new Promise<void>((r) => setImmediate(r));

const RUN = "0f8e2c4a-1b3d-4e5f-8a9b-c0d1e2f3a4b5";
const OTHER_RUN = "1f8e2c4a-1b3d-4e5f-8a9b-c0d1e2f3a4b5";
const analysisOf = (runId: string, workspaceId: number): ServerEvent => ({ kind: "analysis", data: { runId, workspaceId, sessionId: "5a1b2c3d-0000-4000-8000-000000000001" } });
const workspaceOf = (workspaceId: number): ServerEvent => ({ kind: "workspace", data: { workspaceId } });
const STATUS: ServerEvent = { kind: "status", data: {} };
const SETTINGS: ServerEvent = { kind: "settings", data: {} };

describe("R185: one read at a time per screen", () => {
  it("R185: two requests during a read run once after it, with a scope that covers both", async () => {
    const reads: { scope: SessionListScope; done: ReturnType<typeof deferred> }[] = [];
    const queue = new ReloadQueue<SessionListScope>((scope) => {
      const done = deferred();
      reads.push({ scope, done });
      return done.promise;
    }, mergeSessionListScopes);

    expect(queue.busy).toBe(false);
    queue.request({ all: false, analysesOf: new Set([1]) });
    expect(queue.busy).toBe(true);
    queue.request({ all: false, analysesOf: new Set([2]) });
    queue.request({ all: false, analysesOf: new Set([3]) });
    expect(reads).toHaveLength(1);

    reads[0]!.done.resolve();
    await settle();
    expect(reads).toHaveLength(2);
    expect(reads[1]!.scope).toEqual({ all: false, analysesOf: new Set([2, 3]) });
    expect(queue.busy).toBe(true);

    reads[1]!.done.resolve();
    await settle();
    expect(reads).toHaveLength(2);
    expect(queue.busy).toBe(false);

    // Idle again: the next request reads at once.
    queue.request({ all: true });
    expect(reads).toHaveLength(3);
    expect(reads[2]!.scope).toEqual({ all: true });
    reads[2]!.done.resolve();
    await settle();
  });

  it("R185: a read of the analyses asked during a whole read runs after it, so the late whole read cannot overwrite the newer analyses", async () => {
    const server = { analyses: "before" };
    const screen = { analyses: "nothing" };
    const reads: { scope: SessionListScope; done: ReturnType<typeof deferred> }[] = [];
    const queue = new ReloadQueue<SessionListScope>(async (scope) => {
      const seen = server.analyses; // what the server answered when the read began
      const done = deferred();
      reads.push({ scope, done });
      await done.promise;
      screen.analyses = seen;
    }, mergeSessionListScopes);

    queue.request({ all: true }); // slow: e.g. the refresh of outside copies
    server.analyses = "after"; // an analysis ended meanwhile
    queue.request({ all: false, analysesOf: new Set([1]) }); // its event
    expect(reads.map((r) => r.scope)).toEqual([{ all: true }]);

    reads[0]!.done.resolve();
    await settle();
    expect(screen.analyses).toBe("before");
    expect(reads.map((r) => r.scope)).toEqual([{ all: true }, { all: false, analysesOf: new Set([1]) }]);
    reads[1]!.done.resolve();
    await settle();
    expect(screen.analyses).toBe("after");
  });

  it("R185: a read that fails does not leave the queue busy", async () => {
    const reads: ReturnType<typeof deferred>[] = [];
    const queue = new ReloadQueue<ProgressScope>(() => {
      const done = deferred();
      reads.push(done);
      return done.promise;
    }, mergeProgressScopes);
    queue.request({ context: false });
    queue.request({ context: false });
    reads[0]!.reject(new Error("network"));
    await settle();
    expect(reads).toHaveLength(2);
    reads[1]!.reject(new Error("network"));
    await settle();
    expect(queue.busy).toBe(false);
    queue.request({ context: false });
    expect(reads).toHaveLength(3);
    reads[2]!.resolve();
    await settle();
  });

  it("R185: a read that throws before it returns a promise does not leave the queue busy either", async () => {
    let calls = 0;
    const queue = new ReloadQueue<ProgressScope>(() => {
      calls++;
      throw new Error("bad");
    }, mergeProgressScopes);
    queue.request({ context: false });
    await settle();
    expect(queue.busy).toBe(false);
    queue.request({ context: false });
    await settle();
    expect(calls).toBe(2);
  });
});

describe("R185: the scope of requests that came together", () => {
  it("R185: the session list reads everything when one request does, otherwise the analyses of every workspace asked", () => {
    expect(mergeSessionListScopes({ all: false, analysesOf: new Set([1]) }, { all: false, analysesOf: new Set([1, 2]) })).toEqual({ all: false, analysesOf: new Set([1, 2]) });
    expect(mergeSessionListScopes({ all: true }, { all: false, analysesOf: new Set([2]) })).toEqual({ all: true });
    expect(mergeSessionListScopes({ all: false, analysesOf: new Set([2]) }, { all: true })).toEqual({ all: true });
  });

  it("R185: the settings read every part any request asked for", () => {
    const a: SettingsScope = { workspaces: true, reposOf: new Set([1]), server: false, model: false };
    const b: SettingsScope = { workspaces: false, reposOf: new Set([2]), server: true, model: true };
    expect(mergeSettingsScopes(a, b)).toEqual({ workspaces: true, reposOf: new Set([1, 2]), server: true, model: true });
  });

  it("R185: the progress screen always reads its run, and its workspace and the status when any request asks", () => {
    expect(mergeProgressScopes({ context: false }, { context: true })).toEqual({ context: true });
    expect(mergeProgressScopes({ context: true }, { context: false })).toEqual({ context: true });
    expect(mergeProgressScopes({ context: false }, { context: false })).toEqual({ context: false });
  });
});

describe("R185: what each screen reads again for an event", () => {
  it("R185: the table of three screens and four events", () => {
    const table: [Parameters<typeof reloadPlanOf>[0], ServerEvent, ReturnType<typeof reloadPlanOf>][] = [
      // Session list: an analysis reads only that workspace's analyses; a workspace reads everything. Status and settings are
      // for the open start confirm (R196, R197), which listens itself.
      ["sessions", analysisOf(RUN, 4), { all: false, analysesOf: new Set([4]) }],
      ["sessions", workspaceOf(4), { all: true }],
      ["sessions", STATUS, null],
      ["sessions", SETTINGS, null],
      // Progress: its own run reads the run; status (a run started or ended) reads the run, its workspace's runs and the
      // status, which the start confirm of 「다시 분석」 judges its block by (R196). Another run reads nothing.
      ["analysis", analysisOf(RUN, 4), { context: false }],
      ["analysis", analysisOf(OTHER_RUN, 4), null],
      ["analysis", workspaceOf(4), null],
      ["analysis", STATUS, { context: true }],
      ["analysis", SETTINGS, null],
      // Settings: a workspace reads the list and that workspace's repos; status reads the server, the probe and the list
      // (its counts); settings reads the model. An analysis changes nothing there (its start and end come as status).
      ["settings", analysisOf(RUN, 4), null],
      ["settings", workspaceOf(4), { workspaces: true, reposOf: new Set([4]), server: false, model: false }],
      ["settings", STATUS, { workspaces: true, reposOf: new Set(), server: true, model: false }],
      ["settings", SETTINGS, { workspaces: false, reposOf: new Set(), server: false, model: true }],
    ];
    for (const [screen, event, plan] of table) {
      expect([screen, event.kind, reloadPlanOf(screen, event, { runId: RUN })]).toEqual([screen, event.kind, plan]);
    }
  });

  it("R185: the progress screen knows its run in either case of letters", () => {
    expect(reloadPlanOf("analysis", analysisOf(RUN.toUpperCase(), 4), { runId: RUN })).toEqual({ context: false });
  });

  it("R185: the progress screen without its run reads nothing for an analysis event", () => {
    expect(reloadPlanOf("analysis", analysisOf(RUN, 4), {})).toBeNull();
  });
});

describe("R178, R185: the data of an event, checked before a screen reads by it", () => {
  it("R178: an analysis or workspace event of the right shape keeps its ids; anything else is no event", () => {
    const data = { runId: RUN, workspaceId: 2, sessionId: "5a1b2c3d-0000-4000-8000-000000000001" };
    expect(serverEventOf("analysis", data)).toEqual({ kind: "analysis", data });
    expect(serverEventOf("analysis", { ...data, extra: "x" })).toEqual({ kind: "analysis", data });
    expect(serverEventOf("analysis", { ...data, workspaceId: "2" })).toBeNull();
    expect(serverEventOf("analysis", { runId: RUN })).toBeNull();
    expect(serverEventOf("workspace", { workspaceId: 3 })).toEqual(workspaceOf(3));
    expect(serverEventOf("workspace", { workspaceId: 0 })).toBeNull();
    expect(serverEventOf("workspace", null)).toBeNull();
    expect(serverEventOf("status", {})).toEqual(STATUS);
    expect(serverEventOf("settings", {})).toEqual(SETTINGS);
    expect(serverEventOf("status", "x")).toBeNull();
  });
});
