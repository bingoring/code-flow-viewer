// Invented sessions, runs and workspaces for the session list tests (2-6). No real repo, path or session id.
import type { AnalysisRunDetail, AnalysisRunStatus, AnalysisRunSummary, SessionListResponse, WorkspaceListItem } from "../../src/shared/api";
import type { SessionItem } from "../../src/web/sessions/model";

type Session = SessionListResponse["sessions"][number];

/** A lowercase UUID whose last part is the number. */
export const uuid = (n: number, prefix = "5e55"): string => `${prefix}0000-0000-4000-8000-${String(n).padStart(12, "0")}`;

export const SHOP: WorkspaceListItem = {
  id: 1,
  root: "/home/dev/projects/shop",
  name: "shop",
  registeredAt: "2026-12-01T00:00:00.000Z",
  scannedAt: "2026-12-18T00:02:00.000Z",
  repoCount: 2,
  analysisCount: 3,
  flowCount: 4,
};

export const NOTES: WorkspaceListItem = {
  id: 2,
  root: "/home/dev/projects/notes-app",
  name: "notes-app",
  registeredAt: "2026-12-02T00:00:00.000Z",
  scannedAt: null,
  repoCount: 1,
  analysisCount: 0,
  flowCount: 0,
};

export function session(n: number, over: Partial<Session> = {}): Session {
  return {
    id: uuid(n),
    title: `세션 ${n}`,
    firstPrompt: `지시 ${n}`,
    startedAt: "2026-12-17T07:05:00.000Z",
    endedAt: "2026-12-17T07:40:00.000Z",
    cwds: ["/home/dev/projects/shop/api"],
    branches: ["main"],
    cliVersions: ["2.4.1"],
    instructionCount: 3,
    hasSubagents: false,
    sizeBytes: 1000,
    unknownRecords: 0,
    badLines: 0,
    ...over,
  };
}

export function run(n: number, sessionN: number, status: AnalysisRunStatus, over: Partial<AnalysisRunSummary> = {}): AnalysisRunSummary {
  const ended = status === "completed" || status === "failed" || status === "cancelled";
  return {
    id: uuid(n, "a0a0"),
    workspaceId: 1,
    sessionId: uuid(sessionN),
    status,
    codeBasis: null,
    warnings: [],
    analyzerVersion: "1",
    model: null,
    batchSize: 100,
    concurrency: 2,
    totalCalls: 0,
    completedCalls: 0,
    toolCalls: 0,
    failureCode: status === "failed" ? "usage_limit" : status === "cancelled" ? "cancelled" : null,
    failureDetail: null,
    verified: false,
    flowCount: 0,
    startedAt: "2026-12-17T08:00:00.000Z",
    finishedAt: ended ? "2026-12-17T08:10:00.000Z" : null,
    durationMs: ended ? 600_000 : null,
    resume: null,
    resumedFrom: null,
    resumedCalls: 0,
    ...over,
  };
}

/** A session of the merged list, with its runs given newest first. */
export function item(n: number, runs: AnalysisRunSummary[] = [], over: Partial<Session> = {}, ws: WorkspaceListItem = SHOP): SessionItem {
  return { ...session(n, over), workspace: { id: ws.id, name: ws.name, root: ws.root }, runs };
}

/** A run as GET /api/analyses/:id gives it (2-6 progress screen): run 7 of session 1 in SHOP, started 14:02 in Seoul. */
export function runDetail(status: AnalysisRunStatus, over: Partial<AnalysisRunDetail> = {}): AnalysisRunDetail {
  return {
    ...run(7, 1, status, { startedAt: "2026-12-18T05:02:00.000Z" }),
    claudePath: null,
    claudeVersion: "2.4.1",
    codeState: null,
    stoppedPhase: null,
    summary: null,
    explain: null,
    ...over,
  };
}
