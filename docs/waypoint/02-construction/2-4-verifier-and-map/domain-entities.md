---
artifact: domain-entities
build-spec: 2-4-verifier-and-map
status: IMPLEMENTED
updated: 2026-12-16
---

# Domain & Entities: 2-4 Verifier and Map

> 개념의 원본은 [domain-model](../../domain-model.md) §4~§9다. 이 문서는 그 개념을 타입과 표로 옮긴다. 규칙은 [business-rules.md](business-rules.md)에 있다.

## 1. 개체 개요

| 개체 | 위치 | 원본 |
|---|---|---|
| `ParsedLocator`, `NodeKey` | `src/shared/locator.ts` | domain-model §5.1 |
| `Verdict`, `ReasonCode` | `src/shared/verdicts.ts` | §5.2, §5.3, §5.6 |
| `VerifiedRun`(검증 결과, 저장 전) | `src/server/verify/types.ts` | §5~§7 |
| 마이그레이션 4 표 | `src/server/store/migrations.ts` | architecture §6 |
| `FlowGraph`(흐름 읽기 DTO), `CodeStatus` | `src/shared/api.ts` | §6, §4 |
| `StepVerdicts`(계산 결과) | `src/shared/flowVerdicts.ts` | §6.4 |

## 2. 개체 상세

### 2.1 판정과 이유 코드 (`src/shared/verdicts.ts`)

```ts
export const REASON_CODES = [
  "file_missing",          // 파일 없음
  "line_out_of_range",     // 줄 범위 밖
  "symbol_missing",        // 심볼 없음
  "string_missing",        // 근거 줄에 문자열 없음
  "evidence_outside_from", // 근거 줄이 출발 노드 밖
  "from_unconfirmed",      // 출발 노드가 확인 안 됨
  "registration_misplaced",// 등록 줄의 자리가 맞지 않음
  "not_in_registration",   // 등록 문장에 없음
  "repo_missing",          // 레포를 찾을 수 없음
  "no_evidence",           // 분석기가 근거를 대지 않음
  "locator_invalid",       // 위치자 형식 틀림 (2-4 추가)
  "path_outside_copy",     // 경로가 사본 밖 (2-4 추가)
  "file_unreadable",       // 파일을 읽지 못함 (2-4 추가)
  "edit_not_found",        // 수정 기록에 없음 (2-4 추가)
  "link_kind_mismatch",    // 연결 종류와 노드 종류가 맞지 않음 (2-4 추가)
] as const;
export type ReasonCode = (typeof REASON_CODES)[number];
export type Verdict = { confirmed: true } | { confirmed: false; reason: ReasonCode };
export const REASON_LABELS: Record<ReasonCode, string>; // 위 주석의 한국어 문구
```

- 저장할 때는 `verdict` 칸에 `confirmed`/`unconfirmed`, `reason` 칸에 코드(확인됨이면 NULL)를 쓴다.
- 진입 경로의 근거 판정은 `accepted`/`rejected`, 작업 대응 판정은 `match`/`guess`다(§6.2, §7.3의 「인정/탈락」, 「일치/추정」).

### 2.2 위치자와 노드 키 (`src/shared/locator.ts`)

```ts
export type ParsedLocator =
  | { kind: "endpoint"; method: string; path: string }                // "POST /orders/:id/pay"
  | { kind: "socket_event"; event: string }                            // "socket:order.updated"
  | { kind: "queue_action"; action: string }                           // "action:paymentRequested"
  | { kind: "cron"; job: string }                                      // "cron:expireCarts"
  | { kind: "screen"; route: string | null; component: string | null } // "screen:/checkout" | "screen:CheckoutPage"
  | { kind: "send"; linkKey: LinkKey; file: string; symbol: string }   // "send:action:x@src/a.ts#A.b"
  | { kind: "function" | "filter"; file: string; symbol: string }     // "src/a.ts#A.b"
  | { kind: "db_query" | "external_call"; file: string; symbol: string; target: string }; // "src/a.ts#A.b@db:orders"
export function parseLocator(kind: NodeKind, locator: string): ParsedLocator | null;
export function normalizeLocator(kind: NodeKind, locator: string): string; // 해석 성공: 정규화(메서드 대문자, 공백 한 칸), 실패: trim
export function nodeKey(repoKey: string, kind: NodeKind, locator: string): string; // `${repoKey}\u0000${kind}\u0000${normalizeLocator(kind, locator)}`
export function lastName(symbol: string): string;                    // "OrderService.pay" -> "pay"
export type Needle = { text: string; kind: "name" | "method" | "path" }; // 찾기 경계 규칙(R113)
export function registrationStrings(p: ParsedLocator | LinkKey, side: "receive" | "send"): Needle[]; // R114
export function containsNeedle(text: string, n: Needle): boolean; // R113 식별자 경계 찾기
```

- `send`의 연결 고리 부분은 `action:<값>`, `http:<메서드> <경로>`, `socket:<값>`이다. 심볼 자리에는 이름 없는 핸들러를 대신하는 시작점의 위치자(예: `POST /orders/:id/pay`)도 온다(§5.1).
- 해석은 공백을 앞뒤로 지운 뒤 한다. 해석에 실패하면 `null`이고, 노드 키는 공백을 지운 원문으로 만든다(R107). `@`와 `#`로 나누는 자리는 R107이 정한다.

### 2.3 검증 결과 (`src/server/verify/types.ts`, 저장 전)

```ts
interface VerifiedNode {        // 실행 안 노드 키마다 하나
  key: string; repoKey: string; kind: NodeKind; locator: string; name: string;
  path: string; lineStart: number; lineEnd: number; inputs: string[]; outputs: string[];
  verdict: Verdict;
  registrationEnd: number | null; // 시작점이면 등록 문장의 마지막 줄
}
interface VerifiedLink {        // 실행 안 (출발 키, 도착 키, 종류)마다 하나
  fromKey: string; toKey: string; kind: LinkKind;
  evidence: { repoKey: string; path: string; line: number } | null; // 판정에 쓴 줄(허용 범위로 찾은 줄)
  claimedLine: number | null;   // 분석기가 적은 줄
  linkKey: LinkKey | null;
  verdict: Verdict;
}
interface VerifiedFlow {
  index: number;                // 분석기 출력의 흐름 순번
  title: string; sessionTaskIndex: number | null;
  steps: { ref: string; nodeKey: string | null; group: { name: string; ownerRef: string } | null;
           child: { groupRef: string; order: number } | null; isError: boolean }[];
  links: { fromRef: string; toRef: string; linkIdx: number }[];       // VerifiedLink 색인
  entries: { stepRef: string; role: "main" | "other"; basis: EntryBasis; basisActivitySeq: number | null;
             basisVerdict: "accepted" | "rejected" | null }[];       // basis가 none이면 null
  debug: { symptom: Symptom; errorStepRef: string;
           causes: { stepRef: string; line: CauseLine; name: string; activitySeqs: number[]; verdict: Verdict }[] } | null;
}
type CauseLine = { kind: "state"; repoKey: string; path: string; line: number }
               | { kind: "edit"; fileEditIndex: number; beforeLine: number }
               | { kind: "unresolved"; repoKey: string; path: string; beforeLine: number }; // 수정 기록에 없음
interface VerifiedActivity { seq: number; kind: ActivityKind; summary: string;
  targets: { repoKey: string; path: string; lineStart?: number; lineEnd?: number; mentioned: boolean }[];
  mappings: { flowIndex: number; stepRef: string | null; verdict: "match" | "guess" | null }[]; }
interface FileStateRow { repoKey: string; path: string; state: "ok" | "missing" | "unreadable"; blobSha1: string | null } // R112
interface VerifiedRun { nodes: VerifiedNode[]; links: VerifiedLink[]; flows: VerifiedFlow[];
  activities: VerifiedActivity[]; fileStates: FileStateRow[]; warnings: string[]; }
```

### 2.4 마이그레이션 4 (`src/server/store/migrations.ts`)

```sql
CREATE TABLE map_nodes (
  id INTEGER PRIMARY KEY, workspace_id INTEGER NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  node_key TEXT NOT NULL, repo_key TEXT NOT NULL, kind TEXT NOT NULL, locator TEXT NOT NULL,
  name TEXT NOT NULL, first_run_id TEXT NOT NULL, last_run_id TEXT NOT NULL,
  UNIQUE (workspace_id, node_key)) STRICT;
CREATE TABLE node_observations (
  node_id INTEGER NOT NULL REFERENCES map_nodes(id) ON DELETE CASCADE, run_id TEXT NOT NULL REFERENCES analysis_runs(id) ON DELETE CASCADE,
  repo_key TEXT NOT NULL, path TEXT NOT NULL, line_start INTEGER NOT NULL, line_end INTEGER NOT NULL,
  registration_end INTEGER, inputs_json TEXT NOT NULL, outputs_json TEXT NOT NULL,
  verdict TEXT NOT NULL CHECK (verdict IN ('confirmed','unconfirmed')), reason TEXT,
  PRIMARY KEY (node_id, run_id)) STRICT;
CREATE TABLE map_links (
  id INTEGER PRIMARY KEY, workspace_id INTEGER NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  from_node_id INTEGER NOT NULL REFERENCES map_nodes(id) ON DELETE CASCADE, to_node_id INTEGER NOT NULL REFERENCES map_nodes(id) ON DELETE CASCADE,
  kind TEXT NOT NULL, UNIQUE (workspace_id, from_node_id, to_node_id, kind)) STRICT;
CREATE TABLE link_observations (
  link_id INTEGER NOT NULL REFERENCES map_links(id) ON DELETE CASCADE, run_id TEXT NOT NULL REFERENCES analysis_runs(id) ON DELETE CASCADE,
  evidence_json TEXT, claimed_line INTEGER, link_key_json TEXT,
  verdict TEXT NOT NULL CHECK (verdict IN ('confirmed','unconfirmed')), reason TEXT,
  PRIMARY KEY (link_id, run_id)) STRICT;
CREATE TABLE flows (
  id INTEGER PRIMARY KEY, workspace_id INTEGER NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  run_id TEXT NOT NULL REFERENCES analysis_runs(id) ON DELETE CASCADE, session_id TEXT NOT NULL, flow_index INTEGER NOT NULL,
  title TEXT NOT NULL, session_task_index INTEGER,
  status TEXT NOT NULL CHECK (status IN ('latest','superseded')), UNIQUE (run_id, flow_index)) STRICT;
CREATE INDEX flows_by_session ON flows (workspace_id, session_id, status);
CREATE TABLE flow_steps (
  id INTEGER PRIMARY KEY, flow_id INTEGER NOT NULL REFERENCES flows(id) ON DELETE CASCADE, ref TEXT NOT NULL,
  node_id INTEGER REFERENCES map_nodes(id) ON DELETE CASCADE, group_name TEXT, owner_step_id INTEGER REFERENCES flow_steps(id) ON DELETE CASCADE,
  group_step_id INTEGER REFERENCES flow_steps(id) ON DELETE CASCADE, child_order INTEGER, is_error INTEGER NOT NULL DEFAULT 0,
  UNIQUE (flow_id, ref)) STRICT;
CREATE TABLE flow_links (
  flow_id INTEGER NOT NULL REFERENCES flows(id) ON DELETE CASCADE, from_step_id INTEGER NOT NULL REFERENCES flow_steps(id) ON DELETE CASCADE,
  to_step_id INTEGER NOT NULL REFERENCES flow_steps(id) ON DELETE CASCADE, map_link_id INTEGER NOT NULL REFERENCES map_links(id) ON DELETE CASCADE,
  PRIMARY KEY (from_step_id, to_step_id, map_link_id)) STRICT;
CREATE TABLE flow_entries (
  id INTEGER PRIMARY KEY, flow_id INTEGER NOT NULL REFERENCES flows(id) ON DELETE CASCADE,
  step_id INTEGER NOT NULL REFERENCES flow_steps(id) ON DELETE CASCADE, role TEXT NOT NULL CHECK (role IN ('main','other')),
  basis TEXT NOT NULL, basis_activity_seq INTEGER,
  basis_verdict TEXT CHECK (basis_verdict IN ('accepted','rejected'))) STRICT;
CREATE TABLE debug_paths (
  flow_id INTEGER PRIMARY KEY REFERENCES flows(id) ON DELETE CASCADE, symptom_json TEXT NOT NULL,
  error_step_id INTEGER NOT NULL REFERENCES flow_steps(id) ON DELETE CASCADE) STRICT;
CREATE TABLE debug_causes (
  id INTEGER PRIMARY KEY, flow_id INTEGER NOT NULL REFERENCES flows(id) ON DELETE CASCADE,
  step_id INTEGER NOT NULL REFERENCES flow_steps(id) ON DELETE CASCADE, line_json TEXT NOT NULL, name TEXT NOT NULL,
  activity_seqs_json TEXT NOT NULL, verdict TEXT NOT NULL CHECK (verdict IN ('confirmed','unconfirmed')), reason TEXT) STRICT;
CREATE TABLE run_activities (
  run_id TEXT NOT NULL REFERENCES analysis_runs(id) ON DELETE CASCADE, seq INTEGER NOT NULL, kind TEXT NOT NULL,
  summary TEXT NOT NULL, targets_json TEXT NOT NULL, PRIMARY KEY (run_id, seq)) STRICT;
CREATE TABLE activity_mappings (
  flow_id INTEGER NOT NULL REFERENCES flows(id) ON DELETE CASCADE, seq INTEGER NOT NULL, step_id INTEGER REFERENCES flow_steps(id) ON DELETE CASCADE,
  verdict TEXT CHECK (verdict IN ('match','guess')), PRIMARY KEY (flow_id, seq)) STRICT;
CREATE TABLE file_states (
  run_id TEXT NOT NULL REFERENCES analysis_runs(id) ON DELETE CASCADE, repo_key TEXT NOT NULL, path TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('ok','missing','unreadable')), blob_sha1 TEXT, -- R112: 8 MiB 초과는 해시가 있어도 ok
  PRIMARY KEY (run_id, repo_key, path)) STRICT;
CREATE INDEX flows_by_run ON flows (run_id);
CREATE INDEX flow_links_by_flow ON flow_links (flow_id);
CREATE INDEX flow_entries_by_flow ON flow_entries (flow_id);
CREATE INDEX debug_causes_by_flow ON debug_causes (flow_id);
-- 작업 폴더나 실행을 지울 때 연쇄 삭제가 부모 행마다 표 전체를 훑지 않게 하는 외래 키 색인
CREATE INDEX node_observations_by_run ON node_observations (run_id);
CREATE INDEX map_links_by_from ON map_links (from_node_id);
CREATE INDEX map_links_by_to ON map_links (to_node_id);
CREATE INDEX link_observations_by_run ON link_observations (run_id);
CREATE INDEX flow_steps_by_node ON flow_steps (node_id);
CREATE INDEX flow_steps_by_owner ON flow_steps (owner_step_id);
CREATE INDEX flow_steps_by_group ON flow_steps (group_step_id);
CREATE INDEX flow_links_by_to ON flow_links (to_step_id);
CREATE INDEX flow_links_by_map_link ON flow_links (map_link_id);
CREATE INDEX flow_entries_by_step ON flow_entries (step_id);
CREATE INDEX debug_paths_by_error_step ON debug_paths (error_step_id);
CREATE INDEX debug_causes_by_step ON debug_causes (step_id);
CREATE INDEX activity_mappings_by_step ON activity_mappings (step_id);
ALTER TABLE analysis_runs ADD COLUMN verified INTEGER NOT NULL DEFAULT 0;
```

- 중복 제거(R110)를 거친 뒤 저장하므로 `flow_links`의 기본 키와 `activity_mappings`의 기본 키는 분석기 출력의 중복으로 깨지지 않는다.
- `analysis_runs.status`에는 CHECK 제약이 없다(마이그레이션 3). `verifying` 값을 더하는 데 표 변경이 필요 없다.
- 세션 정보(작업 원문, 파일 수정의 diff)는 마이그레이션 3의 `session_snapshot_json`에 이미 있다(불변 조건 8). 원인 줄의 `fileEditIndex`는 그 스냅숏의 `fileEdits` 배열 색인이다.

### 2.5 API (`src/shared/api.ts`)

```ts
export type AnalysisRunStatus = "queued" | "reading_session" | "preparing_code" | "analyzing" | "verifying"
  | "completed" | "failed" | "cancelled";
// AnalysisRunSummary에 verified: boolean 추가(R124, 작업 9)

export interface FlowListItem { id: number; runId: string; sessionId: string; title: string;
  sessionTaskIndex: number | null; status: "latest" | "superseded"; stepCount: number;
  confirmedSteps: number; countedSteps: number; }            // 확인 비율(R127)
export interface FlowListResponse { flows: FlowListItem[] }

export interface FlowGraphNode { key: string; repoKey: string; kind: NodeKind; locator: string; name: string;
  path: string; lineStart: number; lineEnd: number; registrationEnd: number | null;
  inputs: string[]; outputs: string[]; verdict: Verdict; }
export interface FlowGraphStep { id: number; ref: string; node: FlowGraphNode | null;
  group: { name: string; ownerStepId: number } | null; child: { groupStepId: number; order: number } | null;
  isError: boolean; sessionSeen: boolean; }                   // sessionSeen: 「일치」 대응이 있음(§6.3)
export interface FlowGraphLink { fromStepId: number; toStepId: number; kind: LinkKind;
  evidence: { repoKey: string; path: string; line: number } | null; linkKey: LinkKey | null; verdict: Verdict; }
export interface FlowGraphEntry { stepId: number; role: "main" | "other"; basis: EntryBasis;
  basisActivitySeq: number | null; basisVerdict: "accepted" | "rejected" | null; }
export interface FlowGraph { id: number; runId: string; sessionId: string; title: string;
  sessionTaskIndex: number | null; status: "latest" | "superseded"; codeBasis: CodeBasis | null;
  steps: FlowGraphStep[]; links: FlowGraphLink[]; entries: FlowGraphEntry[];
  debug: { symptom: Symptom; errorStepId: number;
    causes: { stepId: number; line: CauseLine; name: string; activitySeqs: number[]; verdict: Verdict }[] } | null;
  activities: { seq: number; kind: ActivityKind; summary: string; stepId: number | null; verdict: "match" | "guess" | null }[]; }
export interface FlowGraphResponse { flow: FlowGraph; verdicts: StepVerdicts }

export interface CodeStatusFile { repoKey: string; path: string;
  state: "same" | "changed" | "missing" | "unknown" | "repo_missing"; } // R126
export interface CodeStatusResponse { comparedWithDefault: boolean; files: CodeStatusFile[] }
```

### 2.6 단계 판정 결과 (`src/shared/flowVerdicts.ts`)

```ts
export interface StepVerdicts {
  scope: "main" | "all" | "entry";            // 주 경로가 있으면 main, 없으면 all, entryStepId를 주면 entry
  stepVerdicts: Record<number, boolean>;     // 계산 범위의 단계 id → 확인됨(묶음 단계 포함)
  confirmedSteps: number; countedSteps: number; // 확인 비율의 분자·분모(묶음 자체는 빼고 하위 단계는 넣음)
}
export function computeStepVerdicts(flow: Pick<FlowGraph, "steps" | "links" | "entries">, entryStepId?: number): StepVerdicts;
```
