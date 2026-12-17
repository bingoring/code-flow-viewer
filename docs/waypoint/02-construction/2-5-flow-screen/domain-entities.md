---
artifact: domain-entities
build-spec: 2-5-flow-screen
status: IMPLEMENTED
updated: 2026-12-17
---

# Domain Entities: 2-5 Flow Screen

> 인덱스: [index.md](index.md). 개념의 원본은 [domain-model](../../domain-model.md) §4, §6, §7이고, 흐름 읽기 API의 타입은 [2-4 domain-entities](../2-4-verifier-and-map/domain-entities.md) §2.5·§2.6이다. 이 문서는 2-5가 더하는 타입만 적는다.

## 1. 엔티티 개요

| 엔티티 | 어디에 있나 | 설명 |
|---|---|---|
| 흐름 그래프, 코드 상태, 분석 실행 상세 | 2-3·2-4의 API | 흐름 그래프의 연결에 `claimed` 한 칸을 더하고 나머지는 그대로 쓴다 |
| 세션 보기(`SessionViewResponse`) | 새 API | 이 흐름에 대응된 작업의 상세와, 이 흐름과 관련된 파일 수정(diff) |
| 코드 조각(`CodeSnippetResponse`) | 새 API | 단계의 파일 한 조각. 분석 때 내용인지, 지금 내용인지를 함께 알린다 |
| 흐름 모델(`FlowModel`) | 화면 메모리 | API 응답을 카드, 연결선, 레인, 번호로 바꾼 값. 순수 함수의 결과다 |
| 배치(`FlowLayout`) | 화면 메모리 | 카드와 연결선의 좌표. 순수 함수의 결과다 |
| 선택(`Selection`)과 화면 상태 | React 상태 | 고른 단계·연결·작업, 펼친 묶음, 토글 |

새 테이블은 없다. `link_observations`에 칸 하나를 더하는 마이그레이션 5가 있다(§2.0). 화면은 브라우저 저장소(`localStorage` 등)를 쓰지 않는다.

## 2. 엔티티 상세

### 2.0 분석기가 근거로 댄 줄 (2-4 계약 확장, R172)

```ts
// src/shared/api.ts의 FlowGraphLink와 src/server/verify/types.ts의 VerifiedLink에 더한다.
/** Where the analyzer said the evidence is, whatever the verdict. null: no evidence given, a kind that uses none, a path outside the copies, or a run from before migration 5. */
claimed: { repoKey: string; path: string; line: number } | null;
```

```sql
-- migration 5, name: link_claims
ALTER TABLE link_observations ADD COLUMN claimed_json TEXT;
```

지금은 확인 안 된 연결의 `evidence`가 거의 늘 `null`이고 줄 번호(`claimed_line`)만 저장되므로, 화면이 「분석기가 무엇을 보고 이었다고 했는지」를 보일 수 없다. `claimed_line`은 그대로 둔다. 값은 `links.ts`의 새 함수 `claimedEvidence(link: LinkClaim, to: VerifiedNode, pathIssues: Set<string>)`가 구하고 `verifier.ts`가 담는다. `LinkVerdict`와 `verifyLink`는 바꾸지 않는다.

### 2.1 새 API 타입 (`src/shared/api.ts`)

```ts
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
  omittedLines: number;
  cutLines: boolean;
  /** Lines after the edit that changed, from the whole diff and not from what the limit leaves of it. Null when hunks is null. */
  afterRanges: LineRange[] | null;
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
```

| 값 | 규칙 |
|---|---|
| `activities` | 이 흐름에 대응된 작업(단계 없는 대응 포함), 증상을 확인한 작업, 원인을 찾은 작업. 순번 순서이고 중복이 없다(R134) |
| `edits` | 원인 줄의 `fileEditIndex`가 가리키는 수정과, 이 흐름에 대응된 작업의 순번이 `activitySeqs`에 든 수정(R134) |
| `noDiff` | `hunks`가 있으면 `null`. 없을 때: `diffTimedOut`이면 `timed_out`, 그 수정의 작업에 파일 수정 도구(2-2 R68)가 하나도 없으면 `other_tool`, 나머지(수정 전이나 뒤의 내용을 모름)는 `unknown_content` |
| `omittedLines` | 1,000줄을 넘어서 뺀 줄 수. 원인 줄이 든 부분부터 담는다 |
| `afterRanges` | 자르기 전의 diff에 `afterRangesOf`를 쓴 값. 잘린 부분으로는 바뀐 줄을 알 수 없어서 따로 준다(R160 ③) |
| `otherActivities` | 스냅숏의 작업 수에서 이 흐름에 대응된 작업 수를 뺀 값 |
| `lines` | `from`부터의 줄. 한 번에 400줄까지, 한 줄은 500자까지(R138) |

### 2.2 배치 타입 (`src/web/flow/layout.ts`)

`LayoutCard`, `LayoutWire`, `Box`, `Route`, `Point`, `FlowLayout`, `CardScope`와 크기 상수는 [layout-reference.md](layout-reference.md)의 코드가 원본이다. `LayoutWire.confirmed`는 `FlowWire.confirmed`를 그대로 넘긴 값이고, 선이 꺾이는 자리를 나누는 데만 쓴다(R147).

### 2.3 흐름 모델 (`src/web/flow/model.ts`)

```ts
export type StepMark = "confirmed" | "unconfirmed" | "detached";
export type StaleMark = "changed" | "missing" | "repo_missing";

export interface FlowCard {
  id: number; // flow step id
  lane: string; // repo key
  scope: CardScope; // which toggle shows the card: main = always shown (R139)
  kind: NodeKind | "group";
  name: string;
  mark: StepMark;
  seen: boolean; // solid border
  error: boolean;
  stale: StaleMark | null;
  /** Timeline numbers of the matching activities, ascending. */
  numbers: number[];
  /** Group cards only, in child order. */
  children: FlowCard[];
}

export interface FlowWire {
  id: string; // `${from}>${to}` with card ids
  from: number;
  to: number;
  /** Indexes into FlowGraph.links. */
  links: number[];
  confirmed: boolean;
}

export interface TimelineItem {
  number: number; // 1..N in this flow
  seq: number;
  kind: ActivityKind;
  summary: string;
  stepId: number | null;
  match: "match" | "guess" | null;
}

export interface FlowModel {
  lanes: string[]; // repo keys, top to bottom: those of the main cards first (R141)
  cards: FlowCard[]; // every card of the flow, in visit order
  wires: FlowWire[];
  timeline: TimelineItem[];
  otherEntries: number;
  detachedSteps: number; // steps with mark "detached", groups not counted
  ratio: { confirmed: number; counted: number };
  /** Card that shows a step: its group card for a child step, else itself. */
  cardOf: Map<number, number>;
}
```

### 2.4 선택과 화면 상태 (`src/web/flow/screenState.ts`, `Selection`은 `FlowScreen.tsx`)

```ts
export type Selection =
  | { kind: "step"; stepId: number }
  | { kind: "wire"; wireId: string }
  | { kind: "activity"; seq: number };

interface ScreenState {
  selection: Selection | null;
  openGroups: ReadonlySet<number>; // group step ids
  showOther: boolean;
  showDetached: boolean;
}
```

| 값 | 처음 값 |
|---|---|
| `selection` | `null` |
| `openGroups` | 에러 단계를 하위 단계로 가진 묶음만 |
| `showOther`, `showDetached` | 에러 단계나 원인이 붙은 단계의 카드가 그 범위에 있으면 `true`, 아니면 `false`. 주 경로가 없으면 두 토글이 없고 모든 카드를 보인다(R139) |

### 2.5 화면 주소 (`src/web/route.ts`)

```ts
export type Route = { page: "home" } | { page: "flow"; flowId: number } | { page: "unknown" };
export function parseRoute(hash: string): Route;
```

### 2.6 이름표 (`src/shared/labels.ts`)

| 값 | 문구 |
|---|---|
| `NodeKind` | `screen` 화면, `send` 보냄, `endpoint` 엔드포인트, `filter` 필터, `function` 함수, `queue_action` 큐 액션, `external_call` 외부 호출, `socket_event` 소켓 이벤트, `cron` 예약 작업, `db_query` DB 조회 |
| 묶음 카드 | 묶음 |
| `LinkKind` | `call` 호출, `register` 등록, `contain` 포함, `boundary` 서비스 경계 |
| `ActivityKind` | `read` 읽기, `search` 검색, `run` 실행, `edit` 수정, `external` 외부 조회 |
| `StaleMark` | `changed` 코드 바뀜, `missing` 지금 파일 없음, `repo_missing` 지금 레포 없음. 이유 문구 「파일 없음」(분석할 때 없었음)과 구별한다 |

`REASON_LABELS`(`src/shared/verdicts.ts`)는 여섯 문구를 바꾼다(R154).

## 3. 관계

- `FlowCard.id`와 `FlowGraphStep.id`는 같은 값이다. 하위 단계의 카드는 묶음 카드의 `children` 안에 있다.
- `FlowWire.links`는 두 카드를 잇는 `FlowGraph.links`의 자리 번호다. 연결 하나는 연결선 하나에만 든다.
- `FlowEdit.index`와 `CauseLine.fileEditIndex`가 같으면 그 수정이 원인 줄을 담는다.
- `TimelineItem.seq`와 `FlowActivityDetail.seq`는 같은 작업이다. 타임라인은 흐름 그래프만으로 그리고, 시각과 결과는 세션 보기 응답이 오면 채운다.

## 4. 상태와 영속성

- 서버에 새로 저장하는 값은 `claimed_json`뿐이다. 새 API는 저장된 흐름, 세션 스냅숏, 파일 상태와 지금 파일을 읽기만 한다.
- 화면 상태는 흐름 id가 바뀌면 처음 값으로 돌아간다. 새로 고침하면 주소의 흐름만 남는다.

## 5. 허용값

| 칸 | 허용값 |
|---|---|
| `flowId` | 2-4와 같은 양의 정수(`/^[1-9][0-9]{0,15}$/`) |
| 코드 조각의 `from`, `to` | 1 이상의 정수, `to - from + 1 ≤ 400` |
| 코드 조각의 `repo`, `path` | 이 흐름의 파일 상태(`loadFlowFiles`)에 있는 짝만 |
