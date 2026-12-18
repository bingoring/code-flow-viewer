---
artifact: frontend-components
build-spec: 2-5-flow-screen
status: IMPLEMENTED
updated: 2026-12-17
---

# Frontend Components: 2-5 Flow Screen

> 인덱스: [index.md](index.md). 규칙은 [business-rules.md](business-rules.md), 타입은 [domain-entities.md](domain-entities.md)를 따른다. 화면 목업은 [mockup/](mockup/)의 사진 일곱 장이고, 모두 예제 shop 데이터로 만들었다.

## 1. 컴포넌트 트리

```
App (src/web/App.tsx)           화면마다 ErrorBoundary로 감싼다(R129)
├─ HomePage                       지금의 서버 상태 화면
│  └─ RecentFlows                 최근 흐름 (2-6이 대신한다)
└─ FlowScreen (src/web/flow/)
   ├─ FlowHeader                  제목, 증상, 비율, 토글, 경고, 대체됨
   │  └─ Legend                   표시 설명
   ├─ FlowCanvas                  ReactFlowProvider 안
   │  ├─ Lanes                    레인 바탕, 왼쪽에 붙어 있는 레포 이름
   │  ├─ StepNode → StepCard      React Flow 노드, 그 안의 카드 본문
   │  ├─ FlowEdge                 연결선
   │  ├─ WireMark                 확인 안 된 연결의 「?」 버튼
   │  └─ ZoomButtons
   ├─ Timeline                    세션이 한 일
   └─ DetailPanel
      ├─ StepPanel                └─ StepEdits(DiffView), CodeBlock, StepsBefore, SeenBy(묶음에도), 묶음의 하위 단계 목록
      ├─ WirePanel                └─ CodeBlock
      └─ ActivityPanel            대응한 단계로 가는 버튼
```

아이콘은 `src/web/flow/icons.tsx`에 SVG로 직접 둔다(획 두께 1.75~2.2px, `currentColor`). 아이콘 라이브러리를 더하지 않는다.

## 2. 컴포넌트 상세

### FlowScreen
- **역할:** 데이터 읽기, 화면 상태, 선택을 맡는다.
- **props:** `flowId: number`.
- **로컬 상태:** 읽기 결과(흐름, 실행 정보, 코드 상태, 세션 보기), `ScreenState`, 패널을 연 요소의 키.
- **이벤트:** `select(selection, openerKey?)`와 `close()`다. 누른 요소의 키로 어디서 골랐는지 알 수 있고, 패널 안의 버튼은 키를 넘기지 않는다. 포커스가 갈 곳과 Esc가 닫을 것은 `focus.ts`의 순수 함수가 정한다(R164). 상태는 `screenReducer`로 모이고, 토글은 `onShow(범위, 켬)` 하나를 쓴다. Esc는 `keydown` 하나로 듣는다.
- 바깥 `main.flow-screen`이 컨테이너 질의의 기준이고 안쪽 `div.flow-grid`가 격자다(R166).
- **소비 데이터:** W1의 API 네 개.

### FlowHeader
- **props:** `flow`, `run`과 `codeStatus`(요청의 결과. 다시 읽는 동안에는 `null`), `model`, `latestFlows`(대체된 흐름일 때의 최신 흐름 목록, 아직이거나 실패면 `null`), 토글 값, `onShow(scope, show)`, `onRetry(part)`, `legendOpen`, `onLegendOpen`.
- 읽지 못한 것의 글과 「다시 시도」(`RetryButton`)는 한 묶음이다. 화면의 「다시 시도」는 모두 무엇을 다시 읽는지 이름에 적는다(예: 「다시 시도: 실행 정보」).
- 토글은 `<button aria-pressed>`이고 수가 0이면 그리지 않는다. 경고는 `<details>`다.
- 비율의 숫자는 `tabular-nums`다.

### Legend
- `<button aria-expanded>`와 바로 아래의 `<div>`다. Esc나 바깥을 누르면 닫히고 포커스는 버튼에 남는다. 포커스가 범례 밖의 요소로 옮겨 가도 닫히며, 이때 포커스는 그 요소에 둔다. 내용은 `LegendContent`로 따로 내보내 열지 않고도 정적 테스트로 볼 수 있게 한다.

### FlowCanvas
- **props:** `flow`, `model`, `layout`, `selection`, `openGroups`, `repoName`, `onSelect(selection, openerKey)`, `onClose`(빈 곳 누르기), `onToggleGroup`. `flow`와 `repoName`은 R165의 이름(레포, 이유)과 레인 이름에 쓴다.
- **React Flow 설정:** `nodesDraggable`, `nodesConnectable`, `nodesFocusable`, `edgesFocusable`, `elementsSelectable`, `zoomOnDoubleClick`은 `false`, `panOnScroll`은 `true`, `minZoom={0.15}`, `maxZoom={1.5}`. 출처 표시(「React Flow」)는 지우지 않는다.
- **누르기:** 위 설정에서는 React Flow가 노드 감싸개에 인라인 `pointer-events: none`을 붙이고 `ViewportPortal`도 `none`을 물려받는다. 그래서 카드 버튼, 하위 단계 버튼, 「?」에 `pointer-events: all`을 준다. 「?」에는 `nopan` 클래스를 더해 누르는 동작이 화면 끌기로 바뀌지 않게 한다. `Handle`에는 `isConnectable={false}`를 주고 보이지 않게 한다.
- 연결선 배열은 확인된 선, 확인 안 된 선 순서다(R147). 나중에 그린 선이 위에 보인다.
- 노드는 `position`, `width`, `height`를 배치에서 받아 넘긴다. React Flow가 크기를 재어 다시 그리지 않게 한다.
- 레인 이름은 연결선과 카드 뒤에 그린다. 앞에 두면 「전체 보기」로 축소했을 때 첫 카드의 판정과 포커스 표시를 가린다. 배율이 65%보다 낮으면 이름의 일부가 카드에 가려질 수 있다.
- 감싸는 `div`는 `overflow: clip`이다. 포커스 때 브라우저가 안쪽을 스크롤해 좌표가 어긋나는 일을 막는다.
- 붙은 뒤 `.react-flow` 요소의 `role`을 `group`으로 바꾼다(R165). 13.1.0에서 다시 그려도 값이 유지됨을 목업에서 확인했다.
- 화면 이동은 훅 `useCamera` 하나가 맡는다: 처음 위치, 고른 것과 포커스를 받은 것(`onFocus`에서 `:focus-visible`일 때) 보이기, 토글 뒤 첫 카드 보이기, 흐름도의 크기 변화(`ResizeObserver`), 움직임 줄이기.

### StepCard
- **props:** `card: FlowCard`, `repoName`, `open: boolean`, `selectedStepId: number | null`, `onSelect`, `onToggle`.
- `Handle`과 React Flow의 문맥을 쓰지 않는 순수한 컴포넌트다. `StepNode`가 `Handle` 두 개와 함께 감싼다. 그래서 `renderToStaticMarkup`으로 시험할 수 있다.
- 구조: 위 줄(에러 표시, 종류, 판정 배지), 아래 줄(이름, 등폭 글꼴), 오른쪽 아래 번호, 왼쪽 아래 「코드 바뀜」 칩. 펼친 묶음은 그 아래에 하위 단계 버튼이 36px 간격으로 온다(`childBox`와 같은 값).

### WireMark
- **props:** `wire`, `name`, `at: Point`, `selected`, `onSelect`. 24px 동그란 버튼이고 이름은 R165를 따른다.
- `at`은 `markPoint(layout, route)`의 값이고 버튼의 가운데다.

### Timeline
- **props:** `flow`, `items`, `sessionView`(읽은 결과. 오기 전에는 `null`), `onRetrySessionView`, `selection`, `onSelect`. 실패하면 제목 옆에 R130의 문장과 「다시 시도」를 보인다.
- `<ol>` 안에 버튼을 둔다. 가로로 스크롤하며 `overscroll-behavior-x: contain`이다. 오른쪽 끝의 항목이 잘려 보여 더 있음을 알린다.
- 고른 단계에 대응한 항목과 고른 작업의 항목은 동그라미를 채운다. 「추정」 항목은 골라도 점선 테두리를 유지하고 옅은 강조색으로 채우며, 바깥에 실선 테두리를 하나 더 둘러 색 없이도 고른 것을 알 수 있게 한다. 묶음 카드를 고르면 하위 단계의 항목도 채운다. 종류, 시각, 「추정」, 「단계 없음」은 자르지 않는다. 긴 단계 이름은 먼저 줄임표로 줄이고, 이름 자리가 2rem보다 좁아지거나 자를 수 없는 말이 들어가지 않는 항목만 두 줄이 된다. 시각은 `Intl.DateTimeFormat("ko-KR", { hour: "2-digit", minute: "2-digit", hour12: false })`로 적고, 날짜가 바뀌는 항목에는 날짜를 함께 적는다.

### DetailPanel
- `<aside aria-labelledby>`이고 제목은 `<h2 tabindex="-1">`이다. 닫기 버튼의 이름은 「세부 닫기」다.
- `overscroll-behavior: contain`, 안쪽 격자는 `minmax(0, 1fr)`이다. 절(`.panel section`)은 격자가 아니라 세로 flexbox다. WebKit에서 격자 안의 두 줄짜리 버튼이 한 줄 높이로 그려졌다.
- 고른 것이 바뀌면 패널을 새로 만든다(`key`). 패널 안의 버튼은 여는 요소의 키 없이 `onSelect`를 부르고, 제목의 ref는 `FlowScreen`이 준다.
- 패널들이 함께 쓰는 부분은 `PanelParts.tsx`, 목록은 `StepLists.tsx`, 버튼마다 무엇을 고르는지는 `panelRows.ts`(순수 함수)에 둔다.

### CodeBlock
- **props:** `file`(레포와 경로), `place`(제목에 적는 경로), `range`, `around`(앞뒤로 더 보일 줄 수), `marks: { line: number; label?: string }[]`, `tone: "cause" | "evidence"`, `fileState`(분석 뒤 파일의 상태, 모르면 `null`), `readSnippet`.
- 읽기는 `codeReader.ts`의 `openCode`가 맡고(React 밖), 그리기는 `CodeView`가 맡는다. 한 번에 읽는 줄 수의 상한은 서버와 함께 `src/shared/limits.ts`의 값을 쓴다.
- `<figure>`에 파일 경로와 줄 범위를 제목으로 두고, 줄마다 줄 번호(`user-select: none`)와 코드를 둔다. 안에서 가로로 스크롤하며 키보드로 스크롤할 수 있게 `tabindex="0"`과 이름을 단다.
- `cause`는 빨간색, `evidence`는 중립색 강조다. 근거 줄이 문제 줄로 보이지 않게 하기 위해서다.

### DiffView
- 줄 앞에 `+`/`-`를 글자로 두고 색을 더한다. 줄 번호는 수정 전과 뒤의 두 칸으로 둔다. 원인 줄에는 「원인」과 왼쪽의 빨간 선을 더한다. 긴 부분에서 보일 줄과 화면에 없는 원인 줄은 `causeLines.ts`가 정한다(R160). diff 위에 R160의 원인 글(이름, 파일과 줄, 판정과 이유)과 찾은 작업 번호를 적는 일은 `StepEdits`가 한다. 이 글은 diff가 없어도 보인다. 단계의 파일과 다른 파일의 수정이면 파일 경로도 적는다.

### RecentFlows
- **로컬 상태:** 읽는 중, 목록, 실패. 링크는 `<a href="#/flows/<id>">`다.

## 3. 전역 상태

없다. 상태 라이브러리를 더하지 않는다. 선택과 토글은 `FlowScreen`의 `useReducer` 하나가 갖는다. React Flow 안쪽의 viewport는 `useReactFlow`로만 다룬다.

## 4. 화면 상태

| 화면 | loading | empty | error | success |
|---|---|---|---|---|
| 흐름 화면 | 「흐름을 불러오는 중입니다.」(`role="status"`) | 단계가 없는 흐름: 「이 흐름에는 단계가 없습니다.」 | R130 | 흐름도 |
| 실행 정보 | 흐름과 함께 온다 | 해당 없음 | 「실행 정보를 불러오지 못함」과 「다시 시도」. 레인 이름은 레포 키의 마지막 조각 | 레인 이름, 경고 |
| 코드 상태 | 칩 없음 | 해당 없음 | 「코드가 바뀌었는지 확인하지 못함」과 「다시 시도」 | 칩 |
| 세션 보기 | 시각 자리를 비움 | 「이 흐름과 이어진 세션 작업이 없습니다.」 | 「세션 기록을 불러오지 못했습니다.」와 「다시 시도」 | 시각, 결과, diff |
| 코드 블록 | 「코드를 불러오는 중입니다.」. 높이를 줄 수만큼 미리 잡는다 | 줄이 없음: 「파일이 비어 있습니다.」 | 「코드를 불러오지 못했습니다.」와 「다시 시도」 | 코드 |
| 최근 흐름 | 「최근 흐름을 불러오는 중입니다.」 | 「아직 분석한 흐름이 없습니다.」 | 「최근 흐름을 불러오지 못했습니다.」와 「다시 시도」 | 목록 |

## 5. 상호작용

| 조작 | 결과 |
|---|---|
| 카드 누르기 / Enter / Space | 단계를 고르고 패널을 연다. 묶음 카드는 펼치거나 접는다 |
| 「?」 누르기 | 연결 패널을 연다 |
| 타임라인 항목 누르기 | 단계로 가거나 작업 패널을 연다 |
| 휠, 두 손가락 끌기, 빈 곳 끌기 | 흐름도를 옮긴다 |
| Ctrl/Cmd+휠, 두 손가락 벌리기, 확대 버튼 | 확대·축소한다 |
| Esc | 범례, 패널 순서로 하나씩 닫는다 |
| Tab | R164의 순서로 간다 |

강제 색상(`forced-colors: active`)에서는 채우기와 그림자가 사라지므로, 켠 토글, 고른 타임라인 항목, 표시한 코드 줄을 굵은 테두리나 바깥선으로 나타낸다.

누르는 순간의 크기 변화(press scale)와 등장 효과는 넣지 않는다. 자주 쓰는 조작이라 바로 반응하는 편이 낫다(better-ui).

## 6. 디자인 원본과 토큰

목업이 모양의 원본이고, 목업과 규칙이나 아래 표가 다르면 규칙과 표가 우선한다.

| 사진 | 보이는 것 |
|---|---|
| [1-overview.png](mockup/1-overview.png) | 넓은 화면의 처음 모습 |
| [2-error-step.png](mockup/2-error-step.png) | 에러 단계를 골랐을 때의 패널(원인과 수정, 입출력, 코드, 앞 단계) |
| [3-unconfirmed-link.png](mockup/3-unconfirmed-link.png) | 확인 안 된 연결, 다른 진입 경로와 떨어진 단계를 켠 모습, 「코드 바뀜」, 지금 코드로 분석한 띠 |
| [4-narrow.png](mockup/4-narrow.png) | 좁은 창(520px)에서 아래에 열린 패널 |
| [5-dark.png](mockup/5-dark.png) | 다크 모드, 펼친 묶음, 범례 |
| [6-filters.png](mockup/6-filters.png) | 펼친 묶음에서 확인 안 된 하위 단계를 고른 모습 |
| [7-sent-values.png](mockup/7-sent-values.png) | 「보냄」 단계의 「보내는 값」 |

목업에 없는 것은 「세션이 한 일로 건너뛰기」, 작업 패널, 원인이 다른 단계에 있을 때의 버튼, 하위 단계 줄의 에러·번호·「코드 바뀜」, 대체된 흐름의 문장, 최근 흐름 목록, 오류 화면이다. 목업의 닫기 버튼 이름(「세부 정보 닫기」)은 「세부 닫기」로 바꾼다.

### 색 토큰

지금 `src/web/app.css`의 색도 이 토큰으로 바꾼다.

| 토큰 | 라이트 | 다크 | 쓰는 곳 |
|---|---|---|---|
| `--bg` | `#fafaf9` | `#1c1917` | 바탕 |
| `--surface` | `#ffffff` | `#292524` | 카드, 패널, 머리글 |
| `--lane` | `#f2f1ef` | `#23201e` | 레인, 칩, 근거 줄 |
| `--fg` | `#1c1917` | `#f5f5f4` | 글, 번호 동그라미 |
| `--muted` | `#57534e` | `#b5afa9` | 보조 글, ✓ |
| `--line` | `#d6d3d1` | `#44403c` | 구분선, 버튼 테두리 |
| `--edge` | `#78716c` | `#a8a29e` | 카드 테두리, 확인된 연결선 |
| `--accent` / `--accent-soft` | `#1d4ed8` / `#e7edfd` | `#93c5fd` / `#1e2f4d` | 고른 것, 포커스, 켜진 토글 |
| `--accent-fg` | `#ffffff` | `#1c1917` | `--accent`로 채운 자리의 글 |
| `--problem` / `--problem-soft` | `#b91c1c` / `#fdecec` | `#fca5a5` / `#45201f` | 에러와 원인 |
| `--unsure` / `--unsure-soft` | `#8a4b00` / `#fdf0d9` | `#fbbf6b` / `#40300f` | 확인 안 됨, 코드 바뀜, 지금 코드 띠 |
| `--add` / `--add-fg` | `#e3f4e6` / `#14532d` | `#16331f` / `#bbf7d0` | diff의 더한 줄 |
| `--del` / `--del-fg` | `#fdecec` / `#7f1d1d` | `#45201f` / `#fecaca` | diff의 지운 줄 |

2026-12-17에 목업의 24쌍을 라이트와 다크에서 계산했다. 가장 낮은 값은 라이트 4.25:1(3:1이 기준인 테두리 쌍), 다크 6.01:1이고 모두 기준을 넘는다.

### 글자와 간격

| 쓰임 | 크기 / 굵기 / 줄 높이 |
|---|---|
| 흐름 제목(`h1`) | 1.125rem / 700 / 1.3 |
| 패널 제목(`h2`) | 1rem / 700 / 1.35, 이름은 등폭 글꼴 |
| 패널 절 제목(`h3`) | 0.8125rem / 600 / 1.4 |
| 본문, 판정 | 0.875rem / 400 / 1.5 |
| 머리글의 글과 버튼 | 0.8125rem / 400 / 1.5 |
| 카드 이름 | 0.8125rem / 600, 등폭 글꼴, 한 줄 |
| 칩, 배지, 카드의 종류, 번호 | 0.75rem / 400~700 |
| 코드, diff | 0.8125rem / 400 / 1.6, 등폭 글꼴 |

간격은 4px 단위다. 패널의 절 사이는 16px, 절 안은 8px이다. 모서리는 카드 10px, 버튼과 코드 블록 8px, 칩 6px이다. 글꼴은 시스템 글꼴만 쓴다. `body`에 `word-break: keep-all`과 `overflow-wrap: anywhere`를 둔다.

### 스타일 계층

React Flow 13은 스타일을 `@layer xyflow`에 둔다. 우리 스타일은 계층 없이 두어 늘 이긴다. React Flow의 `dist/style.css`를 JS에서 불러와 Vite가 파일 하나로 묶게 한다.
