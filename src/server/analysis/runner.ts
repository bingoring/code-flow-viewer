import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { Activity, AnalysisEstimate, AnalysisRunSummary, FailureCode, ResumePreview, ServerEvent, SessionRead, SessionSummary } from "../../shared/api";
import {
  ACTIVITY_BATCH_JSON_SCHEMA,
  FLOW_CALL_JSON_SCHEMA,
  parseActivityBatchOutput,
  parseFlowCallOutput,
} from "../../shared/analyzerSchema";
import { claudeVersion, findClaude, isVersionAtLeast, MIN_CLAUDE_VERSION } from "../analyzer/claudeBinary";
import { runClaude, type AnalyzerCall, type AnalyzerOutcome } from "../analyzer/runClaude";
import type { DataDir } from "../dataDir";
import { allowlistedEnv } from "../env";
import { killProcessGroup } from "../processGroup";
import { collectActivities } from "../sessions/activities";
import { buildFileEdits } from "../sessions/fileEdits";
import { listSessions } from "../sessions/listSessions";
import { scanSession, type ScanResult } from "../sessions/readSession";
import type { SessionIndex } from "../sessions/sessionIndex";
import { isDirectory } from "../flow/copies";
import {
  cancelAnalysisRun,
  failAnalysisRun,
  getAnalysisRun,
  insertAnalysisRun,
  listAnalysisRuns,
  listAnalysisRunSummaries,
  setAnalysisPgids,
  type RecordedGroup,
  updateAnalysisPhase,
  updateAnalysisProgress,
  type AnalysisRunRow,
} from "../store/analysisStore";
import { estimateCallsMs, insertCall, type CallKind } from "../store/callStore";
import { saveVerifiedRun } from "../store/mapStore";
import {
  deletePartial,
  inTransaction,
  loadPartialSession,
  movePartial,
  savePartialBatch,
  savePartialFlow,
  setPartialCopies,
  type PartialHead,
  type StoredBatch,
  type StoredFile,
  type StoredFlow,
} from "../store/partialStore";
import { getWorkspace, listOutsideCopies, type WorkspaceRow } from "../store/workspaceStore";
import { readFileTexts, type FileText } from "../verify/fileTexts";
import { verifyRun } from "../verify/verifier";
import type { VerifiedRun } from "../verify/types";
import { RegistryStoppedError, type WorkspaceRegistry } from "../workspaces/registry";
import { runBatches, type BatchAttempt } from "./batchPool";
import { deriveEvidenceHints, writeBatchInput, writeFlowsSummary, writeRunInputs } from "./inputs";
import { MergeError, mergeAnalysisResults, type MergedAnalysisOutput, validateBatchOutput, validateFlowOutput, type ValidateResult } from "./merge";
import { prepareCode, PrepareCodeError, type PreparedCode } from "./prepareCode";
import { ANALYZER_VERSION, buildBatchPrompt, buildFlowPrompt } from "./prompts";
import { readResume, type ReadResumeResult } from "./resume";
import { changedSince, flowFiles, hashFiles, preparedSource } from "./resumeFiles";
import { decodeSession, encodeSession, withoutTempPaths, type SessionInputs } from "./storedSession";
import { removeTempCopy } from "./worktree";

// W1~W2 (R97, R99~R101, R103): one analysis run at a time; a flow call, then concurrent batch calls. 2-10: a run that
// stopped can be gone on from (R303~R313).

const RESULT_TEXT_LIMIT_BYTES = 32 * 1024; // R93
const RESULT_TEXT_BUDGET_BYTES = 32 * 1024 * 1024; // R93
const DEFAULTS = {
  batchSize: 100,
  concurrency: 2,
  confirmThreshold: 6,
  maxOutputTokens: 64_000,
  // R298: a large session's flow call takes most of its time; the limit only ends a call that hangs.
  flowMs: 1_800_000,
  batchMs: 900_000,
};
const DETAIL_MAX = 500;

export interface AnalysisRunnerDeps {
  home: string;
  /** The one SessionIndex the server shares (serve.ts); the runner never makes its own. */
  sessionIndex: SessionIndex;
  db: DatabaseSync;
  dataDir: DataDir;
  registry: WorkspaceRegistry;
  env: NodeJS.ProcessEnv;
  /** R387: what earlier runs left in worktrees/ and in the repos is cleared; no run touches either before that. Never rejects. */
  cleared?: Promise<void>;
  timeouts?: { flowMs?: number; batchMs?: number };
  batchSize?: number;
  concurrency?: number;
  confirmThreshold?: number;
  claudeFallbacks?: string[];
  maxOutputTokens?: number;
  log?: (line: string) => void;
  /** Test hook: runs after the status becomes `verifying` and before verification (R124). */
  beforeVerify?: () => Promise<void>;
  /** Replaces the verified save, to make it fail in tests (R122). */
  saveVerifiedRun?: typeof saveVerifiedRun;
  /** R200: the stored model setting, read when a run starts without a model. */
  settings: { model(): string | null };
  /** R181: told after the run row, each phase and progress write, and (terminal) after the end row and cleanup. Fire-and-forget. */
  notify?: (e: ServerEvent, opts?: { terminal?: boolean }) => void;
}

export interface StartAnalysisInput {
  workspaceId: number;
  sessionId: string;
  model?: string;
  confirm?: boolean;
  /** R198: the estimatedCalls the confirm showed; a larger new estimate is refused with confirmation_required. */
  expectedCalls?: number;
}

export type StartAnalysisResult =
  | { ok: true; run: AnalysisRunRow }
  | { ok: false; error: "workspace_not_found" | "session_not_found" | "server_stopping" }
  | { ok: false; error: "analysis_running"; activeRunId: string | null }
  | { ok: false; error: "confirmation_required"; estimate: AnalysisEstimate };

export type CancelAnalysisResult = { ok: true; run: AnalysisRunRow } | { ok: false; error: "analysis_not_found" | "analysis_not_running" };

/** R199. */
export type EstimateAnalysisResult =
  | { ok: true; estimate: AnalysisEstimate }
  | { ok: false; error: "workspace_not_found" | "session_not_found" | "server_stopping" };

/** R308. */
export type PreviewResumeResult =
  | { ok: true; preview: ResumePreview }
  | { ok: false; error: "analysis_not_found" | "resume_unavailable" | "server_stopping" };

/** R310. */
export type ResumeAnalysisResult =
  | { ok: true; run: AnalysisRunRow }
  | { ok: false; error: "analysis_not_found" | "resume_unavailable" | "server_stopping" }
  | { ok: false; error: "analysis_running"; activeRunId: string | null }
  | { ok: false; error: "resume_changed"; preview: ResumePreview };

type FoundSession =
  | { ok: true; ws: WorkspaceRow; summary: SessionSummary; scan: ScanResult; activities: Activity[]; estimate: AnalysisEstimate }
  | { ok: false; error: "workspace_not_found" | "session_not_found" | "server_stopping" };

interface ActiveRun {
  runId: string;
  /** R201, R227. */
  workspaceId: number;
  sessionId: string;
  /** User cancel and server stop (R103). */
  controller: AbortController;
  /** Resolves after cleanup and the terminal row are written; never rejects. */
  promise: Promise<void>;
}

interface RunContext {
  runId: string;
  workspaceRoot: string;
  workspaceId: number;
  sessionId: string;
  model: string | undefined;
  /** An ended run is gone on from with its own batch size (R311). */
  batchSize: number;
  batchCount: number;
  startedMs: number;
  from: { kind: "scan"; scan: ScanResult; activities: Activity[] } | ({ kind: "resume" } & ResumeFrom);
}

/** R312: what the run goes on from. */
interface ResumeFrom {
  inputs: SessionInputs;
  head: PartialHead;
  /** The files of the flows as the user saw them before the start. */
  seen: StoredFile[];
  newActivities: number;
}

/** The calls of a run: which analyzer call it is for, and what its answer must be. */
interface Ask<T> {
  kind: CallKind;
  batchIndex: number | null;
  call: Pick<AnalyzerCall, "prompt" | "jsonSchema" | "timeoutMs" | "signal">;
  read: (structuredOutput: unknown) => ValidateResult<T>;
}
type Answer<T> = { ok: true; value: T } | { ok: false; code: FailureCode; detail: string };

type Outcome =
  | { kind: "completed"; sessionSnapshot: SessionRead; output: MergedAnalysisOutput; verified: VerifiedRun }
  | { kind: "failed"; code: FailureCode; detail: string }
  | { kind: "cancelled" };

const clip = (s: string): string => (s.length > DETAIL_MAX ? s.slice(0, DETAIL_MAX) : s);
const errCode = (e: unknown): string => {
  const c = (e as { code?: unknown } | null)?.code;
  return typeof c === "string" && /^[A-Z0-9_]+$/.test(c) ? c : ((e as Error | null)?.name ?? "unknown");
};

/** Settles with `work`, or as soon as the signal aborts. */
const untilAborted = (work: Promise<void>, signal: AbortSignal): Promise<void> =>
  new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const done = (): void => {
      signal.removeEventListener("abort", done);
      resolve();
    };
    signal.addEventListener("abort", done);
    work.then(done, done);
  });

export class AnalysisRunner {
  private readonly batchSize: number;
  private readonly concurrency: number;
  private readonly confirmThreshold: number;
  private readonly maxOutputTokens: number;
  private readonly flowMs: number;
  private readonly batchMs: number;
  private readonly log: (line: string) => void;
  private starting = false;
  /** R201: the workspace of the start holding the lock. */
  private startingWorkspaceId: number | null = null;
  private startWork: Promise<unknown> | null = null;
  /** R199: estimates run one after another; this settles when the last queued one ends (never rejects). */
  private estimateTail: Promise<void> = Promise.resolve();
  private active: ActiveRun | null = null;
  private stopped = false;

  constructor(private readonly deps: AnalysisRunnerDeps) {
    this.batchSize = deps.batchSize ?? DEFAULTS.batchSize;
    this.concurrency = deps.concurrency ?? DEFAULTS.concurrency;
    this.confirmThreshold = deps.confirmThreshold ?? DEFAULTS.confirmThreshold;
    this.maxOutputTokens = deps.maxOutputTokens ?? DEFAULTS.maxOutputTokens;
    this.flowMs = deps.timeouts?.flowMs ?? DEFAULTS.flowMs;
    this.batchMs = deps.timeouts?.batchMs ?? DEFAULTS.batchMs;
    this.log = deps.log ?? (() => {});
  }

  /** R103: true while a run (including its cleanup) is in progress. */
  get running(): boolean {
    return this.active !== null;
  }

  /** R384: true also while a start is prepared: it would be lost as well. */
  get busy(): boolean {
    return this.starting || this.active !== null;
  }

  get activeRunId(): string | null {
    return this.active?.runId ?? null;
  }

  /** R227: the run in progress (including its cleanup), or null. */
  activeRun(): { runId: string; workspaceId: number; sessionId: string } | null {
    const a = this.active;
    return a === null ? null : { runId: a.runId, workspaceId: a.workspaceId, sessionId: a.sessionId };
  }

  /** R201: a start for this workspace holds the lock, or its run is in progress (including cleanup). */
  busyWith(workspaceId: number): boolean {
    return (this.starting && this.startingWorkspaceId === workspaceId) || this.active?.workspaceId === workspaceId;
  }

  get(runId: string): AnalysisRunRow | null {
    return getAnalysisRun(this.deps.db, runId);
  }

  listByWorkspace(workspaceId: number): AnalysisRunRow[] {
    return listAnalysisRuns(this.deps.db, workspaceId);
  }

  /** R104: list rows without the snapshot and output. */
  listSummariesByWorkspace(workspaceId: number): AnalysisRunSummary[] {
    return listAnalysisRunSummaries(this.deps.db, workspaceId);
  }

  /** W1. The lock is taken before the first await (R99). */
  start(input: StartAnalysisInput): Promise<StartAnalysisResult> {
    return this.locked(input.workspaceId, () => this.doStart(input));
  }

  /** R310: like a start, from the results an ended run kept. codeVersion is the one of the preview the user saw. */
  resume(runId: string, codeVersion: string): Promise<ResumeAnalysisResult> {
    return this.locked(getAnalysisRun(this.deps.db, runId)?.workspaceId ?? null, () => this.doResume(runId, codeVersion));
  }

  /** R99, R201: one start at a time, and none while a run is in progress. */
  private locked<T>(
    workspaceId: number | null,
    fn: () => Promise<T>,
  ): Promise<T | { ok: false; error: "server_stopping" } | { ok: false; error: "analysis_running"; activeRunId: string | null }> {
    if (this.stopped) return Promise.resolve({ ok: false, error: "server_stopping" });
    if (this.starting || this.active !== null) {
      return Promise.resolve({ ok: false, error: "analysis_running", activeRunId: this.active?.runId ?? null });
    }
    this.starting = true;
    this.startingWorkspaceId = workspaceId;
    const work = fn().finally(() => {
      this.starting = false;
      this.startingWorkspaceId = null;
      this.startWork = null;
    });
    this.startWork = work;
    return work;
  }

  /** R199: W1 steps 3~4 without the lock and without writing a run; one estimate at a time. */
  estimate(workspaceId: number, sessionId: string): Promise<EstimateAnalysisResult> {
    return this.inTurn(() => this.doEstimate(workspaceId, sessionId));
  }

  /** R308: what a resume would do, without the lock and without writing anything; in turn with the estimates. */
  previewResume(runId: string): Promise<PreviewResumeResult> {
    return this.inTurn(async () => {
      if (this.stopped) return { ok: false, error: "server_stopping" };
      const r = await this.readResume(runId);
      return r.ok ? { ok: true, preview: r.basis.preview } : r;
    });
  }

  private inTurn<T>(fn: () => Promise<T>): Promise<T> {
    const work = this.estimateTail.then(fn);
    this.estimateTail = work.then(
      () => undefined,
      () => undefined,
    );
    return work;
  }

  private async doEstimate(workspaceId: number, sessionId: string): Promise<EstimateAnalysisResult> {
    if (this.stopped) return { ok: false, error: "server_stopping" };
    const found = await this.findSessionAndScan(workspaceId, sessionId, this.deps.settings.model());
    return found.ok ? { ok: true, estimate: found.estimate } : found;
  }

  /**
   * W1 steps 3~4, shared by start and estimate: the same filter and R86 dedupe as the session list, then the scan (no diff).
   * model: the one the calls would use, for the time they would take (R302).
   * A refresh cut by the registry's stop is server_stopping (R225); a session file that vanishes before the scan rejects (ENOENT).
   */
  private async findSessionAndScan(workspaceId: number, sessionId: string, model: string | null): Promise<FoundSession> {
    const { db, registry, home, sessionIndex } = this.deps;
    const ws = getWorkspace(db, workspaceId);
    if (!ws) return { ok: false, error: "workspace_not_found" };
    try {
      await registry.refreshOutsideCopies(ws.id);
    } catch (e) {
      if (e instanceof RegistryStoppedError || (e as { name?: unknown } | null)?.name === "AbortError") return { ok: false, error: "server_stopping" };
      throw e;
    }
    const { sessions } = await listSessions({ home, db, workspaceId: ws.id, owners: registry.owners(), index: sessionIndex });
    const summary: SessionSummary | undefined = sessions.find((s) => s.id === sessionId);
    if (!summary) return { ok: false, error: "session_not_found" };
    const scan = await scanSession(home, summary.file, {
      resultTextLimitBytes: RESULT_TEXT_LIMIT_BYTES,
      resultTextBudgetBytes: RESULT_TEXT_BUDGET_BYTES,
    });
    const activities = collectActivities(scan.uses, scan.results, scan.instructions, scan.summary.startedAt);
    const estimatedBatches = Math.ceil(activities.length / this.batchSize);
    const estimatedCalls = 1 + estimatedBatches;
    const estimate: AnalysisEstimate = {
      sessionId: summary.id,
      activityCount: activities.length,
      batchSize: this.batchSize,
      estimatedBatches,
      estimatedCalls,
      confirmThreshold: this.confirmThreshold,
      requiresConfirmation: estimatedCalls > this.confirmThreshold,
      estimatedMs: estimateCallsMs(db, { model, flow: true, batches: estimatedBatches, concurrency: this.concurrency }),
    };
    return { ok: true, ws, summary, scan, activities, estimate };
  }

  private async doStart(input: StartAnalysisInput): Promise<StartAnalysisResult> {
    const model = input.model ?? this.deps.settings.model(); // R200
    const found = await this.findSessionAndScan(input.workspaceId, input.sessionId, model);
    if (!found.ok) return found;
    const { ws, summary, scan, activities, estimate } = found;
    // R99, R198: above the threshold only with confirm; never when the session grew past what the confirm showed.
    const grew = input.expectedCalls !== undefined && estimate.estimatedCalls > input.expectedCalls;
    if ((estimate.requiresConfirmation && input.confirm !== true) || grew) return { ok: false, error: "confirmation_required", estimate };
    if (this.stopped) return { ok: false, error: "server_stopping" };

    // W1 step 5: no await from here until the run is registered.
    return this.launch({
      ws,
      session: { id: summary.id, file: summary.file },
      model,
      batchSize: this.batchSize,
      batchCount: estimate.estimatedBatches,
      from: { kind: "scan", scan, activities },
    });
  }

  private readResume(runId: string): Promise<ReadResumeResult> {
    const { home, db, registry, env } = this.deps;
    return readResume({ home, db, registry, env, concurrency: this.concurrency }, runId);
  }

  /** R310~R312. */
  private async doResume(runId: string, codeVersion: string): Promise<ResumeAnalysisResult> {
    const { db } = this.deps;
    const read = await this.readResume(runId);
    if (!read.ok) return read;
    const { run, head, now, preview } = read.basis;
    if (preview.codeVersion !== codeVersion) return { ok: false, error: "resume_changed", preview };
    const ws = getWorkspace(db, run.workspaceId);
    const gz = loadPartialSession(db, runId);
    if (ws === null || gz === null) return { ok: false, error: "resume_unavailable" };
    let inputs: SessionInputs;
    try {
      inputs = await decodeSession(gz);
    } catch (e) {
      this.log(`stored session cannot be read ${errCode(e)}`);
      deletePartial(db, runId);
      return { ok: false, error: "resume_unavailable" };
    }
    if (this.stopped) return { ok: false, error: "server_stopping" };

    // W1 step 5: no await from here until the run is registered.
    return this.launch({
      ws,
      session: { id: run.sessionId, file: run.sessionFile },
      model: run.model,
      batchSize: run.batchSize,
      batchCount: Math.ceil(head.activityCount / run.batchSize),
      from: { kind: "resume", inputs, head, seen: now, newActivities: preview.newActivities },
      resumed: { from: runId, calls: preview.doneCalls },
    });
  }

  /** W1 step 5: the run row, then the run. Synchronous. */
  private launch(
    r: Pick<RunContext, "batchSize" | "batchCount" | "from"> & {
      ws: WorkspaceRow;
      session: { id: string; file: string };
      model: string | null;
      resumed?: { from: string; calls: number };
    },
  ): { ok: true; run: AnalysisRunRow } {
    const { db } = this.deps;
    const runId = randomUUID();
    const startedAt = new Date();
    const { ws, session, resumed } = r;
    inTransaction(db, () => {
      insertAnalysisRun(db, {
        id: runId,
        workspaceId: ws.id,
        sessionId: session.id,
        sessionFile: session.file,
        analyzerVersion: ANALYZER_VERSION,
        model: r.model,
        batchSize: r.batchSize,
        concurrency: this.concurrency,
        startedAt: startedAt.toISOString(),
        ...(resumed === undefined ? {} : { resumed: { ...resumed, totalCalls: 1 + r.batchCount } }),
      });
      // R311: the earlier run keeps nothing, so only the latest one can be gone on from.
      if (resumed !== undefined && !movePartial(db, resumed.from, runId)) throw new Error("nothing was kept for the resumed run");
    });
    const controller = new AbortController();
    const ctx: RunContext = {
      runId,
      workspaceRoot: ws.root,
      workspaceId: ws.id,
      sessionId: session.id,
      model: r.model ?? undefined,
      batchSize: r.batchSize,
      batchCount: r.batchCount,
      startedMs: startedAt.getTime(),
      from: r.from,
    };
    const active: ActiveRun = { runId, workspaceId: ws.id, sessionId: session.id, controller, promise: Promise.resolve() };
    this.active = active;
    // R181: the new row, and the active run changed.
    this.emitRun(ctx);
    this.emit({ kind: "status", data: {} });
    active.promise = this.execute(ctx, controller);
    return { ok: true, run: getAnalysisRun(db, runId)! };
  }

  /** R103: aborts the run and waits until cleanup and the cancelled row are written. */
  async cancel(runId: string): Promise<CancelAnalysisResult> {
    const active = this.active?.runId === runId ? this.active : null;
    if (active !== null) {
      active.controller.abort();
      await active.promise;
    }
    const run = getAnalysisRun(this.deps.db, runId);
    if (run === null) return { ok: false, error: "analysis_not_found" };
    if (run.finishedAt !== null) return active !== null ? { ok: true, run } : { ok: false, error: "analysis_not_running" };
    // Its end could not be written (R100), and nothing works on it any more: this write ends it, or throws.
    const finishedAt = new Date();
    cancelAnalysisRun(this.deps.db, runId, { finishedAt: finishedAt.toISOString(), durationMs: finishedAt.getTime() - Date.parse(run.startedAt) });
    this.emit({ kind: "analysis", data: { runId, workspaceId: run.workspaceId, sessionId: run.sessionId } }, { terminal: true });
    return { ok: true, run: getAnalysisRun(this.deps.db, runId)! };
  }

  /**
   * R103: server stop. Refuses later starts and estimates, cancels the run and waits for its cleanup and for the
   * estimates in progress, which still read the database (call before db.close()).
   */
  async shutdown(): Promise<void> {
    this.stopped = true;
    await this.startWork?.catch(() => undefined);
    const active = this.active;
    if (active !== null) {
      active.controller.abort();
      await active.promise;
    }
    await this.estimateTail; // R199: never rejects; estimates queued after the stop answer server_stopping at once
  }

  /** R181: fire-and-forget; a failing listener never breaks the run. */
  private emit(e: ServerEvent, opts?: { terminal: true }): void {
    const notify = this.deps.notify;
    if (notify === undefined) return;
    try {
      if (opts) notify(e, opts);
      else notify(e);
    } catch (err) {
      this.log(`analysis notify failed ${errCode(err)}`);
    }
  }

  /** R178: ids only. */
  private emitRun(ctx: RunContext, opts?: { terminal: true }): void {
    this.emit({ kind: "analysis", data: { runId: ctx.runId, workspaceId: ctx.workspaceId, sessionId: ctx.sessionId } }, opts);
  }

  /** W2 + finally. Never rejects. */
  private async execute(ctx: RunContext, controller: AbortController): Promise<void> {
    const { db, dataDir, env } = this.deps;
    const runDir = join(dataDir.runs, ctx.runId);
    const pgids = new Map<number, RecordedGroup>();
    const state: { prepared: PreparedCode | null } = { prepared: null };
    let outcome: Outcome;
    try {
      outcome = await this.pipeline(ctx, controller, runDir, pgids, state);
    } catch (e) {
      this.log(`analysis run failed unexpectedly ${errCode(e)}`);
      outcome = { kind: "failed", code: "process_exit", detail: `분석 실행 중 내부 오류가 났습니다(${errCode(e)}).` };
    }

    // R91, R92: cleanup first, so a terminal row means nothing is left behind.
    for (const pid of pgids.keys()) killProcessGroup(pid);
    for (const dir of state.prepared?.tempWorktrees ?? []) {
      if (!(await removeTempCopy(dir))) this.log("temp worktree cleanup failed");
    }
    try {
      await fs.rm(runDir, { recursive: true, force: true });
    } catch (e) {
      this.log(`run folder cleanup failed ${errCode(e)}`);
    }

    // One terminal write; a user cancel or server stop wins over any other outcome (R100, R103).
    const finishedAt = new Date();
    const timing = { finishedAt: finishedAt.toISOString(), durationMs: finishedAt.getTime() - ctx.startedMs };
    try {
      if (controller.signal.aborted || outcome.kind === "cancelled") {
        cancelAnalysisRun(db, ctx.runId, timing);
      } else if (outcome.kind === "completed") {
        // R122: the map tables and the completed row are written in one transaction.
        (this.deps.saveVerifiedRun ?? saveVerifiedRun)(db, {
          runId: ctx.runId,
          workspaceId: ctx.workspaceId,
          sessionId: ctx.sessionId,
          verified: outcome.verified,
          complete: { sessionSnapshot: outcome.sessionSnapshot, output: outcome.output, ...timing },
        });
      } else {
        failAnalysisRun(db, ctx.runId, { failureCode: outcome.code, failureDetail: clip(outcome.detail), ...timing });
      }
    } catch (e) {
      this.log(`analysis run final write failed ${errCode(e)}`);
      // One more try with the smallest write, so the row does not stay unfinished until the next restart.
      try {
        if (controller.signal.aborted || outcome.kind === "cancelled") cancelAnalysisRun(db, ctx.runId, timing);
        else failAnalysisRun(db, ctx.runId, { failureCode: "process_exit", failureDetail: `분석 결과를 저장하지 못했습니다(${errCode(e)}).`, ...timing });
      } catch (e2) {
        this.log(`analysis run final write failed again ${errCode(e2)}`);
      }
    }
    // R181: after the terminal row and cleanup, so a reader of this notification sees the end row and no active run.
    this.active = null;
    this.emitRun(ctx, { terminal: true });
    this.emit({ kind: "status", data: {} });
  }

  /** W2 step 2: what the analyzer gets of the session, from the scan. */
  private async readInputs({ scan, activities }: { scan: ScanResult; activities: Activity[] }): Promise<SessionInputs> {
    const { fileEdits, unusableBackups } = await buildFileEdits({
      home: this.deps.home,
      sessionId: scan.summary.id,
      uses: scan.uses,
      results: scan.results,
      backups: scan.backups,
      activities,
    });
    const cwdByToolUseId = new Map<string, string | null>();
    for (const u of scan.uses) if (!cwdByToolUseId.has(u.id)) cwdByToolUseId.set(u.id, u.cwd);
    return {
      session: { summary: scan.summary, instructions: scan.instructions, activities, fileEdits, info: { ...scan.info, unusableBackups } },
      resultTexts: scan.resultTexts ?? new Map(),
      cwdByToolUseId,
    };
  }

  /** R301, R303, R304: a write the analysis can do without. False when it failed. */
  private async attempt(what: string, write: () => void | Promise<void>): Promise<boolean> {
    try {
      await write();
      return true;
    } catch (e) {
      this.log(`analysis ${what} not saved ${errCode(e)}`);
      return false;
    }
  }

  private async pipeline(
    ctx: RunContext,
    controller: AbortController,
    runDir: string,
    pgids: Map<number, RecordedGroup>,
    state: { prepared: PreparedCode | null },
  ): Promise<Outcome> {
    const { db, env, registry, dataDir } = this.deps;
    const signal = controller.signal;
    const CANCELLED: Outcome = { kind: "cancelled" };
    const failed = (code: FailureCode, detail: string): Outcome => ({ kind: "failed", code, detail });

    // spawn() in a folder that is gone fails with the ENOENT of a missing program.
    if (!(await isDirectory(ctx.workspaceRoot))) return failed("start_check_failed", "작업 폴더가 없습니다. 지웠거나 옮겼는지 확인하세요.");

    // W2 step 1 (queued): claude path and version.
    const claudePath = findClaude(env, this.deps.claudeFallbacks);
    if (claudePath === null) return failed("start_check_failed", "claude 실행 파일을 찾지 못했습니다.");
    const version = await claudeVersion(claudePath, allowlistedEnv(env), signal);
    if (signal.aborted) return CANCELLED;
    if (version === null || !isVersionAtLeast(version, MIN_CLAUDE_VERSION)) {
      return failed("start_check_failed", `Claude Code ${MIN_CLAUDE_VERSION} 이상이 필요합니다(지금: ${version ?? "알 수 없음"}).`);
    }

    // W2 step 2: the session from the W1 scan, or as the earlier run read it (R312); the file is not read again.
    updateAnalysisPhase(db, ctx.runId, "reading_session", { claudePath, claudeVersion: version });
    this.emitRun(ctx);
    const inputs = ctx.from.kind === "scan" ? await this.readInputs(ctx.from) : ctx.from.inputs;
    if (signal.aborted) return CANCELLED;
    const { session } = inputs;

    // W2 step 3 / W3.
    updateAnalysisPhase(db, ctx.runId, "preparing_code");
    this.emitRun(ctx);
    if (this.deps.cleared) await untilAborted(this.deps.cleared, signal);
    if (signal.aborted) return CANCELLED;
    const repos = registry.repos(ctx.workspaceId) ?? [];
    const ws = getWorkspace(db, ctx.workspaceId);
    if (!ws) return failed("start_check_failed", "작업 폴더를 찾지 못했습니다.");
    let prepared: PreparedCode;
    try {
      prepared = await prepareCode({
        runId: ctx.runId,
        workspace: ws,
        repos,
        outsideCopies: listOutsideCopies(db)
          .filter((c) => c.workspaceId === ctx.workspaceId)
          .map((c) => ({ path: c.path, repoKey: c.repoKey })), // R223
        session,
        dataDir,
        env,
        signal,
      });
    } catch (e) {
      if (e instanceof PrepareCodeError) return failed(e.failureCode, e.message);
      throw e;
    }
    state.prepared = prepared;
    if (signal.aborted) return CANCELLED;
    const copies = prepared.codeState.repos;
    const sources = new Map(copies.map((c) => [c.repoKey, preparedSource(c)]));
    let kept: { flow: StoredFlow; batches: Map<number, StoredBatch> } | null = null;
    // R327: what the files the flows name held when the flows were found.
    let texts: FileText[] = [];
    if (ctx.from.kind === "resume") {
      // R312: the flows on this code; a file that is neither as it was read nor as the user saw it stops the run.
      const { head, seen, newActivities } = ctx.from;
      setPartialCopies(db, ctx.runId, copies);
      const now = await hashFiles(head.files, sources, env, signal).catch((e: unknown) => {
        if (signal.aborted) return null;
        throw e;
      });
      if (now === null || signal.aborted) return CANCELLED;
      const changed = changedSince(head.files, now);
      const unseen = changedSince(seen, changed);
      if (unseen.length > 0) return failed("code_changed", `바뀐 파일: ${unseen.map((f) => f.path).join(", ")}`);
      const flows = validateFlowOutput(head.flow.flows, prepared.repoCopies);
      if (!flows.ok) return failed("code_changed", `앞 분석의 흐름을 지금 레포에 맞출 수 없습니다: ${flows.error}`);
      kept = { flow: { ...head.flow, flows: flows.value }, batches: head.batches };
      texts = head.texts;
      // R313.
      if (changed.length > 0) prepared.warnings.push(`흐름을 찾은 뒤 바뀐 파일 ${changed.length}개: ${changed.map((f) => f.path).join(", ")}`);
      if (newActivities > 0) prepared.warnings.push(`앞 분석 뒤에 이어진 작업 ${newActivities}개는 이 분석에 없습니다.`);
    }

    // W2 step 4: input files (R92, R93).
    const totalCalls = 1 + ctx.batchCount;
    updateAnalysisPhase(db, ctx.runId, "analyzing", { codeState: prepared.codeState, warnings: prepared.warnings, totalCalls });
    this.emitRun(ctx);
    const { summaryRows } = await writeRunInputs(runDir, { repos: prepared.repoCopies, ...inputs });
    if (signal.aborted) return CANCELLED;

    // Progress: completed calls, and tool calls summed over every call (each reports its own running count).
    let completedCalls = kept === null ? 0 : 1 + kept.batches.size;
    let toolCallsDone = 0;
    const inFlight = new Map<number, number>();
    let nextCallId = 0;
    const writeProgress = (): void => {
      let n = toolCallsDone;
      for (const v of inFlight.values()) n += v;
      updateAnalysisProgress(db, ctx.runId, { completedCalls, toolCalls: n });
      this.emitRun(ctx);
    };
    const call = async (c: Omit<AnalyzerCall, "cwd" | "addDirs" | "model" | "maxOutputTokens" | "onSpawn" | "onProgress">): Promise<AnalyzerOutcome> => {
      const id = nextCallId++;
      let spawned: number | null = null;
      inFlight.set(id, 0);
      try {
        return await runClaude(
          {
            ...c,
            cwd: ctx.workspaceRoot,
            addDirs: [runDir, ...prepared.addDirs],
            model: ctx.model,
            maxOutputTokens: this.maxOutputTokens,
            onSpawn: (pid) => {
              spawned = pid;
              pgids.set(pid, { pid, at: Date.now() });
              setAnalysisPgids(db, ctx.runId, [...pgids.values()]);
            },
            onProgress: ({ toolCalls }) => {
              inFlight.set(id, toolCalls);
              writeProgress();
            },
          },
          { claudePath, env },
        );
      } finally {
        toolCallsDone += inFlight.get(id) ?? 0;
        inFlight.delete(id);
        if (spawned !== null) {
          pgids.delete(spawned);
          setAnalysisPgids(db, ctx.runId, [...pgids.values()]);
        }
        writeProgress();
      }
    };

    /** One call whose answer is checked, with its record (R301). */
    const ask = async <T>(q: Ask<T>): Promise<Answer<T>> => {
      const out = await call(q.call);
      const checked = out.ok ? q.read(out.structuredOutput) : null;
      const answer: Answer<T> = !out.ok
        ? { ok: false, code: out.failure, detail: out.detail }
        : checked!.ok
          ? checked!
          : { ok: false, code: "schema_mismatch", detail: checked!.error };
      this.attempt("call record", () =>
        insertCall(db, {
          runId: ctx.runId,
          kind: q.kind,
          batchIndex: q.batchIndex,
          outcome: answer.ok ? "ok" : answer.code,
          durationMs: out.durationMs,
          finishedAt: new Date().toISOString(),
          model: ctx.model ?? null,
        }),
      );
      return answer;
    };

    // W2 step 5: the flow call (never retried). What it found is kept at once (R303).
    let storing = kept !== null;
    if (kept === null) {
      const askedAt = Date.now();
      const found = await ask<StoredFlow>({
        kind: "flow",
        batchIndex: null,
        call: { prompt: buildFlowPrompt(runDir, ctx.workspaceRoot), jsonSchema: FLOW_CALL_JSON_SCHEMA, timeoutMs: this.flowMs, signal },
        read: (raw) => {
          const parsed = parseFlowCallOutput(raw);
          if (!parsed.ok) return { ok: false, error: `응답이 스키마와 맞지 않습니다: ${parsed.error}` };
          const valid = validateFlowOutput(parsed.data.flows, prepared.repoCopies);
          if (!valid.ok) return { ok: false, error: `응답이 맞지 않습니다: ${valid.error}` };
          return { ok: true, value: { flows: valid.value, truncatedFields: parsed.truncatedFields, leftOut: parsed.leftOut } };
        },
      });
      if (!found.ok) return signal.aborted ? CANCELLED : failed(found.code, `흐름 호출: ${found.detail}`);
      kept = { flow: found.value, batches: new Map() };
      const flow = found.value;
      const named = flowFiles(flow.flows).filter((f) => sources.has(f.repoKey));
      texts = await readFileTexts(named, new Map(copies.map((c) => [c.repoKey, c.copyPath])), askedAt);
      storing = await this.attempt("flow result", async () => {
        const files = await hashFiles(named, sources, env); // not ended by a cancel: the answer it belongs to is there, and is kept
        const sessionGz = await encodeSession(inputs);
        savePartialFlow(
          db,
          { workspaceId: ctx.workspaceId, sessionId: ctx.sessionId },
          { runId: ctx.runId, flow, files, texts, copies, activityCount: session.activities.length, sessionGz, savedAt: new Date().toISOString() },
        );
      });
      // R303: counted as done only now, so that a call that is shown as done is one that was kept.
      completedCalls++;
      writeProgress();
      if (signal.aborted) return CANCELLED;
    }
    const { flows, truncatedFields, leftOut } = kept.flow;

    // W2 step 6: batch calls (R97, R299, R300). Each result is kept at once (R304).
    const batches = new Map(kept.batches);
    const todo = Array.from({ length: ctx.batchCount }, (_, k) => k).filter((k) => !batches.has(k));
    if (todo.length > 0) {
      await writeFlowsSummary(runDir, flows); // once, before the pool
      if (signal.aborted) return CANCELLED;
      const hints = deriveEvidenceHints(flows);
      const attempt = async (k: number, stop: AbortSignal): Promise<BatchAttempt> => {
        try {
          const rows = summaryRows.slice(k * ctx.batchSize, (k + 1) * ctx.batchSize);
          const seqs = rows.map((r) => r.seq);
          const seqSet = new Set(seqs);
          await writeBatchInput(runDir, { batchIndex: k, activities: rows, evidenceHints: hints.filter((h) => seqSet.has(h.seq)) });
          const answer = await ask<StoredBatch>({
            kind: "batch",
            batchIndex: k,
            call: { prompt: buildBatchPrompt(runDir, k, rows.length), jsonSchema: ACTIVITY_BATCH_JSON_SCHEMA, timeoutMs: this.batchMs, signal: stop },
            read: (raw) => {
              const parsed = parseActivityBatchOutput(raw);
              if (!parsed.ok) return parsed;
              const valid = validateBatchOutput(parsed.data, seqs, flows, prepared.repoCopies);
              if (!valid.ok) return valid;
              return { ok: true, value: { value: valid.value, truncated: parsed.truncatedFields, seqOf: parsed.data.activities.map((a) => a.seq) } };
            },
          });
          if (!answer.ok) return answer;
          batches.set(k, answer.value);
          if (storing) await this.attempt("batch result", () => savePartialBatch(db, ctx.runId, k, withoutTempPaths(answer.value, copies)));
          completedCalls++;
          writeProgress();
          return { ok: true };
        } catch (e) {
          this.log(`analysis batch failed unexpectedly ${errCode(e)}`);
          return { ok: false, code: "process_exit", detail: `준비 중 오류가 났습니다(${errCode(e)}).` };
        }
      };
      const failure = await runBatches({ todo, concurrency: this.concurrency, signal, attempt });
      if (signal.aborted) return CANCELLED;
      if (failure !== null) return failed(failure.code, failure.detail);
    }
    const results = [...batches.values()];

    // W2 step 7: merge and shell-edit supplement (R98).
    let merged: Awaited<ReturnType<typeof mergeAnalysisResults>>;
    try {
      merged = await mergeAnalysisResults({
        flows,
        batches: results.map((b) => b.value),
        sessionFileEdits: session.fileEdits,
        repoCopies: prepared.repoCopies,
        truncatedFields,
      });
    } catch (e) {
      // R98: an edit target that escapes its repo copy is a bad analyzer answer.
      if (e instanceof MergeError) {
        deletePartial(db, ctx.runId); // R305: going on would end here again
        return failed("schema_mismatch", `분석 결과를 합치지 못했습니다: ${e.message}`);
      }
      throw e;
    }
    if (signal.aborted) return CANCELLED;
    // Batch-local truncation paths (activities[i] in the answer's order) rebased to the merged, seq-sorted list.
    const indexOfSeq = new Map(merged.output.activities.map((a, i) => [a.seq, i]));
    const batchTruncated = results.flatMap((b) =>
      b.truncated.map((f) => ({
        ...f,
        path: f.path.replace(/^activities\[(\d+)\]/, (_m, i: string) => `activities[${indexOfSeq.get(b.seqOf[Number(i)]!) ?? i}]`),
      })),
    );
    const output = { ...merged.output, truncatedFields: [...merged.output.truncatedFields, ...batchTruncated] };

    // W1 steps 3~5 (R124): the stored snapshot is the session verification judges against (fileEditIndex points into it).
    const sessionSnapshot: SessionRead = { ...session, fileEdits: merged.fileEdits };
    updateAnalysisPhase(db, ctx.runId, "verifying");
    this.emitRun(ctx);
    await this.deps.beforeVerify?.();
    if (signal.aborted) return CANCELLED;
    let verified: VerifiedRun;
    try {
      // The temporary worktrees still exist here; execute removes them afterwards (R111).
      verified = await verifyRun({ output, session: sessionSnapshot, repos: prepared.codeState.repos, texts, signal });
    } catch (e) {
      if (signal.aborted) return CANCELLED;
      throw e;
    }
    if (signal.aborted) return CANCELLED;
    if (leftOut > 0) verified.warnings.push(`모양이 맞지 않는 분석기의 글 ${leftOut}개를 뺐습니다.`); // R267
    return { kind: "completed", sessionSnapshot, output, verified };
  }
}
