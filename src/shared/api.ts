import { z } from "zod";

// Allowed failure reasons of an analyzer call (architecture §4.5).
export const FailureCodeSchema = z.enum([
  "auth_failed",
  "usage_limit",
  "timeout",
  "schema_mismatch",
  "incomplete_output",
  "process_exit",
  "start_check_failed",
  "cancelled",
  "server_restart",
]);
export type FailureCode = z.infer<typeof FailureCodeSchema>;

export interface ProbeResult {
  startedAt: string;
  finishedAt: string;
  claudePath: string | null;
  claudeVersion: string | null;
  outcome: "ok" | FailureCode;
  detail: string | null;
  durationMs: number;
  toolCalls: number;
}

// Responses of the CLI routes (architecture §8).
export interface HealthResponse {
  app: "code-flow-viewer";
  version: string;
  instanceId: string;
  pid: number;
  port: number;
  startedAt: string;
  busy: boolean;
}

export interface OpenTokenResponse {
  url: string;
}

export interface StopResponse {
  stopping: true;
}

// Response of GET /api/status.
export interface StatusResponse {
  app: string;
  version: string;
  instanceId: string;
  startedAt: string;
  dataDir: string;
  schemaVersion: number;
  sessionStartEvents: number;
  probeRunning: boolean;
  lastProbe: ProbeResult | null;
}

// Workspaces and repos (2-2).
export interface Workspace {
  id: number;
  root: string;
  name: string;
  registeredAt: string;
  scannedAt: string | null;
}

export interface WorkspaceListItem extends Workspace {
  repoCount: number;
}

export interface ScanResult {
  repos: {
    key: string;
    displayName: string;
    defaultCopyPath: string;
    defaultCopyBy: "auto" | "owner";
    copies: { path: string; kind: "checkout" | "worktree"; branch: string | null }[];
  }[];
  skipped: { path: string; reason: "no_commits" | "not_toplevel" | "git_failed" }[];
  truncated: boolean;
}

export interface RegisterWorkspaceResponse {
  workspace: Workspace;
  scan: ScanResult;
}

export interface WorkspaceListResponse {
  workspaces: WorkspaceListItem[];
}

export interface WorkspaceScanResponse {
  scan: ScanResult;
}

export interface WorkspaceReposResponse {
  repos: ScanResult["repos"];
}

// Session list (2-2). One line of the session list, computed from a session file (R61).
export interface SessionSummary {
  id: string;
  file: string;
  title: string;
  firstPrompt: string;
  startedAt: string | null;
  endedAt: string | null;
  cwds: string[];
  branches: string[];
  cliVersions: string[];
  instructionCount: number;
  hasSubagents: boolean;
  sizeBytes: number;
  unknownRecords: number;
  badLines: number;
}

// GET /api/workspaces/:id/sessions (R64): the summaries without the file path.
export interface SessionListResponse {
  sessions: Omit<SessionSummary, "file">[];
  skippedFiles: number;
}
