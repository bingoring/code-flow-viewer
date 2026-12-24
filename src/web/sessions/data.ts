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
import { triedAt, type JsonOutcome } from "../api";
import type { SessionListScope } from "../reload";

export type Get = <T>(path: string) => Promise<JsonOutcome<T>>;

export type WorkspacePart =
  | { workspace: WorkspaceListItem; data: { sessions: SessionListResponse; analyses: AnalysisRunSummary[] } }
  /** Its sessions or its analyses could not be read (R186); `failedAt`: when (R323). */
  | { workspace: WorkspaceListItem; data: null; failedAt: number };

export type ListLoad = { kind: "loading" } | { kind: "no_session" } | { kind: "failed"; at: number } | { kind: "ok"; parts: WorkspacePart[] };

type Read<T> = { kind: "ok"; value: T } | { kind: "gone" } | { kind: "no_session" };

/**
 * R186 (business-logic-model W5): the workspaces, then the sessions and the analyses of each together. A workspace that
 * fails is that workspace alone; one deleted meanwhile (404) is left out, and its workspace event reads everything again.
 */
export async function readSessionList(get: Get): Promise<ListLoad> {
  const list = await get<WorkspaceListResponse>("/api/workspaces");
  if (list.kind === "no_session") return { kind: "no_session" };
  if (list.kind !== "ok") return { kind: "failed", at: triedAt(list) };
  const reads = await Promise.all(
    list.value.workspaces.map(async (workspace): Promise<Read<WorkspacePart>> => {
      const [sessions, analyses] = await Promise.all([
        get<SessionListResponse>(`/api/workspaces/${workspace.id}/sessions`),
        get<AnalysisListResponse>(`/api/workspaces/${workspace.id}/analyses`),
      ]);
      if (sessions.kind === "no_session" || analyses.kind === "no_session") return { kind: "no_session" };
      if (sessions.kind === "not_found" || analyses.kind === "not_found") return { kind: "gone" };
      if (sessions.kind === "ok" && analyses.kind === "ok") return { kind: "ok", value: { workspace, data: { sessions: sessions.value, analyses: analyses.value.analyses } } };
      return { kind: "ok", value: { workspace, data: null, failedAt: triedAt(sessions, analyses) } };
    }),
  );
  if (reads.some((r) => r.kind === "no_session")) return { kind: "no_session" };
  return { kind: "ok", parts: reads.flatMap((r) => (r.kind === "ok" ? [r.value] : [])) };
}

/** What one read of the list brought (R185): the whole list, the runs of some workspaces, or a call to read everything. */
export type ScopeRead =
  | { kind: "list"; load: ListLoad }
  | { kind: "analyses"; fresh: Map<number, AnalysisRunSummary[]> }
  /** A scoped read failed: what it was to show (say, a run that ended) would stay stale, so everything is read again. */
  | { kind: "reread_all" };

/** R185: reads what the scope names: everything, or the analyses of the workspaces an analysis event names. */
export async function readScope(get: Get, scope: SessionListScope): Promise<ScopeRead> {
  if (scope.all) return { kind: "list", load: await readSessionList(get) };
  const fresh = new Map<number, AnalysisRunSummary[]>();
  let failed = false;
  await Promise.all(
    [...scope.analysesOf].map(async (id) => {
      const r = await get<AnalysisListResponse>(`/api/workspaces/${id}/analyses`);
      if (r.kind === "ok") fresh.set(id, r.value.analyses);
      else failed = true;
    }),
  );
  return failed ? { kind: "reread_all" } : { kind: "analyses", fresh };
}

/**
 * R185, R186: the list after a read. A whole read replaces it, except that one failing as a whole keeps a list already
 * shown (the header says when the server is gone); runs replace only their workspaces' runs; a call to read everything
 * keeps what is shown until that read comes.
 */
export function applyScope(before: ListLoad, read: ScopeRead): ListLoad {
  switch (read.kind) {
    case "list":
      return read.load.kind === "failed" && before.kind === "ok" ? before : read.load;
    case "analyses":
      return withAnalyses(before, read.fresh);
    case "reread_all":
      return before;
  }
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

export type FlowsLoad = { kind: "loading" } | { kind: "failed"; at: number } | { kind: "no_session" } | { kind: "ok"; flows: FlowListItem[] };

/** R193: the flows of a session, latest and replaced. */
export async function readSessionFlows(get: Get, workspaceId: number, sessionId: string): Promise<FlowsLoad> {
  const r = await get<FlowListResponse>(`/api/workspaces/${workspaceId}/sessions/${sessionId}/flows`);
  if (r.kind === "no_session") return r;
  return r.kind === "ok" ? { kind: "ok", flows: r.value.flows } : { kind: "failed", at: triedAt(r) };
}
