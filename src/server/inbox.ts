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

/** Reads inbox/*.json in name order into session_start_events (R35). */
export function ingestInbox(
  d: DataDir,
  db: DatabaseSync,
  opts: { now?: () => Date; log?: (line: string) => void } = {},
): IngestResult {
  const now = opts.now ?? (() => new Date());
  const log = opts.log ?? (() => {});
  const result: IngestResult = { inserted: 0, duplicates: 0, rejected: 0 };
  const names = readdirSync(d.inbox, { withFileTypes: true })
    .filter((e) => e.isFile() && e.name.endsWith(".json"))
    .map((e) => e.name)
    .sort();
  for (const name of names) {
    const file = join(d.inbox, name);
    let text: string;
    try {
      text = readFileSync(file, "utf8");
    } catch {
      continue; // vanished or unreadable; try again next round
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
      renameSync(file, dest);
      log(`inbox rejected ${name}`);
      result.rejected++;
      continue;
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
    unlinkSync(file);
    if (inserted) result.inserted++;
    else result.duplicates++;
  }
  return result;
}
