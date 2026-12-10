import { it, expect, afterEach } from "vitest";
import { chmodSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { scratch } from "../helpers/scratch";
import { dataDirPaths, ensureDataDir } from "../../src/server/dataDir";
import { openDatabase, migrate } from "../../src/server/store/db";
import { recoverOnStart } from "../../src/server/lifecycle/recovery";

const s = scratch();
afterEach(() => s.cleanup());

it("empties runs/ and ingests the inbox (R13)", () => {
  const d = dataDirPaths(s.dir("cfv-rc-")); ensureDataDir(d);
  const db = s.db(openDatabase(d.db)); migrate(db);
  mkdirSync(join(d.runs, "old-run")); writeFileSync(join(d.runs, "old-run", "x"), "1"); writeFileSync(join(d.runs, "stray"), "1");
  const r = recoverOnStart(d, db, () => {});
  expect(r.clearedRuns).toBe(2);
  expect(readdirSync(d.runs)).toEqual([]);
  expect(r.inbox).toEqual({ inserted: 0, duplicates: 0, rejected: 0 });
});

it("does not fail because of one inbox file, nor because the inbox cannot be read (R13, R35)", () => {
  const d = dataDirPaths(s.dir("cfv-rc-")); ensureDataDir(d);
  const db = s.db(openDatabase(d.db)); migrate(db);
  const event = JSON.stringify({ v: 1, type: "session-start", at: "2026-12-10T00:00:00Z", workspace: "/w", cwd: "/w", hookInput: { session_id: "s1" }, repos: [] });
  writeFileSync(join(d.inbox, "session-start-1-1.json"), "{broken");
  writeFileSync(join(d.inbox, "session-start-2-1.json"), event);
  chmodSync(d.inboxRejected, 0o500);
  const lines: string[] = [];
  try {
    expect(recoverOnStart(d, db, (l) => lines.push(l)).inbox).toEqual({ inserted: 1, duplicates: 0, rejected: 0 });
  } finally {
    chmodSync(d.inboxRejected, 0o700);
  }
  expect(lines).toEqual(["inbox could not process session-start-1-1.json: EACCES"]);

  rmSync(d.inbox, { recursive: true, force: true });
  lines.length = 0;
  expect(recoverOnStart(d, db, (l) => lines.push(l)).inbox).toEqual({ inserted: 0, duplicates: 0, rejected: 0 });
  expect(lines).toEqual(["recovery could not read the inbox: ENOENT"]);
});
