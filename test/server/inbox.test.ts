import { describe, it, expect, afterEach } from "vitest";
import { chmodSync, existsSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { scratch } from "../helpers/scratch";
import { dataDirPaths, ensureDataDir } from "../../src/server/dataDir";
import { openDatabase, migrate } from "../../src/server/store/db";
import { ingestInbox } from "../../src/server/inbox";

const s = scratch();
afterEach(() => s.cleanup());
const setup = () => { const d = dataDirPaths(s.dir("cfv-in-")); ensureDataDir(d); const db = s.db(openDatabase(d.db)); migrate(db); return { d, db }; };
const event = (workspace: string, head = "a".repeat(40)) => JSON.stringify({ v: 1, type: "session-start", at: "2026-12-10T00:00:00Z", workspace, cwd: `${workspace}/api`, hookInput: { session_id: "s1", source: "startup" }, repos: [{ path: `${workspace}/api`, head, branch: "main" }] });

describe("ingestInbox (R35)", () => {
  it("stores the first event per session in name order and deletes the files", () => {
    const { d, db } = setup();
    writeFileSync(join(d.inbox, "session-start-200-1.json"), event("/second"));
    writeFileSync(join(d.inbox, "session-start-100-1.json"), event("/first"));
    expect(ingestInbox(d, db)).toEqual({ inserted: 1, duplicates: 1, rejected: 0 });
    expect(db.prepare("SELECT workspace FROM session_start_events").get()).toEqual({ workspace: "/first" });
    expect(readdirSync(d.inbox).filter((n) => n.endsWith(".json"))).toEqual([]);
  });

  it("moves broken files to rejected/ and ignores temp files", () => {
    const { d, db } = setup();
    writeFileSync(join(d.inbox, "session-start-1-1.json"), "{broken");
    writeFileSync(join(d.inbox, "session-start-2-1.json"), event("/w", "xyz"));
    writeFileSync(join(d.inbox, ".session-start-3-1.tmp"), event("/w"));
    expect(ingestInbox(d, db)).toEqual({ inserted: 0, duplicates: 0, rejected: 2 });
    expect(readdirSync(d.inboxRejected).sort()).toEqual(["session-start-1-1.json", "session-start-2-1.json"]);
    expect(existsSync(join(d.inbox, ".session-start-3-1.tmp"))).toBe(true);
  });

  it("keeps an earlier rejected file when a new one has the same name", () => {
    const { d, db } = setup();
    writeFileSync(join(d.inboxRejected, "session-start-1-1.json"), "old");
    writeFileSync(join(d.inbox, "session-start-1-1.json"), "{broken");
    const lines: string[] = [];
    expect(ingestInbox(d, db, { log: (l) => lines.push(l) }).rejected).toBe(1);
    expect(readdirSync(d.inboxRejected)).toHaveLength(2);
    expect(lines).toEqual(["inbox rejected session-start-1-1.json"]);
  });

  it("does not treat a file that vanished before it was deleted as an error (two servers overlapping)", () => {
    const { d, db } = setup();
    const file = join(d.inbox, "session-start-1-1.json");
    writeFileSync(file, event("/w"));
    const lines: string[] = [];
    // now() runs after the file was parsed and before it is deleted: another server takes it there.
    const now = () => { rmSync(file, { force: true }); return new Date("2026-01-02T03:04:05.000Z"); };
    expect(ingestInbox(d, db, { now, log: (l) => lines.push(l) })).toEqual({ inserted: 1, duplicates: 0, rejected: 0 });
    expect(lines).toEqual([]);
  });

  it("logs one line for a file it cannot move to an unwritable rejected/ and goes on with later files", () => {
    const { d, db } = setup();
    writeFileSync(join(d.inbox, "session-start-1-1.json"), "{broken");
    writeFileSync(join(d.inbox, "session-start-2-1.json"), event("/w"));
    chmodSync(d.inboxRejected, 0o500);
    const lines: string[] = [];
    try {
      expect(ingestInbox(d, db, { log: (l) => lines.push(l) })).toEqual({ inserted: 1, duplicates: 0, rejected: 0 });
    } finally {
      chmodSync(d.inboxRejected, 0o700);
    }
    expect(lines).toEqual(["inbox could not process session-start-1-1.json: EACCES"]);
    expect(readdirSync(d.inbox).filter((n) => n.endsWith(".json"))).toEqual(["session-start-1-1.json"]);
  });

  it("accepts 64-hex heads and uses the injected clock as received_at", () => {
    const { d, db } = setup();
    writeFileSync(join(d.inbox, "session-start-1-1.json"), event("/w", "b".repeat(64)));
    ingestInbox(d, db, { now: () => new Date("2026-01-02T03:04:05.000Z") });
    expect(db.prepare("SELECT received_at AS r FROM session_start_events").get()).toEqual({ r: "2026-01-02T03:04:05.000Z" });
  });

  it("R42: an unprocessable file is logged once until it disappears", () => {
    const { d, db } = setup();
    const file = join(d.inbox, "a.json");
    writeFileSync(file, event("/w"));
    chmodSync(file, 0o000); // reading it fails with EACCES
    const lines: string[] = [];
    const reported = new Set<string>();
    ingestInbox(d, db, { log: (l) => lines.push(l), reported });
    ingestInbox(d, db, { log: (l) => lines.push(l), reported });
    expect(lines.filter((l) => l.includes("a.json"))).toHaveLength(1);
    rmSync(file, { force: true });
    ingestInbox(d, db, { log: (l) => lines.push(l), reported });
    expect(reported.has("a.json")).toBe(false);
  });
});
