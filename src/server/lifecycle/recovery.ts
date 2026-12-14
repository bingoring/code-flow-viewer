import { readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { DataDir } from "../dataDir";
import { errorCodeOf, ingestInbox, type IngestResult } from "../inbox";

/** Start-time recovery (R13): empty runs/, then ingest the inbox. */
export function recoverOnStart(
  d: DataDir,
  db: DatabaseSync,
  log: (line: string) => void,
  reported?: Set<string>,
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
  // R13: a failure is logged and start-up goes on; ingestInbox already isolates each file (R35).
  let inbox: IngestResult = { inserted: 0, duplicates: 0, rejected: 0 };
  try {
    inbox = ingestInbox(d, db, { log, reported });
  } catch (err) {
    log(`recovery could not read the inbox: ${errorCodeOf(err)}`);
  }
  return { clearedRuns, inbox };
}
