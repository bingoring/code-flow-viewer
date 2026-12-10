import type { DatabaseSync } from "node:sqlite";

export interface RepoHead {
  path: string;
  head: string;
  branch: string;
}

export interface SessionStartEventRow {
  sessionId: string;
  workspace: string;
  cwd: string;
  occurredAt: string;
  receivedAt: string;
  repos: RepoHead[];
}

/** Keeps the first event per session; returns true when a row was inserted. */
export function insertSessionStartEvent(db: DatabaseSync, row: SessionStartEventRow): boolean {
  const r = db
    .prepare("INSERT OR IGNORE INTO session_start_events (session_id, workspace, cwd, occurred_at, received_at, repos_json) VALUES (?, ?, ?, ?, ?, ?)")
    .run(row.sessionId, row.workspace, row.cwd, row.occurredAt, row.receivedAt, JSON.stringify(row.repos));
  return r.changes === 1;
}

export function countSessionStartEvents(db: DatabaseSync): number {
  return (db.prepare("SELECT COUNT(*) AS n FROM session_start_events").get() as { n: number }).n;
}
