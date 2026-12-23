# Domain Entities: 2-10 Trial Follow-ups (묶음 B)

> [인덱스](index.md). 묶음 A와 C는 저장하는 것과 타입을 바꾸지 않는다. 규칙은 [business-rules](business-rules.md)의 R298~R316이다.

## 1. DB 마이그레이션 8 `resume_and_calls`

```sql
CREATE TABLE analysis_calls (
  id INTEGER PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES analysis_runs(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('flow','batch')),
  batch_index INTEGER,            -- NULL for the flow call
  outcome TEXT NOT NULL,          -- 'ok' or a FailureCode
  duration_ms INTEGER NOT NULL,
  finished_at TEXT NOT NULL) STRICT;
CREATE INDEX analysis_calls_by_run ON analysis_calls (run_id);

CREATE TABLE analysis_partials (
  run_id TEXT PRIMARY KEY REFERENCES analysis_runs(id) ON DELETE CASCADE,
  activity_count INTEGER NOT NULL,
  saved_at TEXT NOT NULL,
  copies_json TEXT NOT NULL,      -- RepoCodeState[] of the copies that were read
  files_json TEXT NOT NULL,       -- StoredFile[]
  places_json TEXT NOT NULL,      -- PlaceText[]
  flow_json TEXT NOT NULL,        -- StoredFlow
  session_gz BLOB NOT NULL) STRICT; -- gzip of StoredSession

CREATE TABLE analysis_partial_batches (
  run_id TEXT NOT NULL REFERENCES analysis_partials(run_id) ON DELETE CASCADE ON UPDATE CASCADE,
  batch_index INTEGER NOT NULL,
  result_json TEXT NOT NULL,      -- StoredBatch
  PRIMARY KEY (run_id, batch_index)) STRICT;

ALTER TABLE analysis_runs ADD COLUMN resumed_from TEXT;
ALTER TABLE analysis_runs ADD COLUMN resumed_calls INTEGER NOT NULL DEFAULT 0;
```

- 저장한 결과를 옮기는 일은 `analysis_partials.run_id`를 고치는 것이다. 묶음의 줄은 `ON UPDATE CASCADE`로 따라간다.
- 이미 있는 분석은 그대로 읽힌다. `resumed_from`은 `NULL`, `resumed_calls`는 0이고 저장한 결과가 없으므로 이어서 할 수 없다.
- 큰 칸은 표의 끝에 둔다. SQLite는 큰 값 뒤의 칸을 읽을 때 그 값을 지나가기 때문이다.
- 실행 목록과 상세를 읽는 SQL은 `session_gz`, `flow_json`, `result_json`을 읽지 않는다. 진행 화면이 알림마다 상세를 다시 읽기 때문이다.

## 2. 저장하는 JSON (서버 안에서만 쓴다)

```ts
interface StoredFlow { flows: Flows; truncatedFields: TruncatedField[]; leftOut: number }
interface StoredBatch { value: ActivityBatchOutput; truncated: TruncatedField[]; seqOf: number[] }
/** sha1: the git blob hash of the bytes; null when there was no such file (or it could not be read). */
interface StoredFile { repoKey: string; path: string; sha1: string | null }
/** R327: the hash of the lines from..to (joined by LF, without CR) when the flows were found. */
interface PlaceText { repoKey: string; path: string; from: number; to: number; sha1: string }
interface StoredSession {
  v: 1;
  session: SessionRead;
  resultTexts: [toolUseId: string, text: string][];
  cwds: [toolUseId: string, cwd: string | null][];
}
```

`StoredSession`은 `writeRunInputs`가 받는 값 전부다. 그래서 이어서 한 실행의 입력 파일은 앞 실행의 것과 같다(사본의 경로만 다를 수 있다).

## 3. API 타입 (`src/shared/api.ts`)

```ts
type FailureCode = /* the nine of 2-3 */ | "code_changed"; // R312
type ReasonCode = /* the fifteen of 2-4 */ | "file_changed"; // R327: 「흐름을 찾은 뒤 파일이 바뀜」 (src/shared/verdicts.ts)

type AnalyzerLogin =
  | { state: "signed_in"; subscription: boolean; plan: "pro" | "max" | "team" | "enterprise" | null }
  | { state: "signed_out" }
  | { state: "unknown" };

interface AnalysisEstimate { /* … */ estimatedMs: number | null } // R302
interface AnalysisEstimateResponse { /* … */ login: AnalyzerLogin }

interface AnalysisRunSummary {
  /* … */
  /** R307: what a resume would take over and still has to call; null when the run cannot be resumed. */
  resume: { doneCalls: number; remainingCalls: number } | null;
  /** R311: the run this one went on from. */
  resumedFrom: string | null;
  /** R311: calls taken over from it, counted in completedCalls. */
  resumedCalls: number;
}

interface ChangedFile { repoKey: string; displayName: string; path: string; state: "changed" | "missing" }

/** R308: GET /api/analyses/:id/resume */
interface ResumePreview {
  runId: string;
  doneCalls: number;
  remainingCalls: number;
  model: string | null;
  estimatedMs: number | null;
  /** Session activities after the ones the earlier run read. */
  newActivities: number;
  changedFiles: ChangedFile[];
  codeVersion: string;
}
interface ResumePreviewResponse { resume: ResumePreview; login: AnalyzerLogin }
interface ResumeAnalysisRequest { codeVersion: string }

interface ProbeResult { /* … */ login: AnalyzerLogin | null } // null when the probe did not get to ask
```

## 4. 관계

| 좌 | 카디널리티 | 우 | 비고 |
|---|---|---|---|
| 실행 | 1 : 0..n | 호출 기록 | 실행을 지우면 함께 지운다 |
| 실행 | 1 : 0..1 | 저장한 결과 | 세션마다 많아야 하나(R303) |
| 저장한 결과 | 1 : 0..n | 마친 묶음 | 함께 옮기고 함께 지운다 |
| 실행 | 0..1 : 0..1 | 앞 실행 | `resumed_from`. 외래 키를 걸지 않는다(`first_run_id`와 같다) |
