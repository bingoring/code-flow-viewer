---
artifact: domain-entities
build-spec: 2-6-session-list
status: DRAFT
updated: 2026-12-18
---

# Domain Entities: 2-6 Session List and Settings

> 인덱스: [index.md](index.md). 규칙은 [business-rules.md](business-rules.md)(R173~R234).

## 1. 엔티티 개요

| 엔티티 | 위치 | 새로/고침 | 설명 |
|---|---|---|---|
| 서버 알림 `ServerEvent` | `src/shared/api.ts` | 새로 | SSE로 보내는 알림 네 종류(R178) |
| 알림 허브 `EventHub` | `src/server/http/events.ts` | 새로 | 열린 스트림 목록, 모으기 타이머, 닫힘 상태 |
| 설정 `Settings` | `src/shared/api.ts`, `settings` 표 | 새로 | 분석 모델 하나(R213) |
| 분석 예상 응답 | `src/shared/api.ts` | 새로 | `AnalysisEstimate`(2-3)와 모델 |
| 작업 폴더 지우기·기본 사본 요청 | `src/shared/api.ts` | 새로 | R210, R212 |
| `StatusResponse`, `AnalysisRunSummary`, `AnalysisRunDetail`, `WorkspaceListItem`, 시작·지우기 요청 | `src/shared/api.ts` | 고침 | 계약 확장(R227) |
| `analysis_runs.stopped_phase` | 마이그레이션 6 | 고침 | 실패·취소 때의 직전 상태(R205, R222) |
| `outside_copies.repo_key` | 마이그레이션 6 | 고침 | 바깥 사본을 낸 레포(R222, R223) |
| 화면 주소 `Route` | `src/web/route.ts` | 고침 | `sessions`, `analysis`, `settings` 더함(R173) |
| 연결 상태 `LiveState`, `LiveConnection` | `src/web/serverEvents.ts` | 새로 | 머리에 보이는 실시간 상태와 연결 관리(R183, R184) |
| 읽기 줄 `ReloadQueue`, `reloadPlanOf` | `src/web/reload.ts` | 새로 | 화면마다 읽기를 한 줄로 세우고, 알림마다 읽을 범위를 정함(R185) |
| 세션 목록 모델 `SessionListModel`, `RowState` | `src/web/sessions/model.ts` | 새로 | 합친 목록과 칸의 분석 상태(R186~R194) |
| 진행 단계 `StepView` | `src/web/progress/model.ts` | 새로 | 단계 목록의 상태(R205, R206) |
| 실패 글 `FAILURE_TEXT` | `src/shared/labels.ts` | 새로 | 실패 코드별 짧은 글과 할 일(R204) |

## 2. 엔티티 상세

### 2.1 API 타입 (`src/shared/api.ts`)

```ts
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
  estimate: AnalysisEstimate; // 2-3 type, unchanged
  model: string | null; // the stored setting the start will use (R200)
}

// R210
export interface DeleteWorkspaceRequest {
  expectedAnalyses: number; // integer >= 0: the count the confirm showed
}
export interface DeleteWorkspaceResponse {
  deleted: { analyses: number; flows: number };
}

// R212
export interface SetDefaultCopyRequest {
  repoKey: string; // 1..512
  path: string | null; // 1..4096, or null for auto (R55)
}
// response: WorkspaceReposResponse (2-2, unchanged)

// R227: contract extension
export interface StatusResponse {
  // ...2-1 fields unchanged
  activeRun: { runId: string; workspaceId: number; sessionId: string } | null; // the running run
}
export interface AnalysisRunSummary {
  // ...2-3/2-4 fields unchanged
  flowCount: number; // flows saved for this run; 0 while running, after failure, or when not verified
}
export interface AnalysisRunDetail extends AnalysisRunSummary {
  // ...2-3 fields unchanged
  stoppedPhase: "queued" | "reading_session" | "preparing_code" | "analyzing" | "verifying" | null; // R205: status before failed/cancelled; null when running, completed or stored before migration 6
}
export interface StartAnalysisRequest {
  // ...2-3 fields unchanged (sessionId, confirm, model?)
  expectedCalls?: number; // R198: refuse with confirmation_required when the new estimate calls more
}
export interface WorkspaceListItem extends Workspace {
  repoCount: number;
  analysisCount: number;
  flowCount: number;
}
```

`ScanResult`(2-2)는 그대로다. 시간 상한으로 끊긴 찾기는 `truncated: true`로만 알린다(R226). 서버 안에서만 쓰는 `timedOut`은 `scanWorkspace`의 반환에 따로 둔다:

```ts
// src/server/repos/scan.ts
export interface ScanOutcome {
  result: ScanResult;
  timedOut: boolean; // R226: the 60 s budget ran out; result.truncated is then true
}
export async function scanWorkspace(root: string, env: NodeJS.ProcessEnv, opts: ScanOptions & { signal?: AbortSignal; budgetMs?: number } = {}): Promise<ScanOutcome>;
// R212 reuses the exported chooseDefaultCopy(key, copies, { root, ownerPath }) of 2-2 R55 unchanged.
```

### 2.2 git 호출 (`src/server/git/git.ts`)

```ts
type GitFailure = { ok: false; reason: "exit" | "timeout" | "output_limit" | "spawn" | "aborted"; code: number | null };
export function runGit(cwd: string, args: string[], opts: { env: NodeJS.ProcessEnv; timeoutMs?: number; signal?: AbortSignal }): Promise<GitResult>;
export function runGitWrite(cwd: string, args: string[], opts: { env: NodeJS.ProcessEnv; timeoutMs?: number; signal?: AbortSignal }): Promise<GitResult>;
```

`execFile`의 `signal`로 끊기면 오류의 `name`이 `AbortError`다. 그때 `reason: "aborted"`를 돌려준다(R225).

```ts
// src/server/repos/repoKey.ts (R225, R226)
export type RepoKeyResult = { ok: true; key: string; remote: boolean } | { ok: false; reason: "no_commits" | "git_failed" | "aborted" };
export async function repoKeyAt(topLevel: string, env: NodeJS.ProcessEnv, opts?: { signal?: AbortSignal; timeoutMs?: number }): Promise<RepoKeyResult>;
export async function identifyRepoAt(path: string, env: NodeJS.ProcessEnv, opts?: { signal?: AbortSignal; timeoutMs?: number }): Promise<IdentifyResult>;
```

`scanWorkspace`는 `aborted`를 받으면 `AbortError`를 던진다. `prepareCode`는 지금처럼 `signal` 없이 부르므로 `aborted`를 받지 않는다.

### 2.3 알림 허브 (`src/server/http/events.ts`)

```ts
export const EVENT_STREAM_LIMIT = 16; // R180
export const HEARTBEAT_MS = 25_000; // R179
export const ANALYSIS_COALESCE_MS = 500; // R181

export interface EventHub {
  publish(e: ServerEvent, opts?: { terminal?: boolean }): void; // terminal: flush the run's pending event now (R181)
  /** R178, R180: registers the stream; null when full or closed (the route answers 503). */
  open(): { stream: PassThrough; close(): void } | { refused: "too_many_streams" | "server_stopping" };
  readonly size: number;
  close(): void; // R182: ends every stream and refuses new ones
}
export function createEventHub(opts?: { now?: () => number; setTimer?: typeof setTimeout; clearTimer?: typeof clearTimeout }): EventHub;
```

모으기 상태는 실행 id마다 `{ lastSentAt: number; pending: ServerEvent | null; timer: Timeout | null }`이다.

### 2.4 실행기와 작업 폴더 목록의 새 면

```ts
// src/server/analysis/runner.ts
interface ActiveRun { runId: string; workspaceId: number; controller: AbortController; promise: Promise<void> } // workspaceId added (R201)
class AnalysisRunner {
  busyWith(workspaceId: number): boolean; // R201
  estimate(workspaceId: number, sessionId: string): Promise<
    { ok: true; estimate: AnalysisEstimate } | { ok: false; error: "workspace_not_found" | "session_not_found" }
  >; // R199: one at a time (a promise chain)
  activeRun(): { runId: string; workspaceId: number; sessionId: string } | null; // R227
}
interface AnalysisRunnerDeps {
  // ...unchanged
  settings: { model(): string | null }; // R200
  notify?: (e: ServerEvent, opts?: { terminal?: boolean }) => void; // R181
}

// src/server/workspaces/registry.ts
class WorkspaceRegistry {
  remove(id: number, expectedAnalyses: number, busy: (id: number) => boolean): RemoveResult; // R210; synchronous: no await between checks and commit
  setDefaultCopy(id: number, repoKey: string, path: string | null, busy: (id: number) => boolean): SetDefaultResult; // R212
  scanning(id: number): boolean; // R210, R212
  shutdown(): Promise<void>; // R225: refuses and aborts at once (synchronous part); the promise settles when scans and refreshes end
}
type RemoveResult =
  | { ok: true; deleted: { analyses: number; flows: number } }
  | { ok: false; status: 404 | 409 | 500 | 503; error: "workspace_not_found" | "analysis_running" | "scan_running" | "workspaces_file_write_failed" | "internal_error" | "server_stopping"; activeRunId?: string | null } // internal_error: COMMIT failed (W8)
  | { ok: false; status: 409; error: "analyses_changed"; analyses: number; flows: number };
type SetDefaultResult =
  | { ok: true; repos: ScanResult["repos"] }
  | { ok: false; status: 400 | 404 | 409 | 503; error: "copy_not_found" | "workspace_not_found" | "repo_not_found" | "analysis_running" | "scan_running" | "server_stopping" };
```

### 2.5 화면 주소 (`src/web/route.ts`)

```ts
export type Route =
  | { page: "sessions" }
  | { page: "analysis"; runId: string } // lowercased UUID (R173)
  | { page: "settings" }
  | { page: "flow"; flowId: number } // 2-5
  | { page: "unknown" };
```

2-5의 `{ page: "home" }`은 `sessions`로 바뀐다. `ErrorBoundary`의 `home` 속성은 `route.page === "sessions"`로 바꾼다. `ErrorBoundary`의 `key`는 `routeKey(route)`(예: `"analysis:<runId>"`, `"flow:<flowId>"`, `"sessions"`)다(R173).

### 2.6 실시간 연결 (`src/web/serverEvents.ts`)

```ts
export type LiveState =
  | { kind: "off" } // the document is hidden, or not started
  | { kind: "connecting"; errors: number; attempt: number } // first connection or browser reconnect; errors since the last open (R184: 2 -> check status)
  | { kind: "live" }
  | { kind: "checking"; attempt: number } // the source is closed and GET /api/status is in flight
  | { kind: "stopped"; retryInMs: number; attempt: number } // status answered, not 401 (R184): 5 s, 10 s, 30 s...
  | { kind: "offline"; attempt: number } // /api/status failed on the network; checks again after 10 s
  | { kind: "no_session" }; // /api/status gave 401; terminal (hidden/visible do not leave it)
// attempt: reconnects since the last open, carried through connecting, checking and offline so the wait grows (RETRY_DELAYS_MS);
// an open (live) and a hidden document (off) start it again at 0.

export type LiveInput =
  | { type: "open" }
  | { type: "error"; readyState: 0 | 2 }
  | { type: "status_checked"; outcome: "ok" | "unauthorized" | "network" }
  | { type: "hidden" }
  | { type: "visible" }
  | { type: "retry_now" };
/** R183, R184: pure transition. Every open asks the screens to re-read (R185). */
export function nextLiveState(s: LiveState, input: LiveInput): { state: LiveState; reread: boolean; openSource: boolean; closeSource: boolean; checkStatus: boolean; checkAfterMs: number | null };
export const RETRY_DELAYS_MS: readonly number[] = [5_000, 10_000, 30_000];
export const OFFLINE_RECHECK_MS = 10_000;
export const STATUS_CHECK_TIMEOUT_MS = 10_000; // a status read that does not answer in time counts as "network"

export interface LiveDeps {
  createSource(url: string): EventSourceLike;
  fetchStatus(): Promise<"ok" | "unauthorized" | "network">; // 401 -> unauthorized, any other answer -> ok, no answer -> network (R184)
  visibility: { isVisible(): boolean; onChange(cb: () => void): () => void };
  setTimer(fn: () => void, ms: number): unknown;
  clearTimer(handle: unknown): void;
}

/** The outer layer: owns the one EventSource, the timers and visibility. Everything it touches is injected, so it is tested without a DOM. */
export class LiveConnection {
  constructor(deps: LiveDeps);
  start(): void; stop(): void; retryNow(): void;
  subscribe(kind: ServerEvent["kind"], handler: (data: unknown) => void): () => void;
  onReread(handler: () => void): () => void;
  onState(handler: (s: LiveState) => void): () => void;
}
```

`useServerEvent(kind, handler)`와 `useReread(handler)`가 화면이 쓰는 면이고, `useLiveState()`가 머리에 상태를, `useRetryNow()`가 「다시 연결」에 `retryNow`를 준다. 훅은 `LiveConnection`을 얇게 감싸기만 한다. `fetchStatus`는 `checkServer`(`GET /api/status`, 시간 상한 `STATUS_CHECK_TIMEOUT_MS`)다.

### 2.6.1 읽기 줄 (`src/web/reload.ts`)

```ts
/** R185: one read at a time per screen; requests during a read are merged and run once after it. */
export class ReloadQueue<Scope> {
  constructor(run: (scope: Scope) => Promise<void>, merge: (a: Scope, b: Scope) => Scope);
  request(scope: Scope): void;
  readonly busy: boolean;
}
export type SessionListScope = { all: true } | { all: false; analysesOf: ReadonlySet<number> };
export type SettingsScope = { workspaces: boolean; reposOf: ReadonlySet<number>; server: boolean; model: boolean };
/** The progress screen always reads the run (and the flows of a completed run); context adds the workspace list, its sessions and runs, and the status. */
export type ProgressScope = { context: boolean };
/**
 * R185: what a screen reads again for an event. Pure; tested as a table. The progress screen reads { context: false } for its
 * own run's analysis event and { context: true } for status (the block of 「다시 분석」, R196).
 */
export function reloadPlanOf(screen: "sessions" | "analysis" | "settings", e: ServerEvent, ctx: { runId?: string }): SessionListScope | SettingsScope | ProgressScope | null;
```

### 2.7 세션 목록 모델 (`src/web/sessions/model.ts`)

```ts
export interface SessionItem extends Omit<SessionSummary, "file"> {
  workspace: { id: number; name: string; root: string };
  runs: AnalysisRunSummary[]; // this session's runs, newest first
}
export type RowState =
  | { kind: "none" }
  | { kind: "running"; run: AnalysisRunSummary }
  | { kind: "flows"; run: AnalysisRunSummary } // completed, verified, flowCount > 0
  | { kind: "no_flows"; run: AnalysisRunSummary } // completed, verified, flowCount = 0
  | { kind: "unverified"; run: AnalysisRunSummary } // completed, verified = false
  | { kind: "failed"; run: AnalysisRunSummary }
  | { kind: "cancelled"; run: AnalysisRunSummary };

export function mergeSessions(parts: { workspace: WorkspaceListItem; sessions: SessionListResponse; analyses: AnalysisRunSummary[] }[]): { items: SessionItem[]; skippedFiles: number };
export function rowStateOf(item: SessionItem): RowState; // R192: from the run that started last
/** R192, R197: the newest completed and verified run, when it saved flows. Its flows are still latest (2-4 supersedes only in saveVerifiedRun). */
export function latestVerifiedFlows(item: SessionItem): { run: AnalysisRunSummary; count: number } | null;
export function filterSessions(items: SessionItem[], f: { workspaceId: number | null; query: string }): SessionItem[]; // R187
export function startFolderLabel(path: string, workspace: { name: string; root: string }): string; // R190, R215
export interface DayGroup { key: string; label: string; total: number; items: SessionItem[] } // key: local date yyyy-mm-dd
/** R190: groups the visible items by local start date, keeping their order. total counts that date in the filtered list, so paging does not change it. */
export function dayGroupsOf(visible: SessionItem[], filtered: SessionItem[], opts: { now: Date; timeZone?: string }): DayGroup[];
export function runningRun(items: SessionItem[]): { run: AnalysisRunSummary; title: string } | null; // R194, R196
export const PAGE_SIZE = 50; // R188
```

### 2.8 진행 화면 모델 (`src/web/progress/model.ts`)

```ts
export type StepName = "read" | "prepare" | "analyze" | "verify";
export const STEP_LABELS: Record<StepName, string> = { read: "세션 읽기", prepare: "코드 준비", analyze: "코드 분석", verify: "단계 확인" };
export type StepState = "done" | "current" | "waiting" | "stopped";
export interface StepView { name: StepName; state: StepState; detail: string | null; progress: { value: number; max: number } | null }
export function stepsOf(run: AnalysisRunDetail): StepView[]; // R205, R206
export function stoppedStepOf(run: AnalysisRunDetail): StepName | null; // R205: from stoppedPhase; null when it is missing (rows from before migration 6)
export const RUNNING_STATUSES = ["queued", "reading_session", "preparing_code", "analyzing", "verifying"] as const;
export type RunningStatus = (typeof RUNNING_STATUSES)[number];
export const STATUS_TEXT: Record<Exclude<AnalysisRunStatus, "completed">, string>; // R203
export function statusTextOf(run: AnalysisRunSummary): string; // R203: STATUS_TEXT, or for completed a sentence built from verified and flowCount
export const PHASE_SHORT: Record<RunningStatus, string>; // R192, R194: "시작 준비", "세션 읽기", "코드 준비", "코드 분석", "단계 확인" (only a running run has a step name)
export const stoppedWordOf: (run: AnalysisRunSummary) => string; // R205: "취소됨" for cancelled, otherwise "멈춤"
```

### 2.9 이름표 (`src/shared/labels.ts`에 더함)

```ts
export const FAILURE_TEXT: Record<FailureCode, { short: string; next: string | null }>; // R204
export const PROBE_NEXT_TEXT: Record<FailureCode, string | null>; // R220: the probe's own next step (R204's with 분석 as 점검)
export const PROBE_LINK_CODES: ReadonlySet<FailureCode>; // auth_failed, start_check_failed, schema_mismatch, process_exit
export const SKIP_REASON_TEXT: Record<ScanResult["skipped"][number]["reason"], string>; // R217
export const MODEL_PRESETS = ["opus", "sonnet", "haiku", "fable"] as const; // R219, from the Claude Code docs (2026-12-18)
```

## 3. 관계

- 세션 하나는 작업 폴더 하나에 속하고(2-2 R63), 실행 여러 개를 가진다. 칸의 상태는 가장 늦게 시작한 실행이 정하고, 「흐름 보기」는 가장 늦은 검증 완료 실행이 정한다(R192).
- 실행 하나는 흐름 여러 개를 가진다. 다시 분석해 새 실행이 검증되면 앞 실행의 흐름은 `superseded`가 된다(2-4, domain-model §8).
- 작업 폴더를 지우면 그 작업 폴더의 레포, 사본, 바깥 사본, 실행, 지도, 흐름이 함께 지워진다(`ON DELETE CASCADE`, 2-2~2-5 마이그레이션). `session_index`와 `session_start_events`는 작업 폴더와 이어져 있지 않아 남는다(판단 5).
- 바깥 사본 행은 `repo_key`로 레포와 이어진다. 외래 키는 두지 않는다: 레포가 다시 찾기로 사라져도 바깥 사본의 기록은 남아야 지워진 사본의 세션을 이을 수 있다(R223).

## 4. 상태와 영속성

| 무엇 | 어디 | 수명 |
|---|---|---|
| 분석 모델 | `settings` 표 `key='model'` | 오너가 바꿀 때까지. 작업 폴더를 지워도 남는다 |
| `outside_copies.repo_key` | DB | 찾기·새로 고침마다 고친다 |
| `analysis_runs.stopped_phase` | DB | 실패·취소를 쓸 때 한 번 쓴다 |
| 열린 스트림, 모으기 타이머 | 서버 메모리(`EventHub`) | 연결이 끊기거나 서버가 멈출 때까지 |
| 연결 상태, 펼친 확인, 거르기, 보이는 개수 | 화면 메모리(React 상태) | 화면을 떠나거나 다시 읽을 때까지. 브라우저 저장소에 두지 않는다(R176) |
| 찾기 메모(건너뛴 폴더, 잘림) | 화면 메모리 | 그 찾기의 응답을 받은 화면에서만(R217) |

마이그레이션 6(R222):

```sql
ALTER TABLE outside_copies ADD COLUMN repo_key TEXT;
ALTER TABLE analysis_runs ADD COLUMN stopped_phase TEXT;
CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
```

실패를 쓰는 문장의 예(R222): `UPDATE analysis_runs SET stopped_phase = status, status = 'failed', failure_code = ?, … WHERE id = ?`. SQLite는 SET의 오른쪽을 모두 바꾸기 전 행으로 계산하므로 `stopped_phase`에는 직전 상태가 들어간다.

## 5. 허용값

| 값 | 허용 | 근거 |
|---|---|---|
| 알림 종류 | `analysis`, `workspace`, `status`, `settings` | R178 |
| 모델 | `null` 또는 R104 `MODEL` 정규식 `^[A-Za-z0-9._:/][A-Za-z0-9._:/-]{0,127}$` | R213 |
| 모델 프리셋 | `opus`, `sonnet`, `haiku`, `fable`(문서의 별칭 가운데 분석에 맞는 것, `default`는 `null`과 같음) | R219, 판단 6 |
| 실행 id(주소) | 소문자 UUID | R173 |
| `repoKey` | 1~512자 | R212 |
| `path`(기본 사본) | 1~4096자, 그 레포의 사본 경로 하나 | R212 |
| 연결 상한 | 16 | R180 |
| `expectedAnalyses` | 0 이상의 정수 | R210 |
| `expectedCalls` | 1 이상의 정수(선택) | R198 |
| 찾기 시간 상한 | 60초 | R226 |
| 다시 연결 기다림 | 5초, 10초, 30초(이후 30초) | R184 |
| 한 번에 보이는 세션 | 50 | R188 |
