import { it, expect, afterEach } from "vitest";
import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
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
