import { readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { DataDir } from "../dataDir";
import { ingestInbox, type IngestResult } from "../inbox";

/** Start-time recovery (R13): empty runs/, then ingest the inbox. */
export function recoverOnStart(
  d: DataDir,
  db: DatabaseSync,
  log: (line: string) => void,
): { clearedRuns: number; inbox: IngestResult } {
  let clearedRuns = 0;
  for (const name of readdirSync(d.runs)) {
    try {
      rmSync(join(d.runs, name), { recursive: true, force: true });
      clearedRuns++;
    } catch (err) {
      log(`recovery could not remove runs/${name}: ${(err as Error).message}`);
    }
  }
  return { clearedRuns, inbox: ingestInbox(d, db, { log }) };
}
