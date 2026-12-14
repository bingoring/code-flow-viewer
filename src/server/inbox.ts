import { readdirSync, readFileSync, renameSync, unlinkSync, existsSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import type { DataDir } from "./dataDir";
import { insertSessionStartEvent } from "./store/sessionStartEvents";

export const SessionStartEventFileSchema = z.object({
  v: z.literal(1),
  type: z.literal("session-start"),
  at: z.string(),
  workspace: z.string(),
  cwd: z.string(),
  hookInput: z.object({ session_id: z.string().min(1) }).passthrough(),
  repos: z.array(z.object({
    path: z.string(),
    head: z.string().regex(/^[0-9a-f]{40}([0-9a-f]{24})?$/),
    branch: z.string(),
  })),
});

export interface IngestResult { inserted: number; duplicates: number; rejected: number }

export const errorCodeOf = (err: unknown): string =>
  (err as NodeJS.ErrnoException | null)?.code ?? (err as Error | null)?.name ?? "unknown";

const isGone = (err: unknown): boolean => (err as NodeJS.ErrnoException | null)?.code === "ENOENT";

/** "gone" when another server took the file first (R35: two servers may overlap briefly). */
function ingestFile(
  d: DataDir,
  db: DatabaseSync,
  name: string,
  now: () => Date,
  log: (line: string) => void,
): "inserted" | "duplicate" | "rejected" | "gone" {
  const file = join(d.inbox, name);
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (err) {
    if (isGone(err)) return "gone";
    throw err;
  }
  let parsed: ReturnType<typeof SessionStartEventFileSchema.safeParse>;
  try {
    parsed = SessionStartEventFileSchema.safeParse(JSON.parse(text));
  } catch {
    parsed = { success: false } as typeof parsed;
  }
  if (!parsed.success) {
    let dest = join(d.inboxRejected, name);
    for (let i = 1; existsSync(dest); i++) dest = join(d.inboxRejected, `${name}.${i}`);
    try {
      renameSync(file, dest);
    } catch (err) {
      // ENOENT also means a missing rejected/ folder; only a vanished source file is "gone".
      if (isGone(err) && !existsSync(file)) return "gone";
      throw err;
    }
    log(`inbox rejected ${name}`);
    return "rejected";
  }
  const e = parsed.data;
  const inserted = insertSessionStartEvent(db, {
    sessionId: e.hookInput.session_id,
    workspace: e.workspace,
    cwd: e.cwd,
    occurredAt: e.at,
    receivedAt: now().toISOString(),
    repos: e.repos,
  });
  try {
    unlinkSync(file);
  } catch (err) {
    if (!isGone(err)) throw err;
  }
  return inserted ? "inserted" : "duplicate";
}

/**
 * Reads inbox/*.json in name order into session_start_events (R35). One file's error ends only that file.
 * With `reported`, a file that cannot be processed is logged once per name until it leaves the inbox (R42).
 */
export function ingestInbox(
  d: DataDir,
  db: DatabaseSync,
  opts: { now?: () => Date; log?: (line: string) => void; reported?: Set<string> } = {},
): IngestResult {
  const now = opts.now ?? (() => new Date());
  const log = opts.log ?? (() => {});
  const reported = opts.reported;
  const result: IngestResult = { inserted: 0, duplicates: 0, rejected: 0 };
  const names = readdirSync(d.inbox, { withFileTypes: true })
    .filter((e) => e.isFile() && e.name.endsWith(".json"))
    .map((e) => e.name)
    .sort();
  for (const name of names) {
    try {
      const outcome = ingestFile(d, db, name, now, log);
      if (outcome === "inserted") result.inserted++;
      else if (outcome === "duplicate") result.duplicates++;
      else if (outcome === "rejected") result.rejected++;
    } catch (err) {
      if (!reported || !reported.has(name)) log(`inbox could not process ${name}: ${errorCodeOf(err)}`);
      reported?.add(name);
    }
  }
  if (reported) {
    const present = new Set(names);
    for (const name of reported) if (!present.has(name)) reported.delete(name);
  }
  return result;
}
