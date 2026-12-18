// R185, R202: what the progress screen reads. The reader is injected (getJson in the screen), so it is tested without a
// network. Every read of the screen goes through its one ReloadQueue (R185), so a late read never covers a newer one.
import type {
  AnalysisDetailResponse,
  AnalysisListResponse,
  AnalysisRunDetail,
  FlowListItem,
  FlowListResponse,
  SessionListResponse,
  StatusResponse,
  WorkspaceListItem,
  WorkspaceListResponse,
} from "../../shared/api";
import { readActiveRun, type Get } from "../sessions/data";
import { afterStatusRead, mergeSessions, type SessionItem, type StatusKnowledge } from "../sessions/model";

/** The flows of a completed run (R209): none to read before it completes. */
export type FlowsLoad = { kind: "none" } | { kind: "ok"; flows: FlowListItem[] } | { kind: "failed" };

export type ProgressLoad =
  | { kind: "loading" }
  | { kind: "no_session" }
  | { kind: "not_found" }
  | { kind: "failed" }
  | { kind: "ok"; run: AnalysisRunDetail; flows: FlowsLoad };

/** R202: the run's workspace and its sessions with their runs: the title and the start of the run's session, and what a new start needs (R196, R197). */
export interface RunContext {
  workspace: WorkspaceListItem;
  items: SessionItem[];
}

export interface ProgressState {
  load: ProgressLoad;
  /** null until it is read; a failed read keeps the one known. */
  context: RunContext | null;
  /** R196: the status's active run, for the start confirm of 「다시 분석」. */
  status: StatusKnowledge;
}

export const INITIAL_PROGRESS: ProgressState = { load: { kind: "loading" }, context: null, status: { activeRun: null, judgeKey: 0 } };

/**
 * R185: what one read covers. The run (and the flows of a completed run) is always read; `context` adds its workspace and
 * the status: on opening the screen, on every open of the stream and on status events (a run starting or ending).
 */
export interface ProgressScope {
  context: boolean;
}

export const mergeProgressScopes = (a: ProgressScope, b: ProgressScope): ProgressScope => ({ context: a.context || b.context });

/** What one read brought. `undefined`: not read, or it failed (what is known stays). */
export interface ProgressRead {
  load: Exclude<ProgressLoad, { kind: "loading" }>;
  context: RunContext | undefined;
  activeRun: StatusResponse["activeRun"] | undefined;
}

/**
 * R202: the run; then, together, its flows once it completed (R209) and, when the scope asks, its workspace (the name from
 * the list, its sessions and analyses) and the status. A run that cannot be read is all there is to say.
 */
export async function readProgress(get: Get, runId: string, scope: ProgressScope): Promise<ProgressRead> {
  const detail = await get<AnalysisDetailResponse>(`/api/analyses/${runId}`);
  if (detail.kind !== "ok") {
    const kind = detail.kind === "not_found" ? "not_found" : detail.kind === "no_session" ? "no_session" : "failed";
    return { load: { kind }, context: undefined, activeRun: undefined };
  }
  const run = detail.value.analysis;
  const [flows, context, activeRun] = await Promise.all([
    run.status === "completed" ? readFlows(get, runId) : Promise.resolve<FlowsLoad>({ kind: "none" }),
    scope.context ? readContext(get, run.workspaceId) : Promise.resolve(undefined),
    scope.context ? readActiveRun(get) : Promise.resolve(undefined),
  ]);
  return { load: { kind: "ok", run, flows }, context, activeRun };
}

async function readFlows(get: Get, runId: string): Promise<FlowsLoad> {
  const r = await get<FlowListResponse>(`/api/analyses/${runId}/flows`);
  return r.kind === "ok" ? { kind: "ok", flows: r.value.flows } : { kind: "failed" };
}

/** R202: the workspace has no read of its own, so its name comes from the list. Any part failing leaves it unknown. */
async function readContext(get: Get, workspaceId: number): Promise<RunContext | undefined> {
  const [list, sessions, analyses] = await Promise.all([
    get<WorkspaceListResponse>("/api/workspaces"),
    get<SessionListResponse>(`/api/workspaces/${workspaceId}/sessions`),
    get<AnalysisListResponse>(`/api/workspaces/${workspaceId}/analyses`),
  ]);
  if (list.kind !== "ok" || sessions.kind !== "ok" || analyses.kind !== "ok") return undefined;
  const workspace = list.value.workspaces.find((w) => w.id === workspaceId);
  if (!workspace) return undefined;
  return { workspace, items: mergeSessions([{ workspace, sessions: sessions.value, analyses: analyses.value.analyses }]).items };
}

/**
 * R185: the screen after a read. A read that fails keeps a run already shown (the header says when the server is gone),
 * and flows that fail keep flows already shown; a run that is gone and a lost session are said at once.
 */
export function applyProgressRead(before: ProgressState, read: ProgressRead): ProgressState {
  let load: ProgressLoad = read.load;
  if (read.load.kind === "failed" && before.load.kind === "ok") load = before.load;
  else if (read.load.kind === "ok" && read.load.flows.kind === "failed" && before.load.kind === "ok" && before.load.flows.kind === "ok") {
    load = { ...read.load, flows: before.load.flows };
  }
  return { load, context: read.context ?? before.context, status: afterStatusRead(before.status, read.activeRun) };
}

/** R202: the run's session among its workspace's, or null while it is not known (or is gone from the list). */
export function sessionOf(state: ProgressState): SessionItem | null {
  if (state.load.kind !== "ok" || state.context === null) return null;
  const { sessionId } = state.load.run;
  return state.context.items.find((i) => i.id === sessionId) ?? null;
}
