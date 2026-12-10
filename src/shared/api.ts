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
