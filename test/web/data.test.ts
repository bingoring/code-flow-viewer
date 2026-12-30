import { afterEach, describe, it, expect, vi } from "vitest";
import type { getJson } from "../../src/web/api";
import { loadFlow, loadLatestFlows, openFlow, REREAD_AFTER_MS, snippetReader, tellsOfRun, type FlowExtras, type FlowLoad, type FlowPart } from "../../src/web/flow/data";
import type { FlowListItem } from "../../src/shared/api";
import { shopGraph } from "../helpers/flowGraph";
import { FAILED_AT } from "./readFailure";

afterEach(() => void vi.useRealTimers());

type Get = typeof getJson;
type Outcome = Awaited<ReturnType<Get>>;
const ok = (value: unknown): Outcome => ({ kind: "ok", value }) as Outcome;

/** A fake `get` that answers from a table and records the paths it was asked for. */
function fake(table: Record<string, Outcome | (() => Outcome)>) {
  const paths: string[] = [];
  const get = (async (path: string) => {
    paths.push(path);
    const r = table[path];
    if (r === undefined) return { kind: "not_found" };
    return typeof r === "function" ? r() : r;
  }) as Get;
  return { get, paths };
}

const graph = (status: "latest" | "superseded" = "latest") => ({ flow: { ...shopGraph(), id: 5, runId: "run-a", status }, verdicts: {} });
const detail = { analysis: { id: "run-a", workspaceId: 3, sessionId: "S1", codeState: null } };

describe("R130: loadFlow", () => {
  it("R130: reads the flow, then its run, and starts the code status and session view with it", async () => {
    const { get, paths } = fake({
      "/api/flows/5": ok(graph()),
      "/api/analyses/run-a": ok(detail),
      "/api/flows/5/code-status": ok({ comparedWithDefault: false, files: [] }),
      "/api/flows/5/session-view": ok({ activities: [], edits: [], unmappedEdits: 0, otherActivities: 0 }),
    });
    const r = await loadFlow(get, 5);
    expect(r.kind).toBe("ok");
    if (r.kind !== "ok") return;
    expect(r.run).toEqual(ok(detail));
    expect((await r.codeStatus).kind).toBe("ok");
    expect((await r.sessionView).kind).toBe("ok");
    expect(paths[0]).toBe("/api/flows/5");
  });

  it.each([
    ["401", { kind: "no_session" }, "no_session"],
    ["404", { kind: "not_found" }, "not_found"],
  ] as const)("R130: a %s on the flow request ends the screen with %s", async (_n, outcome, kind) => {
    const { get, paths } = fake({ "/api/flows/5": outcome as Outcome });
    expect((await loadFlow(get, 5)).kind).toBe(kind);
    expect(paths).toEqual(["/api/flows/5"]);
  });

  it("R130: an error of the flow request is an error", async () => {
    expect((await loadFlow((async () => ({ kind: "error", at: FAILED_AT })) as Get, 5)).kind).toBe("error");
  });

  it("R130: a failing run request keeps the flow, with the failure", async () => {
    const { get } = fake({ "/api/flows/5": ok(graph()), "/api/analyses/run-a": { kind: "error", at: FAILED_AT } });
    const r = await loadFlow(get, 5);
    expect(r.kind === "ok" && r.run).toEqual({ kind: "error", at: FAILED_AT });
  });

  it("R130: failing code-status and session-view do not fail the flow", async () => {
    const { get } = fake({
      "/api/flows/5": ok(graph()),
      "/api/analyses/run-a": ok(detail),
      "/api/flows/5/code-status": { kind: "error", at: FAILED_AT },
      "/api/flows/5/session-view": { kind: "no_session" },
    });
    const r = await loadFlow(get, 5);
    expect(r.kind).toBe("ok");
    if (r.kind !== "ok") return;
    expect((await r.codeStatus).kind).toBe("error");
    expect((await r.sessionView).kind).toBe("no_session");
  });

  it("R130: code-status and session-view never hold the flow back, even if they never answer", async () => {
    const never = new Promise<Outcome>(() => {});
    const get = (async (p: string) => {
      if (p === "/api/flows/5") return ok(graph());
      if (p === "/api/analyses/run-a") return ok(detail);
      return never;
    }) as Get;
    expect((await loadFlow(get, 5)).kind).toBe("ok");
  });

  it("R130: code-status and session-view are requested while the run's answer is still pending", async () => {
    const paths: string[] = [];
    let releaseRun!: (o: Outcome) => void;
    const get = (async (p: string) => {
      paths.push(p);
      if (p === "/api/flows/5") return ok(graph());
      if (p === "/api/analyses/run-a") return new Promise<Outcome>((r) => (releaseRun = r));
      return { kind: "error", at: FAILED_AT };
    }) as Get;
    const loading = loadFlow(get, 5);
    await new Promise((r) => setTimeout(r, 0));
    expect(paths).toContain("/api/analyses/run-a");
    expect(paths).toContain("/api/flows/5/code-status");
    expect(paths).toContain("/api/flows/5/session-view");
    releaseRun(ok(detail));
    expect((await loading).kind).toBe("ok");
  });

  it("R130: every request carries the abort signal", async () => {
    const seen: (AbortSignal | undefined)[] = [];
    const get = (async (p: string, s?: AbortSignal) => {
      seen.push(s);
      return p === "/api/flows/5" ? ok(graph()) : { kind: "error", at: FAILED_AT };
    }) as Get;
    const c = new AbortController();
    await loadFlow(get, 5, c.signal);
    expect(seen).toHaveLength(5);
    expect(seen.every((s) => s === c.signal)).toBe(true);
  });
});

describe("R130: openFlow", () => {
  const RUN = "/api/analyses/run-a";
  const CODE_STATUS = "/api/flows/5/code-status";
  const VIEW = "/api/flows/5/session-view";
  const EXPLANATIONS = "/api/flows/5/explanations";
  const LATEST = "/api/workspaces/3/sessions/S1/flows";

  /** Opens flow 5 with a `get` whose answers are released by hand, but for the flow and the first one for its run, and records what it hands on. */
  function opened({ status = "latest", run = ok(detail) }: { status?: "latest" | "superseded"; run?: Outcome } = {}) {
    const asked: string[] = [];
    const answers = new Map<string, ((o: Outcome) => void)[]>();
    const get = ((path: string, signal?: AbortSignal) => {
      asked.push(path);
      if (path === "/api/flows/5") return Promise.resolve(ok(graph(status)));
      if (path === RUN && asked.filter((p) => p === RUN).length === 1) return Promise.resolve(run);
      // Like getJson: an aborted request is an "error".
      return new Promise<Outcome>((resolve) => {
        answers.set(path, [...(answers.get(path) ?? []), resolve]);
        signal?.addEventListener("abort", () => resolve({ kind: "error", at: FAILED_AT }));
      });
    }) as Get;
    const loads: FlowLoad[] = [];
    let extras: Partial<FlowExtras> = {};
    /** What had come when the screen draws the flow: React draws once for all that is handed on in one step. */
    let drawnWith: Partial<FlowExtras> | null = null;
    const onLoad = (r: FlowLoad): void => {
      loads.push(r);
      queueMicrotask(() => (drawnWith = extras));
    };
    const reader = openFlow(get, 5, { onLoad, onExtras: (e) => (extras = { ...extras, ...e }) });
    const settle = () => new Promise((r) => setTimeout(r, 0));
    /** Answers the newest request for the path, or the nth of those that wait for it. */
    const answer = async (path: string, o: Outcome, nth = -1) => {
      answers.get(path)!.at(nth)!(o);
      await settle();
    };
    return { reader, asked, loads, extras: () => extras, drawnWith: () => drawnWith, answer, settle };
  }

  it("R130: hands on the flow first and the rest as it comes", async () => {
    const o = opened({ status: "superseded" });
    await o.settle();
    expect(o.loads.map((l) => l.kind)).toEqual(["ok"]);
    expect(o.extras()).toEqual({ run: ok(detail) });
    await o.answer(CODE_STATUS, { kind: "error", at: FAILED_AT });
    expect(o.extras()).toEqual({ run: ok(detail), codeStatus: { kind: "error", at: FAILED_AT } });
    await o.answer(VIEW, ok("view"));
    await o.answer(LATEST, ok({ flows: [] }));
    expect(o.extras()).toEqual({ run: ok(detail), codeStatus: { kind: "error", at: FAILED_AT }, sessionView: ok("view"), latest: [] });
  });

  it("R130: the run is there when the flow is drawn first, so that no lane changes its name", async () => {
    const o = opened();
    await o.settle();
    expect(o.drawnWith()).toEqual({ run: ok(detail) });
  });

  it("R130: once closed it hands on nothing more: an aborted request would look like a failure", async () => {
    const o = opened({ status: "superseded" });
    await o.settle();
    o.reader.close();
    await o.settle();
    expect(o.extras()).toEqual({ run: ok(detail) });
  });

  it("R130: closed before the flow came, it does not hand on the flow", async () => {
    const o = opened();
    o.reader.close();
    await o.settle();
    expect(o.loads).toEqual([]);
    expect(o.extras()).toEqual({});
  });

  describe.each([
    ["run", RUN, ok(detail)],
    ["codeStatus", CODE_STATUS, ok({ comparedWithDefault: true, files: [] })],
    ["sessionView", VIEW, ok("view")],
    ["explanations", EXPLANATIONS, ok({ explanations: [], steps: { total: 2, done: 0, skipped: 0 }, job: null })],
  ] as [FlowPart, string, Outcome][])("R130: reading the %s again", (part, path, good) => {
    /** A flow whose part could not be read. */
    const failed = async (o: Parameters<typeof opened>[0] = {}) => {
      const flow = opened({ run: part === "run" ? { kind: "error", at: FAILED_AT } : ok(detail), ...o });
      await flow.settle();
      if (part !== "run") await flow.answer(path, { kind: "error", at: FAILED_AT });
      return flow;
    };

    it("R130: only that request is sent again, and the part is not known while it is", async () => {
      const o = await failed();
      expect(o.extras()[part]).toEqual({ kind: "error", at: FAILED_AT });
      const before = o.asked.length;
      o.reader.retry(part);
      expect(o.asked.slice(before)).toEqual([path]);
      expect(o.extras()[part]).toBeNull();
      await o.answer(path, good);
      expect(o.extras()[part]).toEqual(good);
      expect(o.asked).toHaveLength(before + 1);
      expect(o.loads).toHaveLength(1);
    });

    it("R130: it can fail again", async () => {
      const o = await failed();
      o.reader.retry(part);
      await o.answer(path, { kind: "error", at: FAILED_AT });
      expect(o.extras()[part]).toEqual({ kind: "error", at: FAILED_AT });
    });

    it("R130: of several reads only the newest counts, whichever answers first", async () => {
      const late = await failed();
      late.reader.retry(part);
      late.reader.retry(part);
      await late.answer(path, good);
      await late.answer(path, { kind: "error", at: FAILED_AT }, -2);
      expect(late.extras()[part]).toEqual(good);

      const early = await failed();
      early.reader.retry(part);
      early.reader.retry(part);
      await early.answer(path, { kind: "error", at: FAILED_AT }, -2);
      expect(early.extras()[part]).toBeNull();
    });

    it("R130: once closed it neither reads again nor forgets what it had", async () => {
      const o = await failed();
      o.reader.close();
      const before = o.asked.length;
      o.reader.retry(part);
      await o.settle();
      expect(o.extras()[part]).toEqual({ kind: "error", at: FAILED_AT });
      expect(o.asked).toHaveLength(before);
    });

    it("R130: closing drops what is being read again too", async () => {
      const o = await failed();
      o.reader.retry(part);
      o.reader.close();
      await o.settle();
      expect(o.extras()[part]).toBeNull();
    });
  });

  it("R130: before the flow has come there is nothing to read again", async () => {
    const o = opened();
    for (const part of ["run", "codeStatus", "sessionView", "explanations"] as const) o.reader.retry(part);
    expect(o.asked).toEqual(["/api/flows/5"]);
    expect(o.extras()).toEqual({});
    await o.settle();
    expect(o.extras()).toEqual({ run: ok(detail), latest: null });
  });

  it("R132: a run that is read at last brings the latest flows of a superseded flow, once and for the newest read", async () => {
    const o = opened({ status: "superseded", run: { kind: "error", at: FAILED_AT } });
    await o.settle();
    expect(o.asked).not.toContain(LATEST);
    o.reader.retry("run");
    o.reader.retry("run");
    await o.answer(RUN, ok(detail), -2);
    expect(o.asked).not.toContain(LATEST);
    await o.answer(RUN, ok(detail));
    expect(o.asked.filter((p) => p === LATEST)).toHaveLength(1);
    await o.answer(LATEST, ok({ flows: [{ id: 9, status: "latest" }] }));
    expect(o.extras().latest).toEqual([{ id: 9, status: "latest" }]);
  });
});

describe("R484, R488: the explanations while the flow is on the screen", () => {
  const PATH = "/api/flows/5/explanations";
  const some = (done: number, job: object | null = null): Outcome => ok({ explanations: [], steps: { total: 3, done, skipped: 0 }, job });
  const RUNNING = { status: "running", covers: true, failureCode: null };

  /** A flow whose requests for the explanations are answered by hand, in the order they were sent. */
  function opened() {
    const waiting: ((o: Outcome) => void)[] = [];
    let extras: Partial<FlowExtras> = {};
    const seen: unknown[] = [];
    const told: string[][] = [];
    const get = ((path: string) => {
      if (path === PATH) return new Promise<Outcome>((resolve) => waiting.push(resolve));
      return Promise.resolve(path === "/api/flows/5" ? ok(graph()) : path === "/api/analyses/run-a" ? ok(detail) : ({ kind: "error", at: FAILED_AT } as Outcome));
    }) as Get;
    const onExtras = (e: Partial<FlowExtras>): void => {
      extras = { ...extras, ...e };
      if ("explanations" in e) seen.push(e.explanations);
      if ("explanations" in e) told.push(Object.keys(e));
    };
    const reader = openFlow(get, 5, { onLoad: () => {}, onExtras });
    const settle = () => new Promise((r) => setTimeout(r, 0));
    const answer = async (nth: number, o: Outcome): Promise<void> => {
      waiting[nth]!(o);
      await settle();
    };
    return { reader, waiting, seen, told, now: () => extras.explanations, settle, answer };
  }

  it("R484: what is there stays while it is read again, and when that fails", async () => {
    const o = opened();
    await o.settle();
    await o.answer(0, some(1));
    o.reader.rereadExplanations();
    expect(o.now()).toEqual(some(1));
    await o.answer(1, { kind: "error", at: FAILED_AT });
    expect(o.now()).toEqual(some(1));
    o.reader.rereadExplanations();
    await o.answer(2, some(2));
    expect(o.seen).toEqual([some(1), some(2)]);
  });

  it("R489: they come alone, so what the diagram is drawn from stays the same", async () => {
    const o = opened();
    await o.settle();
    await o.answer(0, some(1, RUNNING));
    o.reader.rereadExplanations();
    await o.answer(1, some(3));
    expect(o.told).toEqual([["explanations"], ["explanations"]]);
  });

  it("R484: of several reads only the newest counts", async () => {
    const o = opened();
    await o.settle();
    o.reader.rereadExplanations();
    o.reader.rereadExplanations();
    await o.answer(2, some(2));
    await o.answer(1, some(1));
    await o.answer(0, some(0));
    expect(o.seen).toEqual([some(2)]);
  });

  it("R484: a failure is told while nothing is there", async () => {
    const o = opened();
    await o.settle();
    await o.answer(0, { kind: "error", at: FAILED_AT });
    expect(o.now()).toEqual({ kind: "error", at: FAILED_AT });
    o.reader.rereadExplanations();
    await o.answer(1, some(1));
    expect(o.now()).toEqual(some(1));
  });

  it("R484: an event that comes before the flow does is not lost: what was on its way may be older", async () => {
    const o = opened();
    o.reader.rereadExplanations();
    await o.settle();
    expect(o.waiting).toHaveLength(2);
    await o.answer(0, some(0));
    expect(o.seen).toEqual([]);
    await o.answer(1, some(1));
    expect(o.now()).toEqual(some(1));
  });

  it("R484: a start is told at once and then read", async () => {
    const o = opened();
    await o.settle();
    await o.answer(0, some(1));
    o.reader.explainingStarted();
    expect(o.now()).toEqual(some(1, RUNNING));
    await o.answer(1, some(2, RUNNING));
    expect(o.now()).toEqual(some(2, RUNNING));
  });

  it("R484: a read that fails while they are written is tried again: it may have been the one that would have told the end", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const o = opened();
    const answer = async (nth: number, outcome: Outcome): Promise<void> => {
      o.waiting[nth]!(outcome);
      await vi.advanceTimersByTimeAsync(0);
    };
    await vi.advanceTimersByTimeAsync(0);
    await answer(0, some(1, RUNNING));
    o.reader.rereadExplanations();
    await answer(1, { kind: "error", at: FAILED_AT });
    await vi.advanceTimersByTimeAsync(REREAD_AFTER_MS - 1);
    expect(o.waiting).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(o.waiting).toHaveLength(3);
    await answer(2, { kind: "error", at: FAILED_AT });
    // An event reads them before that: one read, not two.
    o.reader.rereadExplanations();
    await answer(3, some(3));
    await vi.advanceTimersByTimeAsync(3 * REREAD_AFTER_MS);
    expect(o.waiting).toHaveLength(4);
    expect(o.seen).toEqual([some(1, RUNNING), some(3)]);
    // Nothing is written any more, or the flow has gone: nothing is tried again.
    o.reader.rereadExplanations();
    await answer(4, { kind: "error", at: FAILED_AT });
    await vi.advanceTimersByTimeAsync(3 * REREAD_AFTER_MS);
    expect(o.waiting).toHaveLength(5);
    o.reader.explainingStarted();
    await answer(5, { kind: "error", at: FAILED_AT });
    o.reader.close();
    await vi.advanceTimersByTimeAsync(3 * REREAD_AFTER_MS);
    expect(o.waiting).toHaveLength(6);
  });

  it("R484: closed, it reads nothing and tells nothing", async () => {
    const o = opened();
    await o.settle();
    o.reader.close();
    o.reader.rereadExplanations();
    o.reader.explainingStarted();
    await o.answer(0, some(1));
    expect(o.waiting).toHaveLength(1);
    expect(o.seen).toEqual([]);
  });
});

describe("R484: the events after which the explanations are read again", () => {
  it("R484: those of the run of the flow, and any while that is not known", () => {
    const event = { runId: "run-a", workspaceId: 1, sessionId: "s" };
    expect([tellsOfRun(event, "run-a"), tellsOfRun(event, "run-b"), tellsOfRun(event, null)]).toEqual([true, false, true]);
    expect([tellsOfRun("run-a", "run-a"), tellsOfRun(null, null)]).toEqual([false, false]);
  });
});

describe("R161: snippetReader", () => {
  const at = { repoKey: "github.com/a/b", path: "src/a&b c.ts", from: 3, to: 9 };

  it("R161: asks for the lines of a file of the flow", async () => {
    const PATH = "/api/flows/5/code?repo=github.com%2Fa%2Fb&path=src%2Fa%26b+c.ts&from=3&to=9";
    const { get, paths } = fake({ [PATH]: ok("code") });
    expect(await snippetReader(get, 5)(at)).toEqual(ok("code"));
    expect(paths).toEqual([PATH]);
  });

  const analyzed = (from: number): Outcome => ok({ content: "analyzed", from });

  it("R161: an answer is kept, so the same lines are asked for once, also while the answer is on its way", async () => {
    const asked: string[] = [];
    const read = snippetReader((async (p: string) => (asked.push(p), analyzed(asked.length))) as Get, 5);
    const [a, b] = [read(at), read({ ...at })];
    expect([await a, await b, await read(at)]).toEqual([analyzed(1), analyzed(1), analyzed(1)]);
    expect(await read({ ...at, to: 10 })).toEqual(analyzed(2));
    expect(await read({ ...at, repoKey: "other" })).toEqual(analyzed(3));
    expect(await read({ ...at, path: "src/b.ts" })).toEqual(analyzed(4));
    expect(asked).toHaveLength(4);
  });

  it.each([{ content: "current" }, { content: "unavailable", reason: "unreadable" }])("R161: what can be different the next time ($content) is not kept", async (value) => {
    const answers = [ok(value), analyzed(1)];
    const read = snippetReader((async () => answers.shift()!) as Get, 5);
    const [a, b] = [read(at), read(at)];
    expect([await a, await b]).toEqual([ok(value), ok(value)]);
    expect([await read(at), await read(at)]).toEqual([analyzed(1), analyzed(1)]);
  });

  it.each(["error", "no_session", "not_found"] as const)("R161: a failure (%s) is not kept", async (kind) => {
    const answers = [{ kind }, ok("code")] as Outcome[];
    const read = snippetReader((async () => answers.shift()!) as Get, 5);
    expect(await read(at)).toEqual({ kind });
    expect(await read(at)).toEqual(ok("code"));
  });

  it("R161: two screens do not share answers", async () => {
    const { get, paths } = fake({});
    await snippetReader(get, 5)(at);
    await snippetReader(get, 6)(at);
    expect(paths.map((p) => p.slice(0, 12))).toEqual(["/api/flows/5", "/api/flows/6"]);
  });
});

const item = (over: Partial<FlowListItem>): FlowListItem => ({
  id: 1, runId: "r", sessionId: "S1", title: "t", sessionTaskIndex: null, status: "latest", stepCount: 4, confirmedSteps: 3, countedSteps: 4, ...over,
});

describe("R132: loadLatestFlows and the latest field of loadFlow", () => {
  const run = { workspaceId: 3, sessionId: "S1" };
  it("R132: keeps only the latest flows of the session", async () => {
    const { get, paths } = fake({
      "/api/workspaces/3/sessions/S1/flows": ok({ flows: [item({ id: 1, status: "superseded" }), item({ id: 2 })] }),
    });
    expect((await loadLatestFlows(get, run))?.map((f) => f.id)).toEqual([2]);
    expect(paths).toEqual(["/api/workspaces/3/sessions/S1/flows"]);
  });
  it("R132: a failed request is null", async () => {
    const { get } = fake({ "/api/workspaces/3/sessions/S1/flows": { kind: "error", at: FAILED_AT } });
    expect(await loadLatestFlows(get, run)).toBeNull();
  });
  it("R132: loadFlow reads the latest flows only for a superseded flow", async () => {
    const table = {
      "/api/analyses/run-a": ok(detail),
      "/api/workspaces/3/sessions/S1/flows": ok({ flows: [item({ id: 9 })] }),
    };
    const a = fake({ ...table, "/api/flows/5": ok(graph("latest")) });
    const ra = await loadFlow(a.get, 5);
    expect(ra.kind === "ok" && (await ra.latest)).toBeNull();
    expect(a.paths.some((p) => p.includes("/sessions/"))).toBe(false);
    const b = fake({ ...table, "/api/flows/5": ok(graph("superseded")) });
    const rb = await loadFlow(b.get, 5);
    expect(rb.kind === "ok" && (await rb.latest)?.map((f) => f.id)).toEqual([9]);
  });
  it("R132: a superseded flow whose run could not be read has no latest flows and no request", async () => {
    const { get, paths } = fake({ "/api/flows/5": ok(graph("superseded")), "/api/analyses/run-a": { kind: "error", at: FAILED_AT } });
    const r = await loadFlow(get, 5);
    expect(r.kind === "ok" && (await r.latest)).toBeNull();
    expect(paths.some((p) => p.includes("/sessions/"))).toBe(false);
  });
});
