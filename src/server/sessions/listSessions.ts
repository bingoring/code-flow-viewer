import { promises as fs } from "node:fs";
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
  const sessions = (await dedupeSessionSummaries(summaries
    .filter((s) => s.startedAt !== null && s.cwds.length > 0 && ownerOf(s.cwds[0]!, opts.owners) === opts.workspaceId)))
    .sort((a, b) => {
      const ea = endedMs(a);
      const eb = endedMs(b);
      return ea === eb ? (a.id < b.id ? -1 : a.id > b.id ? 1 : 0) : ea < eb ? 1 : -1;
    });
  return { sessions, skippedFiles };
}

async function statMtimeMs(file: string): Promise<number> {
  try {
    return (await fs.stat(file)).mtimeMs;
  } catch {
    return -Infinity;
  }
}

/**
 * R86: one summary per session id. The latest `Date.parse(endedAt)` wins (unparsable/null = -Infinity),
 * then the larger file mtime, then the smaller file path. mtime is read only for ids with an endedAt tie.
 */
export async function dedupeSessionSummaries(
  summaries: SessionSummary[],
  getMtimeMs: (file: string) => Promise<number> | number = statMtimeMs,
): Promise<SessionSummary[]> {
  const groups = new Map<string, SessionSummary[]>();
  for (const s of summaries) {
    const g = groups.get(s.id);
    if (g) g.push(s);
    else groups.set(s.id, [s]);
  }
  const out: SessionSummary[] = [];
  for (const group of groups.values()) {
    if (group.length === 1) {
      out.push(group[0]!);
      continue;
    }
    const maxEnd = Math.max(...group.map(endedMs));
    const tied = group.filter((s) => endedMs(s) === maxEnd);
    if (tied.length === 1) {
      out.push(tied[0]!);
      continue;
    }
    const mtimes = new Map<SessionSummary, number>();
    for (const s of tied) mtimes.set(s, await getMtimeMs(s.file));
    const maxMtime = Math.max(...mtimes.values());
    const best = tied.filter((s) => mtimes.get(s) === maxMtime).sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0))[0]!;
    out.push(best);
  }
  return out;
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
