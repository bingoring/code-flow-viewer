---
artifact: business-logic-model
build-spec: 2-5-flow-screen
status: IMPLEMENTED
updated: 2026-12-17
---

# Business Logic Model: 2-5 Flow Screen

> 인덱스: [index.md](index.md). 규칙은 [business-rules.md](business-rules.md)의 R129~R172이고, 이 문서는 순서와 알고리즘만 적는다.

## 1. 워크플로

### W1. 흐름 화면 열기 (R129, R130)

1. `parseRoute(location.hash)`가 `{ page: "flow", flowId }`를 준다.
2. `GET /api/flows/:flowId`를 읽는다. 실패하면 R130의 오류 화면을 보이고 멈춘다.
3. `GET /api/analyses/:runId`를 읽는다. 레인 이름(`codeState.repos[].displayName`), 경고, `workspaceId`가 여기서 나온다. 이 요청만 실패하면 레인 이름으로 레포 키의 마지막 조각을 쓰고(원격이 없는 레포의 키 `root:<sha1>`은 「레포 <앞 7자>」), 머리글에 「실행 정보를 불러오지 못함」과 「다시 시도」를 두고 계속 그린다.
4. `buildFlowModel(graph, null)`과 배치를 계산해 그리고, 처음 위치(R163)를 정한다.
5. 4와 함께 `code-status`와 `session-view`를 읽는다. 도착하면 칩, 시각, 결과, diff를 채운다. 카드의 크기와 자리는 바뀌지 않는다.
6. 흐름이 `superseded`면 `GET /api/workspaces/:workspaceId/sessions/:sessionId/flows`를 읽어 최신 흐름의 링크를 채운다(R132). `workspaceId`는 3의 응답에서 얻으므로, 3이 실패했으면 읽지 않고 문장만 보인다.

### W2. 단계 고르기 (R156, R157, R160, R161)

1. 단계가 하위 단계이고 묶음이 접혀 있으면 펼친다. `other`나 `detached`인데 숨겨져 있으면 토글을 켠다. 이때만 배치를 다시 계산한다.
2. 패널을 열고 제목에 포커스를 둔다. 타임라인에서 골랐으면 포커스를 옮기지 않는다. 패널을 연 요소의 키(`data-key`)를 기억한다. 요소가 다시 만들어질 수 있으므로 DOM 노드가 아니라 키로 기억한다.
3. 패널 때문에 흐름도의 크기가 바뀐 뒤(`ResizeObserver`) 카드나 하위 단계의 줄을 흐름도 안으로 옮긴다.
4. 코드 블록이 `GET /api/flows/:flowId/code`를 읽는다. 같은 범위를 다시 고르면 화면 메모리의 결과를 쓴다. `analyzed`인 답만 기억한다. 지금 파일의 내용이나 읽지 못한 결과는 그사이에 달라질 수 있다.

### W3. 세션 보기 만들기 (R134, R135)

1. `loadFlowGraph(db, flowId)`와 `getAnalysisRun(db, runId)`를 읽는다.
2. 작업 순번 집합 = 그래프의 `activities`의 순번 ∪ 증상의 `activitySeq` ∪ 원인의 `activitySeqs`.
3. 스냅숏의 `activities`에서 그 순번만 골라 허용한 칸만 옮긴다.
4. 스냅숏의 `fileEdits`를 자리 번호와 함께 보며, 원인의 `fileEditIndex`이거나 `activitySeqs`가 그래프의 `activities`와 겹치는 것을 고른다.
5. `mapFileEditToRepo(edit.path, codeState.repos)`가 `null`이면 `unmappedEdits`에 더하고, 아니면 상대 경로로 바꿔 담는다.
6. 자르기 전의 diff에서 `afterRangesOf`로 바뀐 줄의 범위를 구해 `afterRanges`에 넣는다. 그다음 diff를 1,000줄에서 자른다. 원인의 `beforeLine`이 든 부분을 먼저(여럿이면 짧은 것부터) 담고 남은 자리를 앞에서부터 채운 뒤, 원래 순서로 돌려놓는다. 부분 하나가 남은 자리보다 길면 앞쪽만 담는다. 다만 그 부분에 원인 줄이 있고 앞쪽만으로는 빠지면, 원인 줄보다 100줄 앞에서 시작해 담는다. 거기서부터 끝까지가 남은 자리보다 짧으면, 남은 자리를 다 채우도록 시작을 더 앞으로 당긴다. 원인 줄이 여럿이면 첫 원인 줄에서 100줄 앞이 기준이고, 마지막 원인 줄까지 담을 수 있으면 앞의 100줄을 그만큼 줄인다. 원인 줄끼리 1,000줄 이상 떨어져 있으면 뒤의 것은 빠질 수 있다. 자른 부분은 머리 값 네 개를 다시 구한다: `oldStart`는 건너뛴 문맥 줄과 지운 줄의 수만큼, `newStart`는 건너뛴 문맥 줄과 더한 줄의 수만큼 더하고, `oldLines`와 `newLines`는 담은 줄에서 다시 센다. 원인 줄을 찾을 때와 바뀐 줄이 보이는지 따질 때 이 값을 쓴다(§2.6).
7. `otherActivities` = 스냅숏의 작업 수 − 이 흐름에 대응된 작업 수.

### W4. 코드 조각 읽기 (R136~R138)

```
readSnippet(flowId, repo, path, from, to):
  files = loadFlowFiles(db, flowId);            없으면 404 flow_not_found
  f = files에서 (repo, path)가 같은 것;          없으면 404 file_not_in_flow
  run = loadRunCopies(db, runId)                // 작업 폴더 id와 code_state_json만 읽는다. 스냅숏은 읽지 않는다
  copy = chooseCopies(...)의 repo 사본;          없으면 unavailable repo_missing
  abs = resolveInCopy(copy.root, path)
  now = abs가 있고 보통 파일이면 readBlob(abs)     // { sha1, content | null, size }, 한 번만 읽는다
  if f.blobSha1 != null:
    if now?.sha1 == f.blobSha1: return snippet(now.content, "analyzed")
    for root in [copy.root, run.baseCopyPath(다르고 폴더가 있으면)]:
      b = readGitBlob(root, f.blobSha1)
      if b != null and blobSha1OfBytes(b) == f.blobSha1: return snippet(b, "analyzed")
  if now: return snippet(now.content, "current")
  return unavailable (읽기 오류면 unreadable, 아니면 missing)

snippet(content, kind):
  content == null 또는 NUL 바이트: unavailable too_large_or_binary
  lines = splitLines(content)
  lines[from-1 .. to-1], 한 줄 500자에서 자름, totalLines = lines.length
```

`from`이 파일 끝보다 크면 빈 `lines`와 `totalLines`를 준다.

## 2. 알고리즘

### 2.1 방문 순서 `visitOrder(flow): number[]` (R141)

1. 시작 = 주 진입 단계. 없으면 진입 경로의 단계들을 순서대로.
2. 너비 우선으로 연결을 따라가며 단계를 담는다. 묶음의 주인을 담을 때 그 묶음과 하위 단계를 바로 이어 담는다.
3. 다른 진입 경로에서 같은 방식으로 이어 담고, 마지막에 남은 단계를 흐름의 순서대로 담는다.

레인 순서는 단계가 아니라 카드로 정한다(§2.2의 8). 하위 단계가 주인과 다른 레포에 있을 수 있기 때문이다.

### 2.2 흐름 모델 `buildFlowModel(graph, codeStatus)` (R139, R140, R148~R152)

1. `main = computeStepVerdicts(flow)`. 다른 진입 경로마다 `computeStepVerdicts(flow, e.stepId)`.
2. 단계의 범위와 판정(`mark`)을 R139로 정한다. `mark`의 `detached`는 주 경로가 있을 때만 생기고, 나머지 `mark`는 늘 `computeStepVerdicts`의 값이다.
3. 타임라인: `activities`를 순번으로 정렬해 번호를 붙인다. 「일치」인 작업의 번호를 그 단계의 `numbers`에 담는다.
4. 카드: 방문 순서대로 만들고, 하위 단계는 묶음 카드의 `children`에 `child.order` 순서로 담는다. 묶음의 `numbers`, `seen`, `error`, `stale`은 하위 단계에서 모은다.
5. 연결선: `exit(step)` = 그 단계가 가진 마지막 묶음의 카드, 없으면 자기 카드. 연결마다
   - 도착이 하위 단계이면: 주인 → 첫 묶음 → … 순서의 사슬에서 그 하위 단계의 묶음으로 들어가는 선에 담는다.
   - 아니면 `exit(출발)`(출발이 하위 단계면 그 묶음 카드) → 도착 카드의 선에 담는다.
   - 두 카드가 같으면 담지 않는다.
   사슬의 선은 연결이 없어도 만든다.
6. `confirmed` = 담은 연결이 하나 이상이고 모두 확인됨.
7. `main` 카드에서 선을 따라 닿는 카드의 `scope`를 `main`으로 바꾼다. `mark`는 바꾸지 않는다.
8. `lanes` = `scope`가 `main`인 카드의 레포를 방문 순서로, 이어서 나머지 카드의 레포를 방문 순서로(중복 없이). 묶음 카드의 레포는 주인 단계의 레포다.

### 2.3 화면에 보이는 카드와 배치

1. 보이는 카드 = `main` + (`showOther`면 `other`) + (`showDetached`면 `detached`). 주 경로가 없으면 모두.
2. 연결선은 두 카드가 모두 보일 때만 넘긴다.
3. `layoutFlow(model.lanes, 보이는 카드, 보이는 연결선)`. 높이는 `cardHeight(card.children.length, openGroups.has(card.id))`.
4. 1~3은 `openGroups`, `showOther`, `showDetached`, 모델이 바뀔 때만 계산한다(`useMemo`).

### 2.4 배치 `layoutFlow` (R141~R147)

[layout-reference.md](layout-reference.md)의 코드를 그대로 쓴다. 순서는 ① 되돌아가는 연결 고르기, ② 주 경로 칸 정하기, ③ 주 경로 줄 정하기, ④ 나머지 덩어리를 합류 지점에 맞추기, ⑤ 나머지 줄 정하기, ⑥ 막힌 수직 연결이 있으면 보통 연결로 바꾸고 ②부터 다시, ⑦ 좌표와 선이다. ⑥은 할 때마다 수직 연결이 하나 이상 줄어들므로 끝난다. 「?」의 자리는 배치가 끝난 뒤 `markPoint(layout, route)`로 구한다(R147).

### 2.5 화면 이동 `cameraFor` (R163)

순수 함수 두 개로 두고 컴포넌트의 훅 `useCamera`가 결과를 `setViewport`에 넘긴다. 처음 위치는 `startViewport`의 결과를 `revealViewport`에 한 번 더 넣은 값이다. 좁은 화면에서 에러 카드가 확대 버튼에 가리지 않게 하기 위해서다.

```ts
startViewport(bounds, focusBox, size): Viewport
// z = min(1, (w - 88) / bounds.width, (h - 24) / bounds.height)   88 = 왼쪽 24 + 확대 버튼 자리 64
// z >= 0.7: 전체가 보이게 왼쪽 24px에서 시작하고 세로로 가운데.
// 아니면 z = min(1, max(0.7, (h - 24) / bounds.height))이고, focusBox의 가운데가 폭의 72% 자리에 온다.
// 흐름의 왼쪽 끝이 24px보다 오른쪽으로 가지 않는다. 세로는 전체가 들어오면 가운데, 아니면 focusBox가 가운데.

revealViewport(box, viewport, size): Viewport | null
// box는 카드, 하위 단계의 줄(childBox), 「?」 가운데 하나다.
// 화면 좌표 = box * zoom + viewport. 왼쪽·위·아래 24px, 오른쪽 64px 여백 밖이면 그만큼만 옮긴다. 안이면 null.
```

viewport 값은 `useReactFlow().getViewport()`에서 읽는다. DOM의 `getBoundingClientRect()`로 카드 위치를 재지 않는다.

### 2.6 단계에 걸리는 수정 `editsForStep` (R160)

입력은 단계, 그 단계의 원인, 세션 보기, 「일치」 작업 순번, `codeBasis`다. 출력은 수정마다 `{ edit, causeLines, main: Hunk[], rest: Hunk[], changeHidden: boolean }`다.

1. 같은 (레포 키, 경로)의 수정과, 원인 줄이 가리키는 수정(파일이 달라도)을 고른다.
2. 원인 줄(`beforeLine`)이 `oldStart ≤ beforeLine < oldStart + oldLines`인 부분은 `main`이다.
3. `codeBasis`가 `current_fallback`이 아니면 수정의 `afterRanges`(실제로 바뀐 줄의 범위)와 단계의 줄 범위가 겹치는 줄을 구한다. 그 줄이 든 부분도 `main`이다(부분의 수정 뒤 줄 범위는 `newStart`부터 `newLines`줄). 겹치는 줄은 있는데 보이는 부분 어디에도 들어 있지 않으면 `changeHidden`이 참이다.
4. `main`이 비었고 「일치」 작업이 그 수정의 작업이면 모든 부분이 `main`이다. 나머지 부분은 `rest`다.
5. 원인 줄도, `main`도, 「일치」 작업도 없고 `changeHidden`도 거짓인 수정은 뺀다.

## 3. 상태 전이

| 지금 | 일어난 일 | 다음 |
|---|---|---|
| 불러오는 중 | 흐름과 실행 정보 도착 | 보임(선택 없음) |
| 불러오는 중 | 401 / 404 / 그 밖의 실패 | 세션 없음 / 흐름 없음 / 오류(다시 시도) |
| 선택 없음 | 카드, 「?」, 타임라인 항목을 누름 | 패널 열림 |
| 패널 열림 | 흐름도나 타임라인에서 다른 것을 누름 | 패널 내용 바뀜. 여는 요소의 키는 새 요소로 바뀐다 |
| 패널 열림 | 패널 안의 버튼으로 다른 것을 고름 | 패널 내용 바뀜. 여는 요소의 키는 비우고, 닫을 때 지금 고른 것을 나타내는 요소를 쓴다(R164) |
| 패널 열림 | Esc, 닫기, 빈 곳 누름 | 선택 없음. 포커스가 패널 안에 있었으면 R164의 순서로 정하고, 다른 곳에 있었으면 그대로 둔다 |
| 어느 것이든 | 토글을 켬 | 새로 보이는 첫 카드가 보이게 옮긴다. 선택과 포커스는 그대로다 |
| 패널 열림 | 토글을 꺼서 고른 카드가 숨겨짐 | 선택 없음. 포커스는 토글에 남는다 |
| 어느 것이든 | 주소의 흐름이 바뀜 | 불러오는 중(화면 상태는 처음 값) |

## 4. 통합 지점

| 지점 | 쓰는 것 |
|---|---|
| 흐름, 코드 상태 API | 2-4 R125, R126. 흐름 응답의 연결에 `claimed`를 더한다(R172). 사본 고르는 부분만 `chooseCopies`로 빼고 동작은 그대로 둔다 |
| 분석 실행 API | 2-3 R104 |
| 단계 판정 | `src/shared/flowVerdicts.ts`. 바꾸지 않는다 |
| 세션 스냅숏 | `getAnalysisRun(...).sessionSnapshot`. 서버 안에서만 읽는다 |
| git | 새 `readGitBlob`(`src/server/git/git.ts`). `runGit`은 글자로 받고 1MiB에서 끊기므로 따로 둔다 |
| 2-6 | 세션 목록이 R131의 목록을 대신한다. 흐름 화면의 주소(R129)는 그대로 쓴다 |
