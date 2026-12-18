// R185, R186, R193: what the session list reads. The reader is injected (getJson in the screen), so it is tested without
// a network.
import type {
  AnalysisListResponse,
  AnalysisRunSummary,
  FlowListItem,
  FlowListResponse,
  SessionListResponse,
  StatusResponse,
  WorkspaceListItem,
  WorkspaceListResponse,
} from "../../shared/api";
import type { JsonOutcome } from "../api";

export type Get = <T>(path: string) => Promise<JsonOutcome<T>>;

export interface WorkspacePart {
  workspace: WorkspaceListItem;
  /** null: its sessions or its analyses could not be read (R186). */
  data: { sessions: SessionListResponse; analyses: AnalysisRunSummary[] } | null;
}

export type ListLoad = { kind: "loading" } | { kind: "no_session" } | { kind: "failed" } | { kind: "ok"; parts: WorkspacePart[] };

type Read<T> = { kind: "ok"; value: T } | { kind: "gone" } | { kind: "no_session" } | { kind: "failed" };

/**
 * R186 (business-logic-model W5): the workspaces, then the sessions and the analyses of each together. A workspace that
 * fails is that workspace alone; one deleted meanwhile (404) is left out, and its workspace event reads everything again.
 */
export async function readSessionList(get: Get): Promise<ListLoad> {
  const list = await get<WorkspaceListResponse>("/api/workspaces");
  if (list.kind === "no_session") return { kind: "no_session" };
  if (list.kind !== "ok") return { kind: "failed" };
  const reads = await Promise.all(
    list.value.workspaces.map(async (workspace): Promise<Read<WorkspacePart>> => {
      const [sessions, analyses] = await Promise.all([
        get<SessionListResponse>(`/api/workspaces/${workspace.id}/sessions`),
        get<AnalysisListResponse>(`/api/workspaces/${workspace.id}/analyses`),
      ]);
      if (sessions.kind === "no_session" || analyses.kind === "no_session") return { kind: "no_session" };
      if (sessions.kind === "not_found" || analyses.kind === "not_found") return { kind: "gone" };
      const data = sessions.kind === "ok" && analyses.kind === "ok" ? { sessions: sessions.value, analyses: analyses.value.analyses } : null;
      return { kind: "ok", value: { workspace, data } };
    }),
  );
  if (reads.some((r) => r.kind === "no_session")) return { kind: "no_session" };
  return { kind: "ok", parts: reads.flatMap((r) => (r.kind === "ok" ? [r.value] : [])) };
}

/** R185: an analysis event reads the analyses of its workspaces alone. A workspace that fails is left out (what is shown stays). */
export async function readAnalysesOf(get: Get, workspaceIds: ReadonlySet<number>): Promise<Map<number, AnalysisRunSummary[]>> {
  const fresh = new Map<number, AnalysisRunSummary[]>();
  await Promise.all(
    [...workspaceIds].map(async (id) => {
      const r = await get<AnalysisListResponse>(`/api/workspaces/${id}/analyses`);
      if (r.kind === "ok") fresh.set(id, r.value.analyses);
    }),
  );
  return fresh;
}

/** R185: the runs of those workspaces replaced; their sessions, and every other workspace, stay as they are. */
export function withAnalyses(load: ListLoad, fresh: Map<number, AnalysisRunSummary[]>): ListLoad {
  if (load.kind !== "ok") return load;
  return {
    kind: "ok",
    parts: load.parts.map((p) => {
      const analyses = fresh.get(p.workspace.id);
      return analyses && p.data ? { workspace: p.workspace, data: { sessions: p.data.sessions, analyses } } : p;
    }),
  };
}

/** R196: the run in progress by the status; undefined when the status could not be read (what is known stays). */
export async function readActiveRun(get: Get): Promise<StatusResponse["activeRun"] | undefined> {
  const r = await get<StatusResponse>("/api/status");
  return r.kind === "ok" ? (r.value.activeRun ?? null) : undefined;
}

export type FlowsLoad = { kind: "loading" } | { kind: "failed" } | { kind: "ok"; flows: FlowListItem[] };

/** R193: the flows of a session, latest and replaced. */
export async function readSessionFlows(get: Get, workspaceId: number, sessionId: string): Promise<FlowsLoad> {
  const r = await get<FlowListResponse>(`/api/workspaces/${workspaceId}/sessions/${sessionId}/flows`);
  return r.kind === "ok" ? { kind: "ok", flows: r.value.flows } : { kind: "failed" };
}
