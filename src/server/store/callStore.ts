import type { DatabaseSync } from "node:sqlite";
import type { FailureCode } from "../../shared/api";

// R301, R302: how each analyzer call ended and how long it took. Never what the analyzer wrote.

export type CallKind = "flow" | "batch";

export interface CallRecord {
  runId: string;
  kind: CallKind;
  /** null for the flow call. */
  batchIndex: number | null;
  outcome: "ok" | FailureCode;
  durationMs: number;
  finishedAt: string;
}

/** Calls of one kind the average is taken over. */
const RECENT_CALLS = 20;

export function insertCall(db: DatabaseSync, c: CallRecord): void {
  db.prepare("INSERT INTO analysis_calls (run_id, kind, batch_index, outcome, duration_ms, finished_at) VALUES (?, ?, ?, ?, ?, ?)").run(
    c.runId,
    c.kind,
    c.batchIndex,
    c.outcome,
    Math.trunc(c.durationMs),
    c.finishedAt,
  );
}

/** The mean time of the last calls of a kind that ended well with this model; null when there is none. A null model is the account's default. */
function averageCallMs(db: DatabaseSync, kind: CallKind, model: string | null): number | null {
  const r = db
    .prepare(
      `SELECT AVG(duration_ms) AS ms FROM (SELECT c.duration_ms FROM analysis_calls c JOIN analysis_runs r ON r.id = c.run_id
WHERE c.kind = ? AND c.outcome = 'ok' AND r.model IS ? ORDER BY c.id DESC LIMIT ${RECENT_CALLS})`,
    )
    .get(kind, model) as { ms: number | null };
  return r.ms;
}

/** R302: the time the calls to come would take, or null when a kind that is needed was never timed with this model. */
export function estimateCallsMs(db: DatabaseSync, want: { model: string | null; flow: boolean; batches: number; concurrency: number }): number | null {
  const flowMs = want.flow ? averageCallMs(db, "flow", want.model) : 0;
  const batchMs = want.batches > 0 ? averageCallMs(db, "batch", want.model) : 0;
  if (flowMs === null || batchMs === null) return null;
  return Math.round(flowMs + Math.ceil(want.batches / want.concurrency) * batchMs);
}
