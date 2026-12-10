import { describe, it, expect } from "vitest";
import { mkdtempSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase, migrate, currentSchemaVersion } from "../../src/server/store/db";
import { MIGRATIONS } from "../../src/server/store/migrations";
import { insertSessionStartEvent, countSessionStartEvents } from "../../src/server/store/sessionStartEvents";

const fresh = () => openDatabase(join(mkdtempSync(join(tmpdir(), "cfv-db-")), "cfv.db"));
const row = (workspace: string) => ({ sessionId: "s1", workspace, cwd: "/w/a", occurredAt: "2026-12-10T00:00:00Z", receivedAt: "2026-12-10T00:00:01Z", repos: [{ path: "/w/a", head: "a".repeat(40), branch: "main" }] });

describe("store", () => {
  it("opens in WAL mode with file mode 0600", () => {
    const dir = mkdtempSync(join(tmpdir(), "cfv-db-"));
    const db = openDatabase(join(dir, "cfv.db"));
    expect((db.prepare("PRAGMA journal_mode").get() as { journal_mode: string }).journal_mode).toBe("wal");
    expect(statSync(join(dir, "cfv.db")).mode & 0o777).toBe(0o600);
  });

  it("applies migrations once and records them", () => {
    const db = fresh();
    expect(migrate(db)).toBe(1);
    expect(migrate(db)).toBe(1);
    expect(db.prepare("SELECT version, name FROM schema_migrations").all()).toEqual([{ version: 1, name: "session_start_events" }]);
    expect(currentSchemaVersion(db)).toBe(1);
  });

  it("rolls back a failing migration", () => {
    const db = fresh();
    expect(() => migrate(db, [...MIGRATIONS, { version: 2, name: "broken", sql: "CREATE TABLE x (; " }])).toThrow();
    expect(currentSchemaVersion(db)).toBe(1);
  });

  it("keeps the first session start event per session", () => {
    const db = fresh();
    migrate(db);
    expect(insertSessionStartEvent(db, row("/first"))).toBe(true);
    expect(insertSessionStartEvent(db, row("/second"))).toBe(false);
    expect(countSessionStartEvents(db)).toBe(1);
    expect(db.prepare("SELECT workspace FROM session_start_events").get()).toEqual({ workspace: "/first" });
  });
});
