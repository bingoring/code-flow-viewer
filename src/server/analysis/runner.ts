import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { Activity, AnalysisEstimate, AnalysisRunSummary, FailureCode, ServerEvent, SessionRead, SessionSummary } from "../../shared/api";
import {
  ACTIVITY_BATCH_JSON_SCHEMA,
  FLOW_CALL_JSON_SCHEMA,
  parseActivityBatchOutput,
  parseFlowCallOutput,
  type ActivityBatchOutput,
  type TruncatedField,
} from "../../shared/analyzerSchema";
import { claudeVersion, findClaude, isVersionAtLeast, MIN_CLAUDE_VERSION } from "../analyzer/claudeBinary";
import { killProcessGroup, runClaude, type AnalyzerCall, type AnalyzerOutcome } from "../analyzer/runClaude";
import type { DataDir } from "../dataDir";
import { allowlistedEnv } from "../env";
import { collectActivities } from "../sessions/activities";
import { buildFileEdits } from "../sessions/fileEdits";
import { listSessions } from "../sessions/listSessions";
import { scanSession, type ScanResult } from "../sessions/readSession";
import type { SessionIndex } from "../sessions/sessionIndex";
import {
  cancelAnalysisRun,
  failAnalysisRun,
  getAnalysisRun,
  insertAnalysisRun,
  listAnalysisRuns,
  listAnalysisRunSummaries,
  setAnalysisPgids,
  updateAnalysisPhase,
  updateAnalysisProgress,
  type AnalysisRunRow,
} from "../store/analysisStore";
import { saveVerifiedRun } from "../store/mapStore";
import { getWorkspace, listOutsideCopies, type WorkspaceRow } from "../store/workspaceStore";
import { verifyRun } from "../verify/verifier";
import type { VerifiedRun } from "../verify/types";
import { RegistryStoppedError, type WorkspaceRegistry } from "../workspaces/registry";
import { deriveEvidenceHints, writeBatchInput, writeFlowsSummary, writeRunInputs } from "./inputs";
import { MergeError, mergeAnalysisResults, type MergedAnalysisOutput, validateBatchOutput, validateFlowOutput, type Flows } from "./merge";
import { prepareCode, PrepareCodeError, type PreparedCode } from "./prepareCode";
import { ANALYZER_VERSION, buildBatchPrompt, buildFlowPrompt } from "./prompts";
import { removeTempWorktree } from "./worktree";

// W1~W2 (R97, R99~R101, R103): one analysis run at a time; a flow call, then concurrent batch calls.

const RESULT_TEXT_LIMIT_BYTES = 32 * 1024; // R93
const RESULT_TEXT_BUDGET_BYTES = 32 * 1024 * 1024; // R93
const DEFAULTS = {
  batchSize: 100,
  concurrency: 2,
  confirmThreshold: 6,
  maxOutputTokens: 64_000,
  flowMs: 600_000,
  batchMs: 300_000,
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
  scan: ScanResult;
  activities: Activity[];
  batchCount: number;
  startedMs: number;
}

type Outcome =
  | { kind: "completed"; sessionSnapshot: SessionRead; output: MergedAnalysisOutput; verified: VerifiedRun }
  | { kind: "failed"; code: FailureCode; detail: string }
  | { kind: "cancelled" };

const clip = (s: string): string => (s.length > DETAIL_MAX ? s.slice(0, DETAIL_MAX) : s);
const errCode = (e: unknown): string => {
  const c = (e as { code?: unknown } | null)?.code;
  return typeof c === "string" && /^[A-Z0-9_]+$/.test(c) ? c : ((e as Error | null)?.name ?? "unknown");
};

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
    if (this.stopped) return Promise.resolve({ ok: false, error: "server_stopping" });
    if (this.starting || this.active !== null) {
      return Promise.resolve({ ok: false, error: "analysis_running", activeRunId: this.active?.runId ?? null });
    }
    this.starting = true;
    this.startingWorkspaceId = input.workspaceId;
    const work = this.doStart(input).finally(() => {
      this.starting = false;
      this.startingWorkspaceId = null;
      this.startWork = null;
    });
    this.startWork = work;
    return work;
  }

  /** R199: W1 steps 3~4 without the lock and without writing a run; one estimate at a time. */
  estimate(workspaceId: number, sessionId: string): Promise<EstimateAnalysisResult> {
    const work = this.estimateTail.then(() => this.doEstimate(workspaceId, sessionId));
    this.estimateTail = work.then(
      () => undefined,
      () => undefined,
    );
    return work;
  }

  private async doEstimate(workspaceId: number, sessionId: string): Promise<EstimateAnalysisResult> {
    if (this.stopped) return { ok: false, error: "server_stopping" };
    const found = await this.findSessionAndScan(workspaceId, sessionId);
    return found.ok ? { ok: true, estimate: found.estimate } : found;
  }

  /**
   * W1 steps 3~4, shared by start and estimate: the same filter and R86 dedupe as the session list, then the scan (no diff).
   * A refresh cut by the registry's stop is server_stopping (R225); a session file that vanishes before the scan rejects (ENOENT).
   */
  private async findSessionAndScan(workspaceId: number, sessionId: string): Promise<FoundSession> {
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
    };
    return { ok: true, ws, summary, scan, activities, estimate };
  }

  private async doStart(input: StartAnalysisInput): Promise<StartAnalysisResult> {
    const { db } = this.deps;
    const found = await this.findSessionAndScan(input.workspaceId, input.sessionId);
    if (!found.ok) return found;
    const { ws, summary, scan, activities, estimate } = found;
    // R99, R198: above the threshold only with confirm; never when the session grew past what the confirm showed.
    const grew = input.expectedCalls !== undefined && estimate.estimatedCalls > input.expectedCalls;
    if ((estimate.requiresConfirmation && input.confirm !== true) || grew) return { ok: false, error: "confirmation_required", estimate };
    if (this.stopped) return { ok: false, error: "server_stopping" };

    // W1 step 5: no await from here until the run is registered.
    const model = input.model ?? this.deps.settings.model() ?? undefined; // R200
    const runId = randomUUID();
    const startedAt = new Date();
    insertAnalysisRun(db, {
      id: runId,
      workspaceId: ws.id,
      sessionId: summary.id,
      sessionFile: summary.file,
      analyzerVersion: ANALYZER_VERSION,
      model: model ?? null,
      batchSize: this.batchSize,
      concurrency: this.concurrency,
      startedAt: startedAt.toISOString(),
    });
    const controller = new AbortController();
    const ctx: RunContext = {
      runId,
      workspaceRoot: ws.root,
      workspaceId: ws.id,
      sessionId: summary.id,
      model,
      scan,
      activities,
      batchCount: estimate.estimatedBatches,
      startedMs: startedAt.getTime(),
    };
    const active: ActiveRun = { runId, workspaceId: ws.id, sessionId: summary.id, controller, promise: Promise.resolve() };
    this.active = active;
    // R181: the new row, and the active run changed.
    this.emitRun(ctx);
    this.emit({ kind: "status", data: {} });
    active.promise = this.execute(ctx, controller);
    return { ok: true, run: getAnalysisRun(db, runId)! };
  }

  /** R103: aborts the run and waits until cleanup and the cancelled row are written. */
  async cancel(runId: string): Promise<CancelAnalysisResult> {
    const active = this.active;
    if (active === null || active.runId !== runId) {
      return getAnalysisRun(this.deps.db, runId) ? { ok: false, error: "analysis_not_running" } : { ok: false, error: "analysis_not_found" };
    }
    active.controller.abort();
    await active.promise;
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
    const pgids = new Set<number>();
    const state: { prepared: PreparedCode | null } = { prepared: null };
    let outcome: Outcome;
    try {
      outcome = await this.pipeline(ctx, controller, runDir, pgids, state);
    } catch (e) {
      this.log(`analysis run failed unexpectedly ${errCode(e)}`);
      outcome = { kind: "failed", code: "process_exit", detail: `분석 실행 중 내부 오류가 났습니다(${errCode(e)}).` };
    }

    // R91, R92: cleanup first, so a terminal row means nothing is left behind.
    for (const pid of pgids) killProcessGroup(pid);
    for (const w of state.prepared?.tempWorktrees ?? []) {
      try {
        if (!(await removeTempWorktree(w.baseCopy, w.wtDir, env))) this.log("temp worktree cleanup failed");
      } catch (e) {
        this.log(`temp worktree cleanup failed ${errCode(e)}`);
      }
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
          sessionId: ctx.scan.summary.id,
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
        failAnalysisRun(db, ctx.runId, { failureCode: "process_exit", failureDetail: `분석 결과를 저장하지 못했습니다(${errCode(e)}).`, ...timing });
      } catch (e2) {
        this.log(`analysis run final write failed again ${errCode(e2)}`);
      }
    }
    // R181: after the terminal row and cleanup, so a reader of this notification sees the end row and no active run.
    this.active = null;
    this.emitRun(ctx, { terminal: true });
    this.emit({ kind: "status", data: {} });
  }

  private async pipeline(
    ctx: RunContext,
    controller: AbortController,
    runDir: string,
    pgids: Set<number>,
    state: { prepared: PreparedCode | null },
  ): Promise<Outcome> {
    const { db, env, home, registry, dataDir } = this.deps;
    const signal = controller.signal;
    const CANCELLED: Outcome = { kind: "cancelled" };
    const failed = (code: FailureCode, detail: string): Outcome => ({ kind: "failed", code, detail });

    // R103: a batch failure stops its siblings through its own controller, never the user's.
    const batchController = new AbortController();
    if (signal.aborted) batchController.abort();
    else signal.addEventListener("abort", () => batchController.abort(), { once: true });

    // W2 step 1 (queued): claude path and version.
    const claudePath = findClaude(env, this.deps.claudeFallbacks);
    if (claudePath === null) return failed("start_check_failed", "claude 실행 파일을 찾지 못했습니다.");
    const version = await claudeVersion(claudePath, allowlistedEnv(env), signal);
    if (signal.aborted) return CANCELLED;
    if (version === null || !isVersionAtLeast(version, MIN_CLAUDE_VERSION)) {
      return failed("start_check_failed", `Claude Code ${MIN_CLAUDE_VERSION} 이상이 필요합니다(지금: ${version ?? "알 수 없음"}).`);
    }

    // W2 step 2: the session from the W1 scan (the file is not read again).
    updateAnalysisPhase(db, ctx.runId, "reading_session", { claudePath, claudeVersion: version });
    this.emitRun(ctx);
    const { scan, activities } = ctx;
    const { fileEdits, unusableBackups } = await buildFileEdits({
      home,
      sessionId: scan.summary.id,
      uses: scan.uses,
      results: scan.results,
      backups: scan.backups,
      activities,
    });
    if (signal.aborted) return CANCELLED;
    const session: SessionRead = {
      summary: scan.summary,
      instructions: scan.instructions,
      activities,
      fileEdits,
      info: { ...scan.info, unusableBackups },
    };

    // W2 step 3 / W3.
    updateAnalysisPhase(db, ctx.runId, "preparing_code");
    this.emitRun(ctx);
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

    // W2 step 4: input files (R92, R93).
    const totalCalls = 1 + ctx.batchCount;
    updateAnalysisPhase(db, ctx.runId, "analyzing", { codeState: prepared.codeState, warnings: prepared.warnings, totalCalls });
    this.emitRun(ctx);
    const cwdByToolUseId = new Map<string, string | null>();
    for (const u of scan.uses) if (!cwdByToolUseId.has(u.id)) cwdByToolUseId.set(u.id, u.cwd);
    const { summaryRows } = await writeRunInputs(runDir, {
      repos: prepared.repoCopies,
      session,
      resultTexts: scan.resultTexts ?? new Map(),
      cwdByToolUseId,
    });
    if (signal.aborted) return CANCELLED;

    // Progress: completed calls, and tool calls summed over every call (each reports its own running count).
    let completedCalls = 0;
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
              pgids.add(pid);
              setAnalysisPgids(db, ctx.runId, [...pgids]);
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
          setAnalysisPgids(db, ctx.runId, [...pgids]);
        }
        writeProgress();
      }
    };

    // W2 step 5: the flow call (never retried).
    const flowOut = await call({
      prompt: buildFlowPrompt(runDir, ctx.workspaceRoot),
      jsonSchema: FLOW_CALL_JSON_SCHEMA,
      timeoutMs: this.flowMs,
      signal,
    });
    if (signal.aborted) return CANCELLED;
    if (!flowOut.ok) return failed(flowOut.failure, `흐름 호출: ${flowOut.detail}`);
    const flowParsed = parseFlowCallOutput(flowOut.structuredOutput);
    if (!flowParsed.ok) return failed("schema_mismatch", `흐름 호출 응답이 스키마와 맞지 않습니다: ${flowParsed.error}`);
    const flowValid = validateFlowOutput(flowParsed.data.flows, prepared.repoCopies);
    if (!flowValid.ok) return failed("schema_mismatch", `흐름 호출 응답이 맞지 않습니다: ${flowValid.error}`);
    const flows: Flows = flowValid.value;
    completedCalls++;
    writeProgress();

    // W2 step 6: batch calls (R97).
    const batches: { value: ActivityBatchOutput; truncated: TruncatedField[]; seqOf: number[] }[] = [];
    if (summaryRows.length > 0) {
      await writeFlowsSummary(runDir, flows); // once, before the pool
      if (signal.aborted) return CANCELLED;
      const hints = deriveEvidenceHints(flows);
      let firstFailure: { code: FailureCode; detail: string } | null = null;
      const fail = (code: FailureCode, detail: string): void => {
        firstFailure ??= { code, detail };
        batchController.abort();
      };
      let next = 0;
      const worker = async (): Promise<void> => {
        while (!batchController.signal.aborted) {
          const k = next++;
          if (k >= ctx.batchCount) return;
          try {
            const rows = summaryRows.slice(k * this.batchSize, (k + 1) * this.batchSize);
            const seqs = rows.map((r) => r.seq);
            const seqSet = new Set(seqs);
            await writeBatchInput(runDir, { batchIndex: k, activities: rows, evidenceHints: hints.filter((h) => seqSet.has(h.seq)) });
            let mismatch = "";
            let accepted: (typeof batches)[number] | null = null;
            // A mismatched answer is retried once; any other failure ends the run at once.
            for (let attempt = 0; attempt < 2 && accepted === null; attempt++) {
              if (batchController.signal.aborted) return;
              const out = await call({
                prompt: buildBatchPrompt(runDir, k, rows.length),
                jsonSchema: ACTIVITY_BATCH_JSON_SCHEMA,
                timeoutMs: this.batchMs,
                signal: batchController.signal,
              });
              if (batchController.signal.aborted) return;
              if (!out.ok) {
                if (out.failure === "schema_mismatch") {
                  mismatch = out.detail;
                  continue;
                }
                fail(out.failure, `묶음 ${k} 호출: ${out.detail}`);
                return;
              }
              const parsed = parseActivityBatchOutput(out.structuredOutput);
              if (!parsed.ok) {
                mismatch = parsed.error;
                continue;
              }
              const valid = validateBatchOutput(parsed.data, seqs, flows, prepared.repoCopies);
              if (!valid.ok) {
                mismatch = valid.error;
                continue;
              }
              accepted = { value: valid.value, truncated: parsed.truncatedFields, seqOf: parsed.data.activities.map((a) => a.seq) };
            }
            if (accepted === null) {
              fail("incomplete_output", `묶음 ${k} 응답이 다시 시도한 뒤에도 맞지 않습니다: ${mismatch}`);
              return;
            }
            batches[k] = accepted;
            completedCalls++;
            writeProgress();
          } catch (e) {
            this.log(`analysis batch failed unexpectedly ${errCode(e)}`);
            fail("process_exit", `묶음 ${k} 준비 중 오류가 났습니다(${errCode(e)}).`);
            return;
          }
        }
      };
      // Workers never throw, so every call has settled when this returns.
      await Promise.all(Array.from({ length: Math.min(this.concurrency, ctx.batchCount) }, () => worker()));
      if (signal.aborted) return CANCELLED;
      const ff = firstFailure as { code: FailureCode; detail: string } | null;
      if (ff !== null) return failed(ff.code, ff.detail);
    }

    // W2 step 7: merge and shell-edit supplement (R98).
    let merged: Awaited<ReturnType<typeof mergeAnalysisResults>>;
    try {
      merged = await mergeAnalysisResults({
        flows,
        batches: batches.map((b) => b.value),
        sessionFileEdits: session.fileEdits,
        repoCopies: prepared.repoCopies,
        truncatedFields: flowParsed.truncatedFields,
      });
    } catch (e) {
      // R98: an edit target that escapes its repo copy is a bad analyzer answer.
      if (e instanceof MergeError) return failed("schema_mismatch", `분석 결과를 합치지 못했습니다: ${e.message}`);
      throw e;
    }
    if (signal.aborted) return CANCELLED;
    // Batch-local truncation paths (activities[i] in the answer's order) rebased to the merged, seq-sorted list.
    const indexOfSeq = new Map(merged.output.activities.map((a, i) => [a.seq, i]));
    const batchTruncated = batches.flatMap((b) =>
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
      verified = await verifyRun({ output, session: sessionSnapshot, repos: prepared.codeState.repos, signal });
    } catch (e) {
      if (signal.aborted) return CANCELLED;
      throw e;
    }
    if (signal.aborted) return CANCELLED;
    if (flowParsed.leftOut > 0) verified.warnings.push(`모양이 맞지 않는 분석기의 글 ${flowParsed.leftOut}개를 뺐습니다.`); // R267
    return { kind: "completed", sessionSnapshot, output, verified };
  }
}
