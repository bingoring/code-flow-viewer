import type { DatabaseSync } from "node:sqlite";
import type { FailureCode } from "../../shared/api";

// R301, R302: how each analyzer call ended and how long it took. Never what the analyzer wrote.

export type CallKind = "flow" | "batch" | "explain";

export interface CallRecord {
  runId: string;
  kind: CallKind;
  /** null for the flow call. */
  batchIndex: number | null;
  outcome: "ok" | FailureCode;
  durationMs: number;
  finishedAt: string;
  /** null is the account's default. An explaining call can use another model than its run (2-14 R472). */
  model: string | null;
}

/** Calls of one kind the average is taken over. */
const RECENT_CALLS = 20;

export function insertCall(db: DatabaseSync, c: CallRecord): void {
  db.prepare("INSERT INTO analysis_calls (run_id, kind, batch_index, outcome, duration_ms, finished_at, model) VALUES (?, ?, ?, ?, ?, ?, ?)").run(
    c.runId,
    c.kind,
    c.batchIndex,
    c.outcome,
    Math.trunc(c.durationMs),
    c.finishedAt,
    c.model,
  );
}

/** The mean time of the last calls of a kind that ended well with this model; null when there is none. A null model is the account's default. */
function averageCallMs(db: DatabaseSync, kind: CallKind, model: string | null): number | null {
  const r = db
    .prepare(
      `SELECT AVG(duration_ms) AS ms FROM (SELECT duration_ms FROM analysis_calls
WHERE kind = ? AND outcome = 'ok' AND model IS ? ORDER BY id DESC LIMIT ${RECENT_CALLS})`,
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

/** 2-14 R472: the time of `calls` explaining calls. Without one that was timed with this model, that of the calls most like them. */
export function estimateExplainMs(db: DatabaseSync, want: { model: string | null; calls: number; concurrency: number }): { ms: number | null; fromBatches: boolean } {
  const own = averageCallMs(db, "explain", want.model);
  const each = own ?? averageCallMs(db, "batch", want.model);
  return { ms: each === null ? null : Math.round(Math.ceil(want.calls / want.concurrency) * each), fromBatches: own === null && each !== null };
}
