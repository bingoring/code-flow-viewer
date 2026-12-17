import type { DatabaseSync } from "node:sqlite";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { CodeSnippetResponse, CodeStatusFile, CodeStatusResponse, FlowGraphResponse, FlowListResponse, SessionViewResponse } from "../../shared/api";
import { computeStepVerdicts } from "../../shared/flowVerdicts";
import { errorCode } from "../cli/errors";
import { chooseCopies } from "../flow/copies";
import { buildSessionView } from "../flow/sessionView";
import { readNow, readSnippet } from "../flow/snippet";
import { getAnalysisRun, loadRunCopies } from "../store/analysisStore";
import { listFlowsByRun, listFlowsBySession, loadFlowFiles, loadFlowGraph } from "../store/mapStore";
import { getWorkspace } from "../store/workspaceStore";

export interface FlowRouteDeps {
  db: DatabaseSync;
  log: (line: string) => void;
  env: NodeJS.ProcessEnv; // for git; passed in by the entry point (R43)
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const WORKSPACE_ID = /^[1-9][0-9]{0,15}$/;
const FLOW_ID = /^[1-9][0-9]{0,15}$/;
/** A line number, 1 or more; always a safe integer. */
const LINE_NUMBER = /^[1-9][0-9]{0,14}$/;
/** R138: at most this many lines per request. */
const MAX_SNIPPET_LINES = 400;
/** R126: at most this many files are hashed at once. */
const HASH_CONCURRENCY = 8;

/** Runs fn over items with at most `limit` in flight; results keep the input order. */
export async function mapLimited<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const worker = async (): Promise<void> => {
    for (let i = next++; i < items.length; i = next++) out[i] = await fn(items[i]!);
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

type Current = "same" | "changed" | "missing" | "unknown";

/** R126: compares the stored blob hash with the file's hash now. */
async function currentState(copyRoot: string, relPath: string, stored: string | null): Promise<Current> {
  const now = await readNow(copyRoot, relPath);
  if (now === "missing") return "missing";
  if (now === "unreadable") return "unknown";
  return now.sha1 === stored ? "same" : "changed";
}

/** R136: the four arguments, each given once, with a range of 1 to 400 lines; null when any of that is not so. */
function snippetQuery(query: unknown): { repo: string; path: string; from: number; to: number } | null {
  const { repo, path, from, to } = query as Record<string, unknown>; // an argument that comes twice is an array
  if (typeof repo !== "string" || typeof path !== "string" || typeof from !== "string" || typeof to !== "string") return null;
  if (!LINE_NUMBER.test(from) || !LINE_NUMBER.test(to)) return null;
  const range = { from: Number(from), to: Number(to) };
  return range.from <= range.to && range.to - range.from < MAX_SNIPPET_LINES ? { repo, path, ...range } : null;
}

/** R125, R126, R134, R136. */
export function registerFlowRoutes(app: FastifyInstance, deps: FlowRouteDeps): void {
  const { db, log, env } = deps;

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

  // A flow id that is not a positive integer is just an unknown flow.
  const flowIdOf = (request: FastifyRequest): number | null => {
    const raw = (request.params as { flowId: string }).flowId;
    return FLOW_ID.test(raw) ? Number(raw) : null;
  };

  app.get("/api/analyses/:id/flows", guarded(async (request, reply) => {
    const raw = (request.params as { id: string }).id;
    if (!UUID_RE.test(raw)) return reply.code(400).send({ error: "invalid_id" });
    const id = raw.toLowerCase();
    const run = getAnalysisRun(db, id);
    if (!run) return reply.code(404).send({ error: "analysis_not_found" });
    // A run that was not verified has no flows, whatever its status.
    const res: FlowListResponse = { flows: run.verified ? listFlowsByRun(db, id) : [] };
    return res;
  }));

  app.get("/api/workspaces/:id/sessions/:sessionId/flows", guarded(async (request, reply) => {
    const { id: rawId, sessionId } = request.params as { id: string; sessionId: string };
    if (!WORKSPACE_ID.test(rawId)) return reply.code(400).send({ error: "invalid_id" });
    const workspaceId = Number(rawId);
    if (!getWorkspace(db, workspaceId)) return reply.code(404).send({ error: "workspace_not_found" });
    const res: FlowListResponse = { flows: listFlowsBySession(db, workspaceId, sessionId.toLowerCase()) };
    return res;
  }));

  app.get("/api/flows/:flowId", guarded(async (request, reply) => {
    const flowId = flowIdOf(request);
    const flow = flowId === null ? null : loadFlowGraph(db, flowId);
    if (flow === null) return reply.code(404).send({ error: "flow_not_found" });
    const res: FlowGraphResponse = { flow, verdicts: computeStepVerdicts(flow) };
    return res;
  }));

  app.get("/api/flows/:flowId/session-view", guarded(async (request, reply) => {
    const flowId = flowIdOf(request);
    const flow = flowId === null ? null : loadFlowGraph(db, flowId);
    const run = flow === null ? null : getAnalysisRun(db, flow.runId);
    if (flow === null || run === null) return reply.code(404).send({ error: "flow_not_found" });
    const res: SessionViewResponse = buildSessionView(flow, run.sessionSnapshot, run.codeState?.repos ?? []);
    return res;
  }));

  app.get("/api/flows/:flowId/code", guarded(async (request, reply) => {
    const flowId = flowIdOf(request);
    const stored = flowId === null ? null : loadFlowFiles(db, flowId);
    const run = stored === null ? null : loadRunCopies(db, stored.runId);
    if (stored === null || run === null) return reply.code(404).send({ error: "flow_not_found" });
    const query = snippetQuery(request.query);
    if (query === null) return reply.code(400).send({ error: "invalid_range" });
    // The asked repo and path only pick one of the flow's own files; everything below uses the stored row.
    const file = stored.files.find((f) => f.repoKey === query.repo && f.path === query.path);
    if (file === undefined) return reply.code(404).send({ error: "file_not_in_flow" });

    const copy = (await chooseCopies(db, run, [file.repoKey])).get(file.repoKey) ?? null;
    if (copy === null) {
      const res: CodeSnippetResponse = { repoKey: file.repoKey, path: file.path, content: "unavailable", reason: "repo_missing" };
      return res;
    }
    const baseCopyPath = run.repos.find((r) => r.repoKey === file.repoKey)?.baseCopyPath ?? null;
    return readSnippet({ copyRoot: copy.root, baseCopyPath, file, from: query.from, to: query.to, env });
  }));

  app.get("/api/flows/:flowId/code-status", guarded(async (request, reply) => {
    const flowId = flowIdOf(request);
    const stored = flowId === null ? null : loadFlowFiles(db, flowId);
    if (stored === null) return reply.code(404).send({ error: "flow_not_found" });
    const run = loadRunCopies(db, stored.runId);
    if (!run) return reply.code(404).send({ error: "flow_not_found" });

    const copyOf = await chooseCopies(db, run, stored.files.map((f) => f.repoKey));

    let comparedWithDefault = false;
    const files = await mapLimited(stored.files, HASH_CONCURRENCY, async (f): Promise<CodeStatusFile> => {
      const out = (state: CodeStatusFile["state"]): CodeStatusFile => ({ repoKey: f.repoKey, path: f.path, state });
      const copy = copyOf.get(f.repoKey) ?? null;
      if (copy === null) return out("repo_missing");
      if (f.state === "missing") return out("missing");
      if (f.state === "unreadable") return out("unknown");
      if (copy.isDefault) comparedWithDefault = true;
      return out(await currentState(copy.root, f.path, f.blobSha1));
    });
    const res: CodeStatusResponse = { comparedWithDefault, files };
    return res;
  }));
}
