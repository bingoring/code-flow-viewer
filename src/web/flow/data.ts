import type {
  AnalysisDetailResponse,
  CodeSnippetResponse,
  CodeStatusResponse,
  FlowGraphResponse,
  FlowListItem,
  FlowListResponse,
  SessionViewResponse,
} from "../../shared/api";
import type { getJson, JsonOutcome } from "../api";

type Get = typeof getJson;

export type FlowLoad =
  | { kind: "no_session" | "not_found" | "error" }
  | {
      kind: "ok";
      graph: FlowGraphResponse;
      /** The flow is drawn without it when it could not be read (W1 step 3). */
      run: JsonOutcome<AnalysisDetailResponse>;
      /**
       * These never reject and never hold the drawing back (R130). After an abort they resolve as "error" (null for
       * latest); openFlow drops those.
       */
      codeStatus: Promise<JsonOutcome<CodeStatusResponse>>;
      sessionView: Promise<JsonOutcome<SessionViewResponse>>;
      /** The latest flows of the session of a superseded flow; null when not asked for or not readable (R132). */
      latest: Promise<FlowListItem[] | null>;
    };

const readRun = (get: Get, { flow }: FlowGraphResponse, signal?: AbortSignal) => get<AnalysisDetailResponse>(`/api/analyses/${encodeURIComponent(flow.runId)}`, signal);
const readCodeStatus = (get: Get, flowId: number, signal?: AbortSignal) => get<CodeStatusResponse>(`/api/flows/${flowId}/code-status`, signal);
const readSessionView = (get: Get, flowId: number, signal?: AbortSignal) => get<SessionViewResponse>(`/api/flows/${flowId}/session-view`, signal);

/** R132: only a superseded flow asks for them, and only its run says where they are. */
function readLatest(get: Get, { flow }: FlowGraphResponse, run: JsonOutcome<AnalysisDetailResponse>, signal?: AbortSignal): Promise<FlowListItem[] | null> {
  return flow.status === "superseded" && run.kind === "ok" ? loadLatestFlows(get, run.value.analysis, signal) : Promise.resolve(null);
}

/** W1 steps 2, 3, 5, 6: the flow first, then its run, with code-status and session-view started beside it. */
export async function loadFlow(get: Get, flowId: number, signal?: AbortSignal): Promise<FlowLoad> {
  const flow = await get<FlowGraphResponse>(`/api/flows/${flowId}`, signal);
  if (flow.kind !== "ok") return { kind: flow.kind };
  const graph = flow.value;
  const codeStatus = readCodeStatus(get, flowId, signal);
  const sessionView = readSessionView(get, flowId, signal);
  const run = await readRun(get, graph, signal);
  return { kind: "ok", graph, run, codeStatus, sessionView, latest: readLatest(get, graph, run, signal) };
}

/** What is read beside the flow (R130); null until it is there, and while it is read again. */
export interface FlowExtras {
  /** Comes with the flow. */
  run: JsonOutcome<AnalysisDetailResponse> | null;
  codeStatus: JsonOutcome<CodeStatusResponse> | null;
  sessionView: JsonOutcome<SessionViewResponse> | null;
  /** Also null when not asked for or not readable (R132). */
  latest: FlowListItem[] | null;
}

export const NO_EXTRAS: FlowExtras = { run: null, codeStatus: null, sessionView: null, latest: null };

/** What can be read again alone, without the flow. */
export type FlowPart = "run" | "codeStatus" | "sessionView";

export interface FlowReader {
  /** Reads a part again, and only that. It counts as not come yet until the answer is there. Nothing before the flow has come or after close. */
  retry(part: FlowPart): void;
  /** Aborts what is still being read. Nothing is handed on afterwards. */
  close(): void;
}

/** Reads a flow and hands on the result and then, one by one, what comes after it. */
export function openFlow(get: Get, flowId: number, on: { onLoad: (load: FlowLoad) => void; onExtras: (extras: Partial<FlowExtras>) => void }): FlowReader {
  const abort = new AbortController();
  const { signal } = abort;
  /** An aborted request resolves as a failure, so what comes after the abort is dropped. */
  const follow = <T>(promise: Promise<T>, use: (value: T) => void): void => {
    void promise.then((value) => {
      if (!signal.aborted) use(value);
    });
  };

  const reads = { run: 0, codeStatus: 0, sessionView: 0 };
  /** Of several reads of a part only the newest counts. */
  const followPart = <T>(part: FlowPart, promise: Promise<T>, use: (value: T) => void): void => {
    const read = ++reads[part];
    follow(promise, (value) => {
      if (read === reads[part]) use(value);
    });
  };

  let graph: FlowGraphResponse | null = null;
  follow(loadFlow(get, flowId, signal), (load) => {
    on.onLoad(load);
    if (load.kind !== "ok") return;
    graph = load.graph;
    // In the same step as the flow, so that the lanes are drawn with their names.
    on.onExtras({ run: load.run });
    followPart("codeStatus", load.codeStatus, (codeStatus) => on.onExtras({ codeStatus }));
    followPart("sessionView", load.sessionView, (sessionView) => on.onExtras({ sessionView }));
    follow(load.latest, (latest) => on.onExtras({ latest }));
  });
  return {
    retry(part) {
      const loaded = graph;
      if (signal.aborted || loaded === null) return;
      on.onExtras({ [part]: null });
      if (part === "codeStatus") followPart(part, readCodeStatus(get, flowId, signal), (codeStatus) => on.onExtras({ codeStatus }));
      if (part === "sessionView") followPart(part, readSessionView(get, flowId, signal), (sessionView) => on.onExtras({ sessionView }));
      if (part === "run") {
        followPart(part, readRun(get, loaded, signal), (run) => {
          on.onExtras({ run });
          follow(readLatest(get, loaded, run, signal), (latest) => on.onExtras({ latest }));
        });
      }
    },
    close: () => abort.abort(),
  };
}

/** Reads the lines from..to, at most 400 (R136), of a file of the flow. */
export type ReadSnippet = (lines: { repoKey: string; path: string; from: number; to: number }) => Promise<JsonOutcome<CodeSnippetResponse>>;

/** W2 step 4: reads code for one flow on the screen and keeps the answers, so that a step opened again is there at once. Only analyzed content is kept: the file as it is now and what could not be read can be different the next time. */
export function snippetReader(get: Get, flowId: number): ReadSnippet {
  const kept = new Map<string, ReturnType<ReadSnippet>>();
  return ({ repoKey, path, from, to }) => {
    const query = new URLSearchParams({ repo: repoKey, path, from: String(from), to: String(to) });
    const url = `/api/flows/${flowId}/code?${query}`;
    let answer = kept.get(url);
    if (!answer) {
      kept.set(url, (answer = get<CodeSnippetResponse>(url)));
      void answer.then((a) => {
        if (a.kind !== "ok" || a.value.content !== "analyzed") kept.delete(url);
      });
    }
    return answer;
  };
}

/** R132: the flows of a session that are not superseded. Null when the request fails. */
export async function loadLatestFlows(
  get: Get,
  run: { workspaceId: number; sessionId: string },
  signal?: AbortSignal,
): Promise<FlowListItem[] | null> {
  const r = await get<FlowListResponse>(`/api/workspaces/${run.workspaceId}/sessions/${encodeURIComponent(run.sessionId)}/flows`, signal);
  return r.kind === "ok" ? r.value.flows.filter((f) => f.status === "latest") : null;
}
