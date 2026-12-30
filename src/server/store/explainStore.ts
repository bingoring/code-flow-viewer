import type { DatabaseSync } from "node:sqlite";
import type { NodeKind } from "../../shared/analyzerSchema";
import type { ExplainCount, ExplainedSource, ExplainSkip, ExplainStatus, FailureCode, LineText, RepoCodeState, RunExplaining, StepExplanation } from "../../shared/api";
import { NO_CODE } from "../../shared/verdicts";
import type { FileStateRow } from "../verify/types";
import { groupsOf, loadRunCopies, type RecordedGroup } from "./analysisStore";
import { inTransaction } from "./partialStore";

// What the analyzer wrote on how the steps work, and the job that asked for it (2-14 domain-entities §2). A row of
// node_explanations says that the step is done, also when it holds no text: a later job does not ask for it again.

/** What explaining needs of the run it is about. */
export interface ExplainedRun {
  runId: string;
  workspaceId: number;
  sessionId: string;
  model: string | null;
  /** The copies the run read. */
  repos: RepoCodeState[];
  /** Its flows, in the order of the analyzer. */
  flowIds: number[];
}

/** null: no such run. */
export function loadExplainedRun(db: DatabaseSync, runId: string): ExplainedRun | null {
  const copies = loadRunCopies(db, runId);
  if (copies === null) return null;
  const r = db.prepare("SELECT session_id, model FROM analysis_runs WHERE id = ?").get(runId) as { session_id: string; model: string | null };
  const flows = db.prepare("SELECT id FROM flows WHERE run_id = ? ORDER BY flow_index").all(runId) as { id: number }[];
  return { runId, ...copies, sessionId: r.session_id, model: r.model, flowIds: flows.map((f) => f.id) };
}

/** null: no such flow. */
export function runOfFlow(db: DatabaseSync, flowId: number): ExplainedRun | null {
  const f = db.prepare("SELECT run_id FROM flows WHERE id = ?").get(flowId) as { run_id: string } | undefined;
  return f === undefined ? null : loadExplainedRun(db, f.run_id);
}

/** A step that has code, as the run read it. */
export interface CodeStep {
  nodeId: number;
  kind: NodeKind;
  name: string;
  role: string | null;
  repoKey: string;
  path: string;
  lineStart: number;
  lineEnd: number;
  /** The hash of its file when the run read it. */
  blobSha1: string;
}

/** R451: the steps that have code, each once, in the order of the code; of one flow, or of every flow of the run. */
export function codeSteps(db: DatabaseSync, runId: string, flowId: number | null): (CodeStep & { isDone: boolean })[] {
  const rows = db
    .prepare(
      `SELECT DISTINCT n.id, n.kind, n.name, o.role, o.repo_key, o.path, o.line_start, o.line_end, fs.blob_sha1, e.node_id IS NOT NULL AS is_done
FROM flows f
JOIN flow_steps s ON s.flow_id = f.id
JOIN map_nodes n ON n.id = s.node_id
JOIN node_observations o ON o.node_id = n.id AND o.run_id = f.run_id
JOIN file_states fs ON fs.run_id = f.run_id AND fs.repo_key = o.repo_key AND fs.path = o.path AND fs.state = 'ok' AND fs.blob_sha1 IS NOT NULL
LEFT JOIN node_explanations e ON e.run_id = f.run_id AND e.node_id = n.id
WHERE f.run_id = ? AND f.id = COALESCE(?, f.id) AND COALESCE(o.reason, '') NOT IN (${NO_CODE.map(() => "?").join(", ")})
ORDER BY o.repo_key, o.path, o.line_start, n.id`,
    )
    .all(runId, flowId, ...NO_CODE) as {
    id: number;
    kind: string;
    name: string;
    role: string | null;
    repo_key: string;
    path: string;
    line_start: number;
    line_end: number;
    blob_sha1: string;
    is_done: number;
  }[];
  return rows.map((r) => ({
    nodeId: r.id,
    kind: r.kind as NodeKind,
    name: r.name,
    role: r.role,
    repoKey: r.repo_key,
    path: r.path,
    lineStart: r.line_start,
    lineEnd: r.line_end,
    blobSha1: r.blob_sha1,
    isDone: r.is_done === 1,
  }));
}

export interface SkippedStep {
  nodeId: number;
  reason: ExplainSkip;
}

/** The last job of a run. */
export interface ExplainJob {
  runId: string;
  /** null: every flow of the run. */
  flowId: number | null;
  status: ExplainStatus;
  model: string | null;
  totalCalls: number;
  completedCalls: number;
  skipped: SkippedStep[];
  failureCode: FailureCode | null;
  failureDetail: string | null;
}

export function getExplainJob(db: DatabaseSync, runId: string): ExplainJob | null {
  const r = db
    .prepare("SELECT flow_id, status, model, total_calls, completed_calls, skipped_json, failure_code, failure_detail FROM explain_jobs WHERE run_id = ?")
    .get(runId) as
    | { flow_id: number | null; status: string; model: string | null; total_calls: number; completed_calls: number; skipped_json: string; failure_code: string | null; failure_detail: string | null }
    | undefined;
  if (r === undefined) return null;
  return {
    runId,
    flowId: r.flow_id,
    status: r.status as ExplainStatus,
    model: r.model,
    totalCalls: r.total_calls,
    completedCalls: r.completed_calls,
    skipped: JSON.parse(r.skipped_json) as SkippedStep[],
    failureCode: r.failure_code as FailureCode | null,
    failureDetail: r.failure_detail,
  };
}

/** The row of a new job takes the place of that of the last one. What that one left out stays until the new one has looked (R452). */
export function startExplainJob(db: DatabaseSync, j: { runId: string; flowId: number | null; model: string | null; totalCalls: number; startedAt: string }): void {
  db.prepare(
    `INSERT INTO explain_jobs (run_id, flow_id, status, model, total_calls, completed_calls, skipped_json, pgids_json, started_at) VALUES (?, ?, 'running', ?, ?, 0, '[]', '[]', ?)
ON CONFLICT (run_id) DO UPDATE SET flow_id = excluded.flow_id, status = 'running', model = excluded.model, total_calls = excluded.total_calls, completed_calls = 0,
  failure_code = NULL, failure_detail = NULL, pgids_json = '[]', started_at = excluded.started_at, finished_at = NULL`,
  ).run(j.runId, j.flowId, j.model, j.totalCalls, j.startedAt);
}

/** R452: what this job leaves out of the steps it has looked at. The rest of the list is of other flows and stays. */
function writeSkipped(db: DatabaseSync, runId: string, seen: Iterable<number>, skipped: SkippedStep[]): void {
  const own = new Set(seen);
  const kept = getExplainJob(db, runId)?.skipped.filter((s) => !own.has(s.nodeId)) ?? [];
  db.prepare("UPDATE explain_jobs SET skipped_json = ? WHERE run_id = ?").run(JSON.stringify([...kept, ...skipped]), runId);
}

/** What the job is going to do, once the files were compared. */
export function planExplainJob(db: DatabaseSync, runId: string, p: { totalCalls: number; seen: Iterable<number>; skipped: SkippedStep[] }): void {
  inTransaction(db, () => {
    db.prepare("UPDATE explain_jobs SET total_calls = ? WHERE run_id = ?").run(p.totalCalls, runId);
    writeSkipped(db, runId, p.seen, p.skipped);
  });
}

export function setExplainPgids(db: DatabaseSync, runId: string, pgids: RecordedGroup[]): void {
  db.prepare("UPDATE explain_jobs SET pgids_json = ? WHERE run_id = ?").run(JSON.stringify(pgids), runId);
}

export function finishExplainJob(
  db: DatabaseSync,
  runId: string,
  r: { status: Exclude<ExplainStatus, "running">; failureCode: FailureCode | null; failureDetail: string | null; finishedAt: string },
): void {
  db.prepare("UPDATE explain_jobs SET status = ?, failure_code = ?, failure_detail = ?, pgids_json = '[]', finished_at = ? WHERE run_id = ?").run(
    r.status,
    r.failureCode,
    r.failureDetail,
    r.finishedAt,
    runId,
  );
}

/** R471: ends the jobs that an earlier server left running, and returns the groups they held. */
export function stopUnfinishedExplainJobs(db: DatabaseSync, now: string): { startedAt: string; pgids: RecordedGroup[] }[] {
  return inTransaction(db, () => {
    const rows = db.prepare("SELECT started_at, pgids_json FROM explain_jobs WHERE status = 'running'").all() as { started_at: string; pgids_json: string }[];
    db.prepare("UPDATE explain_jobs SET status = 'stopped', failure_code = 'server_restart', pgids_json = '[]', finished_at = ? WHERE status = 'running'").run(now);
    return rows.map((r) => ({ startedAt: r.started_at, pgids: groupsOf(r.pgids_json) }));
  });
}

const fileKey = (repoKey: string, path: string): string => JSON.stringify([repoKey, path]);

/** The hash each file of the run had: null for one that could not be read, nothing for one the run knows nothing of. */
export type KnownHash = (repoKey: string, path: string) => string | null | undefined;
export function knownHashes(db: DatabaseSync, runId: string): KnownHash {
  const hashes = new Map(knownFiles(db, runId).map((f) => [fileKey(f.repoKey, f.path), f.blobSha1]));
  return (repoKey, path) => hashes.get(fileKey(repoKey, path));
}

export type KnownFile = Pick<FileStateRow, "repoKey" | "path" | "blobSha1">;
export const knownFiles = (db: DatabaseSync, runId: string): KnownFile[] =>
  (db.prepare("SELECT repo_key, path, blob_sha1 FROM file_states WHERE run_id = ?").all(runId) as { repo_key: string; path: string; blob_sha1: string | null }[]).map((r) => ({
    repoKey: r.repo_key,
    path: r.path,
    blobSha1: r.blob_sha1,
  }));

/** The places of other code in the explanations of a run, by step. */
export function storedSources(db: DatabaseSync, runId: string): Map<number, ExplainedSource[]> {
  const rows = db.prepare("SELECT node_id, sources_json FROM node_explanations WHERE run_id = ?").all(runId) as { node_id: number; sources_json: string }[];
  return new Map(rows.map((r) => [r.node_id, JSON.parse(r.sources_json) as ExplainedSource[]]));
}

/** The checked answer on one step. */
export interface ExplainedStep {
  nodeId: number;
  explanation: Omit<StepExplanation, "nodeKey">;
  /** Texts and items that were left out (R463). */
  dropped: number;
  /** The files its sources are in, as they were read. */
  sourceFiles: FileStateRow[];
}

/** R467: the result of one call, all or nothing. A step that has a row keeps it, unless this one `replaces` it. */
export function saveExplained(db: DatabaseSync, runId: string, r: { steps: ExplainedStep[]; skipped: SkippedStep[]; version: string; at: string; replaces?: boolean }): void {
  inTransaction(db, () => {
    const remove = db.prepare("DELETE FROM node_explanations WHERE run_id = ? AND node_id = ?");
    if (r.replaces) for (const { nodeId } of r.steps) remove.run(runId, nodeId);
    const addFile = db.prepare("INSERT INTO file_states (run_id, repo_key, path, state, blob_sha1) VALUES (?, ?, ?, ?, ?) ON CONFLICT DO NOTHING");
    for (const { sourceFiles } of r.steps) for (const f of sourceFiles) addFile.run(runId, f.repoKey, f.path, f.state, f.blobSha1);
    // R460: a call beside this one can have stored the same new file with other content.
    const known = knownHashes(db, runId);
    const addStep = db.prepare(
      `INSERT INTO node_explanations (run_id, node_id, how, notes_json, sources_json, missing_json, dropped, explainer_version, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
ON CONFLICT (run_id, node_id) DO NOTHING`,
    );
    for (const { nodeId, explanation: e, dropped, sourceFiles } of r.steps) {
      const read = new Map(sourceFiles.map((f) => [fileKey(f.repoKey, f.path), f.blobSha1]));
      const sources = e.sources.filter((s) => read.get(fileKey(s.repoKey, s.path)) === known(s.repoKey, s.path));
      addStep.run(
        runId,
        nodeId,
        e.how,
        JSON.stringify(e.notes),
        JSON.stringify(sources),
        JSON.stringify(e.missing),
        dropped + e.sources.length - sources.length,
        r.version,
        r.at,
      );
    }
    if (r.skipped.length > 0) writeSkipped(db, runId, r.skipped.map((s) => s.nodeId), r.skipped);
    db.prepare("UPDATE explain_jobs SET completed_calls = completed_calls + 1 WHERE run_id = ?").run(runId);
  });
}

/** R474: the explanations of the steps of a flow. */
export function listExplanations(db: DatabaseSync, flowId: number): StepExplanation[] {
  const rows = db
    .prepare(
      `SELECT DISTINCT n.id, n.node_key, e.how, e.notes_json, e.sources_json, e.missing_json
FROM flows f JOIN flow_steps s ON s.flow_id = f.id JOIN map_nodes n ON n.id = s.node_id JOIN node_explanations e ON e.run_id = f.run_id AND e.node_id = n.id
WHERE f.id = ? ORDER BY n.id`,
    )
    .all(flowId) as { node_key: string; how: string | null; notes_json: string; sources_json: string; missing_json: string }[];
  return rows.map((r) => ({
    nodeKey: r.node_key,
    how: r.how,
    notes: JSON.parse(r.notes_json) as LineText[],
    sources: JSON.parse(r.sources_json) as ExplainedSource[],
    missing: JSON.parse(r.missing_json) as string[],
  }));
}

/** How far the explanations of a flow, or of every flow of a run, have come. */
export function countExplained(db: DatabaseSync, runId: string, flowId: number | null): ExplainCount {
  const steps = codeSteps(db, runId, flowId);
  const skipped = new Set(getExplainJob(db, runId)?.skipped.map((s) => s.nodeId));
  return {
    total: steps.length,
    done: steps.filter((s) => s.isDone).length,
    skipped: steps.filter((s) => !s.isDone && skipped.has(s.nodeId)).length,
  };
}

/** R486: how far the last job of a run has come, counted over what it was on. */
export function runExplaining(db: DatabaseSync, runId: string): RunExplaining | null {
  const job = getExplainJob(db, runId);
  if (job === null) return null;
  const { total, done, skipped } = countExplained(db, runId, job.flowId);
  return { status: job.status, done, total: total - skipped, failureCode: job.failureCode, failureDetail: job.failureDetail };
}

/** R463: how many texts and items were left out of all explanations of a run. */
export function countDropped(db: DatabaseSync, runId: string): number {
  return (db.prepare("SELECT COALESCE(SUM(dropped), 0) AS n FROM node_explanations WHERE run_id = ?").get(runId) as { n: number }).n;
}
