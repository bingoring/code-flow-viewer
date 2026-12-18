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
import type { ProgressScope } from "../reload";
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

/** One session as the workspace's session list gives it. */
export type ListedSession = SessionListResponse["sessions"][number];

/** R202: the run's workspace and its session, from the workspace list and the workspace's sessions: the h1 and the lead. */
export interface RunHead {
  workspace: WorkspaceListItem;
  /** null when the session is not among the workspace's any more (its file is gone). */
  session: ListedSession | null;
}

export interface ProgressState {
  load: ProgressLoad;
  /** null until read, or when the run's workspace is not registered any more. */
  head: RunHead | null;
  /** R196, R197: the workspace's sessions with their runs, for the start confirm of 「다시 분석」; null until read. */
  items: SessionItem[] | null;
  /** The last read of the workspace failed in a part (R202): what it knew stays, and the screen offers to read again. */
  contextFailed: boolean;
  /** R196: the status's active run, for the start confirm of 「다시 분석」. */
  status: StatusKnowledge;
}

export const INITIAL_PROGRESS: ProgressState = { load: { kind: "loading" }, head: null, items: null, contextFailed: false, status: { activeRun: null, judgeKey: 0 } };

/** What one read brought. `undefined`: not read, or it failed (what is known stays). */
export interface ProgressRead {
  load: Exclude<ProgressLoad, { kind: "loading" }>;
  head: RunHead | null | undefined;
  items: SessionItem[] | undefined;
  /** undefined: the workspace was not read. */
  contextFailed: boolean | undefined;
  activeRun: StatusResponse["activeRun"] | undefined;
}

/**
 * R202: the run; then, together, its flows once it completed (R209) and, when the scope asks, its workspace and the status.
 * A run that cannot be read is all there is to say.
 */
export async function readProgress(get: Get, runId: string, scope: ProgressScope): Promise<ProgressRead> {
  const detail = await get<AnalysisDetailResponse>(`/api/analyses/${runId}`);
  if (detail.kind !== "ok") {
    const kind = detail.kind === "not_found" ? "not_found" : detail.kind === "no_session" ? "no_session" : "failed";
    return { load: { kind }, head: undefined, items: undefined, contextFailed: undefined, activeRun: undefined };
  }
  const run = detail.value.analysis;
  const [flows, context, activeRun] = await Promise.all([
    run.status === "completed" ? readFlows(get, runId) : Promise.resolve<FlowsLoad>({ kind: "none" }),
    scope.context ? readContext(get, run) : Promise.resolve(undefined),
    scope.context ? readActiveRun(get) : Promise.resolve(undefined),
  ]);
  return { load: { kind: "ok", run, flows }, head: context?.head, items: context?.items, contextFailed: context?.failed, activeRun };
}

async function readFlows(get: Get, runId: string): Promise<FlowsLoad> {
  const r = await get<FlowListResponse>(`/api/analyses/${runId}/flows`);
  return r.kind === "ok" ? { kind: "ok", flows: r.value.flows } : { kind: "failed" };
}

/**
 * R202: the workspace has no read of its own, so its name comes from the list. The title and the lead need the list and
 * the sessions only; the analyses add the runs, which only the start confirm judges by (R196, R197). A part that fails
 * leaves what it would give unknown and says so.
 */
async function readContext(get: Get, run: AnalysisRunDetail): Promise<{ head: RunHead | null | undefined; items: SessionItem[] | undefined; failed: boolean }> {
  const [list, sessions, analyses] = await Promise.all([
    get<WorkspaceListResponse>("/api/workspaces"),
    get<SessionListResponse>(`/api/workspaces/${run.workspaceId}/sessions`),
    get<AnalysisListResponse>(`/api/workspaces/${run.workspaceId}/analyses`),
  ]);
  const failed = list.kind !== "ok" || sessions.kind !== "ok" || analyses.kind !== "ok";
  if (list.kind !== "ok" || sessions.kind !== "ok") return { head: undefined, items: undefined, failed };
  const workspace = list.value.workspaces.find((w) => w.id === run.workspaceId);
  if (!workspace) return { head: null, items: undefined, failed };
  const head = { workspace, session: sessions.value.sessions.find((s) => s.id === run.sessionId) ?? null };
  const items = analyses.kind === "ok" ? mergeSessions([{ workspace, sessions: sessions.value, analyses: analyses.value.analyses }]).items : undefined;
  return { head, items, failed };
}

/**
 * R185: the screen after a read. A read that fails keeps a run already shown (the header says when the server is gone),
 * and flows that fail keep flows already shown; a run that is gone and a lost session are said at once. A workspace read
 * that fails keeps what the last one knew and says it failed until one works (R202).
 */
export function applyProgressRead(before: ProgressState, read: ProgressRead): ProgressState {
  let load: ProgressLoad = read.load;
  if (read.load.kind === "failed" && before.load.kind === "ok") load = before.load;
  else if (read.load.kind === "ok" && read.load.flows.kind === "failed" && before.load.kind === "ok" && before.load.flows.kind === "ok") {
    load = { ...read.load, flows: before.load.flows };
  }
  return {
    load,
    head: read.head !== undefined ? read.head : before.head,
    items: read.items ?? before.items,
    contextFailed: read.contextFailed ?? before.contextFailed,
    status: afterStatusRead(before.status, read.activeRun),
  };
}

/** R202: the run's session (its title and start), or null while it is not known (or is gone from its workspace). */
export function sessionOf(state: ProgressState): ListedSession | null {
  return state.load.kind === "ok" ? (state.head?.session ?? null) : null;
}

/** R196, R197: the run's session with its runs, or null while they are not known. */
export function runsOf(state: ProgressState): SessionItem | null {
  if (state.load.kind !== "ok" || state.items === null) return null;
  const { sessionId, workspaceId } = state.load.run;
  return state.items.find((i) => i.id === sessionId && i.workspace.id === workspaceId) ?? null;
}
