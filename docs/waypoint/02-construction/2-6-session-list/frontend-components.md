---
artifact: frontend-components
build-spec: 2-6-session-list
status: DRAFT
updated: 2026-12-18
---

# Frontend Components: 2-6 Session List and Settings

> 인덱스: [index.md](index.md). 규칙은 [business-rules.md](business-rules.md), 타입은 [domain-entities.md](domain-entities.md), 흐름은 [business-logic-model.md](business-logic-model.md)를 따른다. 디자인 방향과 토큰은 [design.md](design.md)에 있다. 화면 목업은 [mockup/](mockup/)의 사진 아홉 장이고, 직접 만든 예제 데이터(`shop-api`, `shop-web` 레포)로 그렸다. 화면 문구는 규칙에 적힌 글자가 원본이다.

## 1. 컴포넌트 트리

```
App (src/web/App.tsx)              화면마다 ErrorBoundary(key = routeKey(route))로 감싼다(R129, R173). LiveProvider가 연결 하나를 모든 화면에 준다(R183)
├─ AppHeader (src/web/AppHeader.tsx)     앱 이름, 「세션」「설정」, 실시간 상태 점과 글, 멈춤·서버 없음 띠(R174, R183)
├─ MetaRow (src/web/MetaRow.tsx)         메타 줄 방식(R190): 항목 `span` 사이에 화면 밖 「, 」
├─ SessionListScreen (src/web/sessions/)
│  ├─ RunningBand                  다른 세션이 분석 중일 때의 띠(R194)
│  ├─ SessionFilters               작업 폴더 선택, 세션 찾기(R187)
│  ├─ SessionDay                   날짜 머리와 그날의 세션 목록(R190)
│  ├─ SessionRow                   한 세션(R190~R192)
│  │  ├─ Mark                      분석 상태 표시(R233)
│  │  ├─ RowStatus                 분석 상태와 버튼(R192)
│  │  ├─ SessionFlows              펼친 흐름 목록(R193)
│  │  └─ StartConfirm              시작 확인(R195~R198)
│  └─ 더 보기 버튼, 개수 글        (R188)
├─ ProgressScreen (src/web/progress/)
│  ├─ ProgressSteps                단계 목록, 표시는 Mark(R205, R206, R233)
│  ├─ FailureBand                  실패 글(R204)
│  ├─ CancelConfirm                취소 확인(R209)
│  ├─ StartConfirm                 실패 뒤 「다시 분석」(R209)
│  └─ RunFacts                     옆 칸(aside)의 사실 줄과 버튼(R208, R209)
├─ SettingsScreen (src/web/settings/)
│  ├─ RegisterForm                 작업 폴더 등록(R214)
│  ├─ WorkspaceCard                작업 폴더 하나(R215~R218)
│  │  ├─ RepoTable                 레포 표와 기본 사본 선택(R215, R216)
│  │  └─ DeleteConfirm             지우기 확인(R218)
│  ├─ ModelSetting                 분석 모델(R219)
│  ├─ ProbeSection                 분석기 점검(R220)
│  └─ ServerSection                서버 정보(R221)
└─ FlowScreen                       2-5 그대로에 머리 맨 위의 「세션 목록」 링크(`#/`)를 더한다(R174). 「첫 화면」 링크 글은 「세션 목록」으로 바꾼다
```

지우는 것: `src/web/HomePage.tsx`, `src/web/RecentFlows.tsx`, `src/web/flow/data.ts`의 최근 흐름 읽기와 그 테스트(R175). `describeProbe`, `probeRequestErrorText`는 `ProbeSection`이 쓰도록 `format.ts`에 남기고 R220에 맞게 고친다. `describeProbe`는 통과한 점검(`outcome: "ok"`)만 받아 `{ text, meta: string[] }`(머리 글과 메타 항목)를 돌려준다. 실패는 `FailureReason`(R204의 짧은 글과 `PROBE_NEXT_TEXT`의 할 일)과 `FailureDetail`로 그린다.

새 아이콘(`src/web/flow/icons.tsx`에 더함, 16px 격자, 같은 획 두께와 `currentColor`): 브랜치(`branch`), 점(`dot`, 흐름 0개 표시). 체크(`check`), 경고(`warning`), 오류(`error`), 펼침(`chevron`), 가로줄(`minus`, 취소 표시)은 다시 쓴다.

## 2. 컴포넌트 상세

### LiveProvider와 훅 (`src/web/serverEvents.ts`)
- **역할:** `LiveConnection` 하나를 만들어(`main.tsx`) 탭의 `EventSource` 하나를 열고 닫는다(W4). 연결, 타이머, 보임 상태는 모두 `LiveConnection`이 다루고, React 쪽은 얇게 감싸기만 한다.
- **면:** `useLiveState(): LiveState`, `useServerEvent(kind, handler)`(핸들러는 `ref`에 두어 다시 그려도 구독이 바뀌지 않음), `useReread(handler)`, `useRetryNow(): () => void`(「다시 연결」이 부르는 `LiveConnection.retryNow`).
- 테스트 환경에 DOM이 없으므로(`vitest`만 있고 jsdom이 없다) `nextLiveState`는 순수 함수로, `LiveConnection`은 가짜 `EventSource`·보임 상태·타이머·상태 읽기를 넣어 본다. 훅은 `renderToStaticMarkup`으로 그려지는지만 본다.

### AppHeader
- **props:** `route: Route`.
- `header` 안에 막대(`div.app-bar`: 앱 이름 링크, `nav aria-label="화면"`, 실시간 상태 점과 글 `p.live`)를 두고, `stopped`와 `offline`일 때만 막대 아래에 띠(`div.live-band`: 글과 「다시 연결」 버튼)를 둔다. 상태 글은 라이브 영역이 아니다(바뀔 때마다 읽으면 시끄럽다). 상태별 글은 business-logic-model §3.1의 표를 따른다.
- 머리는 자기 높이를 `ResizeObserver`로 재어 루트의 `--header-block-size`에 쓰고(떠날 때 지움), 페이지의 `scroll-padding-block-start`가 그 값에 `--s2`를 더해 쓴다(R228, WCAG 2.4.11). 머리는 `overflow-wrap: normal`이고 이름, 탭, 상태 글은 `white-space: nowrap`이다. 30rem 이하에서는 열림과 다시 연결하는 중의 글을 화면 밖으로 옮기고 탭의 좌우 여백을 8px로 줄인다(R183, R229). 띠의 명령 「(/code-flow-viewer:open)을」은 `span.keep`(`inline-block`)으로 한 덩어리로 줄을 바꾼다.

### MetaRow
- **props:** `items: ReactNode[]`, `className`. `p` 안에 항목마다 `span`을 두고 항목 사이에 `span.visually-hidden`(「, 」)을 둔다. 보이는 구분 글자는 없고 `gap`(16px)으로 나눈다. 항목은 줄 끝에서 통째로 다음 줄로 가고, 한 줄보다 길 때만 안에서 줄을 바꾼다. 세션 칸의 메타, 작업 폴더의 메타, 분석 중 띠의 라이브 영역, 점검 결과가 쓴다(R190).

### SessionListScreen
- **역할:** W5의 읽기, 거르기와 보이는 개수, 펼친 확인 하나(`openConfirm: sessionId | null`), 펼친 흐름 목록(`Set<sessionId>`).
- **소비 데이터:** `GET /api/workspaces`, `…/:id/sessions`, `…/:id/analyses`, `GET /api/status`(`activeRun`만). 모든 읽기는 화면의 `ReloadQueue<SessionListScope>` 하나를 지난다(R185).
- 읽는 중: 「세션을 불러오는 중입니다.」(`role="status"`). 작업 폴더 목록을 읽지 못하면 「세션을 불러오지 못했습니다.」와 「세션 다시 읽기」.

### SessionRow
- **props:** `item: SessionItem`, `state: RowState`, `previousFlows: { run; count } | null`(`latestVerifiedFlows`, R192), `blockedBy: { runId; title } | null`, `confirmOpen`, `flowsOpen`, `onToggleConfirm`, `onToggleFlows`.
- `li.session`은 격자(시각, 표시, 내용, 상태 15rem, 버튼 13rem)다. 68rem 이하에서는 네 열(상태 14rem)이고 `div.s-main`이 두 행을 차지하며 버튼은 상태 아래 행에 온다. 56rem 이하는 R229. 안에 `time.s-time`, `Mark`, `div.s-main`(제목 `h3`, 메타, 첫 지시, 경고), `div.s-state`, `div.s-actions`를 이 순서로 둔다. 펼친 것(흐름 목록, 시작 확인)은 `li`의 끝(`div.s-extra`, 내용 열부터 끝까지)에 둔다. 시작 확인을 담은 `div.s-extra.is-confirm`은 68rem 초과에서 상태 열부터 끝까지라서 누른 버튼 바로 아래에 열린다. 흐름 목록은 최대 40rem이라 흐름 이름과 확인 수가 멀어지지 않는다. DOM 순서가 읽는 순서다. 버튼 열의 폭을 고정해 행마다 상태 열이 같은 자리에 온다.
- 메타 줄은 `MetaRow`다. 브랜치 항목은 아이콘, 화면 밖 「브랜치 」, 등폭 글꼴의 브랜치 이름이다.
- 세로선은 날짜 머리(`h2.day-head`)와 `li.session`마다의 배경 그림(`linear-gradient`, 표시 열의 가운데 1px)을 이어 그린 하나의 선이다. 첫 날짜의 머리에는 선이 없고, 첫 날짜의 첫 행은 표시 위를, 마지막 날짜의 마지막 행은 표시 아래를 자르며, 세션이 하나뿐이면 선이 없다. 날짜 사이는 바깥 여백이 아니라 날짜 머리의 위쪽 안쪽 여백(32px)으로 띄워 선이 끊기지 않는다.

### SessionDay
- **props:** `group: DayGroup`(R190). `section`(이름은 날짜 머리) 안에 `h2.day-head`(날짜와 보조 글 「세션 {n}개」), `ol.sessions`. 날짜 머리는 `--text-lg` 700이고 내용 열에 맞춰 들여 써서 세로선이 그 왼쪽을 지나간다.

### RunningBand
- `div.run-band`(`--accent-soft`) 안에 `Mark`(진행 중), 라이브 영역 `p.band-status[role=status]`(`MetaRow` 방식: 굵은 「분석 중: {제목}」, 단계 이름), 호출 수 `span`, 링크 「진행 보기」(끝으로 밂)를 둔다(R194).

### StartConfirm
- **props:** `workspaceId`, `session: { id; title }`, `again: boolean`(다시 분석), `blockedBy`, `onClose()`.
- 상태는 §3.2의 상태 기계(`startConfirmReducer`, React 밖의 순수 함수를 `useReducer`로 씀)다. 제목 `h4`(「「{세션 제목}」 분석을 시작할까요?」)는 모든 상태에서 같은 요소이고 `tabIndex=-1`이며, 열릴 때 포커스를 준다(R195).
- `settings` 알림이 오면 예상을 다시 읽어 모델 줄을 바꾼다. 읽는 동안 앞 내용과 버튼을 그대로 두어 포커스를 잃지 않는다. `status` 알림이 오면 막힘을 다시 판정한다(R196).

### ProgressScreen
- **props:** `runId: string`.
- **로컬 상태:** 실행 상세, 세션 제목, 흐름 목록, 취소 확인과 시작 확인의 열림, 지난 시간을 다시 그릴 시계 값.
- 상태 글은 `p.run-status[role=status]`(앞에 `Mark`)이고 처음부터 그린다. 상태가 바뀔 때만 글을 바꾸기 위해 마지막으로 쓴 상태를 `ref`에 둔다.
- 본문(상태 글, 실패 글, 경고 띠, 단계 목록이나 흐름 목록, 분석기가 남긴 내용)과 `aside.run-aside`(이름 「분석 정보」, `RunFacts`)의 두 열이다. 완료된 실행은 단계 목록 없이 흐름 목록(`ul.result-flows`)을 두고, 보일 흐름이 없으면(검증 전, 흐름 0개) 그 자리에 R192의 글(`p.steps-note`, `completedNoteOf`)과 옆 칸의 「다시 분석」(`againOfferedFor`)을 둔다. 그 밖의 상태는 단계 목록을 둔다. 56rem 이하에서는 옆 칸이 본문 아래로 간다(R229).
- 모든 읽기는 화면의 `ReloadQueue<ProgressScope>` 하나를 지난다(R185). 실행 상세(완료면 그 흐름도)는 늘 읽고, `context: true`면 작업 폴더 목록, 그 작업 폴더의 세션과 분석 목록(작업 폴더 이름, 세션 제목, 「다시 분석」의 막힘)과 상태도 읽는다. 자기 실행의 `analysis` 알림은 `{context: false}`, `status` 알림은 `{context: true}`다(`reloadPlanOf`).

### ProgressSteps
- **props:** `steps: StepView[]`, `stoppedWord: string`(`stoppedWordOf(run)`: 취소면 「취소됨」, 그 밖은 「멈춤」). `ol.steps`의 `li`마다 `Mark`(끝남 채운 원, 지금 반 채운 원, 멈춤 문제색 원, 기다림 빈 원), 이름(끝난·지금·기다리는 단계는 화면 밖 글 「 (끝남)」 「 (진행 중)」 「 (기다림)」, 멈춘 단계는 보이는 글 「 ({stoppedWord})」), 설명, `progress`. 표시는 세션 목록과 같은 세로선으로 잇는다.

### SettingsScreen
- **역할:** 세 절(`section.set-sec`, 제목 `h2`): 「작업 폴더」, 「분석기」, 「서버」. 각 절이 자기 데이터를 읽고 실패해도 다른 절은 그린다.
- 절마다 왼쪽 열(14rem)에 제목(`--text-lg` 700, 작업 폴더 제목 `h3`보다 한 단계 큼)과 한두 문장 설명, 오른쪽 열에 내용을 두고, 절 사이는 위쪽 1px 선으로 나눈다. 카드 상자를 쓰지 않는다.

### WorkspaceCard
- **props:** `workspace: WorkspaceListItem`, `activeRun: { runId } | null`(`status.activeRun`의 `workspaceId`가 이 작업 폴더일 때), `onRemoved(name)`, `onCountsStale()`(지우기 확인을 펼칠 때와 409 `analyses_changed` 뒤에 작업 폴더 목록을 다시 읽게 함).
- 작업 폴더 하나는 위쪽 선으로 나눈 묶음(`div.ws`)이고 제목은 `h3`, 지우기 확인은 `h4`다. 레포 목록은 `table.repos`(머리 줄 아래 선만, 칸 테두리 없음)다. 메타 줄(`MetaRow`)은 제목, 경로와 같은 묶음에 두어 좁은 화면에서 버튼 아래로 떨어지지 않게 한다. 「작업 폴더 지우기」는 `--problem` 글의 보조 버튼이다. 기본 사본이 글 하나인 칸에는 좁은 화면에서만 보이는 라벨(`span.narrow-only`, 넓은 화면은 `display: none`)을 둔다.
- 레포 목록은 처음 그릴 때 읽고 `workspace` 알림에 다시 읽는다. 작업 폴더 목록(분석 수와 흐름 수)은 `workspace`와 `status` 알림에 다시 읽는다(R185). 찾기 메모는 카드의 로컬 상태다(R217).

### ModelSetting, ProbeSection, ServerSection
- `ModelSetting`은 `GET /api/settings`를 읽고 R219대로 저장한다. 선택과 입력은 `label`과 묶고 오류는 `aria-describedby`로 잇는다.
- `RegisterForm`은 입력과 오류를 한 묶음(`div.register-field`)에 두고 버튼을 그 뒤에 둔다. 오류 아이콘은 원 테두리를 두른 느낌표다(상태 표시의 실패와 같은 모양).
- `ProbeSection`은 2-1의 점검을 옮긴 것이다. R220이 2-1 「기한이 있는 미룬 항목」 네 가지를 모두 다룬다. 성공 결과는 체크 아이콘, 「점검을 통과했습니다.」(`--ok`), 그 아래 `MetaRow`(흐린 글)다.
- `ServerSection`은 두 열 `dl.server`로 그린다.

## 3. 전역 상태

상태 라이브러리를 더하지 않는다. 전역은 `LiveProvider`(연결 상태와 구독) 하나다. 화면 데이터는 화면마다 갖고, 화면을 옮기면 버린다. 「세션 없음」(401)은 2-5처럼 `NO_SESSION_TEXT`로 앱 전체를 바꾼다.

### 3.1 다시 읽기 묶기
화면마다 `ReloadQueue` 하나로 모든 읽기를 한 줄로 세운다(R185): 한 번에 하나만 읽고, 읽는 중에 온 요청은 범위를 합쳐 두었다가 끝난 뒤 한 번 읽는다. 알림마다 무엇을 읽을지는 `reloadPlanOf`(순수 함수)가 정한다. 읽기가 겹치지 않으므로 늦게 끝난 읽기가 새 결과를 덮는 일이 없다. `ReloadQueue`와 `reloadPlanOf`는 React 밖의 모듈(`src/web/reload.ts`)이라 DOM 없이 시험한다.

### 3.2 시작 확인의 상태
`closed → loading → ready | blocked | estimate_failed → sending → (주소 이동) | blocked | ready | send_failed` (W6, business-logic-model §3.2).

## 4. 화면 상태

| 화면 | loading | empty | error | success |
|---|---|---|---|---|
| 세션 목록 | 「세션을 불러오는 중입니다.」 | R189 세 가지 | 전체: 「세션을 불러오지 못했습니다.」와 「세션 다시 읽기」. 작업 폴더 하나: R186 | 목록 |
| 흐름 펼치기 | 「흐름 목록을 불러오는 중입니다.」 | 해당 없음(펼치기는 흐름이 있는 칸에만 있음) | R193 | 링크 목록 |
| 시작 확인 | 「예상을 계산하는 중입니다.」 | 해당 없음 | R197, R198 | 예상과 버튼 |
| 진행 화면 | 「분석 정보를 불러오는 중입니다.」 | 해당 없음 | R202 | 단계와 사실 |
| 작업 폴더 절 | 「작업 폴더를 불러오는 중입니다.」 | 「아직 등록한 작업 폴더가 없습니다. 레포들이 들어 있는 폴더를 위에 적어 등록하세요.」 | 「작업 폴더를 불러오지 못했습니다.」와 「작업 폴더 다시 읽기」 | 카드 목록 |
| 레포 목록 | 「레포를 불러오는 중입니다.」 | 「이 작업 폴더에서 찾은 레포가 없습니다.」 | R215 | 레포 목록 |
| 분석기 절 | 모델: 선택을 「불러오는 중」으로 두고 `aria-busy` | 해당 없음 | 「분석 모델 설정을 불러오지 못했습니다.」와 「분석 모델 다시 읽기」 | 선택 |
| 서버 절 | 「서버 상태를 불러오는 중입니다.」 | 해당 없음 | R221 | 정보 |

## 5. 상호작용

| 조작 | 결과 |
|---|---|
| 「분석」·「다시 분석」 | 그 칸 안에 시작 확인을 펼치고 포커스를 확인의 제목으로 옮긴다. 다른 확인은 닫힌다 |
| 시작 확인에서 Esc, 「취소」 | 닫고 포커스를 누른 버튼으로 돌린다 |
| 「분석 시작」 | 시작하고 진행 화면으로 옮긴다(포커스는 진행 화면의 `h1`) |
| 「흐름 보기」 | 흐름 목록을 펼친다. 포커스는 버튼에 남는다 |
| 「세션 더 보기」 | 50개를 더하고 포커스를 새로 보인 첫 세션의 제목(`h3`, `tabIndex=-1`)으로 옮긴다 |
| 작업 폴더 선택, 세션 찾기 입력 | 바로 거른다(보내기 없음). 개수 글이 바뀐다 |
| 기본 사본 선택 | 바로 저장한다. 결과는 카드의 상태 글로 알린다 |
| 「작업 폴더 지우기」 | 카드 안에 확인을 펼친다(Esc로 닫힘) |
| 「분석 취소」 | 진행 화면 안에 확인을 펼친다 |
| 「다시 연결」 | 기다리지 않고 연결을 연다 |

강제 색상(`forced-colors: active`)에서는 바탕색과 그림자가 사라지므로 띠, 머리 아래 띠, 실패 글, 경고 띠, 확인에 `1px solid CanvasText` 테두리를 두고, 상태 표시와 머리의 연결 점은 `CanvasText` 테두리와 채움으로 다시 그린다. 머리의 지금 탭은 밑줄이 그림자라서 `CanvasText` 아래 테두리 2px로 다시 긋는다(R183, R233).

등장 효과는 넣지 않는다. 버튼과 버튼 모양의 링크(`a.button`)는 누를 때 0.96으로 줄고(150ms, `prefers-reduced-motion: no-preference`일 때만, `disabled`·`aria-disabled`는 제외), hover 색은 `@media (hover: hover)` 안에서만 바꾸며 `disabled`·`aria-disabled`에는 바꾸지 않는다. `aria-disabled` 버튼 가운데 글이 바쁘다고 말하는 것(`data-busy="true"`)은 색을 그대로 두고 `cursor: progress`만 주며, 나머지는 바탕과 글을 `color-mix(in oklab, …, var(--surface) N%)`로 흐리게 그린다(투명도는 포커스 링까지 흐리므로 쓰지 않는다. `disabled`는 포커스를 받지 않으므로 2-1대로 0.5). 흐린 글의 대비는 `appCss.test.ts`가 두 테마에서 잰다(R228). 펼친 기본 버튼(진행 화면의 「다시 분석」)은 hover와 같은 바탕으로 눌린 모양이다. 작업 폴더 이름이 들어가는 버튼은 `.long-label`로 글을 줄바꿈하고, 버튼이 있는 경고 띠는 `flex-wrap`으로 버튼을 다음 줄로 보내고, 버튼에 아이콘 폭과 간격(`16px + --s2`)만큼 시작 여백을 주어 글 열에 맞춘다(R229). 실시간으로 바뀌는 호출 수(`.calls`, `.st-sub`, `.step-detail`)는 고정폭 숫자다. 진행 막대는 4px 높이(바탕 `--line`)로 모양만 바꾸고 움직이는 효과를 더하지 않는다(R230).

펼침(`details`의 「이전 분석의 흐름」, 「분석기가 남긴 내용」)은 글 뒤에 아래를 향한 꺾쇠를 두고, 열리면 위를 향한다. 첫 지시 앞의 「>」와 같은 열에 같은 모양이 오지 않게 하려는 것이다. 회전은 `prefers-reduced-motion: no-preference`일 때만 150ms로 한다. 펼친 상태의 보조 버튼(`aria-expanded="true"`)은 `--control-hover` 바탕과 `--edge` 테두리로 눌린 모양이다. 흐름 목록과 결과 목록의 링크는 밑줄 없이 두고 hover에서만 밑줄을 긋는다(목록 안의 링크라 글과 섞이지 않는다).

## 6. 디자인 원본과 토큰

목업이 모양의 원본이고, 목업과 규칙이 다르면 규칙이 우선한다. 목업에 없는 것은 시작 확인의 막힌 모양과 오류, 흐름 목록을 읽는 중과 실패, 진행 화면의 지금 코드 경고, 설정의 빈 상태, 직접 입력한 모델, 머리의 「다시 연결」과 서버 없음 띠(목업은 `?live=offline`으로 그릴 수 있지만 사진은 두지 않았다), 앞 분석의 흐름이 있는 실패·취소·진행 중 칸의 「앞 분석의 흐름 {n}개」와 「흐름 보기」(R192), 흐름 화면 머리의 「세션 목록」 링크, 멈춘 단계를 기록하기 전 분석의 진행 화면이다. 목업 1의 실패 칸은 앞 분석의 흐름이 없는 경우다.

| 사진 | 보이는 것 |
|---|---|
| [1-sessions.png](mockup/1-sessions.png) | 넓은 화면(1280px)의 세션 목록: 날짜를 넘어 이어지는 시간 축, 흐름 있음(펼친 흐름 목록과 대체된 흐름), 실패, 분석 전(버튼 아래에 열린 시작 확인과 기준 초과 경고), 취소, 흐름 0개, 검증 전, 읽기 문제 경고 |
| [2-sessions-running-narrow.png](mockup/2-sessions-running-narrow.png) | 좁은 화면(390px)의 세션 목록: 분석 중 띠와 분석 중인 칸, 막힌 시작 확인, 세 열 배치 |
| [3-first-run.png](mockup/3-first-run.png) | 작업 폴더가 없는 첫 화면 |
| [4-progress-running.png](mockup/4-progress-running.png) | 진행 중인 분석: 단계 축, 임시 worktree 경고, 옆 칸의 사실과 「분석 취소」 |
| [5-progress-failed-dark.png](mockup/5-progress-failed-dark.png) | 어두운 테마, 실패한 분석(로그인 안내, 멈춘 단계, 분석기가 남긴 내용) |
| [6-progress-done.png](mockup/6-progress-done.png) | 마친 분석과 흐름 링크 |
| [7-settings.png](mockup/7-settings.png) | 설정의 두 열 구성: 등록 폼 오류, 작업 폴더, 레포 표, 찾기 메모, 지우기 확인(이름 입력), 분석기, 서버 |
| [8-settings-narrow-dark.png](mockup/8-settings-narrow-dark.png) | 좁은 화면 어두운 테마의 설정(레포 표의 행을 쌓고 칸마다 라벨) |
| [9-flow-colors.png](mockup/9-flow-colors.png) | 흐름 화면의 부품을 지금 색과 새 색으로 나란히 그린 비교(결정 4) |

### 색 토큰

`app.css`의 색 토큰을 [design.md](design.md) §3의 값으로 바꾸고 `--control`, `--control-hover`, `--ok`를 더한다(R234). 값은 `mockup/palette.mjs`가 OKLCH에서 만들고 대비 40쌍을 두 테마에서 검사한 결과(`mockup/tokens.css`)다. 역할: 분석 중 띠는 `--accent-soft`, 실패 글과 지우기 확인은 `--problem-soft`, 펼친 확인과 경고 띠는 `--lane`, 보조 버튼은 `--control`, 기본 버튼은 `--accent` 바탕에 `--accent-fg` 글, 위험 버튼은 `--problem` 바탕에 `--surface` 글이다. 띠와 확인 위의 보조 버튼은 `--surface` 바탕과 `--line` 테두리다(색 바탕 위에서 `--control`은 거의 보이지 않는다). 「작업 폴더 지우기」는 `--control` 바탕에 `--problem` 글, 머리 아래 띠는 멈춤 `--lane`, 서버 없음 `--problem-soft`다.

### 글자와 간격

| 쓰임 | 크기 / 굵기 / 줄 높이 |
|---|---|
| 화면 제목(`h1`) | `--text-xl` 1.5rem / 700 / 1.3, 글자 사이 -0.01em |
| 날짜 머리(`h2`), 설정의 절 제목(`h2`) | `--text-lg` 1.125rem / 700 / 1.4 |
| 진행 화면의 상태 글, 빈 상태 제목 | `--text-lg` 1.125rem / 600 / 1.4 |
| 세션 제목(`h3`), 작업 폴더 제목(`h3`), 확인 제목(`h4`) | `--text-md` 1rem / 600 / 1.5 |
| 본문, 상태 머리(500, 실패와 진행 중은 600), 버튼, 메타, 「세션 {n}개」 | `--text-sm` 0.875rem / 400~600 / 1.5~1.6 |
| 보조 글(상태 아래 줄, 힌트, 라벨, 개수 글) | `--text-xs` 0.8125rem / 400~500 / 1.5 |

간격은 4px 단위(`--s1`~`--s8`)다. 세션 칸은 위 16px, 아래 24px의 안쪽 여백을 두고, 날짜 머리는 위에 32px(첫 날짜는 제외)를 두어 앞 날짜와 떨어진다. 설정의 절은 위아래 32px 안쪽 여백과 위쪽 선으로 나눈다. 모서리는 버튼과 입력 6px, 띠와 확인 8px이고 카드는 없다. 화면 폭은 세션 목록 76rem(`.screen`), 진행 화면과 설정 64rem(`.screen-mid`, 승인한 목업 7·8과 같음)이다. 배치가 바뀌는 기준은 화면 폭 68rem, 56rem, 30rem이다(R229).

### 스타일 파일

`src/web/screens.css`를 새로 두고 `main.tsx`에서 `app.css` 다음에 불러온다. 내용은 `mockup/screens.css`를 옮기되, 목업 전용 선택자(가짜 데이터 표시)는 옮기지 않는다. `app.css`의 공통 부분(토큰, 머리, 버튼, 입력, 상태 표시)은 `mockup/app.css`에서 옮긴다. DOM 구조는 `mockup/app.jsx`(가짜 데이터로 그린 목업, 그대로 옮기지 않음)를 참고한다. `flow.css`의 `.flow-band`, `.chips`, `.flow-button`은 흐름 화면 전용으로 두고 새 화면은 `.run-band`, `.actions`, `button.secondary`를 쓴다.
