import { promises as fs } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import type { ExplainEstimate, ExplainedSource, FailureCode, ServerEvent } from "../../shared/api";
import { EXPLAIN_JSON_SCHEMA, parseExplainOutput, type StepAnswer } from "../../shared/explainSchema";
import { runBatches, type BatchAttempt, type CallFailure } from "../analysis/batchPool";
import type { ActiveJob, JobSlot, SlotRefusal } from "../analysis/jobSlot";
import { PrepareCodeError } from "../analysis/prepareCode";
import { removeTempCopy } from "../analysis/worktree";
import { runClaude, type AnalyzerOutcome } from "../analyzer/runClaude";
import { checkStart } from "../analyzer/startCheck";
import type { DataDir } from "../dataDir";
import { errorCodeOf } from "../inbox";
import { killProcessGroup } from "../processGroup";
import type { RecordedGroup } from "../store/analysisStore";
import { estimateExplainMs, insertCall } from "../store/callStore";
import {
  codeSteps,
  finishExplainJob,
  knownFiles,
  knownHashes,
  loadExplainedRun,
  planExplainJob,
  runOfFlow,
  saveExplained,
  setExplainPgids,
  startExplainJob,
  storedSources,
  type CodeStep,
  type ExplainedRun,
  type ExplainedStep,
  type SkippedStep,
} from "../store/explainStore";
import { loadFlowGraph } from "../store/mapStore";
import { getWorkspace } from "../store/workspaceStore";
import { untilAborted } from "../untilAborted";
import { CodeReader } from "../verify/codeReader";
import { checkStep, filesOnDisk, type CheckContext } from "./check";
import { copiesFor, sourcesNow, type ReadableRepo, type ReadCopies } from "./copies";
import { writeInputs, writeSteps } from "./inputs";
import { batchesOf, splitByFile } from "./pick";
import { buildExplainPrompt, EXPLAINER_VERSION } from "./prompt";

// 2-14 business-logic-model §2, §3: the job that has the analyzer explain the steps of a run. It has the one slot of the
// server while it runs, and changes nothing of the run it is about.

const DEFAULTS = { concurrency: 2, callMs: 900_000, maxOutputTokens: 64_000 };
const DETAIL_MAX = 500;
/** How long after a failure the end of a job is written once more. */
const END_AGAIN_MS = 1000;

export interface ExplainerDeps {
  db: DatabaseSync;
  dataDir: DataDir;
  env: NodeJS.ProcessEnv;
  /** Shared with the analyses (R466). */
  slot: JobSlot;
  /** R387: no temporary copy is made before what an earlier server left is gone. Never rejects. */
  cleared?: Promise<void>;
  claudeFallbacks?: string[];
  concurrency?: number;
  callMs?: number;
  /**
   * Both for the calls of R491, which are counted: how often a call is tried at most, and what keeps each. It hears of a call
   * before that is made, and of its outcome through what it returns. A call that it cannot keep is not made.
   */
  attempts?: number;
  record?: (call: MadeCall) => (outcome: AnalyzerOutcome) => void;
  /** The model of a job that a button starts (R472). */
  settings: { model(): string | null };
  notify?: (e: ServerEvent, opts?: { terminal?: boolean }) => void;
  log?: (line: string) => void;
}

export interface MadeCall {
  runId: string;
  batch: number;
  /** The steps it was asked about, in the order of their numbers. */
  nodeIds: number[];
  model: string | null;
  version: string;
}

export type EstimateExplainResult = { ok: true; estimate: ExplainEstimate } | { ok: false; error: "flow_not_found" | "server_stopping" };

export type StartExplainResult =
  | { ok: true; runId: string }
  | { ok: false; error: "flow_not_found" | "nothing_to_explain" }
  | { ok: false; error: "confirmation_required"; estimate: ExplainEstimate }
  | SlotRefusal;

interface Job {
  run: ExplainedRun;
  flowId: number | null;
  model: string | null;
  /** The steps to explain, and those that were left out before the job began. */
  steps: CodeStep[];
  skipped: SkippedStep[];
}

/** What a job holds that has to be gone before its end is written (R470). */
interface Held {
  dir: string;
  pgids: Map<number, RecordedGroup>;
  temp: string[];
}

export class Explainer {
  private readonly concurrency: number;
  /** Looks at files outside the slot; the database stays open until they end. */
  private readonly looks = new Set<Promise<unknown>>();

  constructor(private readonly deps: ExplainerDeps) {
    this.concurrency = deps.concurrency ?? DEFAULTS.concurrency;
  }

  /** R465: explains every flow of a run that has just been saved. Synchronous, so that the slot goes from one job to the next. */
  startAfter(runId: string): void {
    const run = loadExplainedRun(this.deps.db, runId);
    if (run === null) return;
    const steps = codeSteps(this.deps.db, runId, null).filter((s) => !s.isDone);
    if (steps.length > 0) this.launch({ run, flowId: null, model: run.model, steps, skipped: [] });
  }

  /** R475. Writes nothing. */
  estimate(flowId: number): Promise<EstimateExplainResult> {
    if (this.deps.slot.stopped) return Promise.resolve({ ok: false, error: "server_stopping" });
    const look = this.look(flowId).then((found): EstimateExplainResult => (found === null ? { ok: false, error: "flow_not_found" } : { ok: true, estimate: found.estimate }));
    this.looks.add(look);
    return look.finally(() => this.looks.delete(look));
  }

  /** R476: explains what a flow has no explanation of yet, unless that takes more calls than the user was told. */
  async start(flowId: number, expectedCalls: number): Promise<StartExplainResult> {
    const run = runOfFlow(this.deps.db, flowId);
    if (run === null) return { ok: false, error: "flow_not_found" };
    return this.deps.slot.locked(run.workspaceId, async (): Promise<StartExplainResult> => {
      const found = await this.look(flowId);
      if (found === null) return { ok: false, error: "flow_not_found" };
      const { estimate, ready, skipped } = found;
      if (this.deps.slot.stopped) return { ok: false, error: "server_stopping" };
      if (estimate.calls === 0) return { ok: false, error: "nothing_to_explain" };
      if (estimate.calls > expectedCalls) return { ok: false, error: "confirmation_required", estimate };
      if (!this.launch({ run: found.run, flowId, model: estimate.model, steps: ready, skipped })) throw new Error("the slot is taken inside its own lock");
      this.emit(found.run);
      this.emitStatus();
      return { ok: true, runId: found.run.runId };
    });
  }

  /** R477. False when no explaining of this run is in progress. */
  stop(runId: string): Promise<boolean> {
    return this.deps.slot.stop("explain", runId);
  }

  /** After the slot is shut down: what still reads the database. */
  async shutdown(): Promise<void> {
    await Promise.allSettled(this.looks);
  }

  /** The steps of a flow that are left, compared with their files as they are now. */
  private async look(flowId: number): Promise<{ run: ExplainedRun; ready: CodeStep[]; skipped: SkippedStep[]; estimate: ExplainEstimate } | null> {
    const { db, env, settings } = this.deps;
    const run = runOfFlow(db, flowId);
    const workspace = run && getWorkspace(db, run.workspaceId);
    if (!run || !workspace) return null;
    const steps = codeSteps(db, run.runId, flowId).filter((s) => !s.isDone);
    const { ready, skipped } = await splitByFile(steps, await sourcesNow(db, { ...run, workspaceRoot: workspace.root }, env));
    const model = settings.model();
    const calls = batchesOf(ready).length;
    const time = estimateExplainMs(db, { model, calls, concurrency: this.concurrency });
    const left = { file_changed: 0, commit_gone: 0, repo_missing: 0 };
    for (const s of skipped) left[s.reason]++;
    return { run, ready, skipped, estimate: { steps: ready.length, calls, durationMs: time.ms, fromBatches: time.fromBatches, skipped: left, model } };
  }

  /** Takes the slot, writes the row and begins. False when the slot is taken or the server stops. Synchronous. */
  private launch(job: Job): boolean {
    const { db, slot } = this.deps;
    const { runId, workspaceId, sessionId } = job.run;
    const active: ActiveJob = { kind: "explain", runId, workspaceId, sessionId, controller: new AbortController(), promise: Promise.resolve() };
    if (!slot.take(active)) return false;
    try {
      startExplainJob(db, { runId, flowId: job.flowId, model: job.model, totalCalls: batchesOf(job.steps).length, startedAt: new Date().toISOString() });
    } catch (e) {
      slot.release(active);
      throw e;
    }
    active.promise = this.execute(job, active);
    return true;
  }

  /** Never rejects. */
  private async execute(job: Job, active: ActiveJob): Promise<void> {
    const { db, dataDir, slot } = this.deps;
    const { signal } = active.controller;
    const { runId } = job.run;
    const held: Held = { dir: join(dataDir.runs, `explain-${runId}`), pgids: new Map(), temp: [] };
    let failure: CallFailure | null;
    try {
      failure = await this.explain(job, held, signal);
    } catch (e) {
      this.log(`explaining failed unexpectedly ${errorCodeOf(e)}`);
      failure = { code: "process_exit", detail: `코드 설명을 쓰는 중에 내부 오류가 났습니다(${errorCodeOf(e)}).` };
    }

    // R470: what the job made is gone before its end is written.
    for (const pid of held.pgids.keys()) killProcessGroup(pid);
    for (const dir of held.temp) if (!(await removeTempCopy(dir))) this.log("temp worktree cleanup failed");
    await fs.rm(held.dir, { recursive: true, force: true }).catch((e: unknown) => this.log(`explain folder cleanup failed ${errorCodeOf(e)}`));

    // R469: a stop wins over what it made fail.
    const isStopped = signal.aborted;
    const writeEnd = (): void =>
      finishExplainJob(db, runId, {
        status: isStopped ? "stopped" : failure === null ? "done" : "failed",
        failureCode: isStopped ? null : (failure?.code ?? null),
        failureDetail: isStopped ? null : (failure?.detail.slice(0, DETAIL_MAX) ?? null),
        finishedAt: new Date().toISOString(),
      });
    // Without it the screens would say until the next start that it goes on, with a button that can stop nothing.
    if (!this.attempt("end", writeEnd)) {
      await delay(END_AGAIN_MS);
      this.attempt("end", writeEnd);
    }
    slot.release(active);
    this.emit(job.run, { terminal: true });
    this.emitStatus();
  }

  /** Why the job fails; null when it did all it could, and also when it was stopped. */
  private async explain(job: Job, held: Held, signal: AbortSignal): Promise<CallFailure | null> {
    const { db, dataDir, env, cleared, claudeFallbacks } = this.deps;
    const { run, model } = job;
    const { runId } = run;
    const startFailed = (detail: string): CallFailure => ({ code: "start_check_failed", detail });
    const workspace = getWorkspace(db, run.workspaceId);
    if (!workspace) return startFailed("작업 폴더를 찾지 못했습니다.");
    const check = await checkStart(workspace.root, { env, claudeFallbacks, signal });
    if (signal.aborted) return null;
    if (!check.ok) return startFailed(check.detail);
    const { claudePath } = check;

    if (cleared) await untilAborted(cleared, signal);
    if (signal.aborted) return null;
    let copies: ReadCopies;
    try {
      copies = await copiesFor(db, { ...run, workspaceRoot: workspace.root }, { dataDir, env, signal, temp: held.temp });
    } catch (e) {
      if (e instanceof PrepareCodeError) return startFailed(e.message);
      throw e;
    }
    if (signal.aborted) return null;
    const { ready, skipped } = await splitByFile(job.steps, copies.sources);
    if (signal.aborted) return null;
    const batches = batchesOf(ready);
    planExplainJob(db, runId, { totalCalls: batches.length, seen: [...job.steps, ...job.skipped].map((s) => s.nodeId), skipped: [...job.skipped, ...skipped] });
    this.emit(run);
    if (batches.length === 0) return null;
    await writeInputs(held.dir, { repos: copies.repos, flows: run.flowIds.map((id) => loadFlowGraph(db, id)!) });

    const savePgids = (): void => setExplainPgids(db, runId, [...held.pgids.values()]);
    const call = async (prompt: string, stop: AbortSignal): Promise<AnalyzerOutcome> => {
      let spawned: number | null = null;
      try {
        return await runClaude(
          {
            prompt,
            jsonSchema: EXPLAIN_JSON_SCHEMA,
            cwd: workspace.root,
            addDirs: [held.dir, ...copies.addDirs],
            model: model ?? undefined,
            maxOutputTokens: DEFAULTS.maxOutputTokens,
            timeoutMs: this.deps.callMs ?? DEFAULTS.callMs,
            signal: stop,
            onSpawn: (pid) => {
              spawned = pid;
              held.pgids.set(pid, { pid, at: Date.now() });
              savePgids();
            },
          },
          { claudePath, env },
        );
      } finally {
        if (spawned !== null) {
          held.pgids.delete(spawned);
          savePgids();
        }
      }
    };

    const attempt = async (k: number, stop: AbortSignal): Promise<BatchAttempt> => {
      const steps = batches[k]!;
      try {
        await writeSteps(held.dir, k, steps);
        const keep = this.deps.record?.({ runId, batch: k, nodeIds: steps.map((s) => s.nodeId), model, version: EXPLAINER_VERSION });
        const out = await call(buildExplainPrompt(held.dir, k, steps.length), stop);
        this.attempt("raw answer", () => keep?.(out));
        const answer = out.ok ? answersTo(steps, out.structuredOutput) : ({ ok: false, code: out.failure, detail: out.detail } as const);
        this.attempt("call record", () =>
          insertCall(db, { runId, kind: "explain", batchIndex: k, outcome: answer.ok ? "ok" : answer.code, durationMs: out.durationMs, finishedAt: new Date().toISOString(), model }),
        );
        if (!answer.ok) return answer;
        await storeAnswers(db, runId, answer.steps, copies.repos);
        this.emit(run);
        return { ok: true };
      } catch (e) {
        this.log(`explaining call failed unexpectedly ${errorCodeOf(e)}`);
        return { ok: false, code: "process_exit", detail: `설명을 준비하거나 저장하지 못했습니다(${errorCodeOf(e)}).` };
      }
    };
    return runBatches({ todo: [...batches.keys()], concurrency: this.concurrency, signal, attempt, attempts: this.deps.attempts });
  }

  private readonly log = (line: string): void => this.deps.log?.(line);

  /** False when it failed. */
  private attempt(what: string, write: () => void): boolean {
    try {
      write();
      return true;
    } catch (e) {
      this.log(`explaining ${what} not saved ${errorCodeOf(e)}`);
      return false;
    }
  }

  /** R473: ids only. */
  private emit({ runId, workspaceId, sessionId }: ExplainedRun, opts?: { terminal: true }): void {
    this.deps.notify?.({ kind: "analysis", data: { runId, workspaceId, sessionId } }, opts);
  }

  private emitStatus(): void {
    this.deps.notify?.({ kind: "status", data: {} });
  }
}

interface GivenAnswer {
  step: CodeStep;
  answer: StepAnswer;
}

/**
 * R459, R467: stores what is right of the answers of one call. Returns the steps whose answers say nothing any more.
 * `replaces`: an explanation that is there gives way to the new one, unless the other code it shows has changed since.
 */
export async function storeAnswers(
  db: DatabaseSync,
  runId: string,
  given: GivenAnswer[],
  repos: ReadableRepo[],
  { onDrop, replaces }: { onDrop?: CheckContext["onDrop"]; replaces?: boolean } = {},
): Promise<SkippedStep[]> {
  // R459: a reader of its own for each call, so that it sees the files as they are after it.
  const reader = new CodeReader(new Map(repos.map((r) => [r.repoKey, r.copyPath])));
  const context: CheckContext = { repos, reader, known: await filesOnDisk(knownFiles(db, runId), repos), onDrop };
  const isAsKnown = knownHashes(db, runId);
  const shown = replaces ? storedSources(db, runId) : new Map<number, ExplainedSource[]>();
  const isAsShown = async (nodeId: number): Promise<boolean> => {
    for (const { repoKey, path } of shown.get(nodeId) ?? []) {
      await reader.read(repoKey, path);
      if (reader.fileStates().find((f) => f.repoKey === repoKey && f.path === path)?.blobSha1 !== isAsKnown(repoKey, path)) return false;
    }
    return true;
  };
  const explained: ExplainedStep[] = [];
  const changed: SkippedStep[] = [];
  for (const { step, answer } of given) {
    const checked = (await isAsShown(step.nodeId)) ? await checkStep(step, answer, context) : null;
    if (checked === null) changed.push({ nodeId: step.nodeId, reason: "file_changed" });
    else explained.push(checked);
  }
  saveExplained(db, runId, { steps: explained, skipped: changed, version: EXPLAINER_VERSION, at: new Date().toISOString(), replaces });
  return changed;
}

/** R467: the answers on the steps that were asked for. A number that comes twice says nothing certain about either. */
export function answersTo(steps: CodeStep[], raw: unknown): { ok: true; steps: GivenAnswer[] } | { ok: false; code: FailureCode; detail: string } {
  const wrong = (detail: string) => ({ ok: false, code: "schema_mismatch", detail }) as const;
  const parsed = parseExplainOutput(raw);
  if (!parsed.ok) return wrong(`응답이 스키마와 맞지 않습니다: ${parsed.error}`);
  const given = steps.flatMap((step, i) => {
    const own = parsed.steps.filter((s) => s.id === i + 1);
    return own.length === 1 ? [{ step, answer: own[0]! }] : [];
  });
  return given.length > 0 ? { ok: true, steps: given } : wrong("응답에 물은 단계가 하나도 없습니다.");
}
