import type { FastifyError, FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import type { DeleteWorkspaceResponse, RegisterWorkspaceResponse, SessionListResponse, SessionSummary, Workspace, WorkspaceListResponse, WorkspaceReposResponse, WorkspaceScanResponse } from "../../shared/api";
import { errorCode } from "../cli/errors";
import type { AnalysisRunner } from "../analysis/runner";
import { RegistryStoppedError, ScanTimeoutError, type WorkspaceRegistry } from "../workspaces/registry";

export interface WorkspaceRouteDeps {
  registry: WorkspaceRegistry;
  log: (line: string) => void;
  /** R201, R210: what the runner is busy with, and the run id for the analysis_running answer. */
  runner: Pick<AnalysisRunner, "busyWith" | "activeRun">;
  sessions: (workspace: Workspace) => Promise<{ sessions: SessionSummary[]; skippedFiles: number }>;
}

const RegisterBody = z.object({ path: z.string() }).strict();
const DeleteBody = z.object({ expectedAnalyses: z.number().int().min(0) }).strict();
const DefaultCopyBody = z.object({ repoKey: z.string().min(1).max(512), path: z.string().min(1).max(4096).nullable() }).strict();
const ID = /^[1-9][0-9]{0,15}$/;

// R77: a JSON body that cannot be parsed, or is empty, is a wrong body too. Only these two parser
// errors are answered here; every other error goes on to the app's error handler, so the 2-1
// routes that share it keep their responses.
const BODY_PARSE_ERRORS = new Set(["FST_ERR_CTP_INVALID_JSON_BODY", "FST_ERR_CTP_EMPTY_JSON_BODY"]);
const bodyErrors = {
  errorHandler: (error: FastifyError, _request: FastifyRequest, reply: FastifyReply) => {
    if (BODY_PARSE_ERRORS.has(error.code)) return reply.code(400).send({ error: "invalid_body" });
    throw error;
  },
};

/** R77, R78. */
export function registerWorkspaceRoutes(app: FastifyInstance, deps: WorkspaceRouteDeps): void {
  const { registry, log, sessions, runner } = deps;

  // R78: an unexpected error is a fixed 500; the log has only the path and the error code.
  const guarded =
    (fn: (request: FastifyRequest, reply: FastifyReply) => Promise<unknown> | unknown) =>
    async (request: FastifyRequest, reply: FastifyReply) => {
      try {
        return await fn(request, reply);
      } catch (err) {
        // R225: a stopped registry is a 503; R226: a rescan out of time saved nothing.
        if (err instanceof RegistryStoppedError) return reply.code(503).send({ error: "server_stopping" });
        if (err instanceof ScanTimeoutError) return reply.code(503).send({ error: "scan_timeout" });
        log(`api error ${request.url.split("?")[0]} ${errorCode(err)}`);
        return reply.code(500).send({ error: "internal_error" });
      }
    };

  // Parses :id; sends the 400 itself when it is malformed.
  const idOf = (request: FastifyRequest, reply: FastifyReply): number | null => {
    const raw = (request.params as { id: string }).id;
    if (!ID.test(raw)) {
      void reply.code(400).send({ error: "invalid_id" });
      return null;
    }
    return Number(raw);
  };
  const notFound = (reply: FastifyReply) => reply.code(404).send({ error: "workspace_not_found" });

  app.get("/api/workspaces", guarded(async (): Promise<WorkspaceListResponse> => ({ workspaces: registry.list() })));

  app.post("/api/workspaces", bodyErrors, guarded(async (request, reply) => {
    const body = RegisterBody.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: "invalid_body" });
    const r = await registry.register(body.data.path);
    if (!r.ok) {
      return reply.code(r.status).send(r.conflictId === undefined ? { error: r.error } : { error: r.error, conflictId: r.conflictId });
    }
    const res: RegisterWorkspaceResponse = { workspace: r.workspace, scan: r.scan };
    return reply.code(201).send(res);
  }));

  app.post("/api/workspaces/:id/scan", bodyErrors, guarded(async (request, reply) => {
    const id = idOf(request, reply);
    if (id === null) return reply;
    const scan = await registry.scan(id);
    if (!scan) return notFound(reply);
    const res: WorkspaceScanResponse = { scan };
    return res;
  }));

  app.get("/api/workspaces/:id/repos", guarded(async (request, reply) => {
    const id = idOf(request, reply);
    if (id === null) return reply;
    const repos = registry.repos(id);
    if (!repos) return notFound(reply);
    const res: WorkspaceReposResponse = { repos };
    return res;
  }));

  // R64: the summaries without `file`, and the number of skipped files.
  app.get("/api/workspaces/:id/sessions", guarded(async (request, reply) => {
    const id = idOf(request, reply);
    if (id === null) return reply;
    const ws = registry.list().find((w) => w.id === id);
    if (!ws) return notFound(reply);
    const { sessions: found, skippedFiles } = await sessions(ws);
    const res: SessionListResponse = { sessions: found.map(({ file: _file, ...rest }) => rest), skippedFiles };
    return res;
  }));

  // R210: the body is the count the confirm showed; the registry checks and deletes with no await in between.
  app.delete("/api/workspaces/:id", bodyErrors, guarded(async (request, reply) => {
    const id = idOf(request, reply);
    if (id === null) return reply;
    const body = DeleteBody.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: "invalid_body" });
    const r = registry.remove(id, body.data.expectedAnalyses, (wid) => runner.busyWith(wid));
    if (r.ok) {
      const res: DeleteWorkspaceResponse = { deleted: r.deleted };
      return res;
    }
    if (r.error === "analyses_changed") return reply.code(409).send({ error: r.error, analyses: r.analyses, flows: r.flows });
    // The registry cannot know the run id (R210).
    if (r.error === "analysis_running") return reply.code(409).send({ error: r.error, activeRunId: runner.activeRun()?.runId ?? null });
    return reply.code(r.status).send({ error: r.error });
  }));

  // R212
  app.post("/api/workspaces/:id/default-copy", bodyErrors, guarded(async (request, reply) => {
    const id = idOf(request, reply);
    if (id === null) return reply;
    const body = DefaultCopyBody.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: "invalid_body" });
    const r = registry.setDefaultCopy(id, body.data.repoKey, body.data.path, (wid) => runner.busyWith(wid));
    if (!r.ok) return reply.code(r.status).send({ error: r.error });
    const res: WorkspaceReposResponse = { repos: r.repos };
    return res;
  }));
}
