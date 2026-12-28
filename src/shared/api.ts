import { z } from "zod";
import type { ActivityKind, EntryBasis, FlowCallOutput, LinkKey, LinkKind, NodeKind, TriggerKind } from "./analyzerSchema";
import type { StepVerdicts } from "./flowVerdicts";
import type { Verdict } from "./verdicts";

export type { StepVerdicts };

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
  "code_changed",
]);
export type FailureCode = z.infer<typeof FailureCodeSchema>;

/** R314, R315: whether the analyzer's claude is signed in. Nothing else of the account ever leaves the server. */
export type AnalyzerLogin =
  | { state: "signed_in"; /** A Claude subscription, not an API key or another provider. */ subscription: boolean; plan: "pro" | "max" | "team" | "enterprise" | null }
  | { state: "signed_out" }
  | { state: "unknown" };

export interface ProbeResult {
  startedAt: string;
  finishedAt: string;
  claudePath: string | null;
  claudeVersion: string | null;
  outcome: "ok" | FailureCode;
  detail: string | null;
  durationMs: number;
  toolCalls: number;
  /** R316: null when the probe ended before it could ask. */
  login: AnalyzerLogin | null;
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

/** What the server works on, one at a time: an analysis, or the explaining of its steps (2-14). */
export type JobKind = "analysis" | "explain";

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
  /** R227, R466: the run that is analyzed or explained now, or null. */
  activeRun: { runId: string; workspaceId: number; sessionId: string; kind: JobKind } | null;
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
  /** R227: analysis runs of this workspace (SQL COUNT). */
  analysisCount: number;
  /** R227: flows saved by this workspace's runs (SQL COUNT). */
  flowCount: number;
}

export interface ScanResult {
  repos: {
    key: string;
    displayName: string;
    defaultCopyPath: string;
    defaultCopyBy: "auto" | "owner";
    copies: { path: string; kind: "checkout" | "worktree"; branch: string | null }[];
  }[];
  skipped: { path: string; reason: "no_commits" | "not_toplevel" | "git_failed" | "unreadable" }[];
  /** R420: folders that could not be read, or not all of them, whose copies are in `repos` all the same. Absent when there is none. */
  kept?: { path: string; reason: "git_failed" | "unreadable" }[];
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

// One session read (2-2, domain-entities §2.7). Not an HTTP response: 2-3 calls the reader inside the server.
export interface Instruction {
  index: number;
  at: string | null;
  source: "user" | "queued";
  text: string;
  preview: string;
}

export type Actor =
  | { kind: "main" }
  | { kind: "subagent"; agentId: string; agentType: string | null; description: string | null };

export interface Activity {
  seq: number;
  at: string;
  actor: Actor;
  toolUseId: string;
  toolName: string;
  input: unknown;
  inputPreview: string;
  result: "ok" | "error" | "missing";
  resultAt: string | null;
  instructionIndex: number;
}

export type UnknownReason = "no_base" | "old_string_missing" | "no_result";
export type Content = { state: "known"; text: string | null } | { state: "unknown"; reason: UnknownReason };
export interface Hunk {
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  lines: string[];
}
export interface LineRange {
  start: number;
  end: number;
}

export interface FileEdit {
  path: string;
  activitySeqs: number[];
  before: Content;
  after: Content;
  source: "checkpoint" | "edit_input" | "none";
  hunks: Hunk[] | null;
  afterRanges: LineRange[] | null;
  shellMentionAfterLastEdit: boolean;
  diffTimedOut: boolean;
}

export interface ReadInfo {
  cliVersions: string[];
  unknownRecords: number;
  unknownTypes: Record<string, number>;
  badLines: number;
  oversizedLines: number;
  subagentFiles: number;
  unusableBackups: number;
  droppedOriginalFiles: number;
}

export interface SessionRead {
  summary: SessionSummary;
  instructions: Instruction[];
  activities: Activity[];
  fileEdits: FileEdit[];
  info: ReadInfo;
}

// Analysis runs (2-3, domain-entities §2.1, §2.2, §2.6).
export type AnalysisRunStatus =
  | "queued"
  | "reading_session"
  | "preparing_code"
  | "analyzing"
  | "verifying"
  | "completed"
  | "failed"
  | "cancelled";

export type CodeBasis = "session_copy" | "temp_worktree" | "current_fallback";

export interface RepoCodeState {
  repoKey: string;
  displayName: string;
  copyPath: string;
  baseCopyPath: string;
  usedTempWorktree: boolean;
  commit: string;
  branch: string | null;
  targetBranch: string | null;
  dirty: boolean;
}

export interface CodeState {
  basis: CodeBasis;
  repos: RepoCodeState[];
  missingEditFiles: string[];
  skippedEditFiles: string[];
}

export interface AnalysisEstimate {
  sessionId: string;
  activityCount: number;
  batchSize: number;
  estimatedBatches: number;
  estimatedCalls: number;
  confirmThreshold: number;
  requiresConfirmation: boolean;
  /** R302: from the times of earlier calls with the same model; null without any. */
  estimatedMs: number | null;
}

export interface AnalysisRunSummary {
  id: string;
  workspaceId: number;
  sessionId: string;
  status: AnalysisRunStatus;
  codeBasis: CodeBasis | null;
  warnings: string[];
  analyzerVersion: string;
  model: string | null;
  batchSize: number;
  concurrency: number;
  totalCalls: number;
  completedCalls: number;
  toolCalls: number;
  failureCode: FailureCode | null;
  failureDetail: string | null;
  /** R124: true only for runs whose verification result was stored. */
  verified: boolean;
  /** R227: flows saved for this run; 0 while running, after failure, or when not verified. */
  flowCount: number;
  startedAt: string;
  finishedAt: string | null;
  durationMs: number | null;
  /** R307: the calls a resume would take over and the ones it would still make; null when the run cannot be resumed. */
  resume: { doneCalls: number; remainingCalls: number } | null;
  /** R311: the run this one went on from. */
  resumedFrom: string | null;
  /** R311: the calls taken over from it; completedCalls counts them. */
  resumedCalls: number;
}

export interface AnalysisRunDetail extends AnalysisRunSummary {
  claudePath: string | null;
  claudeVersion: string | null;
  codeState: CodeState | null;
  /** R205: status before failed/cancelled; null when running, completed or stored before migration 6. */
  stoppedPhase: "queued" | "reading_session" | "preparing_code" | "analyzing" | "verifying" | null;
  summary: {
    flowCount: number;
    activityCount: number;
    fileEditCount: number;
    truncatedFieldCount: number;
  } | null;
  /** null: nothing was asked on its steps yet. */
  explain: RunExplaining | null;
}

export interface StartAnalysisRequest {
  sessionId: string;
  model?: string;
  confirm?: boolean;
  /** R198: the estimatedCalls the confirm showed (integer >= 1); a larger new estimate is refused with confirmation_required. */
  expectedCalls?: number;
}

export interface StartAnalysisResponse {
  analysis: AnalysisRunSummary;
}

/** R309: a file of the flows that is not what it was when the flows were found. */
export interface ChangedFile {
  repoKey: string;
  displayName: string;
  path: string;
  state: "changed" | "missing";
}

/** R308: what a resume would do, read before it starts. */
export interface ResumePreview {
  runId: string;
  doneCalls: number;
  remainingCalls: number;
  model: string | null;
  estimatedMs: number | null;
  /** Session activities that came after the ones the earlier run read; the resume leaves them out. */
  newActivities: number;
  changedFiles: ChangedFile[];
  /** A digest of changedFiles and what they hold now. The start sends it back (R310). */
  codeVersion: string;
}

export interface ResumePreviewResponse {
  resume: ResumePreview;
  login: AnalyzerLogin;
}

export interface ResumeAnalysisRequest {
  codeVersion: string;
}

export interface AnalysisListResponse {
  analyses: AnalysisRunSummary[];
}

export interface AnalysisDetailResponse {
  analysis: AnalysisRunDetail;
}

export interface CancelAnalysisResponse {
  analysis: AnalysisRunSummary;
}

// Verified flows and the service map (2-4, domain-entities §2.5, §2.6).
export type Symptom = NonNullable<FlowCallOutput["flows"][number]["debug"]>["symptom"];

export type CauseLine =
  | { kind: "state"; repoKey: string; path: string; line: number }
  | { kind: "edit"; fileEditIndex: number; beforeLine: number }
  | { kind: "unresolved"; repoKey: string; path: string; beforeLine: number };

export interface FlowListItem {
  id: number;
  runId: string;
  sessionId: string;
  title: string;
  sessionTaskIndex: number | null;
  status: "latest" | "superseded";
  stepCount: number;
  confirmedSteps: number;
  countedSteps: number;
}

export interface FlowListResponse {
  flows: FlowListItem[];
}

/** A line of a file, with something said of it. */
export interface LineText {
  line: number;
  text: string;
}

/** Code away from a step that helps to understand it: what it calls, what stores a value it reads, what uses a value it makes (2-14). */
export interface ExplainedSource {
  name: string;
  text: string;
  repoKey: string;
  path: string;
  line: number;
  /** The last line of the function or the value that begins there; null when none does, or when its end is not certain. */
  lineEnd: number | null;
}

/** How a step works, in the words of the analyzer. The app checks the lines, the names and the places, never whether it is right. */
export interface StepExplanation {
  /** The key of the step's node (FlowGraphNode). */
  nodeKey: string;
  how: string | null;
  notes: LineText[];
  sources: ExplainedSource[];
  /** What was looked for in the registered repos and not found. */
  missing: string[];
}

/** Why a step is left without an explanation: its file is not as it was analyzed, or the commit or the repo is gone. */
export const EXPLAIN_SKIPS = ["file_changed", "commit_gone", "repo_missing"] as const;
export type ExplainSkip = (typeof EXPLAIN_SKIPS)[number];
export type ExplainStatus = "running" | "done" | "stopped" | "failed";

/** What explaining the rest of a flow would take (2-14 R475). */
export interface ExplainEstimate {
  /** Steps without an explanation whose files are as they were analyzed. */
  steps: number;
  calls: number;
  /** null: no call was timed with this model. */
  durationMs: number | null;
  /** No explaining call was timed yet: the time is that of the calls that classify the work of a session. */
  fromBatches: boolean;
  skipped: Record<ExplainSkip, number>;
  model: string | null;
}

/** How far explaining has come. The steps that are left: total - done - skipped. */
export interface ExplainCount {
  /** The steps that have code, each once. */
  total: number;
  /** Those with an explanation, also an empty one. */
  done: number;
  /** Those the last job left out. */
  skipped: number;
}

/** GET /api/flows/:flowId/explanations (2-14 R474). */
export interface FlowExplanationsResponse {
  explanations: StepExplanation[];
  steps: ExplainCount;
  /** The last job of the run; `covers`: it is on this flow, alone or with every other. */
  job: { status: ExplainStatus; covers: boolean; failureCode: FailureCode | null } | null;
}

/** GET /api/flows/:flowId/explanations/estimate (2-14 R475). */
export interface ExplainEstimateResponse {
  estimate: ExplainEstimate;
  login: AnalyzerLogin;
}

/** POST /api/flows/:flowId/explanations (2-14 R476): the calls the user was told of. */
export interface StartExplanationsRequest {
  expectedCalls: number;
}
export interface StartExplanationsResponse {
  runId: string;
}

/** The explaining of a run as its progress screen tells it (2-14 R486): of the one flow the last job was on, or of all. */
export interface RunExplaining {
  status: ExplainStatus;
  done: number;
  /** Without the steps that were left out. */
  total: number;
  failureCode: FailureCode | null;
  /** What the app or the analyzer said of the failure. */
  failureDetail: string | null;
}

/** What starts a flow from outside the readable code, as the analyzer wrote it: no step, and without a verdict (2-9 R276). */
export interface Trigger {
  kind: TriggerKind;
  name: string;
  /** The line the analyzer concluded it from. */
  line: { repoKey: string; path: string; line: number } | null;
}

export interface FlowGraphNode {
  key: string;
  repoKey: string;
  kind: NodeKind;
  locator: string;
  name: string;
  path: string;
  lineStart: number;
  lineEnd: number;
  registrationEnd: number | null;
  inputs: string[];
  outputs: string[];
  /** What the step does, in the analyzer's words. null also for a run from before migration 7. */
  role: string | null;
  /** On lines of the node, at most two, in the analyzer's words. */
  notes: LineText[];
  verdict: Verdict;
}

export interface FlowGraphStep {
  id: number;
  ref: string;
  node: FlowGraphNode | null;
  group: { name: string; ownerStepId: number } | null;
  child: { groupStepId: number; order: number } | null;
  isError: boolean;
  sessionSeen: boolean;
}

export interface FlowGraphLink {
  fromStepId: number;
  toStepId: number;
  kind: LinkKind;
  evidence: { repoKey: string; path: string; line: number } | null;
  /** Where the analyzer said the evidence is, whatever the verdict. null: no evidence given, a kind that uses none, a path outside the copies, or a run from before migration 5. */
  claimed: { repoKey: string; path: string; line: number } | null;
  linkKey: LinkKey | null;
  /** What the step it leads to is called for, in the analyzer's words. */
  why: string | null;
  verdict: Verdict;
}

export interface FlowGraphEntry {
  stepId: number;
  role: "main" | "other";
  basis: EntryBasis;
  basisActivitySeq: number | null;
  basisVerdict: "accepted" | "rejected" | null;
  trigger: Trigger | null;
}

export interface FlowGraph {
  id: number;
  runId: string;
  sessionId: string;
  title: string;
  sessionTaskIndex: number | null;
  status: "latest" | "superseded";
  codeBasis: CodeBasis | null;
  steps: FlowGraphStep[];
  links: FlowGraphLink[];
  entries: FlowGraphEntry[];
  debug: {
    symptom: Symptom;
    errorStepId: number;
    causes: { stepId: number; line: CauseLine; name: string; activitySeqs: number[]; verdict: Verdict }[];
  } | null;
  activities: { seq: number; kind: ActivityKind; summary: string; stepId: number | null; verdict: "match" | "guess" | null }[];
}

export interface FlowGraphResponse {
  flow: FlowGraph;
  verdicts: StepVerdicts;
}

export interface CodeStatusFile {
  repoKey: string;
  path: string;
  state: "same" | "changed" | "missing" | "unknown" | "repo_missing";
}

export interface CodeStatusResponse {
  comparedWithDefault: boolean;
  files: CodeStatusFile[];
}

// Flow screen (2-5, domain-entities §2.1).
export interface FlowActivityDetail {
  seq: number;
  at: string;
  actor: { kind: "main" } | { kind: "subagent"; agentType: string | null };
  toolName: string;
  inputPreview: string;
  result: Activity["result"];
}

export interface FlowEdit {
  /** Index in the session snapshot's fileEdits: CauseLine.fileEditIndex points here. */
  index: number;
  repoKey: string;
  /** Repo-relative. The absolute path never leaves the server. */
  path: string;
  activitySeqs: number[];
  /** At most 1,000 lines per edit, 500 characters per line (R134). An empty array: the edits cancelled out. */
  hunks: Hunk[] | null;
  /** Lines after the edit that changed, from the whole diff and not from what the limit leaves of it. Null when hunks is null. */
  afterRanges: LineRange[] | null;
  omittedLines: number;
  cutLines: boolean;
  /** Why hunks is null. other_tool: no file edit tool call touched the file (shell commands, notebooks, MCP tools). */
  noDiff: "other_tool" | "unknown_content" | "timed_out" | null;
  shellMentionAfterLastEdit: boolean;
}

export interface SessionViewResponse {
  activities: FlowActivityDetail[];
  edits: FlowEdit[];
  /** Edits that belong to this flow but sit in no repo of the run. */
  unmappedEdits: number;
  /** Session activities that were not mapped to this flow. */
  otherActivities: number;
}

export type CodeSnippetResponse =
  | {
      repoKey: string;
      path: string;
      /** analyzed: the bytes match the hash stored with the verdicts. current: the file as it is now. */
      content: "analyzed" | "current";
      from: number;
      totalLines: number;
      lines: string[];
      /** True when at least one returned line was cut to 500 characters. */
      cutLines: boolean;
    }
  | { repoKey: string; path: string; content: "unavailable"; reason: "missing" | "repo_missing" | "unreadable" | "too_large_or_binary" };

// R178: ids only; the screen reads the rest again.
export type ServerEvent =
  | { kind: "analysis"; data: { runId: string; workspaceId: number; sessionId: string } }
  | { kind: "workspace"; data: { workspaceId: number } }
  | { kind: "status"; data: Record<string, never> }
  | { kind: "settings"; data: Record<string, never> };
export const SERVER_EVENT_KINDS = ["analysis", "workspace", "status", "settings"] as const;

// R213
export interface SettingsResponse {
  model: string | null;
}
export interface UpdateSettingsRequest {
  model: string | null;
}

// R199
export interface AnalysisEstimateResponse {
  estimate: AnalysisEstimate;
  /** The stored setting the start will use (R200). */
  model: string | null;
  login: AnalyzerLogin;
}

// R210
export interface DeleteWorkspaceRequest {
  /** Integer >= 0: the count the confirm showed. */
  expectedAnalyses: number;
}
export interface DeleteWorkspaceResponse {
  deleted: { analyses: number; flows: number };
}

// R212
export interface SetDefaultCopyRequest {
  /** 1..512 */
  repoKey: string;
  /** 1..4096, or null for auto (R55). */
  path: string | null;
}
