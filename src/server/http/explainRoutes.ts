import type { DatabaseSync } from "node:sqlite";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import type { AnalyzerLogin, ExplainEstimateResponse, FlowExplanationsResponse, StartExplanationsResponse } from "../../shared/api";
import type { Explainer } from "../explain/explainer";
import { loadRunCopies } from "../store/analysisStore";
import { countExplained, getExplainJob, listExplanations, runOfFlow } from "../store/explainStore";
import { bodyErrors, guardedBy, ROW_ID, uuidOf } from "./routeHelpers";

export interface ExplainRouteDeps {
  db: DatabaseSync;
  explainer: Pick<Explainer, "estimate" | "start" | "stop">;
  /** R316: whether the analyzer is signed in; never rejects. */
  login: () => Promise<AnalyzerLogin>;
  log: (line: string) => void;
}

const StartBody = z.object({ expectedCalls: z.number().int().min(1) }).strict();

/** R474~R477. */
export function registerExplainRoutes(app: FastifyInstance, deps: ExplainRouteDeps): void {
  const { db, explainer, login, log } = deps;
  const guarded = guardedBy(log);

  // A flow id that is not a positive integer is just an unknown flow.
  const flowIdOf = (request: FastifyRequest): number | null => {
    const raw = (request.params as { flowId: string }).flowId;
    return ROW_ID.test(raw) ? Number(raw) : null;
  };

  app.get("/api/flows/:flowId/explanations", guarded((request, reply) => {
    const flowId = flowIdOf(request);
    const run = flowId === null ? null : runOfFlow(db, flowId);
    if (flowId === null || run === null) return reply.code(404).send({ error: "flow_not_found" });
    const { runId } = run;
    const job = getExplainJob(db, runId);
    const res: FlowExplanationsResponse = {
      explanations: listExplanations(db, flowId),
      steps: countExplained(db, runId, flowId),
      job: job && { status: job.status, covers: job.flowId === null || job.flowId === flowId, failureCode: job.failureCode },
    };
    return res;
  }));

  app.get("/api/flows/:flowId/explanations/estimate", guarded(async (request, reply) => {
    const flowId = flowIdOf(request);
    if (flowId === null) return reply.code(404).send({ error: "flow_not_found" });
    const signedIn = login(); // asked while the files are read
    const r = await explainer.estimate(flowId);
    if (!r.ok) return reply.code(r.error === "server_stopping" ? 503 : 404).send({ error: r.error });
    const res: ExplainEstimateResponse = { estimate: r.estimate, login: await signedIn };
    return res;
  }));

  app.post("/api/flows/:flowId/explanations", bodyErrors, guarded(async (request, reply) => {
    const flowId = flowIdOf(request);
    if (flowId === null) return reply.code(404).send({ error: "flow_not_found" });
    const body = StartBody.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: "invalid_body" });
    const r = await explainer.start(flowId, body.data.expectedCalls);
    if (r.ok) {
      const res: StartExplanationsResponse = { runId: r.runId };
      return reply.code(202).send(res);
    }
    switch (r.error) {
      case "flow_not_found":
        return reply.code(404).send({ error: r.error });
      case "analysis_running":
        return reply.code(409).send({ error: r.error, activeRunId: r.activeRunId, activeKind: r.activeKind });
      case "confirmation_required":
        return reply.code(409).send({ error: r.error, estimate: r.estimate });
      case "nothing_to_explain":
        return reply.code(409).send({ error: r.error });
      case "server_stopping":
        return reply.code(503).send({ error: r.error });
    }
  }));

  // R477: a path of its own. A cancel of the analysis that comes just as it ends must not reach the explaining.
  app.post("/api/analyses/:id/explanations/cancel", bodyErrors, guarded(async (request, reply) => {
    const id = uuidOf(request, reply);
    if (id === null) return reply;
    if (await explainer.stop(id)) return {};
    return loadRunCopies(db, id) === null ? reply.code(404).send({ error: "analysis_not_found" }) : reply.code(409).send({ error: "explain_not_running" });
  }));
}
