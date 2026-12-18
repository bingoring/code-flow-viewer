---
artifact: domain-entities
build-spec: 2-6-session-list
status: DRAFT
updated: 2026-12-18
---

# Domain Entities: 2-6 Session List and Settings

> 인덱스: [index.md](index.md). 규칙은 [business-rules.md](business-rules.md)(R173~R232).

## 1. 엔티티 개요

| 엔티티 | 위치 | 새로/고침 | 설명 |
|---|---|---|---|
| 서버 알림 `ServerEvent` | `src/shared/api.ts` | 새로 | SSE로 보내는 알림 네 종류(R178) |
| 알림 허브 `EventHub` | `src/server/http/events.ts` | 새로 | 열린 스트림 목록, 모으기 타이머, 닫힘 상태 |
| 설정 `Settings` | `src/shared/api.ts`, `settings` 표 | 새로 | 분석 모델 하나(R213) |
| 분석 예상 응답 | `src/shared/api.ts` | 새로 | `AnalysisEstimate`(2-3)와 모델 |
| 작업 폴더 지우기·기본 사본 요청 | `src/shared/api.ts` | 새로 | R210, R212 |
| `StatusResponse`, `AnalysisRunSummary`, `WorkspaceListItem` | `src/shared/api.ts` | 고침 | 계약 확장(R227) |
| `outside_copies.repo_key` | 마이그레이션 6 | 고침 | 바깥 사본을 낸 레포(R222, R223) |
| 화면 주소 `Route` | `src/web/route.ts` | 고침 | `sessions`, `analysis`, `settings` 더함(R173) |
| 연결 상태 `LiveState` | `src/web/serverEvents.ts` | 새로 | 머리에 보이는 실시간 상태(R183, R184) |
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
  activeRunId: string | null;
}
export interface AnalysisRunSummary {
  // ...2-3/2-4 fields unchanged
  flowCount: number; // flows saved for this run; 0 while running, after failure, or when not verified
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
/** R55, taken out of scanWorkspace so setDefaultCopy can pick again from stored copies. */
export function pickDefaultCopy(repoKey: string, displayName: string, root: string, copies: { path: string }[]): string;
```

### 2.2 git 호출 (`src/server/git/git.ts`)

```ts
type GitFailure = { ok: false; reason: "exit" | "timeout" | "output_limit" | "spawn" | "aborted"; code: number | null };
export function runGit(cwd: string, args: string[], opts: { env: NodeJS.ProcessEnv; timeoutMs?: number; signal?: AbortSignal }): Promise<GitResult>;
export function runGitWrite(cwd: string, args: string[], opts: { env: NodeJS.ProcessEnv; timeoutMs?: number; signal?: AbortSignal }): Promise<GitResult>;
```

`execFile`의 `signal`로 끊기면 오류의 `name`이 `AbortError`다. 그때 `reason: "aborted"`를 돌려준다(R225).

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
  >; // R199
}
interface AnalysisRunnerDeps {
  // ...unchanged
  settings: { model(): string | null }; // R200
  notify?: (e: ServerEvent, opts?: { terminal?: boolean }) => void; // R181
}

// src/server/workspaces/registry.ts
class WorkspaceRegistry {
  remove(id: number, busy: (id: number) => boolean): RemoveResult; // R210; synchronous: no await between checks and commit
  setDefaultCopy(id: number, repoKey: string, path: string | null, busy: (id: number) => boolean): SetDefaultResult; // R212
  scanning(id: number): boolean; // R210, R212
  shutdown(): Promise<void>; // R225
}
type RemoveResult =
  | { ok: true; deleted: { analyses: number; flows: number } }
  | { ok: false; status: 404 | 409 | 500 | 503; error: "workspace_not_found" | "analysis_running" | "scan_running" | "workspaces_file_write_failed" | "server_stopping"; activeRunId?: string | null };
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

2-5의 `{ page: "home" }`은 `sessions`로 바뀐다. `ErrorBoundary`의 `home` 속성은 `route.page === "sessions"`로 바꾼다.

### 2.6 실시간 연결 (`src/web/serverEvents.ts`)

```ts
export type LiveState =
  | { kind: "off" } // the document is hidden, or not started
  | { kind: "connecting" } // first connection or browser reconnect (readyState CONNECTING)
  | { kind: "live" }
  | { kind: "stopped"; retryInMs: number; attempt: number } // CLOSED with status 200 (R184): 5 s, 10 s, 30 s...
  | { kind: "offline" } // CLOSED and /api/status failed on the network
  | { kind: "no_session" }; // CLOSED and /api/status gave 401

export type LiveInput =
  | { type: "open" }
  | { type: "error"; readyState: 0 | 2 }
  | { type: "status_checked"; outcome: "ok" | "unauthorized" | "network" }
  | { type: "hidden" }
  | { type: "visible" }
  | { type: "retry_now" };
/** R183, R184: pure transition, tested without a browser. `reopened` is true on an open that is not the first. */
export function nextLiveState(s: LiveState, input: LiveInput): { state: LiveState; reopened: boolean; openSource: boolean; closeSource: boolean; checkStatus: boolean };
export const RETRY_DELAYS_MS = [5_000, 10_000, 30_000];
```

`useServerEvent(kind, handler)`와 `useReopen(handler)`가 화면이 쓰는 면이고, `useLiveState()`가 머리에 상태를 준다.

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
export function rowStateOf(item: SessionItem): RowState; // R192
export function filterSessions(items: SessionItem[], f: { workspaceId: number | null; query: string }): SessionItem[]; // R187
export function startFolderLabel(path: string, workspace: { name: string; root: string }): string; // R190, R215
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
export function stoppedStepOf(run: AnalysisRunDetail): StepName; // R205, failed or cancelled only
export const STATUS_TEXT: Record<AnalysisRunStatus, string>; // R203 (completed is built from the flow count)
export const PHASE_SHORT: Record<AnalysisRunStatus, string>; // R192, R194: "시작 준비", "세션 읽기", "코드 준비", "코드 분석", "단계 확인", ...
```

### 2.9 이름표 (`src/shared/labels.ts`에 더함)

```ts
export const FAILURE_TEXT: Record<FailureCode, { short: string; next: string | null }>; // R204
export const PROBE_LINK_CODES: ReadonlySet<FailureCode>; // auth_failed, start_check_failed, schema_mismatch, process_exit
export const SKIP_REASON_TEXT: Record<ScanResult["skipped"][number]["reason"], string>; // R217
export const MODEL_PRESETS = ["opus", "sonnet", "haiku", "fable"] as const; // R219, from the Claude Code docs (2026-12-18)
```

## 3. 관계

- 세션 하나는 작업 폴더 하나에 속하고(2-2 R63), 실행 여러 개를 가진다. 칸의 상태는 가장 늦게 시작한 실행이 정한다(R192).
- 실행 하나는 흐름 여러 개를 가진다. 다시 분석해 새 실행이 검증되면 앞 실행의 흐름은 `superseded`가 된다(2-4, domain-model §8).
- 작업 폴더를 지우면 그 작업 폴더의 레포, 사본, 바깥 사본, 실행, 지도, 흐름이 함께 지워진다(`ON DELETE CASCADE`, 2-2~2-5 마이그레이션). `session_index`와 `session_start_events`는 작업 폴더와 이어져 있지 않아 남는다(판단 5).
- 바깥 사본 행은 `repo_key`로 레포와 이어진다. 외래 키는 두지 않는다: 레포가 다시 찾기로 사라져도 바깥 사본의 기록은 남아야 지워진 사본의 세션을 이을 수 있다(R223).

## 4. 상태와 영속성

| 무엇 | 어디 | 수명 |
|---|---|---|
| 분석 모델 | `settings` 표 `key='model'` | 오너가 바꿀 때까지. 작업 폴더를 지워도 남는다 |
| `outside_copies.repo_key` | DB | 찾기·새로 고침마다 고친다 |
| 열린 스트림, 모으기 타이머 | 서버 메모리(`EventHub`) | 연결이 끊기거나 서버가 멈출 때까지 |
| 연결 상태, 펼친 확인, 거르기, 보이는 개수 | 화면 메모리(React 상태) | 화면을 떠나거나 다시 읽을 때까지. 브라우저 저장소에 두지 않는다(R176) |
| 찾기 메모(건너뛴 폴더, 잘림) | 화면 메모리 | 그 찾기의 응답을 받은 화면에서만(R217) |

마이그레이션 6(R222):

```sql
ALTER TABLE outside_copies ADD COLUMN repo_key TEXT;
CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
```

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
| 찾기 시간 상한 | 60초 | R226 |
| 다시 연결 기다림 | 5초, 10초, 30초(이후 30초) | R184 |
| 한 번에 보이는 세션 | 50 | R188 |
