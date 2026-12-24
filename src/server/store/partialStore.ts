import type { DatabaseSync } from "node:sqlite";
import type { ActivityBatchOutput, FlowCallOutput, TruncatedField } from "../../shared/analyzerSchema";
import type { RepoCodeState } from "../../shared/api";
import { isLaterVersion } from "../../shared/version";
import type { FileText } from "../verify/fileTexts";

// R303-R306, R311: the results of the calls that ended well, kept until the session's analysis is complete.

export interface StoredFlow {
  flows: FlowCallOutput["flows"];
  truncatedFields: TruncatedField[];
  /** R267: texts of a wrong shape that were left out. */
  leftOut: number;
}

export interface StoredBatch {
  value: ActivityBatchOutput;
  truncated: TruncatedField[];
  /** The seqs in the order of the answer: the truncation paths point into it. */
  seqOf: number[];
}

/** A file the flows name. sha1: the git blob hash of its bytes; null when it was not there or could not be read. */
export interface StoredFile {
  repoKey: string;
  path: string;
  sha1: string | null;
}

export interface PartialFlow {
  runId: string;
  flow: StoredFlow;
  files: StoredFile[];
  /** R327: what those files held, as the verifier reads them. */
  texts: FileText[];
  /** The copies the files were read in. */
  copies: RepoCodeState[];
  activityCount: number;
  /** The session as it was read (encodeSession). */
  sessionGz: Uint8Array;
  savedAt: string;
}

/** Everything but the session, which is large. */
export type PartialHead = Pick<PartialFlow, "flow" | "files" | "texts" | "copies" | "activityCount"> & { batches: Map<number, StoredBatch> };

export function inTransaction<T>(db: DatabaseSync, fn: () => T): T {
  db.exec("BEGIN");
  try {
    const r = fn();
    db.exec("COMMIT");
    return r;
  } catch (e) {
    try {
      db.exec("ROLLBACK");
    } catch {
      // keep the original error
    }
    throw e;
  }
}

/** R305: drops what is kept for a session. */
export function deletePartialsOfSession(db: DatabaseSync, workspaceId: number, sessionId: string): void {
  db.prepare("DELETE FROM analysis_partials WHERE run_id IN (SELECT id FROM analysis_runs WHERE workspace_id = ? AND session_id = ?)").run(workspaceId, sessionId);
}

/** R303: keeps the flow result of a run in place of anything kept for the same session. */
export function savePartialFlow(db: DatabaseSync, session: { workspaceId: number; sessionId: string }, p: PartialFlow): void {
  inTransaction(db, () => {
    deletePartialsOfSession(db, session.workspaceId, session.sessionId);
    db.prepare("INSERT INTO analysis_partials (run_id, activity_count, saved_at, copies_json, files_json, texts_json, flow_json, session_gz) VALUES (?, ?, ?, ?, ?, ?, ?, ?)").run(
      p.runId,
      p.activityCount,
      p.savedAt,
      JSON.stringify(p.copies),
      JSON.stringify(p.files),
      JSON.stringify(p.texts),
      JSON.stringify(p.flow),
      p.sessionGz,
    );
  });
}

/** R304. */
export function savePartialBatch(db: DatabaseSync, runId: string, batchIndex: number, batch: StoredBatch): void {
  db.prepare("INSERT INTO analysis_partial_batches (run_id, batch_index, result_json) VALUES (?, ?, ?)").run(runId, batchIndex, JSON.stringify(batch));
}

export function loadPartialHead(db: DatabaseSync, runId: string): PartialHead | null {
  const r = db.prepare("SELECT activity_count, copies_json, files_json, texts_json, flow_json FROM analysis_partials WHERE run_id = ?").get(runId) as
    | { activity_count: number; copies_json: string; files_json: string; texts_json: string; flow_json: string }
    | undefined;
  if (!r) return null;
  const batches = db.prepare("SELECT batch_index, result_json FROM analysis_partial_batches WHERE run_id = ? ORDER BY batch_index").all(runId) as {
    batch_index: number;
    result_json: string;
  }[];
  return {
    activityCount: r.activity_count,
    copies: JSON.parse(r.copies_json) as RepoCodeState[],
    files: JSON.parse(r.files_json) as StoredFile[],
    texts: JSON.parse(r.texts_json) as FileText[],
    flow: JSON.parse(r.flow_json) as StoredFlow,
    batches: new Map(batches.map((b) => [b.batch_index, JSON.parse(b.result_json) as StoredBatch])),
  };
}

export function loadPartialSession(db: DatabaseSync, runId: string): Uint8Array | null {
  const r = db.prepare("SELECT session_gz FROM analysis_partials WHERE run_id = ?").get(runId) as { session_gz: Uint8Array } | undefined;
  return r?.session_gz ?? null;
}

/** R311: hands what a run kept over to the run that goes on from it. False when there was nothing. */
export function movePartial(db: DatabaseSync, from: string, to: string): boolean {
  return Number(db.prepare("UPDATE analysis_partials SET run_id = ? WHERE run_id = ?").run(to, from).changes) === 1;
}

/** R312: the copies the next resume compares in. */
export function setPartialCopies(db: DatabaseSync, runId: string, copies: RepoCodeState[]): void {
  db.prepare("UPDATE analysis_partials SET copies_json = ? WHERE run_id = ?").run(JSON.stringify(copies), runId);
}

export function deletePartial(db: DatabaseSync, runId: string): void {
  db.prepare("DELETE FROM analysis_partials WHERE run_id = ?").run(runId);
}

/** R306: drops what another analyzer version left; it can never be resumed (R307). What a later one left stays for it (R383). */
export function deletePartialsOfOtherVersions(db: DatabaseSync, analyzerVersion: string): number {
  const versions = db
    .prepare("SELECT DISTINCT r.analyzer_version AS v FROM analysis_partials p JOIN analysis_runs r ON r.id = p.run_id WHERE r.analyzer_version <> ?")
    .all(analyzerVersion) as { v: string }[];
  const del = db.prepare("DELETE FROM analysis_partials WHERE run_id IN (SELECT id FROM analysis_runs WHERE analyzer_version = ?)");
  return versions.reduce((n, { v }) => n + (isLaterVersion(v, analyzerVersion) ? 0 : Number(del.run(v).changes)), 0);
}
