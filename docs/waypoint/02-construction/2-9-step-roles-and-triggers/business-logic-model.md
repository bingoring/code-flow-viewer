# Business Logic Model: 2-9 Step Roles and Outside Triggers

> [인덱스](index.md), [규칙](business-rules.md). 화면의 계산은 모두 DOM 없이 시험할 수 있는 순수 함수로 둔다.

## §1. 강조할 선 (R261~R263)

```ts
type Tone = { side: "in" | "out"; near: boolean };
tonesOf(flow, model, selection): ReadonlyMap<string, Tone>   // 선의 id → 모양. 없으면 강조하지 않음
```

1. `selection`이 없거나 작업·연결이면 빈 지도다.
2. 먼저 넣은 것이 이기는 `put(선 id, tone)`을 쓴다. 넣는 순서가 R262의 우선순위다.
3. `through(links, side, near)`: 연결들의 `linkWires`를 모두 넣는다.
4. 앞뒤 경로 `linksBefore(stepId)`, `linksAfter(stepId)`: 연결을 따라 너비 우선으로 걷고, 지나간 연결을 모은다. 한 번 본 단계는 다시 걷지 않는다.
5. 단계: 바로 이어진 들어오는 연결 → 바로 이어진 나가는 연결 → `linksBefore` → `linksAfter`.
6. 트리거의 선: 그 진입 단계가 고른 단계이면 가까운 들어오는 선, `linksBefore`가 닿은 단계이면 먼 들어오는 선이다.
7. 묶음 카드: 카드로 오는 선(가까운, 들어오는) → 카드에서 나가는 선(가까운, 나가는) → 주인에서 이 묶음까지의 선(먼, 들어오는) → 주인의 `linksBefore`와 트리거 → 주인의 `linksAfter`.
8. 트리거: 그 선(가까운, 나가는) → 진입 단계의 `linksAfter`(먼, 나가는).

화면에 없는 선의 id가 들어 있어도 된다. 그려진 엣지가 자기 id로 찾는다.

## §2. 글을 받는 순서 (R268~R270)

```
분석기의 답 → parseFlowCallOutput: 공백 정리, 빈 글 지우기, notes 둘까지, 40자에서 자르고 truncatedFields에 적기
           → validateFlowOutput: 트리거 줄의 레포를 레포 키로(모르면 그대로 둠)
           → sanitizeFlows: 중복 연결의 why 옮기기, 트리거 버리기, 트리거 줄의 경로 검사
           → verifyRun: 노드·연결의 첫 글, 줄 설명의 범위, 트리거 줄의 파일 읽기
           → saveVerifiedRun
```

- `cutText(value, path, out)`: 공백을 정리한 글이 비면 `undefined`. 40자를 넘으면 39자 + 「…」이고 원래 길이를 적는다. 지금의 `cutString`은 그대로 둔다.
- 노드의 첫 글: 처음 나온 단계에서 `role`과 범위 안의 `notes`를 적고, 같은 키가 다시 나오면 비어 있는 쪽만 채운다. 범위는 늘 처음 위치다. 버린 설명은 나온 자리마다 센다.
- 트리거 줄: `reader.read(repo, path)`가 성공하고 `line <= lines.length`이면 남긴다. `read`는 파일 상태를 남기므로 R275의 파일 상태가 함께 생긴다. `read`는 틀린 줄의 파일 상태도 남기지만, 흐름의 파일은 저장된 트리거에서 구하므로 코드는 내주지 않는다.

## §3. 트리거를 버리는 순서 (R273, R274)

`sanitizeFlows`의 진입 경로 처리에서 한다.

1. 이름이 빈 트리거는 버리고 센다(이름은 앞에서 이미 정리되었다).
2. 진입 경로를 지울 때: 들어오는 연결 때문이면 트리거를 센다. 같은 단계의 둘째 진입 경로이면 첫째에 트리거가 없을 때만 옮기고, 있으면 센다.
3. 남은 진입 경로의 단계가 `cron`이나 `screen`이면 트리거를 버리고 센다.
4. 남은 트리거의 줄은 `checkPath(…, record = false)`로 본다. 틀리면 줄을 지우고 센다. 노드의 이유 코드에 섞이지 않게 `pathIssues`에는 적지 않는다.

## §4. 배치 (R281, R282)

- 트리거마다 `{ id: -stepId, lane: OUTSIDE_LANE, height: CARD_H, scope }` 카드와 `{ from: -stepId, to: cardId, confirmed: false, outside: true }` 선을 `layoutFlow`에 더한다. 레인의 순서는 `[OUTSIDE_LANE, ...model.lanes]`다.
- 열, 줄, 막힘 처리는 지금의 규칙(R142~R145)을 그대로 쓴다. 주 경로의 첫 단계는 첫 레포 레인의 첫 열이므로 트리거는 바로 위에 온다. 다른 레인의 첫 단계로 가는 선은 옆으로 나와 꺾인다.
- 내려오는 선의 x는 보통 `DROP_X`(36)이고 `outside`이면 `DROP_OUTSIDE_X`(148)다.
- `markPoint`는 `outside`인 선에는 부르지 않는다.

## §5. 줄에 다는 메모 (R278, R279)

`CodeMark`에 `{ kind: "text", line, text }`를 더하고 `next`에 `why: string | null`을 더한다.

- 순서는 원인, 근거, 다음 단계, 줄 설명이다. `toneOf`는 줄 설명을 보지 않는다.
- `textMarks(node)`는 노드의 `notes`를 메모로 바꾼다. `stepCode`와 `marksAfterEdit`가 `nextMarks` 뒤에 붙인다.
- `why`는 확인된 연결일 때만 `NextStep.why`에 넣고, 아니면 `null`이다. 그래서 쓰는 곳마다 다시 판단하지 않는다.
