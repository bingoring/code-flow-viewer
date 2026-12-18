import type { FastifyError, FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import type {
  AnalysisDetailResponse,
  AnalysisListResponse,
  AnalysisRunDetail,
  AnalysisEstimateResponse,
  AnalysisRunSummary,
  CancelAnalysisResponse,
  StartAnalysisResponse,
} from "../../shared/api";
import type { AnalysisRunner } from "../analysis/runner";
import { errorCode } from "../cli/errors";
import type { AnalysisRunRow } from "../store/analysisStore";
import { RegistryStoppedError, type WorkspaceRegistry } from "../workspaces/registry";

export interface AnalysisRouteDeps {
  runner: AnalysisRunner;
  registry: WorkspaceRegistry;
  log: (line: string) => void;
  /** R199: the stored model setting the estimate reports. */
  settings: { model: () => string | null };
}

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const UUID_RE = new RegExp(`^${UUID}$`, "i");
const WORKSPACE_ID = /^[1-9][0-9]{0,15}$/;
export const MODEL = /^[A-Za-z0-9._:/][A-Za-z0-9._:/-]{0,127}$/;

// R104: strict body; sessionId is a UUID (lowercased, as session ids are stored) and model is a plain flag-safe name.
// R198: expectedCalls is the estimate the confirm showed.
const StartBody = z
  .object({
    sessionId: z.string().regex(UUID_RE).transform((v) => v.toLowerCase()),
    model: z.string().regex(MODEL).optional(),
    confirm: z.boolean().optional(),
    expectedCalls: z.number().int().min(1).optional(),
  })
  .strict();

// Same two parser errors as the workspace routes (2-2 R77); others go to the app's error handler.
const BODY_PARSE_ERRORS = new Set(["FST_ERR_CTP_INVALID_JSON_BODY", "FST_ERR_CTP_EMPTY_JSON_BODY"]);
const bodyErrors = {
  errorHandler: (error: FastifyError, _request: FastifyRequest, reply: FastifyReply) => {
    if (BODY_PARSE_ERRORS.has(error.code)) return reply.code(400).send({ error: "invalid_body" });
    throw error;
  },
};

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
  };
}

const lengthOf = (v: unknown): number => (Array.isArray(v) ? v.length : 0);

export function toDetail(r: AnalysisRunRow): AnalysisRunDetail {
  const out = r.output as { flows?: unknown; activities?: unknown; truncatedFields?: unknown } | null;
  return {
    ...toSummary(r),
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
  };
}

/** R99, R103, R104. */
export function registerAnalysisRoutes(app: FastifyInstance, deps: AnalysisRouteDeps): void {
  const { runner, registry, log, settings } = deps;

  // R104 + 2-2 R78: an unexpected error is a fixed 500; the log has only the path and the error code.
  const guarded =
    (fn: (request: FastifyRequest, reply: FastifyReply) => Promise<unknown> | unknown) =>
    async (request: FastifyRequest, reply: FastifyReply) => {
      try {
        return await fn(request, reply);
      } catch (err) {
        log(`api error ${request.url.split("?")[0]} ${errorCode(err)}`);
        return reply.code(500).send({ error: "internal_error" });
      }
    };

  const workspaceIdOf = (request: FastifyRequest, reply: FastifyReply): number | null => {
    const raw = (request.params as { id: string }).id;
    if (!WORKSPACE_ID.test(raw)) {
      void reply.code(400).send({ error: "invalid_id" });
      return null;
    }
    return Number(raw);
  };
  const analysisIdOf = (request: FastifyRequest, reply: FastifyReply): string | null => {
    const raw = (request.params as { id: string }).id;
    if (!UUID_RE.test(raw)) {
      void reply.code(400).send({ error: "invalid_id" });
      return null;
    }
    // Run ids are stored lowercase (randomUUID).
    return raw.toLowerCase();
  };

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
      // The session file can vanish between listing and scanning.
      if ((err as NodeJS.ErrnoException | null)?.code === "ENOENT") return reply.code(404).send({ error: "session_not_found" });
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
        return reply.code(409).send({ error: r.error, activeRunId: r.activeRunId });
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
    const rawSession = (request.params as { sessionId: string }).sessionId;
    if (!UUID_RE.test(rawSession)) return reply.code(400).send({ error: "invalid_id" });
    let r;
    try {
      r = await runner.estimate(id, rawSession.toLowerCase());
    } catch (err) {
      if (err instanceof RegistryStoppedError) return reply.code(503).send({ error: "server_stopping" });
      if ((err as NodeJS.ErrnoException | null)?.code === "ENOENT") return reply.code(404).send({ error: "session_not_found" });
      throw err;
    }
    if (!r.ok) return reply.code(r.error === "server_stopping" ? 503 : 404).send({ error: r.error });
    const res: AnalysisEstimateResponse = { estimate: r.estimate, model: settings.model() };
    return res;
  }));

  app.get("/api/analyses/:id", guarded(async (request, reply) => {
    const id = analysisIdOf(request, reply);
    if (id === null) return reply;
    const row = runner.get(id);
    if (!row) return reply.code(404).send({ error: "analysis_not_found" });
    const res: AnalysisDetailResponse = { analysis: toDetail(row) };
    return res;
  }));

  app.post("/api/analyses/:id/cancel", bodyErrors, guarded(async (request, reply) => {
    const id = analysisIdOf(request, reply);
    if (id === null) return reply;
    const r = await runner.cancel(id);
    if (!r.ok) return reply.code(r.error === "analysis_not_found" ? 404 : 409).send({ error: r.error });
    const res: CancelAnalysisResponse = { analysis: toSummary(r.run) };
    return res;
  }));
}
