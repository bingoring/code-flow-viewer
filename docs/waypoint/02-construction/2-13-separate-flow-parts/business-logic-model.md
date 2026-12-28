# Business Logic Model: 2-13 Separate Flow Parts

> [인덱스](index.md), [규칙](business-rules.md). 화면의 계산은 모두 DOM 없이 시험할 수 있는 순수 함수로 둔다.

## §1. 타입

```ts
// model.ts
export interface PartTitle { name: string; kind: NodeKind | null }      // null: 트리거의 이름
export interface FlowEntry { stepId: number; cardId: number; scope: CardScope; title: PartTitle }
FlowModel += { entries: FlowEntry[] }                                   // 주 진입 경로가 먼저, 나머지는 저장된 순서

// layout.ts
export interface LayoutPart {
  /** 제목 자리의 위쪽 끝, 흐름도 좌표. */
  y: number;
  /** 그려진 단계 카드의 id, 그리는 순서. 트리거는 없다. */
  cards: number[];
  /** 진입 경로가 없는 묶음이면 null. more: 첫째를 뺀 진입 경로의 수. */
  title: (PartTitle & { more: number }) | null;
  /** 첫 카드의 data-key: `trigger:<단계 id>` 또는 `card:<id>`. */
  first: string;
}
FlowLayout += { parts: LayoutPart[] }                                     // 묶음이 하나이면 []
FlowLayout.lanes[n] += { part: number }                                 // 묶음이 하나이면 0
```

`layoutFlow`는 `parts: []`와 `part: 0`을 돌려준다. `connectedParts(ids, wires)`는 이미 `layout.ts`에 있으므로 내보내서 쓴다.

R-1이 `layoutFlow`에 더한 넷째 인자 `views: LayoutParts[]`는 틈의 너비를 구하는 데만 쓰인다. 그 계산을 떼어 내 묶음마다 다시 하지 않게 한다. 이름이 `LayoutPart`와 비슷한 `LayoutParts`는 없앤다.

```ts
// layout.ts
export interface LayoutInput { laneOrder: string[]; cards: LayoutCard[]; wires: LayoutWire[] }
export type Gaps = ReadonlyMap<number, number>                            // 틈마다 GAP_X보다 넓은 만큼
export function widestGaps(views: LayoutInput[]): Gaps
export function layoutFlow(laneOrder, cards, wires, gaps?: Gaps): FlowLayout
```

## §2. 묶음 나누기 (R431~R433)

`partsOf(boxes, wires, entries): { ids: Set<number>; entries: FlowEntry[] }[]`

1. `boxes`(보이는 트리거와 카드)의 id로 `connectedParts`를 부른다. 선은 보이는 카드끼리의 `FlowWire`와 `triggerWire`다.
2. 묶음마다 `entries` 가운데 카드가 그 묶음에 있는 것을 순서대로 모은다. 넘겨받는 `entries`는 숨긴 범위를 이미 뺀 것이다.
3. 진입 경로가 있는 묶음을 첫 진입 경로의 차례로 늘어놓고, 없는 조각들을 합쳐 끝에 하나 더한다.

숨기고 펼치는 것과 범위의 관계는 `visibleFlow`가 정한다. `visibleFlow`의 결과에 `entries`를 더한다(`shown[e.scope]`).

## §3. 이어 붙이기 (R434~R437)

```
splitView(view, entries): { input: LayoutInput; entries }[]
  parts = partsOf(view.cards, view.wires, entries)
  parts.length < 2 → [view 그대로]                              // 레인의 순서도 지금과 같음
  묶음마다:
    cards     = view.cards 가운데 그 묶음의 것 (순서 그대로)
    laneOrder = [OUTSIDE_LANE, main 카드의 레포들, 나머지 카드의 레포들] (중복 없이, 나온 순서)
    wires     = 두 끝이 모두 그 묶음에 있는 선

layoutParts(split, gaps): FlowLayout
  split이 하나 → layoutFlow(…, gaps)
  y = -PART_HEAD
  묶음마다:
    one = layoutFlow(…, gaps)
    parts에 { y, cards, title, first }를 넣는다
    상자, 레인, 선의 점을 y + PART_HEAD만큼 내려 합친다. 레인에는 part 번호를 적는다
    y += PART_HEAD + one.bounds.height + PART_GAP
  bounds = { x: min(one.bounds.x), y: -PART_HEAD, 오른쪽: max(one.bounds.x + width), 아래쪽: y - PART_GAP }

layoutOf(model, show)
  gaps = widestGaps(토글의 네 조합마다 splitView(…)한 것을 모두)   // 조합과 묶음에 관계없이 같은 값
  layoutParts(splitView(지금 보이는 것), gaps)
```

`PART_HEAD = 48`, `PART_GAP = 40`이다. `markPoint`는 넘겨받은 배치의 선과 상자로 계산하므로 합친 배치에도 그대로 쓴다.

## §4. 가장자리 버튼에 쓸 묶음 (R442, R443)

```
headRoom(index, width) = index > 0 && width < 640 ? 52 : 8
top(p) = p.y * zoom + viewport.y
edgeParts(parts, viewport, size): { above: number | null; below: number | null }
  below = 첫 i: top(parts[i]) > size.height - 40
  above = 마지막 i: i + 1 < parts.length && top(parts[i]) < headRoom(i, size.width) - 0.5
                                        && top(parts[i + 1]) < headRoom(i + 1, size.width) + 32
```

높이나 폭이 0이면 둘 다 `null`이다. `below`와 `above`가 같은 묶음일 수는 없다(다음 묶음이 위에 있으면 그 묶음도 위에 있다).

## §5. 화면 옮기기 (R441~R445)

- `startViewport(bounds, focusBox, size, fill)`: `fill`이 참이고 세로로 다 들어오지 않을 때만 세로 자리를 `min(8 - bounds.y*zoom, max(size.height - MARGIN - (bounds.y + bounds.height)*zoom, 가운데로 놓는 값))`으로 막는다. `fill`은 `layout.parts.length > 0`이다.
- `headRect(part, index, near, size, zoom): Rect`: 제목을 보이게 할 때 `revealViewport`에 넘길 상자다. 가로는 `near`(함께 볼 카드)의 것을 써서 옆으로 움직이지 않게 한다. 세로는 `part.y + (MARGIN - headRoom)/zoom`부터 제목 자리의 끝까지다. 이 상자가 위쪽 여백(`MARGIN`)에 닿으면 제목 자리가 `headRoom`에 놓인다.
- `viewShowing(상자들, now, size, parts, head)`: 상자를 차례로 여백 안에 넣는다. `head`(묶음 번호)를 주면 마지막 상자 앞에 그 묶음의 `headRect`를 넣는다. 마지막 상자는 `showClear`로 옮긴다.
- `firstView`: `startViewport` 뒤에 주로 볼 단계와 그 묶음의 번호로 같은 식을 쓴다. 묶음이 하나이면 지금처럼 단계만 본다.
- `partView(part, index, firstBox, now, size)`: 세로는 `headRoom - part.y*zoom`, 배율은 그대로다. 그다음 첫 카드가 여백 24px 안에 들어오게 옮긴다. 낮은 화면에서 첫 카드가 제목보다 한참 아래에 있으면 제목이 밀려난다. 버튼의 자리는 비우지 않는다. 제목이 자기 자리에 있거나 이미 밀려나 있어서, 비우면 제목이 더 밀려나기 때문이다. 그래서 낮고 좁은 화면에서는 아래 버튼이 첫 카드의 일부를 덮을 수 있다.
- `showClear(parts, box, now, size, head)`: 상자를 여백 안으로 옮긴 뒤, 그 자리에서 버튼이 있는 가장자리(`edgeParts`)만 여백을 52px로 늘려 다시 옮긴다. 고른 것, 포커스한 것, 새 카드, 처음 화면의 주로 볼 단계에 쓴다. `head`가 있으면 위로 올리는 두 번째 이동은 그 제목이 R442의 자리에 닿는 데서 멈춘다. 제목이 이미 그보다 위에 있으면 하지 않는다. 위 버튼을 피해 내리는 이동은 제목을 밀어내지 않으므로 그대로 한다.
- `useCamera`가 `showPart(index)`를 함께 돌려준다:
  1. `acted`를 켠다.
  2. `move(partView(…), 키보드로 눌렀는지)`로 옮긴다. 움직임 줄이기는 `move`가 본다.
  3. 첫 카드에 `focus({ preventScroll: true })`를 한다. 이동안 `onFocus`는 `acted`만 켜고 화면을 옮기지 않는다.
- 펼쳐서 새 카드가 보일 때: `broughtIn(model, 지금 배치, 앞 배치)`가 보일 카드와 묶음을 고른다. `reveal([box, 그 카드], …, 묶음 번호)`를 부른다. 새 묶음이 없으면 번호가 -1이고 제목은 보지 않는다.
- 버튼을 그릴지는 `jumpsOf(edgeParts의 결과, 포커스가 있는 버튼, 묶음의 수)`가 정한다(R444).

## §6. 테스트

| 파일 | 확인하는 것 |
|---|---|
| `test/web/parts.test.ts`(신규) | 묶음 하나(결과가 `layoutFlow`와 같음), 둘, 셋, 같은 레포를 쓰는 둘, 트리거만 다른 둘, 토글의 네 조합에서 주 경로 카드의 가로와 세로 자리가 같음(첫 묶음에 되돌아가는 선이 있고, 다른 진입 경로가 둘째 묶음을 만드는 흐름), 진입 경로 둘이 단계를 함께 쓰는 하나와 「외 1곳」, 떨어진 조각 여럿이 마지막 하나로 모임, 확인 안 된 연결로만 이어진 하나, 필터 묶음의 하위 단계가 진입인 경우, A·B·C 순서(A와 C가 한 묶음), 되돌아가는 선이 있는 묶음의 `bounds`, `edgeParts`의 경계값 |
| `test/web/model.test.ts` | `entries`의 순서와 범위, 숨긴 진입 경로가 제목과 순서에 쓰이지 않음, 「다른 진입 경로」를 펼칠 때만 나뉘는 흐름 |
| `test/web/layout.test.ts` | 모든 카드가 `other`인 배치가 같은 카드가 `main`인 배치와 같음 |
| `test/web/camera.test.ts`, `useCamera.test.ts` | `fill`이 거짓이면 지금 값과 같음, 위아래 빈 곳, 에러 단계가 둘째 묶음에 있을 때 그 제목이 보임, `partView`의 폭 640px 경계와 낮은 화면, 화면 크기가 바뀐 뒤 포커스한 카드가 버튼에 덮이지 않음 |
| `test/web/flowCanvas.test.tsx` | 노드의 순서와 묶음의 첫 카드에만 붙는 앞말, 제목의 글, 버튼의 이름, 포커스가 있는 버튼이 남음(`jumpsOf`) |
| `test/web/stepCard.test.tsx`, `triggers.test.tsx` | R446의 이름. 첫 카드가 아닌 카드와 묶음이 하나인 흐름은 지금 이름 그대로 |
| `test/integration/flowScreenApi.test.ts`의 데모 테스트 | 데모 `parts`가 만들어지고 묶음이 둘임 |

이 레포의 테스트에는 DOM이 없다. 그래서 다음은 브라우저에서 확인하고 스테이지 문서에 결과를 적는다: 같은 레포의 레인이 묶음마다 그려짐, 버튼의 자리와 Tab 순서, `showPart` 뒤에 포커스가 화면을 다시 옮기지 않음, 움직임 줄이기, 패널이 덮을 때 버튼이 함께 꺼짐.
