import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";

/** Temp folders and databases a test file makes; call cleanup() in afterEach to close and remove them all. */
export function scratch() {
  const dirs: string[] = [];
  const dbs: DatabaseSync[] = [];
  return {
    dir(prefix: string): string {
      const d = mkdtempSync(join(tmpdir(), prefix));
      dirs.push(d);
      return d;
    },
    /** Like dir(), but the real path (macOS temp folders sit under the /var -> /private/var symlink). */
    realDir(prefix: string): string {
      const d = realpathSync.native(mkdtempSync(join(tmpdir(), prefix)));
      dirs.push(d);
      return d;
    },
    db(db: DatabaseSync): DatabaseSync {
      dbs.push(db);
      return db;
    },
    cleanup(): void {
      for (const db of dbs.splice(0)) {
        try {
          db.close();
        } catch {
          // already closed by the test
        }
      }
      for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
    },
  };
}
