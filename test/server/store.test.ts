import { describe, it, expect, afterEach } from "vitest";
import { statSync } from "node:fs";
import { join } from "node:path";
import { scratch } from "../helpers/scratch";
import { openDatabase, migrate, currentSchemaVersion } from "../../src/server/store/db";
import { MIGRATIONS } from "../../src/server/store/migrations";
import { getAnalysisRun, listAnalysisRunSummaries } from "../../src/server/store/analysisStore";
import { ANALYZER_VERSION } from "../../src/server/analysis/prompts";
import { insertSessionStartEvent, countSessionStartEvents } from "../../src/server/store/sessionStartEvents";

const s = scratch();
afterEach(() => s.cleanup());
const fresh = () => s.db(openDatabase(join(s.dir("cfv-db-"), "cfv.db")));
const row = (workspace: string) => ({ sessionId: "s1", workspace, cwd: "/w/a", occurredAt: "2026-12-10T00:00:00Z", receivedAt: "2026-12-10T00:00:01Z", repos: [{ path: "/w/a", head: "a".repeat(40), branch: "main" }] });

describe("store", () => {
  it("opens in WAL mode with file mode 0600", () => {
    const dir = s.dir("cfv-db-");
    const db = s.db(openDatabase(join(dir, "cfv.db")));
    expect((db.prepare("PRAGMA journal_mode").get() as { journal_mode: string }).journal_mode).toBe("wal");
    expect(statSync(join(dir, "cfv.db")).mode & 0o777).toBe(0o600);
  });

  it("applies migrations once and records them", () => {
    const db = fresh();
    expect(migrate(db)).toBe(9);
    expect(migrate(db)).toBe(9);
    expect(db.prepare("SELECT version, name FROM schema_migrations").all()).toEqual([
      { version: 1, name: "session_start_events" },
      { version: 2, name: "workspaces_repos_sessions" },
      { version: 3, name: "analysis_runs" },
      { version: 4, name: "verified_runs_and_map" },
      { version: 5, name: "link_claims" },
      { version: 6, name: "settings_and_stopped_phase" },
      { version: 7, name: "step_roles_and_triggers" },
      { version: 8, name: "resume_and_calls" },
      { version: 9, name: "code_explanations" },
    ]);
    expect(currentSchemaVersion(db)).toBe(9);
  });

  it("rolls back a failing migration", () => {
    const db = fresh();
    expect(() => migrate(db, [...MIGRATIONS, { version: 10, name: "broken", sql: "CREATE TABLE x (; " }])).toThrow();
    expect(currentSchemaVersion(db)).toBe(9);
  });

  it("R383: a database that a later version has migrated is refused and stays as it is", () => {
    const db = fresh();
    migrate(db, [...MIGRATIONS, { version: 10, name: "later", sql: "CREATE TABLE later (x)" }]);
    expect(() => migrate(db)).toThrow(/later version of code-flow-viewer \(schema 10\)/);
    expect(currentSchemaVersion(db)).toBe(10);
  });

  it("keeps the first session start event per session", () => {
    const db = fresh();
    migrate(db);
    expect(insertSessionStartEvent(db, row("/first"))).toBe(true);
    expect(insertSessionStartEvent(db, row("/second"))).toBe(false);
    expect(countSessionStartEvents(db)).toBe(1);
    expect(db.prepare("SELECT workspace FROM session_start_events").get()).toEqual({ workspace: "/first" });
  });

  it("migration 2 creates its tables and cascades repos, copies and outside copies with the workspace", () => {
    const db = fresh();
    expect(migrate(db)).toBe(9);
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all();
    expect(tables.map((t) => (t as { name: string }).name)).toEqual(["activity_mappings", "analysis_calls", "analysis_partial_batches", "analysis_partials", "analysis_runs", "debug_causes", "debug_paths", "explain_jobs", "file_states", "flow_entries", "flow_links", "flow_steps", "flows", "link_observations", "map_links", "map_nodes", "node_explanations", "node_observations", "outside_copies", "repo_copies", "repos", "run_activities", "schema_migrations", "session_index", "session_start_events", "settings", "workspaces"]);
    db.exec(`INSERT INTO workspaces (id, root, name, registered_at) VALUES (1, '/w', 'w', 't');
INSERT INTO repos VALUES (1, 'k', 'k', '/w/a', 'auto');
INSERT INTO repo_copies VALUES (1, '/w/a', 'k', 'checkout', 'main', 't');
INSERT INTO outside_copies (workspace_id, path, first_seen_at, last_seen_at) VALUES (1, '/o/a', 't', 't')`);
    db.exec("DELETE FROM workspaces");
    for (const t of ["repos", "repo_copies", "outside_copies"]) expect(db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get()).toEqual({ n: 0 });
  });
  it("R222: migration 6 keeps old rows with NULL repo_key and stopped_phase and creates settings", () => {
    const db = fresh();
    migrate(db, MIGRATIONS.filter((m) => m.version <= 5));
    db.exec(`INSERT INTO workspaces (id, root, name, registered_at) VALUES (1, '/w', 'w', 't');
INSERT INTO outside_copies VALUES (1, '/o/a', 't', 't');
INSERT INTO analysis_runs (id, workspace_id, session_id, session_file, status, failure_code, warnings_json, analyzer_version, batch_size, concurrency, total_calls, completed_calls, tool_calls, pgids_json, started_at)
VALUES ('r1', 1, 's', '/f', 'failed', 'timeout', '[]', '1', 1, 1, 0, 0, 0, '[]', 't')`);
    expect(migrate(db)).toBe(9);
    expect(db.prepare("SELECT path, repo_key FROM outside_copies").all()).toEqual([{ path: "/o/a", repo_key: null }]);
    expect(db.prepare("SELECT status, stopped_phase FROM analysis_runs").all()).toEqual([{ status: "failed", stopped_phase: null }]);
    expect(db.prepare("SELECT COUNT(*) AS n FROM settings").get()).toEqual({ n: 0 });
  });
  it("2-10: migration 8 keeps the old runs as they were: none was resumed, none can be", () => {
    const db = fresh();
    migrate(db, MIGRATIONS.filter((m) => m.version <= 7));
    db.exec(`INSERT INTO workspaces (id, root, name, registered_at) VALUES (1, '/w', 'w', 't');
INSERT INTO analysis_runs (id, workspace_id, session_id, session_file, status, failure_code, warnings_json, analyzer_version, batch_size, concurrency, total_calls, completed_calls, tool_calls, pgids_json, started_at, output_json, verified)
VALUES ('done', 1, 's', '/f', 'completed', NULL, '["w"]', '${ANALYZER_VERSION}', 100, 2, 5, 5, 9, '[]', 't1', '{"flows":[]}', 1),
  ('failed', 1, 's', '/f', 'failed', 'usage_limit', '[]', '${ANALYZER_VERSION}', 100, 2, 41, 30, 9, '[]', 't2', NULL, 0)`);
    const before = db.prepare("SELECT * FROM analysis_runs ORDER BY id").all();
    expect(migrate(db)).toBe(9);
    expect(db.prepare("SELECT * FROM analysis_runs ORDER BY id").all()).toEqual(before.map((r) => ({ ...r, resumed_from: null, resumed_calls: 0 })));
    const old = { resume: null, resumedFrom: null, resumedCalls: 0 };
    expect(listAnalysisRunSummaries(db, 1)).toMatchObject([{ id: "failed", completedCalls: 30, ...old }, { id: "done", completedCalls: 5, ...old }]);
    expect(getAnalysisRun(db, "done")).toMatchObject({ status: "completed", output: { flows: [] }, warnings: ["w"], ...old });
  });
  it("2-14: migration 9 keeps every call record and gives it the model of its run", () => {
    const db = fresh();
    migrate(db, MIGRATIONS.filter((m) => m.version <= 8));
    db.exec(`INSERT INTO workspaces (id, root, name, registered_at) VALUES (1, '/w', 'w', 't');
INSERT INTO analysis_runs (id, workspace_id, session_id, session_file, status, warnings_json, analyzer_version, model, batch_size, concurrency, total_calls, completed_calls, tool_calls, pgids_json, started_at)
VALUES ('r1', 1, 's', '/f', 'completed', '[]', '1', 'opus', 1, 1, 0, 0, 0, '[]', 't'), ('r2', 1, 's', '/f', 'completed', '[]', '1', NULL, 1, 1, 0, 0, 0, '[]', 't');
INSERT INTO analysis_calls (id, run_id, kind, batch_index, outcome, duration_ms, finished_at)
VALUES (3, 'r1', 'flow', NULL, 'ok', 10, 't1'), (7, 'r1', 'batch', 0, 'timeout', 20, 't2'), (8, 'r2', 'batch', 4, 'ok', 30, 't3')`);
    const before = db.prepare("SELECT * FROM analysis_calls ORDER BY id").all();
    expect(migrate(db)).toBe(9);
    expect(db.prepare("SELECT * FROM analysis_calls ORDER BY id").all()).toEqual(before.map((c) => ({ ...c, model: c.run_id === "r1" ? "opus" : null })));
    expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    expect(db.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name LIKE '%calls%' OR name LIKE 'explain_jobs_by%' OR name LIKE 'node_explanations_by%' ORDER BY name").all()).toEqual(
      ["analysis_calls_by_run", "explain_jobs_by_flow", "node_explanations_by_node"].map((name) => ({ name })),
    );
    expect(() => db.exec("INSERT INTO analysis_calls (run_id, kind, outcome, duration_ms, finished_at) VALUES ('r1', 'explain', 'ok', 1, 't')")).not.toThrow();
    db.exec("DELETE FROM analysis_runs WHERE id = 'r1'");
    expect(db.prepare("SELECT id FROM analysis_calls").all()).toEqual([{ id: 8 }]);
  });
});
