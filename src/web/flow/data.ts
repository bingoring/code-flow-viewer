import type {
  AnalysisDetailResponse,
  AnalysisListResponse,
  AnalysisRunDetail,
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
       * These never reject and never hold the drawing back (R130). After a retry or a change of the id the
       * earlier load's promises resolve as "error" (null for latest): check the abort signal before treating that as a failure.
       */
      codeStatus: Promise<JsonOutcome<CodeStatusResponse>>;
      sessionView: Promise<JsonOutcome<SessionViewResponse>>;
      /** The latest flows of the session of a superseded flow; null when not asked for or not readable (R132). */
      latest: Promise<FlowListItem[] | null>;
    };

/** W1 steps 2, 3, 5, 6: the flow first, then its run, with code-status and session-view started beside it. */
export async function loadFlow(get: Get, flowId: number, signal?: AbortSignal): Promise<FlowLoad> {
  const flow = await get<FlowGraphResponse>(`/api/flows/${flowId}`, signal);
  if (flow.kind !== "ok") return { kind: flow.kind };
  const graph = flow.value;
  const codeStatus = get<CodeStatusResponse>(`/api/flows/${flowId}/code-status`, signal);
  const sessionView = get<SessionViewResponse>(`/api/flows/${flowId}/session-view`, signal);
  const runResult = await get<AnalysisDetailResponse>(`/api/analyses/${encodeURIComponent(graph.flow.runId)}`, signal);
  const run = runResult.kind === "ok" ? runResult.value.analysis : null;
  const latest =
    graph.flow.status === "superseded" && run !== null
      ? loadLatestFlows(get, { workspaceId: run.workspaceId, sessionId: run.sessionId }, signal)
      : Promise.resolve(null);
  return { kind: "ok", graph, run, codeStatus, sessionView, latest };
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
