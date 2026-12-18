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

/** R56: adds paths not seen before; for known paths only last_seen_at changes. */
export function upsertOutsideCopies(db: DatabaseSync, workspaceId: number, paths: string[], at: string): void {
  const stmt = db.prepare(
    `INSERT INTO outside_copies (workspace_id, path, first_seen_at, last_seen_at) VALUES (?, ?, ?, ?)
     ON CONFLICT (workspace_id, path) DO UPDATE SET last_seen_at = excluded.last_seen_at`,
  );
  for (const p of paths) stmt.run(workspaceId, p, at, at);
}

export function listOutsideCopies(db: DatabaseSync): { workspaceId: number; path: string }[] {
  return (db.prepare("SELECT workspace_id, path FROM outside_copies ORDER BY workspace_id, path").all() as { workspace_id: number; path: string }[]).map(
    (r) => ({ workspaceId: r.workspace_id, path: r.path }),
  );
}
