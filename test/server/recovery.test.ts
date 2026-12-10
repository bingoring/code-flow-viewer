import { it, expect } from "vitest";
import { mkdirSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dataDirPaths, ensureDataDir } from "../../src/server/dataDir";
import { openDatabase, migrate } from "../../src/server/store/db";
import { recoverOnStart } from "../../src/server/lifecycle/recovery";

it("empties runs/ and ingests the inbox (R13)", () => {
  const d = dataDirPaths(mkdtempSync(join(tmpdir(), "cfv-rc-"))); ensureDataDir(d);
  const db = openDatabase(d.db); migrate(db);
  mkdirSync(join(d.runs, "old-run")); writeFileSync(join(d.runs, "old-run", "x"), "1"); writeFileSync(join(d.runs, "stray"), "1");
  const r = recoverOnStart(d, db, () => {});
  expect(r.clearedRuns).toBe(2);
  expect(readdirSync(d.runs)).toEqual([]);
  expect(r.inbox).toEqual({ inserted: 0, duplicates: 0, rejected: 0 });
});
