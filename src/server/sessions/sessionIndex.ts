import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import { dirname } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import type { SessionSummary } from "../../shared/api";
import { sessionFilesIn } from "./projects";
import { openRegularFile } from "./regularFile";
import { continueSummary, emptySummaryState, SUMMARY_VERSION, toSummary, type SummaryState } from "./summary";

const PREFIX_BYTES = 4096;
const DEFAULT_BATCH = 100;

/** One `session_index` row (domain-entities 2.5); `state` is the parsed `state_json`. */
export interface SessionIndexRow {
  file: string;
  size: number;
  mtimeMs: number;
  offset: number;
  prefixSha256: string;
  summaryVersion: number;
  state: SummaryState;
  scannedAt: string;
}

export interface SessionIndexOptions {
  summarize?: typeof continueSummary;
  batchSize?: number;
  writeBatch?: (db: DatabaseSync, rows: SessionIndexRow[]) => void;
}

function defaultWriteBatch(db: DatabaseSync, rows: SessionIndexRow[]): void {
  if (rows.length === 0) return;
  const stmt = db.prepare(
    `INSERT OR REPLACE INTO session_index (file, size, mtime_ms, offset, prefix_sha256, summary_version, state_json, scanned_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  db.exec("BEGIN");
  try {
    for (const r of rows) {
      stmt.run(r.file, r.size, r.mtimeMs, r.offset, r.prefixSha256, r.summaryVersion, JSON.stringify(r.state), r.scannedAt);
    }
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}

const count = z.number().int().nonnegative();
// Every field continueSummary and toSummary read; a row that does not match is read again from the start (R62).
const SummaryStateSchema = z.object({
  title: z.string(),
  firstPrompt: z.string(),
  startedAt: z.string().nullable(),
  endedAt: z.string().nullable(),
  cwds: z.array(z.string()),
  branches: z.array(z.string()),
  cliVersions: z.array(z.string()),
  instructionCount: count,
  unknownRecords: count,
  badLines: count,
  customTitle: z.string().nullable(),
  summaryTitle: z.string().nullable(),
  oversizedLines: count,
  unknownTypes: z.record(z.string(), count),
}) satisfies z.ZodType<SummaryState>;

function parseState(json: unknown): SummaryState | null {
  if (typeof json !== "string") return null;
  try {
    const parsed = SummaryStateSchema.safeParse(JSON.parse(json));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/** SHA-256 of the first 4096 bytes of the read part of a file (R62) and of its last 4096 (R380), without any byte twice. */
async function readPartHash(file: string, length: number): Promise<string> {
  const hash = createHash("sha256");
  const head = Math.min(PREFIX_BYTES, length);
  const { fh } = await openRegularFile(file);
  try {
    for (const [from, to] of [[0, head], [Math.max(head, length - PREFIX_BYTES), length]] as const) {
      const buf = Buffer.alloc(to - from);
      let got = 0;
      while (got < buf.length) {
        const { bytesRead } = await fh.read(buf, got, buf.length - got, from + got);
        if (bytesRead === 0) break;
        got += bytesRead;
      }
      if (got < buf.length) throw new Error("file shrank while reading");
      hash.update(buf);
    }
  } finally {
    await fh.close();
  }
  return hash.digest("hex");
}

/** R62: cached per-file summaries, resumed from the stored offset. */
export class SessionIndex {
  private readonly summarize: typeof continueSummary;
  private readonly batchSize: number;
  private readonly writeBatch: (db: DatabaseSync, rows: SessionIndexRow[]) => void;
  private tail: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly db: DatabaseSync,
    opts: SessionIndexOptions = {},
  ) {
    this.summarize = opts.summarize ?? continueSummary;
    this.batchSize = opts.batchSize ?? DEFAULT_BATCH;
    this.writeBatch = opts.writeBatch ?? defaultWriteBatch;
  }

  /** Runs one at a time; an overlapping call waits for the earlier one, even if that one threw. */
  refresh(dirs: string[]): Promise<{ summaries: SessionSummary[]; skippedFiles: number }> {
    const run = this.tail.then(() => this.doRefresh(dirs));
    this.tail = run.catch(() => undefined);
    return run;
  }

  private getRow(file: string): SessionIndexRow | null {
    const r = this.db.prepare("SELECT * FROM session_index WHERE file = ?").get(file) as Record<string, unknown> | undefined;
    if (!r || r.summary_version !== SUMMARY_VERSION) return null;
    const state = parseState(r.state_json);
    if (!state) return null;
    return {
      file,
      size: Number(r.size),
      mtimeMs: Number(r.mtime_ms),
      offset: Number(r.offset),
      prefixSha256: String(r.prefix_sha256),
      summaryVersion: SUMMARY_VERSION,
      state,
      scannedAt: String(r.scanned_at),
    };
  }

  private async doRefresh(dirs: string[]): Promise<{ summaries: SessionSummary[]; skippedFiles: number }> {
    const summaries: SessionSummary[] = [];
    const listed = new Map<string, Set<string>>(); // folders that could be listed -> their session files
    let skipped = 0;
    let pending: SessionIndexRow[] = [];
    const flush = (): void => {
      const rows = pending;
      pending = [];
      this.writeBatch(this.db, rows);
    };

    for (const dir of dirs) {
      const found = await sessionFilesIn(dir);
      if (!found.ok) continue; // an unlistable folder keeps its rows
      const names = new Set<string>();
      listed.set(dir, names);
      for (const f of found.files) {
        names.add(f.file);
        let st;
        try {
          st = await fs.lstat(f.file);
          if (!st.isFile()) throw new Error("not a regular file"); // R381: what is stored of it is of another file
        } catch {
          skipped++; // the row stays
          continue;
        }
        const mtimeMs = Math.trunc(st.mtimeMs);
        const extra = { hasSubagents: f.hasSubagents, sizeBytes: st.size };
        const row = this.getRow(f.file); // a database error leaves refresh (R62); it is not a file error
        try {
          if (row && row.size === st.size && row.mtimeMs === mtimeMs) {
            summaries.push(toSummary(f.id, f.file, row.state, extra));
            continue;
          }
          let result;
          if (row && st.size >= row.offset && (await readPartHash(f.file, row.offset)) === row.prefixSha256) {
            result = await this.summarize(f.file, row.offset, row.state);
          } else {
            result = await this.summarize(f.file, 0, emptySummaryState());
          }
          const prefixSha256 = await readPartHash(f.file, result.nextOffset);
          pending.push({
            file: f.file,
            size: st.size,
            mtimeMs,
            offset: result.nextOffset,
            prefixSha256,
            summaryVersion: SUMMARY_VERSION,
            state: result.state,
            scannedAt: new Date().toISOString(),
          });
          summaries.push(toSummary(f.id, f.file, result.state, extra));
        } catch {
          skipped++; // a read error skips only this file
          continue;
        }
        if (pending.length >= this.batchSize) flush();
      }
    }
    flush();
    this.deleteVanished(listed);
    return { summaries, skippedFiles: skipped };
  }

  // Rows directly under a listed folder whose file was not listed this time (compared in code, not with LIKE).
  private deleteVanished(listed: Map<string, Set<string>>): void {
    if (listed.size === 0) return;
    const gone = (this.db.prepare("SELECT file FROM session_index").all() as { file: string }[])
      .map((r) => r.file)
      .filter((file) => listed.get(dirname(file))?.has(file) === false);
    if (gone.length === 0) return;
    const del = this.db.prepare("DELETE FROM session_index WHERE file = ?");
    this.db.exec("BEGIN");
    try {
      for (const file of gone) del.run(file);
      this.db.exec("COMMIT");
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
  }
}
