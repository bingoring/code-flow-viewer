import { stat } from "node:fs/promises";
import type { DatabaseSync } from "node:sqlite";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { CodeStatusFile, CodeStatusResponse, FlowGraphResponse, FlowListResponse, SessionViewResponse } from "../../shared/api";
import { computeStepVerdicts } from "../../shared/flowVerdicts";
import { errorCode } from "../cli/errors";
import { buildSessionView } from "../flow/sessionView";
import { getAnalysisRun } from "../store/analysisStore";
import { listFlowsByRun, listFlowsBySession, loadFlowFiles, loadFlowGraph } from "../store/mapStore";
import { getWorkspace, listRepos } from "../store/workspaceStore";
import { blobSha1File } from "../verify/codeReader";
import { resolveInCopy } from "../verify/sanitize";

export interface FlowRouteDeps {
  db: DatabaseSync;
  log: (line: string) => void;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const WORKSPACE_ID = /^[1-9][0-9]{0,15}$/;
const FLOW_ID = /^[1-9][0-9]{0,15}$/;
/** R126: at most this many files are hashed at once. */
const HASH_CONCURRENCY = 8;

async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}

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

/** R126: compares the stored blob hash with the file's hash now. Streams; never opens anything but a regular file. */
async function currentState(copyRoot: string, relPath: string, stored: string | null): Promise<Current> {
  const abs = await resolveInCopy(copyRoot, relPath);
  if (abs === null) return "missing";
  try {
    // stat first: a FIFO or device is "not a regular file" without ever being opened.
    if (!(await stat(abs)).isFile()) return "missing";
    const now = await blobSha1File(abs);
    return now === stored ? "same" : "changed";
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    return code === "ENOENT" || code === "ENOTDIR" || code === "EISDIR" ? "missing" : "unknown";
  }
}

/** R125, R126, R134. */
export function registerFlowRoutes(app: FastifyInstance, deps: FlowRouteDeps): void {
  const { db, log } = deps;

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

  app.get("/api/flows/:flowId/code-status", guarded(async (request, reply) => {
    const flowId = flowIdOf(request);
    const stored = flowId === null ? null : loadFlowFiles(db, flowId);
    if (stored === null) return reply.code(404).send({ error: "flow_not_found" });
    const run = getAnalysisRun(db, stored.runId);
    if (!run) return reply.code(404).send({ error: "flow_not_found" });

    const registered = new Map(listRepos(db, run.workspaceId).map((r) => [r.key, r.defaultCopyPath]));
    const runCopies = new Map((run.codeState?.repos ?? []).map((r) => [r.repoKey, r]));

    // Per repo: the copy to compare with. The run's own copy only when it was not a temporary worktree and still exists.
    const copyOf = new Map<string, { root: string; isDefault: boolean } | null>();
    for (const repoKey of new Set(stored.files.map((f) => f.repoKey))) {
      const defaultCopy = registered.get(repoKey);
      if (defaultCopy === undefined) {
        copyOf.set(repoKey, null); // no longer registered in the workspace
        continue;
      }
      const own = runCopies.get(repoKey);
      if (own !== undefined && !own.usedTempWorktree && (await isDirectory(own.copyPath))) {
        copyOf.set(repoKey, { root: own.copyPath, isDefault: false });
      } else if (await isDirectory(defaultCopy)) {
        copyOf.set(repoKey, { root: defaultCopy, isDefault: defaultCopy !== own?.copyPath });
      } else {
        copyOf.set(repoKey, null);
      }
    }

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
