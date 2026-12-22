# Business Logic Model: 2-8 Flow Screen Polish

> [인덱스](index.md), [규칙](business-rules.md). 여기 있는 계산은 모두 DOM 없이 시험할 수 있는 순수 함수로 둔다.

## §1. 목록의 자리 (R237~R240)

```ts
interface ListPlace { row: string | null; top: number; y: number } // row: 칸 제목(h3)의 id. null이면 맨 위
interface Pressed { row: string; href: string }
interface ListMemory { filter: SessionFilter; pages: number; openFlows: ReadonlySet<string>; place: ListPlace | null; pressed: Pressed | null }
```

1. `placeAt(rows: {key, top, bottom}[], edge, y)`: `y <= 0`이면 `{row: null, top: 0, y: 0}`. 아니면 `bottom > edge`인 첫 칸. `edge`는 머리의 아래쪽이다. 칸이 없으면 `null`(적지 않음).
2. 적는 때: `scroll`(passive), 링크의 클릭(캡처). 스크롤 이벤트가 아직 오지 않은 채 링크를 누를 수 있으므로 누를 때도 위치를 다시 잰다. 사용자가 스크롤하면 누른 칸은 지운다(멀리 있을 수 있다). `useLayoutEffect`로 듣고 지운다. 그래야 다른 화면이 그려진 뒤의 `scroll`이 목록의 자리로 적히지 않는다. `StrictMode`의 두 번째 실행도 안전하다: 읽을 때 지우지 않는다.
3. 되살리기: 첫 `ok` 뒤의 layout effect에서 `scrollFor(place, rows, y)`를 구해 `window.scrollTo`. 칸이 있으면 `y + (지금 top − 적은 top)`, 없으면 `place.y`.
4. 맞추는 동안(`settling`): 목록의 `ResizeObserver`가 부르면 3을 다시 한다. `wheel`, `touchmove`, `pointerdown`, `keydown`, 또는 우리가 놓은 값과 1px 넘게 다른 `scroll`이 오면 끝난다. 끝날 때까지 자리를 새로 적지 않는다(짧은 목록에서 잘린 값으로 덮어쓰지 않게).
5. 포커스: R240의 순서대로 찾아 `focus({preventScroll: true})`.

## §2. 너비 (R241~R243)

`clampWidth(w, grid, rem)` = `round(min(max(20rem, grid − 20rem), max(20rem, w)))`. `pressedWidth(now, grid, rem)` = `now > 24rem ? 24rem : clamp(grid / 2)`. `keyWidth(key, now, …)`는 다른 키면 `null`.

끌기: `pointerdown`에서 포인터를 잡고 흐름도에 「멈춤」을 알린다 → 움직일 때마다 `.flow-grid`의 `--panel`만 바꾼다 → `pointerup`/`pointercancel`에서 정한 값으로 적고 「멈춤」을 푼다 → 카메라가 크기 변화를 한 번 처리한다. 화면에 보이는 너비의 한계는 CSS의 `clamp`도 지킨다.

## §3. 다음 단계 (R248)

```ts
interface NextStep { card: FlowCard; verdict: Verdict; line: number | null }
stepsAfter(flow, model, stepId): NextStep[]
```

연결마다: 자기 자신이면 뺀다 → `at = evidence ?? claimed` → 없으면 `usesNoEvidence(kind, to)`일 때만 `contain`: 도착 노드의 `lineStart`, `register`: 이 노드의 `lineStart` → `isSameFile(at, node)`이면 `at.line`, 아니면 `null` → 안정 정렬.

줄 메모(`lineMarks.ts`): `marksOn(marks, line)`이 그 줄에 대한 말을 원인 → 근거 → 다음 단계 순서로 돌려준다. `toneOf(marks)`는 `cause`, `evidence`, `next`(확인된 것이 있을 때), 없음 가운데 하나다. `pressLeadsTo(marks)`는 다음 단계가 하나이고 확인됨일 때 그 단계다. `indentOf(text)`는 메모의 들여쓰기(최대 12칸, 탭은 8칸 자리까지)다. 수정 뒤의 줄에 다는 것은 `marksAfterEdit(steps, {edit, node, codeBasis})`가 정한다(R252).

## §4. 짝짓기 (R255, R256)

`splitRows(hunk)`: 줄을 차례로 읽으며 `-`와 `+`를 모은다. 그대로인 줄을 만나거나 끝나면 모은 것을 `max(지운 수, 더한 수)`개의 행으로 내보내고, 그대로인 줄은 양쪽에 같은 글을 둔다. 행마다 `before {n, text} | null`, `after {n, text} | null`, `changed`가 있다.

창: `windowOf(numbers, causeLines, opened)`가 지금의 `hunkWindow` 계산을 맡는다. 한 줄 비교는 `hunkWindow`가 줄로, 좌우 비교는 `rowWindow`가 행으로 부른다.

## §5. 앞뒤로 읽기 (R258)

```ts
interface SnippetRead { status; side: "before" | "after"; parts } // side: status가 말하는 방향
```

1. `firstRange(span, range)`: `range.to − span.from < 400`이면 `span.from`부터, 아니면 `max(span.from, range.from − 20)`부터 400줄.
2. 아래: 지금의 `nextRange`. 위: `[max(span.from, 첫 부분의 from − 400), 첫 부분의 from − 1]`.
3. 답은 `side`에 따라 앞이나 뒤에 붙인다. 한 번에 하나만 읽고 가장 새 요청만 센다.
4. 위에 붙일 때 화면은 지금 첫 줄의 자리를 재고, `flushSync`로 그린 뒤 밀린 만큼 패널을 스크롤한다. 부분의 `key`는 그 부분의 첫 줄 번호, 줄의 `key`는 줄 번호다. 차례를 `key`로 쓰면 React가 앞의 줄을 다시 써서 잰 줄이 다른 줄이 된다.
5. 파일의 끝은 답의 `totalLines`로 안다. 읽는 중 자리의 높이는 처음에는 단계의 줄 수, 그 뒤에는 읽을 줄 수다.
