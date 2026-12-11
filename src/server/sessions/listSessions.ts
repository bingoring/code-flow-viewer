import type { DatabaseSync } from "node:sqlite";
import type { SessionSummary, Workspace } from "../../shared/api";
import { isInsideOrEqual } from "../paths";
import type { WorkspaceRegistry } from "../workspaces/registry";
import { candidateProjectDirs } from "./projects";
import { SessionIndex } from "./sessionIndex";

export type Owners = { path: string; workspaceId: number }[];

/** R63: the workspace whose root or outside copy is the longest path holding `path` (equal length: smaller id). */
export function ownerOf(path: string, owners: Owners): number | null {
  const hits = owners.filter((o) => isInsideOrEqual(path, o.path));
  hits.sort((a, b) => b.path.length - a.path.length || a.workspaceId - b.workspaceId);
  return hits[0]?.workspaceId ?? null;
}

export interface ListSessionsOptions {
  home: string;
  db: DatabaseSync;
  workspaceId: number;
  owners: Owners;
  index?: SessionIndex;
}

/** W3 steps 3-5 (R57, R62, R63). */
export async function listSessions(opts: ListSessionsOptions): Promise<{ sessions: SessionSummary[]; skippedFiles: number }> {
  const prefixes = opts.owners.filter((o) => o.workspaceId === opts.workspaceId).map((o) => o.path);
  const dirs = await candidateProjectDirs(opts.home, prefixes);
  const index = opts.index ?? new SessionIndex(opts.db);
  const { summaries, skippedFiles } = await index.refresh(dirs);
  const sessions = summaries
    .filter((s) => s.startedAt !== null && s.cwds.length > 0 && ownerOf(s.cwds[0]!, opts.owners) === opts.workspaceId)
    .sort((a, b) => {
      const ea = endedMs(a);
      const eb = endedMs(b);
      return ea === eb ? (a.id < b.id ? -1 : a.id > b.id ? 1 : 0) : ea < eb ? 1 : -1;
    });
  return { sessions, skippedFiles };
}

// R63: newest end first, compared as times (timestamps may differ in fraction digits); no or an unreadable time last.
function endedMs(s: SessionSummary): number {
  const ms = s.endedAt === null ? NaN : Date.parse(s.endedAt);
  return Number.isNaN(ms) ? -Infinity : ms;
}

/** The `sessions` dependency of the workspace routes: refresh outside copies (R56), then list. */
export function sessionsLister(deps: {
  home: string;
  db: DatabaseSync;
  registry: WorkspaceRegistry;
  index: SessionIndex;
}): (workspace: Workspace) => Promise<{ sessions: SessionSummary[]; skippedFiles: number }> {
  return async (workspace) => {
    await deps.registry.refreshOutsideCopies(workspace.id);
    return listSessions({
      home: deps.home,
      db: deps.db,
      workspaceId: workspace.id,
      owners: deps.registry.owners(),
      index: deps.index,
    });
  };
}
