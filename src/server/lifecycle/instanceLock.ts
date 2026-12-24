import { closeSync, existsSync, openSync, statSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

const SQLITE_BUSY = 5;

/**
 * R382: one server for one data folder. The holder keeps an exclusive SQLite lock on `file`, which the operating system
 * drops when the process ends, however it ends: nothing goes stale, and no pid is compared. Returns the release, or null
 * when another process still holds it after `waitMs`.
 */
export function holdInstance(file: string, waitMs = 2000): (() => void) | null {
  // Only a file that is not there is opened here: closing any descriptor of a file drops the locks its process has on it.
  if (!existsSync(file)) closeSync(openSync(file, "a", 0o600));
  const db = new DatabaseSync(file);
  try {
    db.exec(`PRAGMA busy_timeout=${waitMs}`);
    db.exec("BEGIN EXCLUSIVE");
  } catch (err) {
    db.close();
    if ((Number((err as { errcode?: unknown }).errcode) & 0xff) === SQLITE_BUSY) return null;
    throw err;
  }
  return () => db.close();
}

/** Which file it is; null when there is none. A lock is one on a file, not on its name. */
export function fileId(file: string): string | null {
  const st = statSync(file, { bigint: true, throwIfNoEntry: false });
  return st ? `${st.dev}:${st.ino}` : null;
}

/** R382: whether a server holds the data folder now, answering or not. */
export function instanceHeld(file: string): boolean {
  if (!existsSync(file)) return false;
  const release = holdInstance(file, 200); // another command may be asking the same at this moment
  release?.();
  return release === null;
}
