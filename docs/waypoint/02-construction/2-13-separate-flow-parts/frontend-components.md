# Frontend Components: 2-13 Separate Flow Parts

> [인덱스](index.md), [규칙](business-rules.md). 색은 지금의 토큰만 쓴다. 모양은 [목업 사진](mockup/1c-gap-and-title.jpg)과 `mockup/polish.css`를 옮기되, index §7의 표에 적은 지름길은 옮기지 않는다.

## §1. 나무

```
FlowScreen
└ FlowCanvas
  ├ PartJumps                      (신규. 흐름도보다 앞, 묶음이 둘 이상일 때만)
  └ ReactFlow
    ├ 노드: 묶음의 순서 → 트리거, 단계
    ├ Lanes
    │ ├ .lane (묶음 번호 + 레포 키)
    │ └ PartTitles                 (신규. .lanes 안, aria-hidden)
    ├ WireMark
    └ ZoomButtons
```

`PartJumps`는 `ReactFlowProvider` 안에 있으므로 `useViewport`를 쓸 수 있다. 흐름도 상자의 크기는 이 부품이 `ResizeObserver`로 직접 본다. `useCamera`의 상태로 올리면 패널의 폭을 끄는 동안 흐름도 전체가 다시 그려진다.

## §2. props와 상태

| 부품 | props / 상태 |
|---|---|
| `PartTitles` | `parts: LayoutPart[]` |
| `PartJumps` | `parts: LayoutPart[]`, `canvas: RefObject<HTMLDivElement \| null>`, `onShow(index: number)`. 상태는 흐름도 상자의 크기와, 포커스가 있는 버튼의 묶음 번호다(R444) |
| `PartTitle` | `title: LayoutPart["title"]`. 제목과 버튼이 함께 쓴다 |
| `StepNode`, `TriggerNodeView` | 노드 데이터에 `intro?: string`(R446의 앞말). 배치가 바뀔 때만 만들어지므로 고를 때 노드가 새로 생기지 않는다(R169) |
| `StepCard`, `TriggerCard` | `intro?: string`. 카드 이름 앞에 붙인다. `cardLabel`은 그대로다 |
| `useCamera` | 돌려주는 값에 `showPart` |

## §3. 화면 글

| 자리 | 글 |
|---|---|
| 제목 | 「시작」 + 이름 + 종류 + 「외 N곳」 |
| 진입 경로가 없는 묶음 | 「시작점에서 이어지지 않는 단계」 |
| 버튼 | 묶음의 제목과 같은 글. 흐름도의 폭이 640px보다 좁으면 이름만 보인다. 「시작」, 종류, 「외 N곳」은 접근성 이름과 `title`에 남는다 |
| 버튼의 숨은 글 | 「위 묶음으로 가기: 」, 「아래 묶음으로 가기: 」 |
| 첫 카드의 이름 앞 | 「‹이름›에서 시작하는 묶음, 」, 「‹이름› 외 N곳에서 시작하는 묶음, 」, 「시작점에서 이어지지 않는 단계, 」 |

## §4. 모양

| 자리 | 값 |
|---|---|
| 제목 | 0.9375rem, 왼쪽 18px(레인 이름과 같은 자리), 칸 사이 8px. 「시작」, 종류, 「외 N곳」은 `--muted` 0.8125rem, 이름은 700 |
| 이름이 코드일 때 | 고정폭 글꼴 0.875rem |
| 버튼 | `.flow-button`에 둥근 모서리 100px, 가장자리에서 12px, 가로 가운데, `z-index: 5`, `max-width: calc(100% - 144px)`. 이름이 길면 줄인다. 전체 이름은 접근성 이름과 `title`에 있다 |
| 버튼의 화살표 | `chevron`을 돌려 쓴다. `--muted` |
| 고대비 모드 | 더할 것이 없는지 브라우저에서 확인하고, 있으면 `flow.css`의 `forced-colors` 블록에 둔다 |

버튼의 `title`은 줄어든 글을 마우스로 볼 때를 위한 것이고, 터치와 키보드에서는 누른 뒤의 제목과 카드에서 전체 이름을 볼 수 있다.
