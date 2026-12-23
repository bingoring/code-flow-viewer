# Domain Entities: 2-9 Step Roles and Outside Triggers

> [인덱스](index.md), [규칙](business-rules.md). domain-model의 §5.2, §5.3, §6.2, §9를 넓힌다. §6.4는 바꾸지 않는다.

## §1. 분석기 출력 (`src/shared/analyzerSchema.ts`)

```ts
export const TRIGGER_KINDS = ["schedule", "event", "external_call", "unknown"] as const;
export type TriggerKind = (typeof TRIGGER_KINDS)[number];

node:  { …, role?: string, notes?: { line: number; text: string }[] }
link:  { …, why?: string }
entry: { …, trigger?: { kind: TriggerKind; name: string; line?: { repo: string; path: string; line: number } } }
```

모두 선택 칸이다. 길이와 개수의 한계는 스키마에 넣지 않고 설명(`describe`)에만 적는다(R95).

| 상수 | 값 | 쓰는 곳 |
|---|---|---|
| `NAME_MAX` | 40 | `role`, `notes[].text`, `why`, `trigger.name` |
| `NOTES_MAX` | 2 | 노드 하나의 `notes` |

## §2. 검증기의 출력 (`src/server/verify/types.ts`)

```ts
VerifiedNode  += { role: string | null; notes: LineText[] }        // LineText = { line: number; text: string }
VerifiedLink  += { why: string | null }
VerifiedFlow.entries[n] += { trigger: Trigger | null }
// src/shared/api.ts
export interface Trigger { kind: TriggerKind; name: string; line: { repoKey: string; path: string; line: number } | null }
```

## §3. 저장 (마이그레이션 7, `step_roles_and_triggers`)

| 표 | 더하는 칸 | 값 |
|---|---|---|
| `node_observations` | `role TEXT` | 글 또는 NULL |
| `node_observations` | `notes_json TEXT` | `LineText[]` 또는 NULL(하나도 없을 때) |
| `link_observations` | `why TEXT` | 글 또는 NULL |
| `flow_entries` | `trigger_json TEXT` | `Trigger` 또는 NULL |

모두 NULL을 허용한다. 옛 행은 고치지 않는다. 지도 쪽 표(`map_nodes`, `map_links`)에는 두지 않는다. 글은 그 실행의 관찰이고, 다음 실행이 다르게 적을 수 있다.

## §4. API (`src/shared/api.ts`)

```ts
FlowGraphNode  += { role: string | null; notes: LineText[] }   // 옛 흐름: null, []
FlowGraphLink  += { why: string | null }
FlowGraphEntry += { trigger: Trigger | null }
```

`GET /api/flows/:id`의 응답만 바뀐다. 코드와 코드 상태의 경로는 그대로이고, 허용하는 파일에 트리거의 파일이 들어간다(R275).

## §5. 화면의 모델 (`src/web/flow/model.ts`)

```ts
FlowModel += {
  /** 연결마다(FlowGraph.links의 순서) 지나는 선의 id, 출발에서 도착까지 */
  linkWires: string[][];
  triggers: FlowTrigger[];          // 진입 경로의 순서
}
interface FlowTrigger {
  id: number;                       // 배치에서 쓰는 카드 id: 진입 단계 id의 음수. 단계 id는 1 이상이라 겹치지 않는다
  stepId: number;                   // 진입 단계
  cardId: number;                   // 그 단계의 카드
  scope: CardScope;                 // 그 카드와 같다
  trigger: Trigger;
}
Selection += { kind: "trigger"; stepId: number }
```

배치(`layout.ts`)에서 트리거는 `lane: OUTSIDE_LANE`인 카드이고, 그 선은 `LayoutWire`의 `outside: true`다. `outside`인 선은 `confirmed: false`이지만 확인 안 된 연결이 아니다(R282).
