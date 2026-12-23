// R185, R215, R219-R221: what the settings read, and how a read changes what they show. The reader is injected (getJson
// in the screen), so it is tested without a network. Every part keeps what it shows when a read of it fails, and says so
// with a way to read again (frontend-components §4).
import type { ScanResult, SettingsResponse, StatusResponse, WorkspaceListItem, WorkspaceListResponse, WorkspaceReposResponse } from "../../shared/api";
import { triedAt, type JsonOutcome } from "../api";
import type { SettingsScope } from "../reload";

export type Get = <T>(path: string) => Promise<JsonOutcome<T>>;
export type Repo = ScanResult["repos"][number];

/** A part of the screen: its last value (null before one came), and when its last read failed (R323), or null when it did not. */
export interface Part<T> {
  value: T | null;
  failedAt: number | null;
}

export interface SettingsState {
  /** R176: a read or a request was answered 401; the screen says how to open it again. */
  noSession: boolean;
  workspaces: Part<WorkspaceListItem[]>;
  /** The repos of each workspace listed whose repos were read (or tried). */
  repos: ReadonlyMap<number, Part<Repo[]>>;
  /** R220, R221: the server, the probe and the run in progress. */
  status: Part<StatusResponse>;
  model: Part<SettingsResponse>;
}

const NOTHING = { value: null, failedAt: null };

export const INITIAL_SETTINGS: SettingsState = { noSession: false, workspaces: NOTHING, repos: new Map(), status: NOTHING, model: NOTHING };

/** What one read brought, by part; a part not read is absent. */
export interface SettingsRead {
  workspaces?: JsonOutcome<WorkspaceListResponse>;
  repos: ReadonlyMap<number, JsonOutcome<WorkspaceReposResponse>>;
  status?: JsonOutcome<StatusResponse>;
  model?: JsonOutcome<SettingsResponse>;
}

/** A scope that reads what `over` names, and nothing else. */
export const scopeOf = (over: Partial<SettingsScope>): SettingsScope => ({ workspaces: false, reposOf: new Set(), server: false, model: false, ...over });

/** R185: everything, with the repos of every workspace shown (those listed by the read are added when it comes). */
export function fullScope(state: SettingsState): SettingsScope {
  return { workspaces: true, reposOf: new Set((state.workspaces.value ?? []).map((w) => w.id)), server: true, model: true };
}

/**
 * R185: reads what the scope names. The list, the status and the model together; then the repos asked for, and those of
 * workspaces the list brings that were never read (`known`: those read or tried), but only of workspaces still listed.
 */
export async function readSettings(get: Get, scope: SettingsScope, known: ReadonlySet<number>): Promise<SettingsRead> {
  const [workspaces, status, model] = await Promise.all([
    scope.workspaces ? get<WorkspaceListResponse>("/api/workspaces") : undefined,
    scope.server ? get<StatusResponse>("/api/status") : undefined,
    scope.model ? get<SettingsResponse>("/api/settings") : undefined,
  ]);
  let ids = [...scope.reposOf];
  if (workspaces?.kind === "ok") {
    const listed = workspaces.value.workspaces.map((w) => w.id);
    ids = listed.filter((id) => scope.reposOf.has(id) || !known.has(id));
  }
  const repos = new Map(await Promise.all(ids.map(async (id) => [id, await get<WorkspaceReposResponse>(`/api/workspaces/${id}/repos`)] as const)));
  return { workspaces, repos, status, model };
}

/** A part after a read of it: the new value, or the old one marked failed. */
function partAfter<T, R>(before: Part<T>, read: JsonOutcome<R> | undefined, valueOf: (r: R) => T): Part<T> {
  if (read === undefined) return before;
  if (read.kind === "ok") return { value: valueOf(read.value), failedAt: null };
  return { value: before.value, failedAt: triedAt(read) };
}

/**
 * R185: the screen after a read. 401 anywhere is the lost session, and a read answered without one ends it (the open
 * command was run again); the repos of a workspace no longer listed go.
 */
export function applySettingsRead(before: SettingsState, read: SettingsRead): SettingsState {
  const outcomes = [read.workspaces, read.status, read.model, ...read.repos.values()];
  const noSession = outcomes.some((o) => o?.kind === "no_session") || (before.noSession && !outcomes.some((o) => o?.kind === "ok"));
  const workspaces = partAfter(before.workspaces, read.workspaces, (r) => r.workspaces);
  const listed = read.workspaces?.kind === "ok" ? new Set(read.workspaces.value.workspaces.map((w) => w.id)) : null;
  const repos = new Map<number, Part<Repo[]>>();
  for (const [id, part] of before.repos) if (listed === null || listed.has(id)) repos.set(id, part);
  for (const [id, outcome] of read.repos) {
    if (listed !== null && !listed.has(id)) continue;
    repos.set(id, partAfter(repos.get(id) ?? NOTHING, outcome, (r) => r.repos));
  }
  return {
    noSession,
    workspaces,
    repos,
    status: partAfter(before.status, read.status, (r) => r),
    model: partAfter(before.model, read.model, (r) => r),
  };
}

/** A read the repos of some workspace could not do because it is gone (404): the list is read again. */
export const anyGone = (read: SettingsRead): boolean => [...read.repos.values()].some((o) => o.kind === "not_found");

export type RetryOf = { part: "workspaces" | "status" | "model" } | { part: "repos"; id: number };

/** A retry pressed: its failure is cleared at once (its button goes, and the read is on its way). */
export function retryPart(state: SettingsState, of: RetryOf): SettingsState {
  if (of.part === "repos") {
    const part = state.repos.get(of.id);
    if (part === undefined || part.failedAt === null) return state;
    return { ...state, repos: new Map(state.repos).set(of.id, { ...part, failedAt: null }) };
  }
  const part = state[of.part];
  return part.failedAt !== null ? { ...state, [of.part]: { ...part, failedAt: null } } : state;
}

/** The scope a retry reads. */
export function retryScope(of: RetryOf): SettingsScope {
  switch (of.part) {
    case "workspaces":
      return scopeOf({ workspaces: true });
    case "status":
      return scopeOf({ server: true });
    case "model":
      return scopeOf({ model: true });
    case "repos":
      return scopeOf({ reposOf: new Set([of.id]) });
  }
}
