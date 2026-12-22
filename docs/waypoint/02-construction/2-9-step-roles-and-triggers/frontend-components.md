# Frontend Components: 2-9 Step Roles and Outside Triggers

> [인덱스](index.md), [규칙](business-rules.md). 색은 지금의 토큰만 쓴다. 모양은 [목업 사진](mockup/1c-lines-both.png)과 `mockup/polish.css`를 옮긴다.

## §1. 나무

```
FlowCanvas
├ Cards · SelectedWire · Tones (context)
└ ReactFlow
  ├ 노드: trigger → TriggerCard, step → StepCard   (트리거는 첫 단계 바로 앞)
  ├ 엣지: FlowEdge → Wire (is-unsure | is-outside, is-in | is-out, is-far, is-selected)
  └ Lanes: OUTSIDE_LANE이면 「코드 밖」
DetailPanel
├ StepPanel: 역할 → 이유 → .panel-code → .panel-more(…, 안내 문장)
├ WirePanel: 이유 또는 「왜 부르는지」, 끝에 안내 문장
└ TriggerPanel: 설명 → .panel-code(분석기가 본 줄) → .panel-more(다음 단계)
```

## §2. 새 props와 상태

| 부품 | 더하는 것 |
|---|---|
| `Tones` | `ReadonlyMap<string, Tone>` context. `SelectedWire`처럼 엣지 데이터가 아니라 context로 전한다 |
| `Wire` | `outside?: boolean`, `tone?: Tone`. 범례도 이 부품으로 그린다 |
| `WireEdge` data | `outside: boolean` |
| `TriggerCard` | `trigger: FlowTrigger`, `selected`, `onSelect(stepId, openerKey)`. `data-key`는 `trigger:<단계 id>` |
| `NextStep`, `NextMark` | `why: string \| null` |
| `StepEdits` | `node.notes`를 `marksAfterEdit`에 넘긴다(새 prop 없음) |

## §3. 화면 글

| 자리 | 글 |
|---|---|
| 레인 | 「코드 밖」 |
| 트리거의 종류 | `schedule` 「예약 실행」, `event` 「이벤트」, `external_call` 「외부 호출」, `unknown` 「알 수 없음」 |
| 트리거 카드의 윗줄 | 「외부 트리거」 |
| 트리거 패널, 범례, 안내 문장 | R266, R280, R284의 글 |

## §4. 모양

| 자리 | 값 |
|---|---|
| 강조한 선 | R264의 굵기와 색. 화살촉도 같은 색 |
| 엣지 층 | `.react-flow__edges { isolation: isolate }`, 먼 선 `z-index: 1`, 가까운 선 `z-index: 2`. 리액트 플로가 `svg`에 인라인으로 적은 값을 덮으므로 `!important`를 쓴다 |
| 트리거 카드 | `border-radius: 100px`, `1.5px dotted var(--edge)`, 바탕 `var(--bg)`, 안쪽 여백 22px. 이름은 코드가 아니므로 본문 글꼴 |
| 트리거의 선 | `stroke-dasharray: 1.5 5`, `stroke-linecap: round`. 강조할 때는 `1.5 7.5` |
| 역할 | 본문 글씨, `text-wrap: pretty`. 이유가 바로 뒤에 오면 12px 가깝게 |
| 목록 칸의 「왜」 | 다음 줄에 `--muted`, 0.8125rem |
| 고대비 모드 | 굵기와 점선으로 구별되므로 더할 것이 없다. 고른 트리거의 테두리는 카드와 같은 `outline`이다 |
