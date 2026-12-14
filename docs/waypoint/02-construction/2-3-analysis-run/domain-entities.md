---
artifact: domain-entities
build-spec: 2-3-analysis-run
status: DRAFT
updated: 2026-12-14
---

# Domain & Entities: 2-3 Analysis Run

> 2-3이 만드는 저장소 표, 분석 실행 상태, 코드 상태, 분석기 입력·출력 스키마, HTTP API 모양이다. 규칙은 [business-rules.md](business-rules.md), 실행 순서는 [business-logic-model.md](business-logic-model.md)에 있다. 시각은 모두 ISO 8601 UTC 문자열이다.

## 1. 개체 개요

| 개체 | 설명 | 영속성 | SoT |
|---|---|---|---|
| `AnalysisRun` | 세션 하나를 분석하는 실행 단위(상태, 코드 상태, 세션 스냅숏, 합쳐진 분석기 출력, 실패 정보) | `analysis_runs` 표 | domain-model §8, architecture §4.2~4.5 |
| `CodeState` | 실행이 분석에 실제로 사용한 레포별 코드 상태 | `analysis_runs.code_state_json` | domain-model §4, architecture §4.4 |
| `AnalysisEstimate` | 시작 전 예상 호출 수와 확인 필요 여부 | HTTP 응답/메모리 | architecture §4.5 |
| `FlowCallOutput` | 흐름 호출 1회의 출력(`flows[]`) | 메모리 → `analysis_runs.output_json` | domain-model §9, architecture §4.2 |
| `ActivityBatchOutput` | 작업 묶음 호출 1회의 출력(`activities[]`) | 메모리 → 합쳐서 `output_json` | domain-model §9, architecture §4.2 |
| `MergedAnalysisOutput` | 합치고 40자/80자 보정 및 셸 수정 보완을 마친 분석기 출력 + 보완된 `FileEdit[]` | `analysis_runs.output_json` | domain-model §9, architecture §4.2~4.3 |

## 2. 개체 상세

### 2.1 `AnalysisRunStatus`와 `CodeBasis`

```ts
export type AnalysisRunStatus =
  | "queued"
  | "reading_session"
  | "preparing_code"
  | "analyzing"
  | "completed"
  | "failed"
  | "cancelled";

export type CodeBasis = "session_copy" | "temp_worktree" | "current_fallback";
```

- `2-4`가 검증기를 연결하면 `analyzing`과 `completed` 사이에 `verifying` 상태가 추가된다.

### 2.2 `CodeState`와 `RepoCodeState`

```ts
export interface RepoCodeState {
  repoKey: string;
  displayName: string;
  copyPath: string;            // 실제 분석에 읽은 경로(임시 worktree를 썼으면 그 worktree 경로)
  baseCopyPath: string;        // 원래 사본 경로(임시 worktree가 지워진 뒤 2-4/2-5 비교 기준)
  usedTempWorktree: boolean;
  commit: string;              // HEAD 40자리 해시
  branch: string | null;       // branch 이름 또는 detached 시 null
  targetBranch: string | null; // 임시 worktree 생성 시 기준이 된 세션 브랜치
  dirty: boolean;              // git status --porcelain이 비어 있지 않음
}

export interface CodeState {
  basis: CodeBasis;
  repos: RepoCodeState[];
  missingEditFiles: string[];      // current_fallback 시 사본에서 찾지 못한 수정 파일 경로(상대 또는 키)
  skippedEditFiles: string[];      // after unknown 또는 shellMentionAfterLastEdit로 비교에서 뺀 파일
}
```

### 2.3 분석기 출력 스키마 (`src/shared/analyzerSchema.ts`)

`domain-model §9`의 타입을 Zod 4로 정의한다. CLI용 `--json-schema`에는 길이/개수 제한(`.max`)을 빼고 설명만 남긴 변형을 쓰고, 서버 검증 시 아래 규격대로 잘라(`truncatedCount` 카운트) 받는다.

```ts
export type NodeKind =
  | "endpoint" | "socket_event" | "cron" | "queue_action" | "screen"
  | "send"
  | "function" | "filter" | "db_query" | "external_call";

export type LinkKind = "call" | "register" | "contain" | "boundary";
export type LinkKey = { type: "action" | "http" | "socket"; value: string };
export type EntryBasis = "error_request" | "message" | "stack" | "session_activity" | "none";
export type ActivityKind = "read" | "run" | "edit" | "search" | "external";
```

1. **흐름 호출 출력 (`FlowCallOutput`):**
   - `flows`: 배열 (세션에 작업 흐름이 없으면 빈 배열 가능)
     - `title`: string (서버 40자 자름)
     - `sessionTaskIndex`: integer >= 0 (해당 흐름을 시작한 사용자 지시 순번, 없으면 0)
     - `steps`: 배열
       - `ref`: string (비어 있지 않음, 전체 `flows`를 통틀어 고유)
       - `node?`: `{ repo: string, kind: NodeKind, locator: string, name: string (40자), path: string, lineStart: int >= 1, lineEnd: int >= lineStart, inputs: string[] (원소당 40자), outputs: string[] (원소당 40자) }`
       - `group?`: `{ name: string (40자), ownerRef: string }`
       - `child?`: `{ groupRef: string, order: int >= 0 }`
       - `isError?`: boolean
       - 불변식: `group`이면 `node`가 없고 `child`가 없어야 하며, `node`와 `group` 중 정확히 하나가 있어야 한다.
     - `links`: `{ from: string, to: string, kind: LinkKind, evidence: { repo: string, path: string, line: int >= 1 }[], linkKey?: LinkKey }[]`
     - `entries`: `{ step: string, basis: EntryBasis, basisActivitySeq?: int >= 1 }[]` (최소 1개 이상이거나 `steps`가 비어 있을 때만 0개)
     - `debug?`:
       - `symptom`: `{ source: string (40자), errorType: string (40자), message: string (80자), count?: int >= 1, requestPath?: string, messageAction?: string, stackFiles?: { repo: string, path: string }[] (10개 자름), activitySeq?: int >= 1 }`
       - `errorStep`: string
       - `causes`: `{ step: string, line: { repo: string, path: string, line: int >= 1 } | { repo: string, path: string, beforeLine: int >= 1 }, name: string (40자), activitySeqs: int[] }[]`

2. **작업 묶음 호출 출력 (`ActivityBatchOutput`):**
   - `activities`: 배열
     - `seq`: int >= 1
     - `kind`: `ActivityKind`
     - `targets`: `{ repo: string, path: string, lineStart?: int >= 1, lineEnd?: int >= 1 }[]`
     - `summary`: string (40자 자름)
     - `mapping`: `{ flow: int >= 0, step: string | null }[]` (`flow`는 `flows` 배열 인덱스, `step`이 `null`이면 그 흐름 밖)

3. **합쳐진 분석 출력 (`MergedAnalysisOutput`):**
   - `flows`: 정규화·잘림 적용된 `FlowCallOutput.flows` (원인 줄 `beforeLine`에 연결 가능한 `fileEditIndex` 포함 가능 또는 2-4가 path로 매칭)
   - `activities`: `seq` 순 정렬·정규화된 전체 작업 분석 목록
   - `truncatedFields`: `{ path: string; originalLength: number }[]` (또는 `truncatedCount: number`) — 40자/80자 자름 발생 기록 (`domain-model §1` 5번)

### 2.4 마이그레이션 3 (`src/server/store/migrations.ts`)

```sql
CREATE TABLE analysis_runs (
  id                    TEXT PRIMARY KEY,          -- UUID
  workspace_id          INTEGER NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  session_id            TEXT NOT NULL,
  session_file          TEXT NOT NULL,
  status                TEXT NOT NULL,
  code_basis            TEXT,
  code_state_json       TEXT,
  warnings_json         TEXT NOT NULL,             -- JSON string[]
  analyzer_version      TEXT NOT NULL,
  claude_path           TEXT,
  claude_version        TEXT,
  model                 TEXT,
  batch_size            INTEGER NOT NULL,
  concurrency           INTEGER NOT NULL,
  total_calls           INTEGER NOT NULL,
  completed_calls       INTEGER NOT NULL,
  tool_calls            INTEGER NOT NULL,
  pgids_json            TEXT NOT NULL,             -- 현재 실행 중인 자식 프로세스 pid(=pgid) 목록
  failure_code          TEXT,
  failure_detail        TEXT,
  session_snapshot_json TEXT,                      -- 복사해 둔 SessionRead (fileEdits 셸 수정 보완 포함)
  output_json           TEXT,                      -- MergedAnalysisOutput
  started_at            TEXT NOT NULL,
  finished_at           TEXT,
  duration_ms           INTEGER
) STRICT;
CREATE INDEX idx_analysis_runs_workspace ON analysis_runs(workspace_id, started_at DESC);
```

- `workspaces`를 삭제하면 `ON DELETE CASCADE`로 해당 `analysis_runs`도 함께 삭제된다(단, 실행 중인 워크스페이스 삭제는 2-6에서 막거나 취소한다).
- `session_snapshot_json`에는 `SessionRead` 전체(`summary`, `instructions`, `activities`, `fileEdits`, `info`)를 JSON으로 저장한다(`domain-model §1` 4번: 30일 뒤 Claude Code가 원본 세션을 삭제해도 흐름 화면이 열리게 하기 위함).

### 2.5 분석기 입력 폴더 (`~/.code-flow-viewer/runs/<runId>/`)

| 파일 | 내용 | 대상 호출 |
|---|---|---|
| `repos.json` | `{ repoKey, displayName, copyPath }[]` | 흐름, 묶음 |
| `instructions.json` | `Instruction[]` (`index, at, source, text`) | 흐름 |
| `activities-summary.jsonl` | 한 줄에 작업 하나: `{ seq, at, actor, toolName, inputPreview, result, instructionIndex }` | 흐름 |
| `activities-full.jsonl` | 한 줄에 작업 하나: `{ seq, toolName, input, result }` (Grep/Read 탐색용) | 흐름 |
| `file-edits.json` | `{ path, repoKey, repoPath, activitySeqs, source, hunks, afterRanges, shellMentionAfterLastEdit }[]` | 흐름 |
| `flows-summary.json` | 흐름 호출에서 만든 `{ flowIndex, title, steps: [{ ref, name, repo, path, lineStart, lineEnd }] }[]` | 묶음 |
| `batch-<k>.json` | 해당 묶음 작업들의 요약 + 흐름 호출 근거 작업 힌트 `{ seq, flowIndex, stepRef, reason }[]` | 묶음 `k` |

### 2.6 HTTP API 요청·응답 (`src/shared/api.ts`)

| 경로 | 요청 / 응답 |
|---|---|
| `GET /api/workspaces/:id/analyses` | 응답 200: `{ analyses: AnalysisRunSummary[] }` |
| `POST /api/workspaces/:id/analyses` | 요청: `{ sessionId: string, model?: string, confirm?: boolean }`<br>응답 202: `{ analysis: AnalysisRunSummary }`<br>예상 호출 초과 미확인 409: `{ error: "confirmation_required", estimate: AnalysisEstimate }`<br>실행 중 409: `{ error: "analysis_running", activeRunId: string }` |
| `GET /api/analyses/:id` | 응답 200: `{ analysis: AnalysisRunDetail }` (코드 상태·경고·진행률·실패 정보·완료 시 흐름 수/작업 수 요약 포함) |
| `POST /api/analyses/:id/cancel` | 응답 200: `{ analysis: AnalysisRunSummary }` (종료됨이면 409 `analysis_not_running`) |
