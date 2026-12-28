# Domain Entities: 2-14 Code Explanations

> [인덱스](index.md), [규칙](business-rules.md). domain-model의 §5.2, §8, §9, §11을 넓힌다.

## §1. 분석기 출력 (`src/shared/explainSchema.ts`)

```ts
export const EXPLAIN_LIMITS = {
  how: 240,
  notes: 12,   noteText: 120,
  sources: 6,  sourceName: 80,  sourceText: 120,
  missing: 4,  missingText: 60,
} as const;

/** 호출 하나의 답. id는 입력 파일이 준 번호이고, 그 호출 안에서만 뜻이 있다. */
{ steps: { id: number;
           how?: string;
           notes?:   { line: number; text: string }[];
           sources?: { name: string; repo: string; path: string; line: number; text: string }[];
           missing?: string[] }[] }
```

- `repo`는 다른 출력과 같이 repoKey다.
- 한도는 스키마에 넣지 않고 설명(`describe`)에만 적는다(R95와 같은 이유: 한도를 넘은 답 하나 때문에 호출 전체를 버리지 않는다).
- `parseExplainOutput(raw)`는 모양이 맞지 않는 항목만 빼고 뺀 수를 함께 준다. 맨 바깥이 틀리면 실패다. 지금의 `leftOut`(R267)과 같은 방법이다.

## §2. 저장 (마이그레이션 9, `code_explanations`)

```sql
CREATE TABLE node_explanations (
  run_id TEXT NOT NULL REFERENCES analysis_runs(id) ON DELETE CASCADE,
  node_id INTEGER NOT NULL REFERENCES map_nodes(id) ON DELETE CASCADE,
  how TEXT, notes_json TEXT NOT NULL, sources_json TEXT NOT NULL, missing_json TEXT NOT NULL,
  dropped INTEGER NOT NULL, explainer_version TEXT NOT NULL, created_at TEXT NOT NULL,
  PRIMARY KEY (run_id, node_id)) STRICT;
CREATE INDEX node_explanations_by_node ON node_explanations (node_id);

CREATE TABLE explain_jobs (
  run_id TEXT PRIMARY KEY REFERENCES analysis_runs(id) ON DELETE CASCADE,
  flow_id INTEGER REFERENCES flows(id) ON DELETE CASCADE,      -- NULL: 분석의 모든 흐름
  status TEXT NOT NULL CHECK (status IN ('running','done','stopped','failed')),
  model TEXT, total_calls INTEGER NOT NULL, completed_calls INTEGER NOT NULL,
  skipped_json TEXT NOT NULL,                                  -- [{ nodeId, reason }]
  failure_code TEXT, failure_detail TEXT, pgids_json TEXT NOT NULL,
  started_at TEXT NOT NULL, finished_at TEXT) STRICT;
CREATE INDEX explain_jobs_by_flow ON explain_jobs (flow_id);

-- 종류 explain과 모델을 더해 다시 만든다. 모델은 실행의 것으로 채운다.
CREATE TABLE analysis_calls_new (
  id INTEGER PRIMARY KEY, run_id TEXT NOT NULL REFERENCES analysis_runs(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('flow','batch','explain')), batch_index INTEGER, outcome TEXT NOT NULL,
  duration_ms INTEGER NOT NULL, finished_at TEXT NOT NULL, model TEXT) STRICT;
INSERT INTO analysis_calls_new SELECT c.id, c.run_id, c.kind, c.batch_index, c.outcome, c.duration_ms, c.finished_at, r.model
  FROM analysis_calls c JOIN analysis_runs r ON r.id = c.run_id;
DROP TABLE analysis_calls;
ALTER TABLE analysis_calls_new RENAME TO analysis_calls;
CREATE INDEX analysis_calls_by_run ON analysis_calls (run_id);
```

- **설명 행이 있다는 것은 그 단계를 다 썼다는 뜻이다.** 분석기가 쓸 것이 없다고 했거나 앱이 모두 버렸어도 빈 행을 남긴다. 그래야 이어서 할 때 같은 단계를 되풀이하지 않는다.
- `explain_jobs`는 분석마다 한 행이고 마지막 작업을 적는다. 다시 시작하면 `skipped_json`을 뺀 나머지 칸을 새로 쓴다. `skipped_json`은 이번에 본 단계의 항목만 바꾼다(R452).
- 지도 쪽 표(`map_nodes`)에는 두지 않는다. 역할과 설명 두 줄(2-9)처럼 그 분석의 관찰이다.
- `analysis_calls`를 가리키는 외래 키는 없다. 그래서 외래 키 검사를 켠 채로 표를 바꿀 수 있다.
- `file_states`의 모양은 그대로다. 함께 볼 코드의 파일이 행으로 더해진다. 해시는 설명을 쓸 때의 파일이다.

## §3. 저장하는 값 (`src/shared/api.ts`)

```ts
export interface ExplainedSource {
  name: string; text: string;
  repoKey: string; path: string; line: number;
  /** 그 줄에서 시작하는 함수나 값의 끝 줄. 시작하는 것이 없거나 끝이 확실하지 않으면 null */
  lineEnd: number | null;
}
export interface StepExplanation {
  nodeKey: string;                 // 흐름 응답의 단계가 가진 key. 저장할 때는 node_id를 쓴다
  how: string | null;
  notes: LineText[];               // 줄의 순서
  sources: ExplainedSource[];      // 분석기가 준 순서
  missing: string[];
}
export type ExplainSkip = "file_changed" | "commit_gone" | "repo_missing";
```

## §4. API (`src/shared/api.ts`)

```ts
export interface FlowExplanationsResponse {
  explanations: StepExplanation[];
  steps: ExplainCount;
  /** 이 분석의 마지막 작업. covers: 이 흐름을 다룬다(모든 흐름이거나 이 흐름) */
  job: { status: ExplainStatus; covers: boolean; failureCode: FailureCode | null } | null;
}
/** 코드가 있는 서로 다른 단계. 남은 단계 = total - done - skipped */
export interface ExplainCount { total: number; done: number; skipped: number }

export interface ExplainEstimateResponse { estimate: ExplainEstimate; login: AnalyzerLogin }
/** 409 confirmation_required의 본문에도 같은 모양의 estimate가 온다 */
export interface ExplainEstimate {
  steps: number;
  calls: number;
  /** null: 이 모델로 잰 호출이 없다 */
  durationMs: number | null;
  /** explain 호출의 기록이 없어 작업 묶음 호출의 시간으로 낸 값 */
  fromBatches: boolean;
  skipped: Record<ExplainSkip, number>;
  model: string | null;
}

export interface StartExplanationsRequest { expectedCalls: number }
export interface StartExplanationsResponse { runId: string }

StatusResponse.activeRun += { kind: "analysis" | "explain" }
// 409 analysis_running의 본문 += { activeKind: "analysis" | "explain" | null }   시작하는 중이면 null
AnalysisRunDetail += { explain: RunExplaining | null }
// RunExplaining = { status: ExplainStatus; done: number; total: number; failureCode: FailureCode | null; failureDetail: string | null }
```

- `skipped`에는 마지막 작업이 적은 단계 가운데 설명 행이 없는 것만 센다. 작업이 없던 흐름에서는 0이다.
- `AnalysisRunDetail.explain`의 `total`은 이 분석의 코드가 있는 단계에서 건너뛴 것을 뺀 수다. 버튼으로 흐름 하나만 쓴 작업이면 그 흐름의 단계만 센다.
- `AnalysisRunDetail.warnings`의 끝에 R463의 한 줄이 붙을 수 있다. 저장된 `warnings_json`은 바뀌지 않는다.

## §5. 서버 안의 타입

```ts
// jobSlot.ts
export interface ActiveJob {
  kind: "analysis" | "explain";
  runId: string; workspaceId: number; sessionId: string;
  controller: AbortController;
  promise: Promise<void>;
}

// store/explainStore.ts
export interface CodeStep {
  nodeId: number; kind: NodeKind; name: string; role: string | null;
  repoKey: string; path: string; lineStart: number; lineEnd: number;
  blobSha1: string;
}
/** 확인을 마친 답. check.ts가 만들고 저장이 받는다 */
export interface ExplainedStep { explanation: StepExplanation; dropped: number; sourceFiles: FileStateRow[] }
```

## §6. 분석기에 주는 파일 (`runs/explain-<분석 id>/`)

| 파일 | 내용 |
|---|---|
| `repos.json` | 지금의 것과 같다: repoKey, displayName, copyPath |
| `flows.json` | 이 분석의 흐름마다 제목, 단계(이름, 종류, 레포, 경로, 줄, 역할), 연결(출발, 도착, 이유). 분석기가 이미 아는 것을 다시 찾지 않게 하고, 글의 언어를 알려 준다 |
| `steps-<k>.json` | 이 호출이 설명할 단계: `id`(1부터), 레포, 경로, 시작 줄, 끝 줄, 종류, 이름, 역할 |

세션의 기록(지시, 작업, 도구 결과)은 주지 않는다. 설명은 코드에 대한 것이고, 세션의 말을 근거로 삼으면 코드에 없는 이유를 적을 수 있다.
