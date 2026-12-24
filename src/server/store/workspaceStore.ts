import type { DatabaseSync } from "node:sqlite";
import type { ScanResult } from "../../shared/api";

export interface WorkspaceRow {
  id: number;
  root: string;
  name: string;
  registeredAt: string;
  scannedAt: string | null;
}

type Raw = { id: number; root: string; name: string; registered_at: string; scanned_at: string | null };
const toRow = (r: Raw): WorkspaceRow => ({ id: r.id, root: r.root, name: r.name, registeredAt: r.registered_at, scannedAt: r.scanned_at });

export function insertWorkspace(db: DatabaseSync, w: { root: string; name: string; registeredAt: string }): number {
  const r = db.prepare("INSERT INTO workspaces (root, name, registered_at) VALUES (?, ?, ?)").run(w.root, w.name, w.registeredAt);
  return Number(r.lastInsertRowid);
}

export function listWorkspaces(db: DatabaseSync): WorkspaceRow[] {
  return (db.prepare("SELECT id, root, name, registered_at, scanned_at FROM workspaces ORDER BY id").all() as Raw[]).map(toRow);
}

export function getWorkspace(db: DatabaseSync, id: number): WorkspaceRow | null {
  const r = db.prepare("SELECT id, root, name, registered_at, scanned_at FROM workspaces WHERE id = ?").get(id) as Raw | undefined;
  return r ? toRow(r) : null;
}

export function repoCounts(db: DatabaseSync): Map<number, number> {
  const rows = db.prepare("SELECT workspace_id, COUNT(*) AS n FROM repos GROUP BY workspace_id").all() as { workspace_id: number; n: number }[];
  return new Map(rows.map((r) => [r.workspace_id, r.n]));
}

/** R227: analysis runs and flows per workspace, by SQL COUNT. A workspace without runs has no entry. */
export function workspaceCounts(db: DatabaseSync): Map<number, { analyses: number; flows: number }> {
  const runs = db.prepare("SELECT workspace_id, COUNT(*) AS n FROM analysis_runs GROUP BY workspace_id").all() as { workspace_id: number; n: number }[];
  const flows = db.prepare("SELECT workspace_id, COUNT(*) AS n FROM flows GROUP BY workspace_id").all() as { workspace_id: number; n: number }[];
  const out = new Map<number, { analyses: number; flows: number }>(runs.map((r) => [r.workspace_id, { analyses: r.n, flows: 0 }]));
  for (const f of flows) {
    const cur = out.get(f.workspace_id);
    if (cur) cur.flows = f.n;
    else out.set(f.workspace_id, { analyses: 0, flows: f.n });
  }
  return out;
}

/** R55: the default copies the owner chose, by repo key. */
export function ownerDefaults(db: DatabaseSync, workspaceId: number): Map<string, string> {
  const rows = db
    .prepare("SELECT key, default_copy_path FROM repos WHERE workspace_id = ? AND default_copy_by = 'owner'")
    .all(workspaceId) as { key: string; default_copy_path: string }[];
  return new Map(rows.map((r) => [r.key, r.default_copy_path]));
}

/** W2 step 5: replaces the repos and copies of one workspace and sets scanned_at. The caller owns the transaction. Leaves outside_copies alone. */
export function replaceRepos(db: DatabaseSync, workspaceId: number, scan: ScanResult, at: string): void {
  db.prepare("DELETE FROM repos WHERE workspace_id = ?").run(workspaceId); // cascades to repo_copies
  const insRepo = db.prepare("INSERT INTO repos (workspace_id, key, display_name, default_copy_path, default_copy_by) VALUES (?, ?, ?, ?, ?)");
  const insCopy = db.prepare("INSERT INTO repo_copies (workspace_id, path, key, kind, branch, scanned_at) VALUES (?, ?, ?, ?, ?, ?)");
  for (const repo of scan.repos) {
    insRepo.run(workspaceId, repo.key, repo.displayName, repo.defaultCopyPath, repo.defaultCopyBy);
    for (const c of repo.copies) insCopy.run(workspaceId, c.path, repo.key, c.kind, c.branch, at);
  }
  db.prepare("UPDATE workspaces SET scanned_at = ? WHERE id = ?").run(at, workspaceId);
}

export function listRepos(db: DatabaseSync, workspaceId: number): ScanResult["repos"] {
  const repos = db
    .prepare("SELECT key, display_name, default_copy_path, default_copy_by FROM repos WHERE workspace_id = ?")
    .all(workspaceId) as { key: string; display_name: string; default_copy_path: string; default_copy_by: "auto" | "owner" }[];
  const copies = db
    .prepare("SELECT key, path, kind, branch FROM repo_copies WHERE workspace_id = ? ORDER BY CASE kind WHEN 'checkout' THEN 0 ELSE 1 END, path")
    .all(workspaceId) as { key: string; path: string; kind: "checkout" | "worktree"; branch: string | null }[];
  const out = repos.map((r) => ({
    key: r.key,
    displayName: r.display_name,
    defaultCopyPath: r.default_copy_path,
    defaultCopyBy: r.default_copy_by,
    copies: copies.filter((c) => c.key === r.key).map((c) => ({ path: c.path, kind: c.kind, branch: c.branch })),
  }));
  return out.sort((a, b) => (a.displayName < b.displayName ? -1 : a.displayName > b.displayName ? 1 : a.key < b.key ? -1 : 1));
}

/** R56, R223: adds paths not seen before; for known paths last_seen_at and the repo key change (a NULL key gets one). */
export function upsertOutsideCopies(db: DatabaseSync, workspaceId: number, items: { path: string; repoKey: string }[], at: string): void {
  const stmt = db.prepare(
    `INSERT INTO outside_copies (workspace_id, path, first_seen_at, last_seen_at, repo_key) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (workspace_id, path) DO UPDATE SET last_seen_at = excluded.last_seen_at, repo_key = excluded.repo_key`,
  );
  for (const c of items) stmt.run(workspaceId, c.path, at, at, c.repoKey);
}

/** R223: repoKey is null for a row stored before migration 6 and not seen since. */
export function listOutsideCopies(db: DatabaseSync): { workspaceId: number; path: string; repoKey: string | null }[] {
  return (
    db.prepare("SELECT workspace_id, path, repo_key FROM outside_copies ORDER BY workspace_id, path").all() as {
      workspace_id: number;
      path: string;
      repo_key: string | null;
    }[]
  ).map((r) => ({ workspaceId: r.workspace_id, path: r.path, repoKey: r.repo_key }));
}

/** R377: forgets the outside copies that `gone` says are none. */
export function deleteOutsideCopies(db: DatabaseSync, gone: (path: string) => boolean): void {
  const del = db.prepare("DELETE FROM outside_copies WHERE workspace_id = ? AND path = ?");
  for (const c of listOutsideCopies(db)) if (gone(c.path)) del.run(c.workspaceId, c.path);
}

/**
 * R377: takes the copies that `gone` says are none from the repos of a workspace. A default copy among them gives way to
 * the one `choose` takes of those that stay; a repo without any goes.
 */
export function dropRepoCopies(db: DatabaseSync, workspaceId: number, gone: (path: string) => boolean, choose: (repoKey: string, copies: { path: string }[]) => string): void {
  for (const repo of listRepos(db, workspaceId)) {
    const stay = repo.copies.filter((c) => !gone(c.path));
    if (stay.length === repo.copies.length) continue;
    if (stay.length === 0) {
      db.prepare("DELETE FROM repos WHERE workspace_id = ? AND key = ?").run(workspaceId, repo.key);
      continue;
    }
    if (gone(repo.defaultCopyPath)) setRepoDefaultCopy(db, workspaceId, repo.key, choose(repo.key, stay), "auto");
    const del = db.prepare("DELETE FROM repo_copies WHERE workspace_id = ? AND path = ?");
    for (const c of repo.copies) if (gone(c.path)) del.run(workspaceId, c.path);
  }
}

/** R210: deletes the workspace row; its repos, copies, outside copies, runs, map and flows go with it (ON DELETE CASCADE). The caller owns the transaction. */
export function deleteWorkspace(db: DatabaseSync, id: number): boolean {
  return Number(db.prepare("DELETE FROM workspaces WHERE id = ?").run(id).changes) > 0;
}

/** R212: sets one repo's default copy and who chose it. */
export function setRepoDefaultCopy(db: DatabaseSync, workspaceId: number, repoKey: string, path: string, by: "auto" | "owner"): boolean {
  const r = db.prepare("UPDATE repos SET default_copy_path = ?, default_copy_by = ? WHERE workspace_id = ? AND key = ?").run(path, by, workspaceId, repoKey);
  return Number(r.changes) > 0;
}
