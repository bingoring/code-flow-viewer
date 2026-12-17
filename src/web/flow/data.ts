import type {
  AnalysisDetailResponse,
  AnalysisListResponse,
  AnalysisRunDetail,
  CodeSnippetResponse,
  CodeStatusResponse,
  FlowGraphResponse,
  FlowListItem,
  FlowListResponse,
  SessionViewResponse,
  WorkspaceListResponse,
} from "../../shared/api";
import type { getJson, JsonOutcome } from "../api";

type Get = typeof getJson;

/** R131: how many of the newest verified runs the first page reads flows for. */
export const RECENT_RUN_LIMIT = 10;

export interface RecentFlow {
  flowId: number;
  title: string;
  workspaceName: string;
  finishedAt: string | null;
  confirmedSteps: number;
  countedSteps: number;
}

export type FlowLoad =
  | { kind: "no_session" | "not_found" | "error" }
  | {
      kind: "ok";
      graph: FlowGraphResponse;
      /** Null when the run could not be read (W1 step 3). */
      run: AnalysisRunDetail | null;
      /**
       * These never reject and never hold the drawing back (R130). After an abort they resolve as "error" (null for
       * latest); openFlow drops those.
       */
      codeStatus: Promise<JsonOutcome<CodeStatusResponse>>;
      sessionView: Promise<JsonOutcome<SessionViewResponse>>;
      /** The latest flows of the session of a superseded flow; null when not asked for or not readable (R132). */
      latest: Promise<FlowListItem[] | null>;
    };

const readSessionView = (get: Get, flowId: number, signal?: AbortSignal) => get<SessionViewResponse>(`/api/flows/${flowId}/session-view`, signal);

/** W1 steps 2, 3, 5, 6: the flow first, then its run, with code-status and session-view started beside it. */
export async function loadFlow(get: Get, flowId: number, signal?: AbortSignal): Promise<FlowLoad> {
  const flow = await get<FlowGraphResponse>(`/api/flows/${flowId}`, signal);
  if (flow.kind !== "ok") return { kind: flow.kind };
  const graph = flow.value;
  const codeStatus = get<CodeStatusResponse>(`/api/flows/${flowId}/code-status`, signal);
  const sessionView = readSessionView(get, flowId, signal);
  const runResult = await get<AnalysisDetailResponse>(`/api/analyses/${encodeURIComponent(graph.flow.runId)}`, signal);
  const run = runResult.kind === "ok" ? runResult.value.analysis : null;
  const latest =
    graph.flow.status === "superseded" && run !== null
      ? loadLatestFlows(get, { workspaceId: run.workspaceId, sessionId: run.sessionId }, signal)
      : Promise.resolve(null);
  return { kind: "ok", graph, run, codeStatus, sessionView, latest };
}

/** What comes after the flow (R130); null until then. */
export interface FlowExtras {
  codeStatus: JsonOutcome<CodeStatusResponse> | null;
  sessionView: JsonOutcome<SessionViewResponse> | null;
  /** Also null when not asked for or not readable (R132). */
  latest: FlowListItem[] | null;
}

export const NO_EXTRAS: FlowExtras = { codeStatus: null, sessionView: null, latest: null };

export interface FlowReader {
  /** Reads the session view again, without the flow. It counts as not come yet until the answer is there. Nothing after close. */
  retrySessionView(): void;
  /** Aborts what is still being read. Nothing is handed on afterwards. */
  close(): void;
}

/** Reads a flow and hands on the result and then, one by one, what comes after it. */
export function openFlow(get: Get, flowId: number, on: { onLoad: (load: FlowLoad) => void; onExtras: (extras: Partial<FlowExtras>) => void }): FlowReader {
  const abort = new AbortController();
  const { signal } = abort;
  /** An aborted request resolves as a failure, so what comes after the abort is dropped. */
  const follow = <T>(promise: Promise<T>, use: (value: T) => void): void => {
    void promise.then((value) => {
      if (!signal.aborted) use(value);
    });
  };

  let reads = 0;
  /** Of several reads of the session view only the newest counts. */
  const followSessionView = (promise: Promise<JsonOutcome<SessionViewResponse>>): void => {
    const read = ++reads;
    follow(promise, (sessionView) => {
      if (read === reads) on.onExtras({ sessionView });
    });
  };

  follow(loadFlow(get, flowId, signal), (load) => {
    on.onLoad(load);
    if (load.kind !== "ok") return;
    follow(load.codeStatus, (codeStatus) => on.onExtras({ codeStatus }));
    followSessionView(load.sessionView);
    follow(load.latest, (latest) => on.onExtras({ latest }));
  });
  return {
    retrySessionView() {
      if (signal.aborted) return;
      on.onExtras({ sessionView: null });
      followSessionView(readSessionView(get, flowId, signal));
    },
    close: () => abort.abort(),
  };
}

/** Reads the lines from..to, at most 400 (R136), of a file of the flow. */
export type ReadSnippet = (lines: { repoKey: string; path: string; from: number; to: number }) => Promise<JsonOutcome<CodeSnippetResponse>>;

/** W2 step 4: reads code for one flow on the screen and keeps the answers, so that a step opened again is there at once. Failures are not kept. */
export function snippetReader(get: Get, flowId: number): ReadSnippet {
  const kept = new Map<string, ReturnType<ReadSnippet>>();
  return ({ repoKey, path, from, to }) => {
    const query = new URLSearchParams({ repo: repoKey, path, from: String(from), to: String(to) });
    const url = `/api/flows/${flowId}/code?${query}`;
    let answer = kept.get(url);
    if (!answer) {
      kept.set(url, (answer = get<CodeSnippetResponse>(url)));
      void answer.then(({ kind }) => {
        if (kind !== "ok") kept.delete(url);
      });
    }
    return answer;
  };
}

/** R132: the flows of a session that are not superseded. Null when the request fails. */
export async function loadLatestFlows(
  get: Get,
  run: { workspaceId: number; sessionId: string },
  signal?: AbortSignal,
): Promise<FlowListItem[] | null> {
  const r = await get<FlowListResponse>(`/api/workspaces/${run.workspaceId}/sessions/${encodeURIComponent(run.sessionId)}/flows`, signal);
  return r.kind === "ok" ? r.value.flows.filter((f) => f.status === "latest") : null;
}

/** R131: flows of the ten newest verified runs over all workspaces, newest first. */
export async function loadRecentFlows(get: Get, signal?: AbortSignal): Promise<RecentFlow[] | "error" | "no_session"> {
  const failure = (r: { kind: string }) => (r.kind === "no_session" ? "no_session" : "error");

  const workspaces = await get<WorkspaceListResponse>("/api/workspaces", signal);
  if (workspaces.kind !== "ok") return failure(workspaces);
  const lists = await Promise.all(
    workspaces.value.workspaces.map(async (w) => ({ w, r: await get<AnalysisListResponse>(`/api/workspaces/${w.id}/analyses`, signal) })),
  );
  const runs: { id: string; workspaceName: string; finishedAt: string | null; sortKey: string }[] = [];
  for (const { w, r } of lists) {
    if (r.kind !== "ok") return failure(r);
    for (const a of r.value.analyses) {
      if (a.verified) runs.push({ id: a.id, workspaceName: w.name, finishedAt: a.finishedAt, sortKey: a.finishedAt ?? a.startedAt });
    }
  }
  // ISO timestamps from one server sort as text; a stable sort keeps ties in the server's order.
  const newest = runs.sort((a, b) => (a.sortKey < b.sortKey ? 1 : a.sortKey > b.sortKey ? -1 : 0)).slice(0, RECENT_RUN_LIMIT);

  const flowLists = await Promise.all(newest.map(async (run) => ({ run, r: await get<FlowListResponse>(`/api/analyses/${encodeURIComponent(run.id)}/flows`, signal) })));
  const out: RecentFlow[] = [];
  for (const { run, r } of flowLists) {
    if (r.kind !== "ok") return failure(r);
    for (const f of r.value.flows) {
      if (f.status === "superseded") continue;
      out.push({ flowId: f.id, title: f.title, workspaceName: run.workspaceName, finishedAt: run.finishedAt, confirmedSteps: f.confirmedSteps, countedSteps: f.countedSteps });
    }
  }
  return out;
}
