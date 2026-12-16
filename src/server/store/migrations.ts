export interface Migration {
  version: number;
  name: string;
  sql: string;
}

// SQL lives in TypeScript strings so the server bundles into one file.
export const MIGRATIONS: Migration[] = [
  {
    version: 1,
    name: "session_start_events",
    sql: `CREATE TABLE session_start_events (
  session_id  TEXT PRIMARY KEY,
  workspace   TEXT NOT NULL,
  cwd         TEXT NOT NULL,
  occurred_at TEXT NOT NULL,
  received_at TEXT NOT NULL,
  repos_json  TEXT NOT NULL
) STRICT`,
  },
  {
    version: 2,
    name: "workspaces_repos_sessions",
    sql: `CREATE TABLE workspaces (
  id            INTEGER PRIMARY KEY,
  root          TEXT NOT NULL UNIQUE,
  name          TEXT NOT NULL,
  registered_at TEXT NOT NULL,
  scanned_at    TEXT
) STRICT;
CREATE TABLE repos (
  workspace_id      INTEGER NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  key               TEXT NOT NULL,
  display_name      TEXT NOT NULL,
  default_copy_path TEXT NOT NULL,
  default_copy_by   TEXT NOT NULL,
  PRIMARY KEY (workspace_id, key)
) STRICT;
CREATE TABLE repo_copies (
  workspace_id INTEGER NOT NULL,
  path         TEXT NOT NULL,
  key          TEXT NOT NULL,
  kind         TEXT NOT NULL,
  branch       TEXT,
  scanned_at   TEXT NOT NULL,
  PRIMARY KEY (workspace_id, path),
  FOREIGN KEY (workspace_id, key) REFERENCES repos(workspace_id, key) ON DELETE CASCADE
) STRICT;
CREATE TABLE outside_copies (
  workspace_id  INTEGER NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  path          TEXT NOT NULL,
  first_seen_at TEXT NOT NULL,
  last_seen_at  TEXT NOT NULL,
  PRIMARY KEY (workspace_id, path)
) STRICT;
CREATE TABLE session_index (
  file          TEXT PRIMARY KEY,
  size          INTEGER NOT NULL,
  mtime_ms      INTEGER NOT NULL,
  offset        INTEGER NOT NULL,
  prefix_sha256 TEXT NOT NULL,
  summary_version INTEGER NOT NULL,
  state_json    TEXT NOT NULL,
  scanned_at    TEXT NOT NULL
) STRICT`,
  },
  {
    version: 3,
    name: "analysis_runs",
    sql: `CREATE TABLE analysis_runs (
  id                    TEXT PRIMARY KEY,
  workspace_id          INTEGER NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  session_id            TEXT NOT NULL,
  session_file          TEXT NOT NULL,
  status                TEXT NOT NULL,
  code_basis            TEXT,
  code_state_json       TEXT,
  warnings_json         TEXT NOT NULL,
  analyzer_version      TEXT NOT NULL,
  claude_path           TEXT,
  claude_version        TEXT,
  model                 TEXT,
  batch_size            INTEGER NOT NULL,
  concurrency           INTEGER NOT NULL,
  total_calls           INTEGER NOT NULL,
  completed_calls       INTEGER NOT NULL,
  tool_calls            INTEGER NOT NULL,
  pgids_json            TEXT NOT NULL,
  failure_code          TEXT,
  failure_detail        TEXT,
  session_snapshot_json TEXT,
  output_json           TEXT,
  started_at            TEXT NOT NULL,
  finished_at           TEXT,
  duration_ms           INTEGER
) STRICT;
CREATE INDEX idx_analysis_runs_workspace ON analysis_runs(workspace_id, started_at DESC)`,
  },
];
