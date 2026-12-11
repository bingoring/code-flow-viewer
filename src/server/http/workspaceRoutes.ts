import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import type { RegisterWorkspaceResponse, SessionListResponse, SessionSummary, Workspace, WorkspaceListResponse, WorkspaceReposResponse, WorkspaceScanResponse } from "../../shared/api";
import { errorCode } from "../cli/errors";
import type { WorkspaceRegistry } from "../workspaces/registry";

export interface WorkspaceRouteDeps {
  registry: WorkspaceRegistry;
  log: (line: string) => void;
  sessions: (workspace: Workspace) => Promise<{ sessions: SessionSummary[]; skippedFiles: number }>;
}

const RegisterBody = z.object({ path: z.string() }).strict();
const ID = /^[1-9][0-9]{0,15}$/;

/** R77, R78. */
export function registerWorkspaceRoutes(app: FastifyInstance, deps: WorkspaceRouteDeps): void {
  const { registry, log, sessions } = deps;

  // R78: an unexpected error is a fixed 500; the log has only the path and the error code.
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

  app.post("/api/workspaces", guarded(async (request, reply) => {
    const body = RegisterBody.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: "invalid_body" });
    const r = await registry.register(body.data.path);
    if (!r.ok) {
      return reply.code(r.status).send(r.conflictId === undefined ? { error: r.error } : { error: r.error, conflictId: r.conflictId });
    }
    const res: RegisterWorkspaceResponse = { workspace: r.workspace, scan: r.scan };
    return reply.code(201).send(res);
  }));

  app.post("/api/workspaces/:id/scan", guarded(async (request, reply) => {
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
}
