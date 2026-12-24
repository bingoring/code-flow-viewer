import { closeSync, openSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { MIGRATIONS, type Migration } from "./migrations";

export function openDatabase(file: string): DatabaseSync {
  closeSync(openSync(file, "a", 0o600));
  const db = new DatabaseSync(file);
  db.exec("PRAGMA journal_mode=WAL");
  db.exec("PRAGMA foreign_keys=ON");
  db.exec("PRAGMA busy_timeout=5000");
  return db;
}

export function currentSchemaVersion(db: DatabaseSync): number {
  const r = db.prepare("SELECT MAX(version) AS v FROM schema_migrations").get() as { v: number | null };
  return r.v ?? 0;
}

/** R383: the database holds what a later version stored; this one does not know how to read or write it. */
export class LaterSchemaError extends Error {
  constructor(version: number) {
    super(`the database was written by a later version of code-flow-viewer (schema ${version})`);
    this.name = "LaterSchemaError";
  }
}

export function migrate(db: DatabaseSync, migrations: Migration[] = MIGRATIONS): number {
  db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
  version    INTEGER PRIMARY KEY,
  name       TEXT NOT NULL,
  applied_at TEXT NOT NULL
) STRICT`);
  const applied = currentSchemaVersion(db);
  if (applied > Math.max(...MIGRATIONS.map((m) => m.version))) throw new LaterSchemaError(applied);
  const pending = migrations.filter((m) => m.version > applied).sort((a, b) => a.version - b.version);
  for (const m of pending) {
    db.exec("BEGIN");
    try {
      db.exec(m.sql);
      db.prepare("INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)").run(m.version, m.name, new Date().toISOString());
      db.exec("COMMIT");
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
  }
  return currentSchemaVersion(db);
}
