import type { DatabaseSync } from "node:sqlite";
import { ANALYZER_VERSION } from "../analysis/prompts";
import type { AnalysisRunDetail, AnalysisRunStatus, AnalysisRunSummary, CodeBasis, CodeState, FailureCode, RepoCodeState, SessionRead } from "../../shared/api";

/** R102, R388: the group of an analyzer call: its pid, and when it was started (ms; null in a row of a version that did not store it). */
export interface RecordedGroup {
  pid: number;
  at: number | null;
}
export const groupsOf = (json: string): RecordedGroup[] => (JSON.parse(json) as (number | RecordedGroup)[]).map((g) => (typeof g === "number" ? { pid: g, at: null } : g));

/** Server-side analysis run record (domain-entities §2.4). Includes sessionFile, which never leaves the server (2-2 R64). */
export interface AnalysisRunRow {
  id: string;
  workspaceId: number;
  sessionId: string;
  sessionFile: string;
  status: AnalysisRunStatus;
  codeBasis: CodeBasis | null;
  codeState: CodeState | null;
  warnings: string[];
  analyzerVersion: string;
  claudePath: string | null;
  claudeVersion: string | null;
  model: string | null;
  batchSize: number;
  concurrency: number;
  totalCalls: number;
  completedCalls: number;
  toolCalls: number;
  pgids: RecordedGroup[];
  failureCode: FailureCode | null;
  failureDetail: string | null;
  sessionSnapshot: SessionRead | null;
  /** Merged analyzer output; its shape is owned by the analyzer, the store only round-trips JSON. */
  output: unknown;
  /** R124: true only for runs whose verification result was stored (2-4); runs completed by 2-3 stay false. */
  verified: boolean;
  /** R227: flows saved for this run (SQL COUNT). */
  flowCount: number;
  /** R222: the status before failed/cancelled; null for other runs and for rows stored before migration 6. */
  stoppedPhase: StoppedPhase | null;
  startedAt: string;
  finishedAt: string | null;
  durationMs: number | null;
  /** R307. */
  resume: AnalysisRunSummary["resume"];
  /** R311. */
  resumedFrom: string | null;
  resumedCalls: number;
}

type Raw = {
  id: string;
  workspace_id: number;
  session_id: string;
  session_file: string;
  status: string;
  code_basis: string | null;
  code_state_json: string | null;
  warnings_json: string;
  analyzer_version: string;
  claude_path: string | null;
  claude_version: string | null;
  model: string | null;
  batch_size: number;
  concurrency: number;
  total_calls: number;
  completed_calls: number;
  tool_calls: number;
  pgids_json: string;
  failure_code: string | null;
  failure_detail: string | null;
  session_snapshot_json: string | null;
  output_json: string | null;
  verified: number;
  flow_count: number;
  stopped_phase: string | null;
  started_at: string;
  finished_at: string | null;
  duration_ms: number | null;
  resumed_from: string | null;
  resumed_calls: number;
  partial_activities: number | null;
  partial_batches: number;
};

/** R307: failed or cancelled, with the flow result kept, by this analyzer version. */
function resumeOf(r: Pick<Raw, "status" | "analyzer_version" | "batch_size" | "partial_activities" | "partial_batches">): AnalysisRunSummary["resume"] {
  if (r.status !== "failed" && r.status !== "cancelled") return null;
  if (r.partial_activities === null || r.analyzer_version !== ANALYZER_VERSION) return null;
  return { doneCalls: 1 + r.partial_batches, remainingCalls: Math.ceil(r.partial_activities / r.batch_size) - r.partial_batches };
}

const toRow = (r: Raw): AnalysisRunRow => ({
  id: r.id,
  workspaceId: r.workspace_id,
  sessionId: r.session_id,
  sessionFile: r.session_file,
  status: r.status as AnalysisRunStatus,
  codeBasis: r.code_basis as CodeBasis | null,
  codeState: r.code_state_json === null ? null : (JSON.parse(r.code_state_json) as CodeState),
  warnings: JSON.parse(r.warnings_json) as string[],
  analyzerVersion: r.analyzer_version,
  claudePath: r.claude_path,
  claudeVersion: r.claude_version,
  model: r.model,
  batchSize: r.batch_size,
  concurrency: r.concurrency,
  totalCalls: r.total_calls,
  completedCalls: r.completed_calls,
  toolCalls: r.tool_calls,
  pgids: groupsOf(r.pgids_json),
  failureCode: r.failure_code as FailureCode | null,
  failureDetail: r.failure_detail,
  sessionSnapshot: r.session_snapshot_json === null ? null : (JSON.parse(r.session_snapshot_json) as SessionRead),
  output: r.output_json === null ? null : (JSON.parse(r.output_json) as unknown),
  verified: r.verified === 1,
  flowCount: r.flow_count,
  stoppedPhase: r.stopped_phase as StoppedPhase | null,
  startedAt: r.started_at,
  finishedAt: r.finished_at,
  durationMs: r.duration_ms,
  resume: resumeOf(r),
  resumedFrom: r.resumed_from,
  resumedCalls: r.resumed_calls,
});

const FLOW_COUNT = "(SELECT COUNT(*) FROM flows f WHERE f.run_id = analysis_runs.id) AS flow_count";
const PARTIAL_COUNTS =
  "(SELECT p.activity_count FROM analysis_partials p WHERE p.run_id = analysis_runs.id) AS partial_activities, " +
  "(SELECT COUNT(*) FROM analysis_partial_batches b WHERE b.run_id = analysis_runs.id) AS partial_batches";
const ROW_COLUMNS = `analysis_runs.*, ${FLOW_COUNT}, ${PARTIAL_COUNTS}`;

type StoppedPhase = NonNullable<AnalysisRunDetail["stoppedPhase"]>;

const UNFINISHED = "status NOT IN ('completed', 'failed', 'cancelled')";
const RESTART_DETAIL = "서버가 다시 시작되어 분석이 중단되었습니다.";

export interface NewAnalysisRun {
  id: string;
  workspaceId: number;
  sessionId: string;
  sessionFile: string;
  analyzerVersion: string;
  model: string | null;
  batchSize: number;
  concurrency: number;
  startedAt: string;
  /** R311: the run this one goes on from, and the calls it takes over out of all of them. */
  resumed?: { from: string; calls: number; totalCalls: number };
}

export function insertAnalysisRun(db: DatabaseSync, r: NewAnalysisRun): void {
  db.prepare(
    `INSERT INTO analysis_runs (id, workspace_id, session_id, session_file, status, warnings_json, analyzer_version, model, batch_size, concurrency, total_calls, completed_calls, tool_calls, pgids_json, started_at, resumed_from, resumed_calls)
VALUES (?, ?, ?, ?, 'queued', '[]', ?, ?, ?, ?, ?, ?, 0, '[]', ?, ?, ?)`,
  ).run(
    r.id,
    r.workspaceId,
    r.sessionId,
    r.sessionFile,
    r.analyzerVersion,
    r.model,
    r.batchSize,
    r.concurrency,
    r.resumed?.totalCalls ?? 0,
    r.resumed?.calls ?? 0,
    r.startedAt,
    r.resumed?.from ?? null,
    r.resumed?.calls ?? 0,
  );
}

export interface PhasePatch {
  codeState?: CodeState;
  warnings?: string[];
  totalCalls?: number;
  claudePath?: string | null;
  claudeVersion?: string | null;
}

/** Moves a run to a new status; only the patch fields that are given change. code_basis follows codeState.basis. */
export function updateAnalysisPhase(db: DatabaseSync, id: string, status: AnalysisRunStatus, patch: PhasePatch = {}): void {
  db.prepare(
    `UPDATE analysis_runs SET status = ?,
  code_basis = COALESCE(?, code_basis),
  code_state_json = COALESCE(?, code_state_json),
  warnings_json = COALESCE(?, warnings_json),
  total_calls = COALESCE(?, total_calls),
  claude_path = COALESCE(?, claude_path),
  claude_version = COALESCE(?, claude_version)
WHERE id = ?`,
  ).run(
    status,
    patch.codeState?.basis ?? null,
    patch.codeState ? JSON.stringify(patch.codeState) : null,
    patch.warnings ? JSON.stringify(patch.warnings) : null,
    patch.totalCalls ?? null,
    patch.claudePath ?? null,
    patch.claudeVersion ?? null,
    id,
  );
}

export function updateAnalysisProgress(db: DatabaseSync, id: string, p: { completedCalls: number; toolCalls: number }): void {
  db.prepare("UPDATE analysis_runs SET completed_calls = ?, tool_calls = ? WHERE id = ?").run(p.completedCalls, p.toolCalls, id);
}

export function setAnalysisPgids(db: DatabaseSync, id: string, pgids: RecordedGroup[]): void {
  db.prepare("UPDATE analysis_runs SET pgids_json = ? WHERE id = ?").run(JSON.stringify(pgids), id);
}

/** The values R101 writes together with the completed status. */
export type CompletePatch = { sessionSnapshot: SessionRead; output: unknown; finishedAt: string; durationMs: number };

/**
 * The one completion UPDATE, shared by completeAnalysisRun and the verified save (2-4 R122).
 * `verified` also sets analysis_runs.verified; `appendWarnings` is added after the run's existing warnings.
 * Returns the number of rows changed, so a caller can tell that the run is gone.
 */
export function writeRunCompletion(
  db: DatabaseSync,
  id: string,
  r: CompletePatch,
  opts: { verified: boolean; appendWarnings?: string[] },
): number {
  let warningsJson: string | null = null;
  if (opts.appendWarnings && opts.appendWarnings.length > 0) {
    const cur = db.prepare("SELECT warnings_json FROM analysis_runs WHERE id = ?").get(id) as { warnings_json: string } | undefined;
    if (cur) warningsJson = JSON.stringify([...(JSON.parse(cur.warnings_json) as string[]), ...opts.appendWarnings]);
  }
  const res = db
    .prepare(
      `UPDATE analysis_runs SET status = 'completed', session_snapshot_json = ?, output_json = ?, pgids_json = '[]', finished_at = ?, duration_ms = ?, verified = ?, warnings_json = COALESCE(?, warnings_json) WHERE id = ?`,
    )
    .run(JSON.stringify(r.sessionSnapshot), JSON.stringify(r.output), r.finishedAt, Math.trunc(r.durationMs), opts.verified ? 1 : 0, warningsJson, id);
  return Number(res.changes);
}

/** R101: stores the session snapshot and the merged output together with the completed status. */
export function completeAnalysisRun(db: DatabaseSync, id: string, r: CompletePatch): void {
  writeRunCompletion(db, id, r, { verified: false });
}

/** R100: a failed run never keeps output. */
export function failAnalysisRun(
  db: DatabaseSync,
  id: string,
  r: { failureCode: FailureCode; failureDetail: string | null; finishedAt: string; durationMs: number },
): void {
  db.prepare(
    `UPDATE analysis_runs SET stopped_phase = status, status = 'failed', failure_code = ?, failure_detail = ?, output_json = NULL, pgids_json = '[]', finished_at = ?, duration_ms = ? WHERE id = ?`,
  ).run(r.failureCode, r.failureDetail, r.finishedAt, Math.trunc(r.durationMs), id);
}

/** R100: a cancelled run never keeps output. */
export function cancelAnalysisRun(db: DatabaseSync, id: string, r: { finishedAt: string; durationMs: number }): void {
  db.prepare(
    `UPDATE analysis_runs SET stopped_phase = status, status = 'cancelled', failure_code = 'cancelled', output_json = NULL, pgids_json = '[]', finished_at = ?, duration_ms = ? WHERE id = ?`,
  ).run(r.finishedAt, Math.trunc(r.durationMs), id);
}

export function getAnalysisRun(db: DatabaseSync, id: string): AnalysisRunRow | null {
  const r = db.prepare(`SELECT ${ROW_COLUMNS} FROM analysis_runs WHERE id = ?`).get(id) as Raw | undefined;
  return r ? toRow(r) : null;
}

/** R136: what choosing a copy needs from a run. Never reads the large snapshot and output columns. null: no such run. */
export function loadRunCopies(db: DatabaseSync, runId: string): { workspaceId: number; repos: RepoCodeState[] } | null {
  const r = db.prepare("SELECT workspace_id, code_state_json FROM analysis_runs WHERE id = ?").get(runId) as Pick<Raw, "workspace_id" | "code_state_json"> | undefined;
  if (!r) return null;
  return { workspaceId: r.workspace_id, repos: r.code_state_json === null ? [] : (JSON.parse(r.code_state_json) as CodeState).repos };
}

/** Newest first. Rows carry the full snapshot and output; callers map to summaries. */
export function listAnalysisRuns(db: DatabaseSync, workspaceId: number): AnalysisRunRow[] {
  return (db.prepare(`SELECT ${ROW_COLUMNS} FROM analysis_runs WHERE workspace_id = ? ORDER BY started_at DESC, id DESC`).all(workspaceId) as Raw[]).map(toRow);
}

const SUMMARY_COLUMNS =
  "id, workspace_id, session_id, status, code_basis, warnings_json, analyzer_version, model, batch_size, concurrency, " +
  "total_calls, completed_calls, tool_calls, failure_code, failure_detail, verified, started_at, finished_at, duration_ms, resumed_from, resumed_calls, " + `${FLOW_COUNT}, ${PARTIAL_COUNTS}`;

/** R104: the list route's rows; never reads the large snapshot and output columns. */
export function listAnalysisRunSummaries(db: DatabaseSync, workspaceId: number): AnalysisRunSummary[] {
  const rows = db
    .prepare(`SELECT ${SUMMARY_COLUMNS} FROM analysis_runs WHERE workspace_id = ? ORDER BY started_at DESC, id DESC`)
    .all(workspaceId) as Omit<Raw, "session_file" | "code_state_json" | "claude_path" | "claude_version" | "pgids_json" | "session_snapshot_json" | "output_json" | "stopped_phase">[];
  return rows.map((r) => ({
    id: r.id,
    workspaceId: r.workspace_id,
    sessionId: r.session_id,
    status: r.status as AnalysisRunStatus,
    codeBasis: r.code_basis as CodeBasis | null,
    warnings: JSON.parse(r.warnings_json) as string[],
    analyzerVersion: r.analyzer_version,
    model: r.model,
    batchSize: r.batch_size,
    concurrency: r.concurrency,
    totalCalls: r.total_calls,
    completedCalls: r.completed_calls,
    toolCalls: r.tool_calls,
    failureCode: r.failure_code as FailureCode | null,
    failureDetail: r.failure_detail,
    verified: r.verified === 1,
    flowCount: r.flow_count,
    startedAt: r.started_at,
    finishedAt: r.finished_at,
    durationMs: r.duration_ms,
    resume: resumeOf(r),
    resumedFrom: r.resumed_from,
    resumedCalls: r.resumed_calls,
  }));
}

export function listUnfinishedRuns(db: DatabaseSync): AnalysisRunRow[] {
  return (db.prepare(`SELECT ${ROW_COLUMNS} FROM analysis_runs WHERE ${UNFINISHED} ORDER BY started_at`).all() as Raw[]).map(toRow);
}

/** R102 / W4: marks every unfinished run failed with server_restart in one transaction and returns the pgids they held. */
export function markUnfinishedRunsRestarted(db: DatabaseSync, now: string): { id: string; startedAt: string; pgids: RecordedGroup[] }[] {
  db.exec("BEGIN");
  try {
    const rows = db.prepare(`SELECT id, started_at, pgids_json FROM analysis_runs WHERE ${UNFINISHED}`).all() as { id: string; started_at: string; pgids_json: string }[];
    const upd = db.prepare(
      `UPDATE analysis_runs SET stopped_phase = status, status = 'failed', failure_code = 'server_restart', failure_detail = ?, pgids_json = '[]', finished_at = ?, duration_ms = NULL WHERE id = ?`,
    );
    for (const r of rows) upd.run(RESTART_DETAIL, now, r.id);
    db.exec("COMMIT");
    return rows.map((r) => ({ id: r.id, startedAt: r.started_at, pgids: groupsOf(r.pgids_json) }));
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
}
