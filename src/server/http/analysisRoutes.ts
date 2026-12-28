import type { DatabaseSync } from "node:sqlite";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type {
  AnalysisDetailResponse,
  AnalysisListResponse,
  AnalysisRunDetail,
  AnalysisEstimateResponse,
  AnalysisRunSummary,
  AnalyzerLogin,
  CancelAnalysisResponse,
  ResumePreviewResponse,
  RunExplaining,
  StartAnalysisResponse,
} from "../../shared/api";
import type { AnalysisRunner } from "../analysis/runner";
import { MODEL_PATTERN } from "../../shared/labels";
import type { AnalysisRunRow } from "../store/analysisStore";
import { countDropped, runExplaining } from "../store/explainStore";
import type { WorkspaceRegistry } from "../workspaces/registry";
import { bodyErrors, guardedBy, UUID_RE, uuidOf, workspaceIdOf } from "./routeHelpers";

export interface AnalysisRouteDeps {
  db: DatabaseSync;
  runner: AnalysisRunner;
  registry: WorkspaceRegistry;
  log: (line: string) => void;
  /** R199: the stored model setting the estimate reports. */
  settings: { model: () => string | null };
  /** R316: whether the analyzer is signed in; never rejects. */
  login: () => Promise<AnalyzerLogin>;
}

// R104: strict body; sessionId is a UUID (lowercased, as session ids are stored) and model is a plain flag-safe name.
// R198: expectedCalls is the estimate the confirm showed.
const StartBody = z
  .object({
    sessionId: z.string().regex(UUID_RE).transform((v) => v.toLowerCase()),
    model: z.string().regex(MODEL_PATTERN).optional(),
    confirm: z.boolean().optional(),
    expectedCalls: z.number().int().min(1).optional(),
  })
  .strict();

/** R310: codeVersion is the one of the preview the confirm showed. */
const ResumeBody = z.object({ codeVersion: z.string().regex(/^[0-9a-f]{64}$/) }).strict();

/** The session's file can vanish between listing and scanning. */
const isGone = (err: unknown): boolean => (err as NodeJS.ErrnoException | null)?.code === "ENOENT";

/** R104: never exposes sessionFile, pgids, the session snapshot or the raw output. */
export function toSummary(r: AnalysisRunRow): AnalysisRunSummary {
  return {
    id: r.id,
    workspaceId: r.workspaceId,
    sessionId: r.sessionId,
    status: r.status,
    codeBasis: r.codeBasis,
    warnings: r.warnings,
    analyzerVersion: r.analyzerVersion,
    model: r.model,
    batchSize: r.batchSize,
    concurrency: r.concurrency,
    totalCalls: r.totalCalls,
    completedCalls: r.completedCalls,
    toolCalls: r.toolCalls,
    failureCode: r.failureCode,
    failureDetail: r.failureDetail,
    verified: r.verified,
    flowCount: r.flowCount,
    startedAt: r.startedAt,
    finishedAt: r.finishedAt,
    durationMs: r.durationMs,
    resume: r.resume,
    resumedFrom: r.resumedFrom,
    resumedCalls: r.resumedCalls,
  };
}

const RESUME_STATUS = { analysis_not_found: 404, resume_unavailable: 409, server_stopping: 503 } as const;

const lengthOf = (v: unknown): number => (Array.isArray(v) ? v.length : 0);

/** `dropped`: how many texts of the explanations were left out. That line is made here and not stored (2-14 R463): a later job adds to it. */
export function toDetail(r: AnalysisRunRow, { explain, dropped }: { explain: RunExplaining | null; dropped: number }): AnalysisRunDetail {
  const out = r.output as { flows?: unknown; activities?: unknown; truncatedFields?: unknown } | null;
  return {
    ...toSummary(r),
    warnings: dropped === 0 ? r.warnings : [...r.warnings, `코드와 맞지 않거나 너무 긴 설명 ${dropped}개를 뺐습니다.`],
    claudePath: r.claudePath,
    claudeVersion: r.claudeVersion,
    codeState: r.codeState,
    stoppedPhase: r.stoppedPhase,
    summary:
      r.status === "completed" && out !== null && typeof out === "object" && r.sessionSnapshot !== null
        ? {
            flowCount: lengthOf(out.flows),
            activityCount: lengthOf(out.activities),
            fileEditCount: r.sessionSnapshot.fileEdits.length,
            truncatedFieldCount: lengthOf(out.truncatedFields),
          }
        : null,
    explain,
  };
}

/** R99, R103, R104. */
export function registerAnalysisRoutes(app: FastifyInstance, deps: AnalysisRouteDeps): void {
  const { db, runner, registry, log, settings, login } = deps;

  const guarded = guardedBy(log);

  app.get("/api/workspaces/:id/analyses", guarded(async (request, reply) => {
    const id = workspaceIdOf(request, reply);
    if (id === null) return reply;
    // An unknown workspace is a 404 even though its list would be empty.
    if (!registry.list().some((w) => w.id === id)) return reply.code(404).send({ error: "workspace_not_found" });
    const res: AnalysisListResponse = { analyses: runner.listSummariesByWorkspace(id) };
    return res;
  }));

  app.post("/api/workspaces/:id/analyses", bodyErrors, guarded(async (request, reply) => {
    const id = workspaceIdOf(request, reply);
    if (id === null) return reply;
    const body = StartBody.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: "invalid_body" });
    let r;
    try {
      r = await runner.start({ workspaceId: id, ...body.data });
    } catch (err) {
      if (isGone(err)) return reply.code(404).send({ error: "session_not_found" });
      throw err;
    }
    if (r.ok) {
      const res: StartAnalysisResponse = { analysis: toSummary(r.run) };
      return reply.code(202).send(res);
    }
    switch (r.error) {
      case "workspace_not_found":
      case "session_not_found":
        return reply.code(404).send({ error: r.error });
      case "analysis_running":
        return reply.code(409).send({ error: r.error, activeRunId: r.activeRunId, activeKind: r.activeKind });
      case "confirmation_required":
        return reply.code(409).send({ error: r.error, estimate: r.estimate });
      case "server_stopping":
        return reply.code(503).send({ error: r.error });
    }
  }));

  // R199: the estimate for a session, no run row; model is the stored setting a start would use (R200).
  app.get("/api/workspaces/:id/sessions/:sessionId/estimate", guarded(async (request, reply) => {
    const id = workspaceIdOf(request, reply);
    if (id === null) return reply;
    const sessionId = uuidOf(request, reply, "sessionId");
    if (sessionId === null) return reply;
    const signedIn = login(); // R316: asked while the session is read
    let r;
    try {
      r = await runner.estimate(id, sessionId);
    } catch (err) {
      if (isGone(err)) return reply.code(404).send({ error: "session_not_found" });
      throw err;
    }
    if (!r.ok) return reply.code(r.error === "server_stopping" ? 503 : 404).send({ error: r.error });
    const res: AnalysisEstimateResponse = { estimate: r.estimate, model: settings.model(), login: await signedIn };
    return res;
  }));

  app.get("/api/analyses/:id", guarded(async (request, reply) => {
    const id = uuidOf(request, reply);
    if (id === null) return reply;
    const row = runner.get(id);
    if (!row) return reply.code(404).send({ error: "analysis_not_found" });
    const res: AnalysisDetailResponse = { analysis: toDetail(row, { explain: runExplaining(db, id), dropped: countDropped(db, id) }) };
    return res;
  }));

  // R308: what going on from an ended run would do; writes nothing.
  app.get("/api/analyses/:id/resume", guarded(async (request, reply) => {
    const id = uuidOf(request, reply);
    if (id === null) return reply;
    const signedIn = login();
    const r = await runner.previewResume(id);
    if (!r.ok) return reply.code(RESUME_STATUS[r.error]).send({ error: r.error });
    const res: ResumePreviewResponse = { resume: r.preview, login: await signedIn };
    return res;
  }));

  // R310.
  app.post("/api/analyses/:id/resume", bodyErrors, guarded(async (request, reply) => {
    const id = uuidOf(request, reply);
    if (id === null) return reply;
    const body = ResumeBody.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: "invalid_body" });
    const r = await runner.resume(id, body.data.codeVersion);
    if (r.ok) {
      const res: StartAnalysisResponse = { analysis: toSummary(r.run) };
      return reply.code(202).send(res);
    }
    switch (r.error) {
      case "analysis_running":
        return reply.code(409).send({ error: r.error, activeRunId: r.activeRunId, activeKind: r.activeKind });
      case "resume_changed":
        return reply.code(409).send({ error: r.error, resume: r.preview });
      default:
        return reply.code(RESUME_STATUS[r.error]).send({ error: r.error });
    }
  }));

  app.post("/api/analyses/:id/cancel", bodyErrors, guarded(async (request, reply) => {
    const id = uuidOf(request, reply);
    if (id === null) return reply;
    const r = await runner.cancel(id);
    if (!r.ok) return reply.code(r.error === "analysis_not_found" ? 404 : 409).send({ error: r.error });
    const res: CancelAnalysisResponse = { analysis: toSummary(r.run) };
    return res;
  }));
}
