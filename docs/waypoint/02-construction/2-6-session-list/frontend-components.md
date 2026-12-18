---
artifact: frontend-components
build-spec: 2-6-session-list
status: DRAFT
updated: 2026-12-18
---

# Frontend Components: 2-6 Session List and Settings

> 인덱스: [index.md](index.md). 규칙은 [business-rules.md](business-rules.md), 타입은 [domain-entities.md](domain-entities.md), 흐름은 [business-logic-model.md](business-logic-model.md)를 따른다. 화면 목업은 [mockup/](mockup/)의 사진 여덟 장이고, 직접 만든 예제 데이터(`shop-api`, `shop-web` 레포)로 그렸다. 화면 문구는 규칙에 적힌 글자가 원본이다.

## 1. 컴포넌트 트리

```
App (src/web/App.tsx)              화면마다 ErrorBoundary(key = routeKey(route))로 감싼다(R129, R173). LiveProvider가 연결 하나를 모든 화면에 준다(R183)
├─ AppHeader (src/web/AppHeader.tsx)     앱 이름, 「세션」「설정」, 실시간 상태 글(R174, R183)
├─ SessionListScreen (src/web/sessions/)
│  ├─ RunningBand                  다른 세션이 분석 중일 때의 띠(R194)
│  ├─ SessionFilters               작업 폴더 선택, 세션 찾기(R187)
│  ├─ SessionRow                   한 세션(R190~R192)
│  │  ├─ RowStatus                 분석 상태와 버튼(R192)
│  │  ├─ SessionFlows              펼친 흐름 목록(R193)
│  │  └─ StartConfirm              시작 확인(R195~R198)
│  └─ 더 보기 버튼, 개수 글        (R188)
├─ ProgressScreen (src/web/progress/)
│  ├─ ProgressSteps                단계 목록(R205, R206)
│  ├─ FailureBand                  실패 글(R204)
│  ├─ CancelConfirm                취소 확인(R209)
│  └─ StartConfirm                 실패 뒤 「다시 분석」(R209)
├─ SettingsScreen (src/web/settings/)
│  ├─ RegisterForm                 작업 폴더 등록(R214)
│  ├─ WorkspaceCard                작업 폴더 하나(R215~R218)
│  │  ├─ RepoList                  레포와 기본 사본 선택(R215, R216)
│  │  └─ DeleteConfirm             지우기 확인(R218)
│  ├─ ModelSetting                 분석 모델(R219)
│  ├─ ProbeSection                 분석기 점검(R220)
│  └─ ServerSection                서버 정보(R221)
└─ FlowScreen                       2-5 그대로에 머리 맨 위의 「세션 목록」 링크(`#/`)를 더한다(R174). 「첫 화면」 링크 글은 「세션 목록」으로 바꾼다
```

지우는 것: `src/web/HomePage.tsx`, `src/web/RecentFlows.tsx`, `src/web/flow/data.ts`의 최근 흐름 읽기와 그 테스트(R175). `describeProbe`, `probeRequestErrorText`는 `ProbeSection`이 쓰도록 `format.ts`에 남기고 R220에 맞게 고친다.

새 아이콘(`src/web/flow/icons.tsx`에 더함, 같은 획 두께와 `currentColor`): 없음. 체크(`check`), 경고(`warning`), 오류(`error`), 펼침(`chevron`), 실행(`run`)을 다시 쓴다.

## 2. 컴포넌트 상세

### LiveProvider와 훅 (`src/web/serverEvents.ts`)
- **역할:** `LiveConnection` 하나를 만들어(`main.tsx`) 탭의 `EventSource` 하나를 열고 닫는다(W4). 연결, 타이머, 보임 상태는 모두 `LiveConnection`이 다루고, React 쪽은 얇게 감싸기만 한다.
- **면:** `useLiveState(): LiveState`, `useServerEvent(kind, handler)`(핸들러는 `ref`에 두어 다시 그려도 구독이 바뀌지 않음), `useReread(handler)`, `retryNow()`.
- 테스트 환경에 DOM이 없으므로(`vitest`만 있고 jsdom이 없다) `nextLiveState`는 순수 함수로, `LiveConnection`은 가짜 `EventSource`·보임 상태·타이머·상태 읽기를 넣어 본다. 훅은 `renderToStaticMarkup`으로 그려지는지만 본다.

### AppHeader
- **props:** `route: Route`.
- `header` 안에 앱 이름 링크, `nav aria-label="화면"`, 실시간 상태 글(`span`, 라이브 영역 아님. 바뀔 때마다 읽으면 시끄럽다). 상태별 글은 business-logic-model §3.1의 표를 따른다. 「다시 연결」 버튼은 `stopped`와 `offline`일 때만 그린다. `offline` 글은 길어서 좁은 화면에서 머리 아래 줄로 내려간다.

### SessionListScreen
- **역할:** W5의 읽기, 거르기와 보이는 개수, 펼친 확인 하나(`openConfirm: sessionId | null`), 펼친 흐름 목록(`Set<sessionId>`).
- **소비 데이터:** `GET /api/workspaces`, `…/:id/sessions`, `…/:id/analyses`, `GET /api/status`(`activeRun`만). 모든 읽기는 화면의 `ReloadQueue<SessionListScope>` 하나를 지난다(R185).
- 읽는 중: 「세션을 불러오는 중입니다.」(`role="status"`). 작업 폴더 목록을 읽지 못하면 「세션을 불러오지 못했습니다.」와 「세션 다시 읽기」.

### SessionRow
- **props:** `item: SessionItem`, `state: RowState`, `previousFlows: { run; count } | null`(`latestVerifiedFlows`, R192), `blockedBy: { runId; title } | null`, `confirmOpen`, `flowsOpen`, `onToggleConfirm`, `onToggleFlows`.
- `li.session` 안에 `div`(제목 `h2`, 메타, 첫 지시, 경고)와 `RowStatus`. 펼친 것(흐름 목록, 시작 확인)은 `li`의 끝에 둔다. DOM 순서가 읽는 순서다.
- 메타 줄의 항목은 `span`이고 구분자는 CSS `::before`(「·」)라서 화면 읽기 프로그램이 읽지 않는다.

### StartConfirm
- **props:** `workspaceId`, `session: { id; title }`, `again: boolean`(다시 분석), `blockedBy`, `onClose()`.
- 상태는 §3.2의 상태 기계(`startConfirmReducer`, React 밖의 순수 함수를 `useReducer`로 씀)다. 제목 `h3`(「「{세션 제목}」 분석을 시작할까요?」)은 모든 상태에서 같은 요소이고 `tabIndex=-1`이며, 열릴 때 포커스를 준다(R195).
- `settings` 알림이 오면 예상을 다시 읽어 모델 줄을 바꾼다. 읽는 동안 앞 내용과 버튼을 그대로 두어 포커스를 잃지 않는다. `status` 알림이 오면 막힘을 다시 판정한다(R196).

### ProgressScreen
- **props:** `runId: string`.
- **로컬 상태:** 실행 상세, 세션 제목, 흐름 목록, 취소 확인과 시작 확인의 열림, 지난 시간을 다시 그릴 시계 값.
- 상태 글은 `p.progress-status[role=status]`이고 처음부터 그린다. 상태가 바뀔 때만 글을 바꾸기 위해 마지막으로 쓴 상태를 `ref`에 둔다.

### ProgressSteps
- **props:** `steps: StepView[]`. `ol.steps`의 `li`마다 표시(체크, 숫자, 오류), 이름, 화면 밖 상태 글, 설명, `progress`.

### SettingsScreen
- **역할:** 세 절(`section`, 제목 `h2`): 「작업 폴더」, 「분석기」, 「서버」. 각 절이 자기 데이터를 읽고 실패해도 다른 절은 그린다.

### WorkspaceCard
- **props:** `workspace: WorkspaceListItem`, `activeRun: { runId } | null`(`status.activeRun`의 `workspaceId`가 이 작업 폴더일 때), `onRemoved(name)`, `onCountsStale()`(지우기 확인을 펼칠 때와 409 `analyses_changed` 뒤에 작업 폴더 목록을 다시 읽게 함).
- 레포 목록은 처음 그릴 때 읽고 `workspace` 알림에 다시 읽는다. 작업 폴더 목록(분석 수와 흐름 수)은 `workspace`와 `status` 알림에 다시 읽는다(R185). 찾기 메모는 카드의 로컬 상태다(R217).

### ModelSetting, ProbeSection, ServerSection
- `ModelSetting`은 `GET /api/settings`를 읽고 R219대로 저장한다. 선택과 입력은 `label`과 묶고 오류는 `aria-describedby`로 잇는다.
- `ProbeSection`은 2-1의 점검을 옮긴 것이다. R220이 2-1 「기한이 있는 미룬 항목」 네 가지를 모두 다룬다.
- `ServerSection`은 `dl.facts`로 그린다.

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
| 「세션 더 보기」 | 50개를 더하고 포커스를 새로 보인 첫 세션의 제목(`h2`, `tabIndex=-1`)으로 옮긴다 |
| 작업 폴더 선택, 세션 찾기 입력 | 바로 거른다(보내기 없음). 개수 글이 바뀐다 |
| 기본 사본 선택 | 바로 저장한다. 결과는 카드의 상태 글로 알린다 |
| 「작업 폴더 지우기」 | 카드 안에 확인을 펼친다(Esc로 닫힘) |
| 「분석 취소」 | 진행 화면 안에 확인을 펼친다 |
| 「다시 연결」 | 기다리지 않고 연결을 연다 |

강제 색상(`forced-colors: active`)에서는 띠의 바탕색이 사라지므로 띠와 확인에 `1px solid CanvasText` 테두리를 둔다. 지금 단계 표시는 채우기 대신 굵은 테두리로 남는다.

누르는 순간의 크기 변화와 등장 효과는 넣지 않는다(2-5와 같음). 진행 막대는 `<progress>`의 기본 모양을 쓰고 움직이는 효과를 더하지 않는다(R230).

## 6. 디자인 원본과 토큰

목업이 모양의 원본이고, 목업과 규칙이 다르면 규칙이 우선한다. 목업에 없는 것은 시작 확인의 막힌 모양과 오류, 흐름 목록을 읽는 중과 실패, 진행 화면의 지금 코드 경고, 설정의 빈 상태, 직접 입력한 모델, 머리의 「다시 연결」과 서버 없음 글, 앞 분석의 흐름이 있는 실패·취소·진행 중 칸의 「앞 분석의 흐름 {n}개」와 「흐름 보기」(R192), 흐름 화면 머리의 「세션 목록」 링크, 멈춘 단계를 기록하기 전 분석의 진행 화면이다. 목업 1의 실패 칸은 앞 분석의 흐름이 없는 경우다.

| 사진 | 보이는 것 |
|---|---|
| [1-sessions.png](mockup/1-sessions.png) | 넓은 화면(1280px)의 세션 목록: 흐름 있음(펼친 흐름 목록과 대체된 흐름), 실패, 분석 전(열린 시작 확인과 기준 초과 경고), 취소, 흐름 0개, 검증 전, 읽기 문제 경고 |
| [2-sessions-running-narrow.png](mockup/2-sessions-running-narrow.png) | 좁은 화면(375px)의 세션 목록: 분석 중 띠와 분석 중인 칸, 한 열 배치 |
| [3-first-run.png](mockup/3-first-run.png) | 작업 폴더가 없는 첫 화면 |
| [4-progress-running.png](mockup/4-progress-running.png) | 진행 중인 분석, 열린 취소 확인 |
| [5-progress-failed-dark.png](mockup/5-progress-failed-dark.png) | 다크 모드, 실패한 분석(로그인 안내, 분석기가 남긴 내용) |
| [6-progress-done.png](mockup/6-progress-done.png) | 마친 분석과 흐름 링크 |
| [7-settings.png](mockup/7-settings.png) | 설정: 등록 폼 오류, 작업 폴더 카드, 레포 목록, 찾기 메모, 분석기, 서버 |
| [8-settings-narrow-dark.png](mockup/8-settings-narrow-dark.png) | 좁은 화면 다크 모드의 설정, 지우기 확인(이름 입력) |

### 색 토큰

새 토큰을 더하지 않는다. 2-5의 토큰(`app.css`)만 쓴다: 띠는 `--unsure-soft`/`--unsure`(경고)와 `--problem-soft`/`--problem`(실패), 지금 단계와 고른 탐색은 `--accent`, 위험 버튼은 `--problem` 바탕에 `--surface` 글이다. 2026-12-18에 목업의 새 쌍 24개를 라이트와 다크에서 계산했고 모두 기준을 넘었다(글은 4.5:1, 테두리는 3:1. 가장 낮은 값은 장식선 `--line`/`--surface` 1.49:1로, 정보를 담지 않는 구분선이라 기준이 없다).

### 글자와 간격

| 쓰임 | 크기 / 굵기 / 줄 높이 |
|---|---|
| 화면 제목(`h1`) | 1.5rem / 700 / 1.25 (`app.css` 그대로) |
| 세션 제목(`h2`), 설정의 절 제목 | 1.0625rem / 기본 제목 굵기 / 1.45 |
| 확인과 카드 제목(`h3`) | 1rem / 기본 제목 굵기 / 1.4 |
| 본문, 상태, 메타 | 0.875rem / 400 / 1.5 |
| 보조 글(시각, 힌트, 레포 키) | 0.8125rem / 400 / 1.5, 레포 키와 경로는 등폭 글꼴 |

간격은 4px 단위다. 칸 사이 12px, 칸 안 8px, 절 사이 40px이다. 모서리는 칸과 카드 12px, 버튼·입력·띠 8px이다. 화면 폭은 세션 목록과 설정 64rem, 진행 화면 46rem(`.screen-narrow`)이다. 컨테이너 질의 기준은 `.screen`(`container-type: inline-size`)이다.

### 스타일 파일

`src/web/screens.css`를 새로 두고 `main.tsx`에서 `app.css` 다음에 불러온다. 내용은 `mockup/screens.css`를 옮기되, 목업 전용 선택자(가짜 데이터 표시)는 옮기지 않는다. `flow.css`의 `.flow-band`, `.chips`, `.flow-button`은 흐름 화면 전용으로 두고 새 화면은 `.band`, `.actions`, `button.secondary`를 쓴다.
