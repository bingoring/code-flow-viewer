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
  {
    version: 4,
    name: "verified_runs_and_map",
    sql: `CREATE TABLE map_nodes (
  id INTEGER PRIMARY KEY, workspace_id INTEGER NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  node_key TEXT NOT NULL, repo_key TEXT NOT NULL, kind TEXT NOT NULL, locator TEXT NOT NULL,
  name TEXT NOT NULL, first_run_id TEXT NOT NULL, last_run_id TEXT NOT NULL,
  UNIQUE (workspace_id, node_key)) STRICT;
CREATE TABLE node_observations (
  node_id INTEGER NOT NULL REFERENCES map_nodes(id) ON DELETE CASCADE, run_id TEXT NOT NULL REFERENCES analysis_runs(id) ON DELETE CASCADE,
  repo_key TEXT NOT NULL, path TEXT NOT NULL, line_start INTEGER NOT NULL, line_end INTEGER NOT NULL,
  registration_end INTEGER, inputs_json TEXT NOT NULL, outputs_json TEXT NOT NULL,
  verdict TEXT NOT NULL CHECK (verdict IN ('confirmed','unconfirmed')), reason TEXT,
  PRIMARY KEY (node_id, run_id)) STRICT;
CREATE TABLE map_links (
  id INTEGER PRIMARY KEY, workspace_id INTEGER NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  from_node_id INTEGER NOT NULL REFERENCES map_nodes(id) ON DELETE CASCADE, to_node_id INTEGER NOT NULL REFERENCES map_nodes(id) ON DELETE CASCADE,
  kind TEXT NOT NULL, UNIQUE (workspace_id, from_node_id, to_node_id, kind)) STRICT;
CREATE TABLE link_observations (
  link_id INTEGER NOT NULL REFERENCES map_links(id) ON DELETE CASCADE, run_id TEXT NOT NULL REFERENCES analysis_runs(id) ON DELETE CASCADE,
  evidence_json TEXT, claimed_line INTEGER, link_key_json TEXT,
  verdict TEXT NOT NULL CHECK (verdict IN ('confirmed','unconfirmed')), reason TEXT,
  PRIMARY KEY (link_id, run_id)) STRICT;
CREATE TABLE flows (
  id INTEGER PRIMARY KEY, workspace_id INTEGER NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  run_id TEXT NOT NULL REFERENCES analysis_runs(id) ON DELETE CASCADE, session_id TEXT NOT NULL, flow_index INTEGER NOT NULL,
  title TEXT NOT NULL, session_task_index INTEGER,
  status TEXT NOT NULL CHECK (status IN ('latest','superseded')), UNIQUE (run_id, flow_index)) STRICT;
CREATE INDEX flows_by_session ON flows (workspace_id, session_id, status);
CREATE TABLE flow_steps (
  id INTEGER PRIMARY KEY, flow_id INTEGER NOT NULL REFERENCES flows(id) ON DELETE CASCADE, ref TEXT NOT NULL,
  node_id INTEGER REFERENCES map_nodes(id) ON DELETE CASCADE, group_name TEXT, owner_step_id INTEGER REFERENCES flow_steps(id) ON DELETE CASCADE,
  group_step_id INTEGER REFERENCES flow_steps(id) ON DELETE CASCADE, child_order INTEGER, is_error INTEGER NOT NULL DEFAULT 0,
  UNIQUE (flow_id, ref)) STRICT;
CREATE TABLE flow_links (
  flow_id INTEGER NOT NULL REFERENCES flows(id) ON DELETE CASCADE, from_step_id INTEGER NOT NULL REFERENCES flow_steps(id) ON DELETE CASCADE,
  to_step_id INTEGER NOT NULL REFERENCES flow_steps(id) ON DELETE CASCADE, map_link_id INTEGER NOT NULL REFERENCES map_links(id) ON DELETE CASCADE,
  PRIMARY KEY (from_step_id, to_step_id, map_link_id)) STRICT;
CREATE TABLE flow_entries (
  id INTEGER PRIMARY KEY, flow_id INTEGER NOT NULL REFERENCES flows(id) ON DELETE CASCADE,
  step_id INTEGER NOT NULL REFERENCES flow_steps(id) ON DELETE CASCADE, role TEXT NOT NULL CHECK (role IN ('main','other')),
  basis TEXT NOT NULL, basis_activity_seq INTEGER,
  basis_verdict TEXT CHECK (basis_verdict IN ('accepted','rejected'))) STRICT;
CREATE TABLE debug_paths (
  flow_id INTEGER PRIMARY KEY REFERENCES flows(id) ON DELETE CASCADE, symptom_json TEXT NOT NULL,
  error_step_id INTEGER NOT NULL REFERENCES flow_steps(id) ON DELETE CASCADE) STRICT;
CREATE TABLE debug_causes (
  id INTEGER PRIMARY KEY, flow_id INTEGER NOT NULL REFERENCES flows(id) ON DELETE CASCADE,
  step_id INTEGER NOT NULL REFERENCES flow_steps(id) ON DELETE CASCADE, line_json TEXT NOT NULL, name TEXT NOT NULL,
  activity_seqs_json TEXT NOT NULL, verdict TEXT NOT NULL CHECK (verdict IN ('confirmed','unconfirmed')), reason TEXT) STRICT;
CREATE TABLE run_activities (
  run_id TEXT NOT NULL REFERENCES analysis_runs(id) ON DELETE CASCADE, seq INTEGER NOT NULL, kind TEXT NOT NULL,
  summary TEXT NOT NULL, targets_json TEXT NOT NULL, PRIMARY KEY (run_id, seq)) STRICT;
CREATE TABLE activity_mappings (
  flow_id INTEGER NOT NULL REFERENCES flows(id) ON DELETE CASCADE, seq INTEGER NOT NULL, step_id INTEGER REFERENCES flow_steps(id) ON DELETE CASCADE,
  verdict TEXT CHECK (verdict IN ('match','guess')), PRIMARY KEY (flow_id, seq)) STRICT;
CREATE TABLE file_states (
  run_id TEXT NOT NULL REFERENCES analysis_runs(id) ON DELETE CASCADE, repo_key TEXT NOT NULL, path TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('ok','missing','unreadable')), blob_sha1 TEXT, -- R112: ok with a hash also above 8 MiB
  PRIMARY KEY (run_id, repo_key, path)) STRICT;
CREATE INDEX flows_by_run ON flows (run_id);
CREATE INDEX flow_links_by_flow ON flow_links (flow_id);
CREATE INDEX flow_entries_by_flow ON flow_entries (flow_id);
CREATE INDEX debug_causes_by_flow ON debug_causes (flow_id);
-- Foreign key indexes: without them deleting a workspace or a run scans a whole table for every parent row.
CREATE INDEX node_observations_by_run ON node_observations (run_id);
CREATE INDEX map_links_by_from ON map_links (from_node_id);
CREATE INDEX map_links_by_to ON map_links (to_node_id);
CREATE INDEX link_observations_by_run ON link_observations (run_id);
CREATE INDEX flow_steps_by_node ON flow_steps (node_id);
CREATE INDEX flow_steps_by_owner ON flow_steps (owner_step_id);
CREATE INDEX flow_steps_by_group ON flow_steps (group_step_id);
CREATE INDEX flow_links_by_to ON flow_links (to_step_id);
CREATE INDEX flow_links_by_map_link ON flow_links (map_link_id);
CREATE INDEX flow_entries_by_step ON flow_entries (step_id);
CREATE INDEX debug_paths_by_error_step ON debug_paths (error_step_id);
CREATE INDEX debug_causes_by_step ON debug_causes (step_id);
CREATE INDEX activity_mappings_by_step ON activity_mappings (step_id);
ALTER TABLE analysis_runs ADD COLUMN verified INTEGER NOT NULL DEFAULT 0;`,
  },
  {
    version: 5,
    name: "link_claims",
    sql: `ALTER TABLE link_observations ADD COLUMN claimed_json TEXT`,
  },
  {
    version: 6,
    name: "settings_and_stopped_phase",
    sql: `ALTER TABLE outside_copies ADD COLUMN repo_key TEXT;
ALTER TABLE analysis_runs ADD COLUMN stopped_phase TEXT;
CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;`,
  },
  {
    version: 7,
    name: "step_roles_and_triggers",
    sql: `ALTER TABLE node_observations ADD COLUMN role TEXT;
ALTER TABLE node_observations ADD COLUMN notes_json TEXT;
ALTER TABLE link_observations ADD COLUMN why TEXT;
ALTER TABLE flow_entries ADD COLUMN trigger_json TEXT;`,
  },
  {
    // 2-10. The large columns of analysis_partials come last: SQLite reads through a large value to reach what follows it.
    version: 8,
    name: "resume_and_calls",
    sql: `CREATE TABLE analysis_calls (
  id INTEGER PRIMARY KEY, run_id TEXT NOT NULL REFERENCES analysis_runs(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('flow','batch')), batch_index INTEGER, outcome TEXT NOT NULL,
  duration_ms INTEGER NOT NULL, finished_at TEXT NOT NULL) STRICT;
CREATE INDEX analysis_calls_by_run ON analysis_calls (run_id);
CREATE TABLE analysis_partials (
  run_id TEXT PRIMARY KEY REFERENCES analysis_runs(id) ON DELETE CASCADE, activity_count INTEGER NOT NULL, saved_at TEXT NOT NULL,
  copies_json TEXT NOT NULL, files_json TEXT NOT NULL, texts_json TEXT NOT NULL, flow_json TEXT NOT NULL, session_gz BLOB NOT NULL) STRICT;
CREATE TABLE analysis_partial_batches (
  run_id TEXT NOT NULL REFERENCES analysis_partials(run_id) ON DELETE CASCADE ON UPDATE CASCADE,
  batch_index INTEGER NOT NULL, result_json TEXT NOT NULL, PRIMARY KEY (run_id, batch_index)) STRICT;
ALTER TABLE analysis_runs ADD COLUMN resumed_from TEXT;
ALTER TABLE analysis_runs ADD COLUMN resumed_calls INTEGER NOT NULL DEFAULT 0;`,
  },
  {
    // 2-14. analysis_calls is made again for its new kind, and each call has its own model now: that of its run until here.
    version: 9,
    name: "code_explanations",
    sql: `CREATE TABLE node_explanations (
  run_id TEXT NOT NULL REFERENCES analysis_runs(id) ON DELETE CASCADE,
  node_id INTEGER NOT NULL REFERENCES map_nodes(id) ON DELETE CASCADE,
  how TEXT, notes_json TEXT NOT NULL, sources_json TEXT NOT NULL, missing_json TEXT NOT NULL,
  dropped INTEGER NOT NULL, explainer_version TEXT NOT NULL, created_at TEXT NOT NULL,
  PRIMARY KEY (run_id, node_id)) STRICT;
CREATE INDEX node_explanations_by_node ON node_explanations (node_id);
CREATE TABLE explain_jobs (
  run_id TEXT PRIMARY KEY REFERENCES analysis_runs(id) ON DELETE CASCADE,
  flow_id INTEGER REFERENCES flows(id) ON DELETE CASCADE,
  status TEXT NOT NULL CHECK (status IN ('running','done','stopped','failed')),
  model TEXT, total_calls INTEGER NOT NULL, completed_calls INTEGER NOT NULL,
  skipped_json TEXT NOT NULL,
  failure_code TEXT, failure_detail TEXT, pgids_json TEXT NOT NULL,
  started_at TEXT NOT NULL, finished_at TEXT) STRICT;
CREATE INDEX explain_jobs_by_flow ON explain_jobs (flow_id);
CREATE TABLE analysis_calls_new (
  id INTEGER PRIMARY KEY, run_id TEXT NOT NULL REFERENCES analysis_runs(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('flow','batch','explain')), batch_index INTEGER, outcome TEXT NOT NULL,
  duration_ms INTEGER NOT NULL, finished_at TEXT NOT NULL, model TEXT) STRICT;
INSERT INTO analysis_calls_new SELECT c.id, c.run_id, c.kind, c.batch_index, c.outcome, c.duration_ms, c.finished_at, r.model
  FROM analysis_calls c JOIN analysis_runs r ON r.id = c.run_id;
DROP TABLE analysis_calls;
ALTER TABLE analysis_calls_new RENAME TO analysis_calls;
CREATE INDEX analysis_calls_by_run ON analysis_calls (run_id);`,
  },
];
