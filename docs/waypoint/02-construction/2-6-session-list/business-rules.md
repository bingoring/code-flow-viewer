---
artifact: business-rules
build-spec: 2-6-session-list
status: DRAFT
updated: 2026-12-18
---

# Business Rules: 2-6 Session List and Settings

> 인덱스: [index.md](index.md). 번호는 2-5의 R129~R172에 이어 R173부터 쓴다. 「결정 N」은 [스테이지 문서](../2-6-session-list.md)의 「정해야 할 것」 번호이고, 「판단 N」은 같은 문서의 「AI 판단」 번호다. 화면 문구는 여기에 적힌 글자를 그대로 쓴다(따옴표 안). `{…}`는 값이 들어가는 자리다.

## 1. 규칙 카탈로그

### 1.1 화면 주소와 공통 틀

| ID | 규칙 | 적용 대상 | 위반 시 동작 | 근거 |
|---|---|---|---|---|
| R173 | 화면 주소: `#/`(또는 빈 해시)는 세션 목록, `#/analyses/<실행 id>`는 진행 화면, `#/settings`는 설정, `#/flows/<흐름 id>`는 흐름 화면(R129 그대로)이다. 실행 id는 소문자 UUID(`^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$`, 대문자는 소문자로 바꿔 받음)다. 그 밖은 `unknown`이다. 화면이 바뀌면 `document.title`을 「세션 - code-flow-viewer」, 「분석: {세션 제목} - code-flow-viewer」(제목을 모르면 「분석 - code-flow-viewer」), 「설정 - code-flow-viewer」로 바꾸고, 포커스를 새 화면의 `h1`(`tabIndex=-1`)로 옮긴다. 화면을 감싼 `ErrorBoundary`의 `key`는 화면 이름과 id(실행 id, 흐름 id)를 합친 값이라서, 진행 화면에서 다른 실행으로 가면 화면 상태가 새로 시작하고 포커스도 다시 옮긴다 | `route.ts`, `App.tsx`, 각 화면 | 형식이 틀린 id: 「주소에 맞는 화면이 없습니다.」 화면 | prd §6.4, 2-5 R129 계약 확장 |
| R174 | 세션 목록, 진행 화면, 설정은 공통 머리(`AppHeader`)를 둔다: 앱 이름(`#/` 링크), `nav`(이름 「화면」) 안의 「세션」「설정」 링크(지금 화면에 `aria-current="page"`, 진행 화면은 어느 것도 아님), 오른쪽 끝의 실시간 상태 글(R183). 흐름 화면은 2-5의 머리를 쓰되 맨 위에 링크 「세션 목록」(`#/`)을 더한다(2-5의 흐름 화면에는 나가는 링크가 없다). 앱 안의 「첫 화면」 링크(주소에 맞는 화면 없음, `ErrorBoundary`, 흐름을 찾을 수 없음)는 글을 「세션 목록」으로 바꾼다 | `AppHeader`, `FlowScreen`, `App.tsx`, `ErrorBoundary` | 해당 없음 | prd §6.4 |
| R175 | 첫 화면은 세션 목록이다. 2-1의 자리표시 화면(서버 상태와 분석기 점검)은 설정 화면으로 옮기고, 2-5의 「최근 흐름」(R131)은 지운다. `HomePage.tsx`와 `RecentFlows.tsx`, 그 테스트는 지우고, R131은 이 규칙으로 대체한다 | `App.tsx` | 해당 없음 | 2-5 결정 5, 2-1 「기한이 있는 미룬 항목」 |
| R176 | R133(이 서버만 부름, 브라우저 저장소와 쿠키를 쓰지 않음, 서버 글은 React 텍스트로만 넣음)을 새 화면에도 그대로 지킨다. 모델 설정은 서버에 둔다(R213, 결정 2) | `src/web` | 검토에서 막음 | 2-5 R133 |
| R177 | 시각은 `Intl.DateTimeFormat("ko-KR", { month: "long", day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })`로 「12월 17일 16:05」처럼 쓴다. 걸린 시간은 「{분}분 {초}초」(1분 미만은 「{초}초」), 지난 시간은 「{분}분째」(1분 미만은 「1분 안」)다. 개수는 「{n}개」, 횟수는 「{n}번」이다 | `format.ts` | 해당 없음 | better-writing |

### 1.2 실시간 알림(SSE)

| ID | 규칙 | 적용 대상 | 위반 시 동작 | 근거 |
|---|---|---|---|---|
| R178 | `GET /api/events`는 `200`, `Content-Type: text/event-stream; charset=utf-8`로 답하고, 첫 조각으로 `retry: 3000\n\n`을 쓴 뒤 열어 둔다. 알림은 `event: <종류>\ndata: <JSON>\n\n` 한 덩어리다. 종류와 데이터: `analysis` `{runId, workspaceId, sessionId}`, `workspace` `{workspaceId}`, `status` `{}`, `settings` `{}`. 데이터에는 id만 넣고 제목, 경로, 실패 내용은 넣지 않는다(화면이 다시 읽는다). R19(쿠키), R21(onSend 헤더, `no-store` 포함)을 거친다 | `events.ts`(서버) | 쿠키 없음: 401(R19) | architecture §8, 계획 중 확인 1 |
| R179 | 25초마다 주석 줄 `: \n\n`을 쓴다. 쓰기가 실패하거나 요청이 닫히면 그 연결을 목록에서 빼고 타이머를 멈춘다 | `EventHub` | 해당 없음 | 계획 중 확인 1 |
| R180 | 열린 연결은 16개까지다. 17번째는 503 `{"error":"too_many_streams"}`, 허브가 닫힌 뒤에는 503 `{"error":"server_stopping"}`이다 | `EventHub` | 해당 없음 | 판단 3 |
| R181 | 알림을 내는 곳: 실행기는 실행 행을 넣은 뒤, 단계(`updateAnalysisPhase`)·진행(`updateAnalysisProgress`)을 쓴 뒤, 끝 행(완료·실패·취소)을 쓰고 정리를 마친 뒤 `analysis`를 낸다. 작업 폴더 목록(등록 커밋, 찾기 저장, 지우기 커밋, 기본 사본 바꾸기)은 `workspace`, 분석기 점검의 시작과 끝은 `status`, 실행의 시작과 끝도 `status`(지금 분석이 바뀜), 모델 설정 저장은 `settings`를 낸다. `analysis`는 실행마다 처음 것은 바로 내고, 그 뒤 500ms 안에 온 것은 하나로 모아 500ms가 지날 때 낸다. 끝 상태(`completed`, `failed`, `cancelled`)의 알림은 모아 둔 것을 버리고 바로 낸다. 나머지 종류는 바로 낸다 | `AnalysisRunner`, `WorkspaceRegistry`, `ProbeRunner`, 설정 경로 | 해당 없음 | architecture §8, 2-3 business-logic-model 통합 지점(「2-6이 SSE 진행 알림 추가」) |
| R182 | 서버 멈춤(R11) 순서는 점검 취소 → 작업 폴더 멈춤 시작(R225: 새 요청 거절과 중단 신호, 기다리지 않음) → 분석 멈춤(R103) → 작업 폴더 멈춤이 끝나기를 기다림 → 알림 허브 닫기(열린 스트림을 모두 끝내고 새 연결을 거절) → `app.close()`와 처리 중 요청 대기(R11) → DB 닫기다. 작업 폴더의 중단 신호를 분석 멈춤보다 먼저 보내므로, 실행기가 시작하며 부른 바깥 사본 새로 고침도 바로 끊긴다. 스트림을 끝내지 않으면 처리 중 요청 수가 0이 되지 않아 R11의 3초를 다 기다린다 | `serve.ts` | 해당 없음 | R11, 계획 중 확인 1 |
| R183 | 화면은 탭마다 `EventSource` 하나를 모든 화면이 함께 쓴다(`withCredentials` 없음, 같은 출처라 쿠키가 간다). 문서가 보일 때만 열고, `visibilitychange`로 숨겨지면 닫고, 다시 보이면 연다. 머리의 실시간 상태 글: 열림 「실시간 갱신 중」, 다시 연결하는 중 「다시 연결하는 중」, 멈춤 「실시간 갱신이 멈췄습니다」와 「다시 연결」 버튼, 서버 없음 「서버에 연결할 수 없습니다. 열기 명령(/code-flow-viewer:open)을 다시 실행하세요.」와 「다시 연결」 버튼 | `serverEvents.ts`(`LiveConnection`), `AppHeader` | 해당 없음 | 계획 중 확인 3(출처당 연결 6개) |
| R184 | 연결 오류: `readyState`가 `CLOSED`(2)면 바로 상태를 읽는다. `CONNECTING`(0)이면 브라우저의 다시 연결에 맡기되, `open` 없이 오류가 두 번 이어지면(서버가 꺼졌을 수 있다) 연결을 닫고 상태를 읽는다. 상태 읽기(`GET /api/status`): 401이면 앱 전체를 「세션 없음」(`NO_SESSION_TEXT`)으로 바꾸고 다시 붙지 않는다(이 상태는 숨김과 보임으로 바뀌지 않는다). 네트워크 실패면 「서버에 연결할 수 없습니다」로 두고 10초 뒤 다시 읽는다. 200이면 5초, 10초, 30초(이후 30초) 뒤에 새 `EventSource`를 만든다. 「다시 연결」 버튼은 기다리지 않고 바로 만든다 | `LiveConnection`, `nextLiveState` | 해당 없음 | 계획 중 확인 2(401이면 CLOSED), 외부 사실 1. 서버가 꺼졌을 때의 `readyState`는 직접 시험하지 않아 두 경우를 모두 다룬다 |
| R185 | `open`마다(첫 연결 포함) 열린 화면이 자기 데이터를 모두 다시 읽는다(숨긴 채 연 탭이 그사이의 변화를 놓치지 않게). 알림에 따라 다시 읽는 것(`reloadPlanOf`): `analysis` → 세션 목록은 그 작업 폴더의 분석 목록만(세션 목록은 읽지 않음), 진행 화면은 그 실행이면 실행 상세. `workspace` → 세션 목록은 작업 폴더 목록과 그 작업 폴더의 세션·분석, 설정은 작업 폴더 목록과 그 작업 폴더의 레포. `status` → 설정의 서버, 점검, 작업 폴더 목록(분석 수와 흐름 수), 세션 목록의 막힌 시작 확인(R196). `settings` → 설정의 모델과 열린 시작 확인. 화면마다 읽기를 한 줄로 세운다(`ReloadQueue`): 한 번에 하나만 읽고, 읽는 중에 온 요청은 모아 두었다가 끝난 뒤 한 번에 읽는다(범위는 모인 요청을 모두 덮는 것). 그래서 늦게 끝난 읽기가 새 결과를 덮지 않는다 | `ReloadQueue`, `reloadPlanOf`, 각 화면 | 해당 없음 | 판단 2 |

### 1.3 세션 목록

| ID | 규칙 | 적용 대상 | 위반 시 동작 | 근거 |
|---|---|---|---|---|
| R186 | `GET /api/workspaces`를 읽고, 작업 폴더마다 `GET /api/workspaces/:id/sessions`와 `GET /api/workspaces/:id/analyses`를 함께 읽어 합친다. 세션은 시작 시각이 늦은 것부터, 같으면 id 순서다. 세션은 한 작업 폴더에만 속한다(2-2 R63) | `loadSessionList` | 한 작업 폴더가 실패: 나머지를 보이고 목록 위에 「{작업 폴더 이름}의 세션을 불러오지 못했습니다.」와 「{작업 폴더 이름} 세션 다시 읽기」 | prd §6.4 |
| R187 | 머리: `h1` 「세션」, 설명 「작업 폴더에서 시작한 Claude Code 세션입니다. 최근에 시작한 세션이 위에 있습니다.」. 거르기(`role="search"`): 「작업 폴더」 선택(「모든 작업 폴더」 + 이름, 같은 이름이 둘이면 뒤에 「({루트 경로})」), 「세션 찾기」 입력(`type="search"`, 자리표시 「예: 장바구니」). 찾기는 제목과 첫 지시에 대해 대소문자를 가리지 않는 부분 일치(NFC, 앞뒤 공백 무시)다 | `SessionListScreen`, `filterSessions` | 해당 없음 | prd §6.4 |
| R188 | 처음에 50개를 보이고 「세션 더 보기({남은 수}개 남음)」로 50개씩 더한다. 더하면 포커스를 새로 보인 첫 세션의 제목으로 옮긴다. 거르기가 바뀌면 50개로 돌아간다. 개수 글(`role="status"`): 「세션 {전체}개 중 {보이는 수}개를 보입니다.」, 건너뛴 파일이 있으면 뒤에 「읽지 못한 세션 파일 {n}개는 뺐습니다.」 | `SessionListScreen` | 해당 없음 | 2-2 `skippedFiles`, architecture §5 |
| R189 | 빈 상태: 작업 폴더가 없으면 「아직 등록한 작업 폴더가 없습니다」, 「레포들이 들어 있는 폴더를 등록하면 그 안에서 시작한 세션이 여기에 나옵니다.」, 링크 「설정에서 작업 폴더 등록」(`#/settings`). 작업 폴더는 있지만 세션이 없으면 「등록한 작업 폴더에서 시작한 세션이 없습니다」(작업 폴더 하나를 골랐으면 「{이름} 작업 폴더에서 시작한 세션이 없습니다」)와 「Claude Code를 작업 폴더 안에서 시작하면 여기에 나옵니다.」. 찾기 결과가 없으면 「「{찾는 말}」에 맞는 세션이 없습니다.」와 버튼 「찾는 말 지우기」 | `SessionListScreen` | 해당 없음 | better-writing |
| R190 | 세션 칸(`li`, 제목은 `h2`): 메타 줄은 시작 시각, 시작 폴더, 첫 브랜치, 「지시 {n}개」를 「·」로 잇고(각 항목은 줄 안에서 끊지 않음), 다음 줄에 「첫 지시: {firstPrompt}」(비었으면 줄 없음)를 둔다. 시작 폴더는 `cwds[0]`이 작업 폴더 안이면 「{작업 폴더 이름}/{상대 경로}」(루트 자체면 이름만), 밖이면 「{폴더 이름}(작업 폴더 밖 사본)」이다 | `SessionRow`, `startFolderLabel` | 해당 없음 | prd §6.4, 2-2 R53 |
| R191 | 읽기 문제(architecture §5): `unknownRecords + badLines`가 1 이상이면 경고 줄 「이 세션의 기록 {n}개를 읽지 못했습니다(Claude Code {cliVersions를 「, 」로}). 분석에서 빠집니다.」(버전이 없으면 괄호 없음)를 경고 아이콘과 함께 보인다 | `SessionRow` | 해당 없음 | architecture §5 |
| R192 | 세션의 분석 상태는 그 세션의 실행 가운데 `startedAt`이 가장 늦은 것으로 정한다(`rowStateOf`). 없음: 「아직 분석하지 않았습니다」+「분석」. 진행 중(`queued`~`verifying`): 「분석 중」, 단계 글(`PHASE_SHORT`. `analyzing`이면 「코드 분석 · 모델 호출 {totalCalls}번 중 {completedCalls}번」), 지난 시간, 링크 「진행 보기」. 완료·검증·흐름 1개 이상: 「흐름 {flowCount}개」, 「{finishedAt}에 분석」, 「흐름 보기」, 「다시 분석」. 완료·검증·흐름 0개: 「흐름을 찾지 못했습니다」, 「{finishedAt}에 분석」, 「코드를 바꾸지 않은 세션이면 흐름이 없을 수 있습니다.」, 「다시 분석」, 링크 「분석 결과 보기」. 완료·`verified=false`: 「단계를 확인하기 전 버전의 분석입니다」, 「다시 분석하면 흐름을 만들고 단계마다 확인합니다.」, 「다시 분석」. 실패: 오류 아이콘과 「분석하지 못했습니다」, 실패 짧은 글(R204), 「{finishedAt}에 분석」, 「다시 분석」, 링크 「실패 이유 보기」. 취소: 「분석을 취소했습니다」, 「{finishedAt}에 취소」, 「다시 분석」. 이와 따로, 가장 늦게 시작한 `completed`·`verified` 실행(`latestVerifiedFlows`)의 `flowCount`가 1 이상이면 그 흐름은 아직 `latest`다(2-4의 대체는 검증을 마친 저장 `saveVerifiedRun`에서만 일어난다). 그래서 진행 중, 실패, 취소, 검증 전 칸에도 「앞 분석의 흐름 {n}개」와 「흐름 보기」를 더한다. 검증을 마쳤지만 흐름이 0개인 실행이 더 늦으면 앞 흐름은 이미 대체됐으므로 더하지 않는다 | `SessionRow`, `rowStateOf`, `latestVerifiedFlows` | 해당 없음 | prd §6.4, domain-model §8, 2-4 R123·R124·R125 |
| R193 | 「흐름 보기」는 `aria-expanded`와 `aria-controls`를 가진 버튼이고, 펼치면 「흐름 접기」가 된다. 펼칠 때 `GET /api/workspaces/:id/sessions/:sessionId/flows`를 읽어 `latest` 흐름을 링크(`#/flows/<id>`)와 「단계 {countedSteps}개 중 {confirmedSteps}개 확인됨」으로 보이고, `superseded` 흐름은 `details` 「이전 분석의 흐름 {n}개(대체됨)」 안에 같은 모양으로 둔다. 읽는 중 「흐름 목록을 불러오는 중입니다.」, 실패 「흐름 목록을 불러오지 못했습니다.」와 「흐름 목록 다시 읽기」 | `SessionFlows` | 해당 없음 | domain-model §8, 2-5 R132 |
| R194 | 진행 중인 실행이 하나라도 있으면 거르기 위에 띠를 둔다(거르기로 그 세션이 가려져도 보인다). 띠의 라이브 영역(`role="status"`, 실행이 없어도 빈 채로 늘 그려 둠)에는 「분석 중: {세션 제목} · {단계 이름}」(`PHASE_SHORT`)만 넣어 단계가 바뀔 때만 읽히게 한다. 호출 수 「모델 호출 {totalCalls}번 중 {completedCalls}번」과 링크 「진행 보기」는 라이브 영역 밖에 둔다 | `RunningBand` | 해당 없음 | prd §6.4, R203, R228 |

### 1.4 분석 시작

| ID | 규칙 | 적용 대상 | 위반 시 동작 | 근거 |
|---|---|---|---|---|
| R195 | 「분석」과 「다시 분석」은 세션 칸 안에 시작 확인(`section`, 제목 `h3`)을 펼친다(누른 버튼에 `aria-expanded="true"`, 포커스는 확인의 제목으로). 한 번에 하나만 펼치고, 다른 것을 펼치면 앞의 것은 닫힌다. 확인의 제목(`h3`)은 모든 상태(예상 계산 중, 막힘, 오류)에서 「「{세션 제목}」 분석을 시작할까요?」로 같아서 포커스가 갈 곳이 늘 있다. 알림으로 다시 읽는 동안에는 앞 내용을 그대로 두었다가 바꾼다. Escape와 「취소」는 닫고 포커스를 누른 버튼으로 돌린다 | `StartConfirm` | 해당 없음 | architecture §4.5, 결정 1 |
| R196 | 다른 실행이 진행 중이면(합친 분석 목록이나 `status.activeRun`) 예상을 읽지 않고 제목 아래에 굵게 「지금은 분석을 시작할 수 없습니다.」, 「다른 세션을 분석하고 있습니다: 「{제목}」. 분석은 한 번에 하나만 합니다.」, 링크 「진행 보기」, 버튼 「닫기」를 보인다. `status` 알림이 오면 다시 판정해, 진행 중인 실행이 없어졌으면 예상을 읽는다 | `StartConfirm` | 해당 없음 | 2-3 R99 |
| R197 | 그렇지 않으면 `GET /api/workspaces/:id/sessions/:sessionId/estimate`를 읽는다(읽는 중 「예상을 계산하는 중입니다.」). 제목 「「{세션 제목}」 분석을 시작할까요?」, 본문 「작업 {activityCount}개를 {batchSize}개씩 나눠 모델을 {estimatedCalls}번 부릅니다. 모델: {model, 없으면 「계정 기본 모델」}.」. `latestVerifiedFlows`가 있으면(R192) 「분석을 마치면 지금 흐름 {n}개는 「대체됨」으로 바뀝니다.」를 더한다. `requiresConfirmation`이면 경고 띠 「평소 기준인 {confirmThreshold}번보다 많이 부릅니다. 사용량을 그만큼 더 씁니다.」. 버튼은 기본 버튼 「분석 시작」(기준을 넘으면 「{estimatedCalls}번 불러 분석 시작」)과 「취소」다. 예상 읽기 실패: 404 `session_not_found`면 「세션 파일을 찾을 수 없습니다.」, 404 `workspace_not_found`면 「작업 폴더가 지워졌습니다.」이고 둘 다 버튼 「세션 목록 다시 읽기」(확인을 닫고 R186을 다시 읽음)를 둔다. 그 밖은 「예상을 계산하지 못했습니다.」와 「예상 다시 계산」 | `StartConfirm` | 해당 없음 | architecture §4.5, 결정 1 |
| R198 | 시작: `POST /api/workspaces/:id/analyses` `{sessionId, confirm: requiresConfirmation, expectedCalls: estimatedCalls}`(모델은 보내지 않는다, R200). 서버는 `expectedCalls`가 있고 새로 계산한 `estimatedCalls`가 그보다 많으면(확인을 연 뒤 세션이 커짐) 409 `confirmation_required`와 새 `estimate`로 거절한다(`expectedCalls`가 없으면 2-3 그대로). 보내는 동안 버튼은 포커스를 유지한 채 `aria-disabled="true"`, 글 「시작하는 중입니다」이고 다시 눌러도 보내지 않는다. 202면 `#/analyses/<id>`로 간다. 409 `analysis_running`이면 분석 목록을 다시 읽고 R196 모양으로 바꾼다. 409 `confirmation_required`면 새 `estimate`로 R197을 다시 그린다. 404 두 가지는 R197의 404 문구와 버튼, 503 `server_stopping`이면 「서버가 멈추는 중이라 시작하지 못했습니다.」, 그 밖은 「분석을 시작하지 못했습니다. 잠시 뒤 다시 누르세요.」(모두 확인 안의 `role="alert"`) | `StartConfirm` | 해당 없음 | 2-3 R99, R104 |
| R199 | `GET /api/workspaces/:id/sessions/:sessionId/estimate`: 2-3 W1의 3~4단계(바깥 사본 새로 고침, 세션 찾기, `scanSession`)를 잠금 없이 하고 DB에 쓰지 않는다. 응답 `{estimate: AnalysisEstimate, model: string | null}`이고 `model`은 저장된 설정값(R213)이다. `:id`는 1 이상의 정수, `:sessionId`는 UUID(소문자로 바꿔 받음)여야 한다. 예상은 한 번에 하나씩 계산한다(겹친 요청은 앞의 계산이 끝난 뒤 시작한다) | `analysisRoutes`, `AnalysisRunner.estimate` | 400 `invalid_id`, 404 `workspace_not_found`·`session_not_found` | architecture §4.5 |
| R200 | 실행기는 시작 요청에 `model`이 있으면 그것을, 없으면 저장된 설정값을, 그것도 없으면 `--model` 없이 실행한다. 실행에 쓴 값은 지금처럼 실행 행의 `model`에 남는다 | `AnalysisRunner.start` | 해당 없음 | architecture §4.1, 결정 2 |
| R201 | 실행기는 `starting` 잠금과 함께 시작 중인 작업 폴더 id를 기억하고, 진행 중인 실행의 작업 폴더 id를 `ActiveRun`에 둔다. `busyWith(workspaceId)`는 둘 가운데 하나가 그 작업 폴더면 참이다 | `AnalysisRunner` | 해당 없음 | R210, R212 |

### 1.5 진행 화면

| ID | 규칙 | 적용 대상 | 위반 시 동작 | 근거 |
|---|---|---|---|---|
| R202 | `GET /api/analyses/:id`를 읽고, 그 `workspaceId`로 `GET /api/workspaces/:id/sessions`를 읽어 세션 제목과 시작 시각을 찾는다(실패하거나 없으면 제목 없이 `h1` 「분석」). 맨 위에 링크 「세션 목록」, `h1` 「분석: {세션 제목}」, 설명 「{작업 폴더 이름} · {시작 시각}에 시작한 세션」. 완료면 `GET /api/analyses/:id/flows`도 읽는다. 404면 「이 분석을 찾을 수 없습니다.」와 링크 「세션 목록으로」, 그 밖의 실패는 「분석 정보를 불러오지 못했습니다.」와 「분석 정보 다시 읽기」 | `ProgressScreen` | 해당 없음 | prd §6.4, §10 |
| R203 | 상태 글(`role="status"`, 빈 채로 먼저 그림): `queued` 「분석을 준비하고 있습니다.」, `reading_session` 「세션 기록을 읽고 있습니다.」, `preparing_code` 「분석할 코드를 준비하고 있습니다.」, `analyzing` 「코드를 분석하고 있습니다.」, `verifying` 「분석 결과를 코드와 대조하고 있습니다.」, `completed` 「분석을 마쳤습니다. 흐름 {n}개를 찾았습니다.」(0개면 「분석을 마쳤지만 흐름을 찾지 못했습니다.」, `verified=false`면 「분석을 마쳤습니다. 단계를 확인하기 전 버전이라 흐름이 없습니다.」), `failed` 「분석하지 못했습니다.」, `cancelled` 「분석을 취소했습니다.」. 글은 상태가 바뀔 때만 바뀐다(호출 수가 바뀌어도 그대로) | `ProgressScreen` | 해당 없음 | WCAG 4.1.3 |
| R204 | 실패 글(`FAILURE_TEXT`, 짧은 글과 할 일): `auth_failed` 「Claude Code에 로그인되어 있지 않습니다.」 / 「터미널에서 claude를 실행해 로그인한 뒤 다시 분석하세요.」, `usage_limit` 「사용량 한도에 걸려 분석을 멈췄습니다.」 / 「한도가 풀린 뒤 다시 분석하세요.」, `timeout` 「분석이 시간 제한을 넘었습니다.」 / 「다시 분석하세요.」, `schema_mismatch` 「분석기의 답이 정해진 형식에 맞지 않았습니다.」 / 「다시 분석하세요. 되풀이되면 분석기 점검을 실행하세요.」, `incomplete_output` 「분석기의 답이 중간에 끊겼습니다.」 / 「다시 분석하세요.」, `process_exit` 「분석기가 도중에 끝났습니다.」 / 「다시 분석하세요. 되풀이되면 분석기 점검을 실행하세요.」, `start_check_failed` 「분석기를 시작하지 못했습니다.」 / 「설정에서 분석기 점검을 실행해 원인을 확인하세요.」, `cancelled` 「분석을 취소했습니다.」 / 없음, `server_restart` 「서버가 다시 시작되어 분석이 멈췄습니다.」 / 「다시 분석하세요.」. 진행 화면은 문제 띠에 짧은 글(굵게)과 할 일을, `failureDetail`이 있으면 `details` 「분석기가 남긴 내용」 안에 그대로(텍스트) 보인다. `auth_failed`, `start_check_failed`, `schema_mismatch`, `process_exit`이면 링크 「설정에서 분석기 점검」(`#/settings`)을 더한다 | `labels.ts`, `ProgressScreen` | 해당 없음 | architecture §4.5 |
| R205 | 단계 목록(`ol`): 「세션 읽기」, 「코드 준비」, 「코드 분석」, 「단계 확인」. 진행 중이면 지금 단계 앞은 끝남(체크), 지금 단계는 `aria-current="step"`, 뒤는 기다림이다(`queued`는 모두 기다림). 완료면 모두 끝남이다. 실패나 취소면 멈춘 단계를 `stoppedStepOf`가 실행의 `stoppedPhase`(실패·취소를 쓸 때 직전 `status`를 남긴 칸, R222)로 정한다: `queued`와 `reading_session`은 「세션 읽기」, `preparing_code`는 「코드 준비」, `analyzing`은 「코드 분석」, `verifying`은 「단계 확인」이다. 앞은 끝남, 뒤는 기다림이다. `stoppedPhase`가 없으면(마이그레이션 6 전에 끝난 행) 단계 목록 대신 「멈춘 단계를 기록하기 전의 분석입니다.」를 둔다. 멈춘 단계에는 실패 표시와 「(멈춤)」 또는 「(취소됨)」을 붙인다. 각 단계의 이름 뒤에는 화면 밖 글로 「(끝남)」 「(진행 중)」 「(기다림)」을 둔다 | `stepsOf`, `ProgressSteps` | 해당 없음 | prd §10. 실행기의 DB 쓰기 순서로는 멈춘 단계를 추정할 수 없다(`claudeVersion`은 `reading_session`과 함께 쓰이고, 합치기 실패는 `analyzing`에서 난다) |
| R206 | 단계 설명: 「코드 준비」가 끝났으면 사본 종류(`session_copy` 「세션 때의 사본」, `temp_worktree` 「임시 worktree({임시 worktree를 쓴 첫 레포의 `targetBranch`, 없으면 commit 앞 7자})」(임시 worktree는 `--detach`로 만들어 `branch`가 늘 null이다), `current_fallback` 「지금 코드」). 「코드 분석」이 지금 단계면 「모델 호출 {totalCalls}번 중 {completedCalls}번 · 도구 호출 {toolCalls}번」과 `<progress max={totalCalls} value={completedCalls}>`(이름 「코드 분석 진행」), 멈춘 단계면 「모델 호출 {totalCalls}번 중 {completedCalls}번에서 멈춤」. 완료면 「세션 읽기」에 「작업 {summary.activityCount}개, 수정한 파일 {summary.fileEditCount}개」 | `ProgressSteps` | 해당 없음 | prd §10 |
| R207 | 사본 경고(architecture §4.4의 5): 실행의 `warnings`가 있거나 `codeBasis`가 `current_fallback`이면 경고 띠를 둔다. `current_fallback`이면 맨 앞에 굵게 「세션의 수정이 이 코드에 없습니다.」와 「지금 코드로 분석합니다.」(끝났으면 「지금 코드로 분석했습니다.」)를 두고(2-5 `FlowHeader`와 같은 문구), 그 뒤에 `warnings`를 서버가 준 글 그대로 목록으로 둔다. 임시 worktree의 경고는 2-3이 `warnings`에 넣는 글(「세션 브랜치의 임시 worktree에서 분석합니다.」)을 그대로 쓴다 | `ProgressScreen` | 해당 없음 | architecture §4.4, 2-5 `FlowHeader` |
| R208 | 사실 줄(`dl`): 「모델」(`model`, 없으면 「계정 기본 모델」), 「시작」(시각), 진행 중이면 「지난 시간」(30초마다 다시 계산, 라이브 영역 밖), 끝났으면 「걸린 시간」(`durationMs`, 없으면 줄 없음: `server_restart`), 완료면 「분석한 작업」(`summary.activityCount`개), 「Claude Code」(`claudeVersion`, 없으면 줄 없음) | `ProgressScreen` | 해당 없음 | architecture §5 |
| R209 | 진행 중이면 버튼 「분석 취소」(보조). 누르면 확인 「분석을 취소할까요?」, 「지금까지 받은 결과는 저장하지 않습니다. 다시 분석하면 처음부터 합니다.」, 위험 버튼 「분석 취소」, 「계속 분석」을 펼친다(포커스 이동과 Escape는 R195와 같다). `POST /api/analyses/:id/cancel`의 200과 409 `analysis_not_running`은 실행을 다시 읽고 포커스를 상태 글로 옮긴다. 그 밖은 「분석을 취소하지 못했습니다. 다시 누르세요.」. 실패면 기본 버튼 「다시 분석」(R195~R198과 같은 확인을 이 화면 안에 펼침), 완료면 흐름 목록(링크와 「단계 {counted}개 중 {confirmed}개 확인됨」)과 링크 「세션 목록으로」를 보인다. 끝나도 다른 화면으로 저절로 옮기지 않는다 | `ProgressScreen` | 해당 없음 | prd §6.4 |

### 1.6 설정: 작업 폴더

| ID | 규칙 | 적용 대상 | 위반 시 동작 | 근거 |
|---|---|---|---|---|
| R210 | `DELETE /api/workspaces/:id` `{expectedAnalyses: 0 이상의 정수}`(Zod `strict`, 화면이 확인에 보인 분석 수): 그 작업 폴더를 실행기가 쓰고 있으면(R201) 409 `{"error":"analysis_running","activeRunId"}`, 그 작업 폴더의 레포 찾기가 돌고 있으면 409 `scan_running`, 작업 폴더 목록이 멈췄으면 503 `server_stopping`, 그 작업 폴더의 분석 수가 `expectedAnalyses`와 다르면 409 `{"error":"analyses_changed","analyses","flows"}`다(화면이 본 개수로만 지운다, 결정 3). 그렇지 않으면 한 트랜잭션에서 행을 지우고(분석, 흐름, 지도, 레포, 사본, 바깥 사본이 `ON DELETE CASCADE`로 함께 지워짐) 지운 뒤의 `workspaces` 파일을 커밋 전에 다시 쓴다(R47과 같은 순서). 응답은 200 `{deleted: {analyses, flows}}`다. `session_index`와 원래 세션 기록 파일은 건드리지 않는다 | `workspaceRoutes`, `WorkspaceRegistry.remove` | 400 `invalid_id`·`invalid_body`, 404 `workspace_not_found`, 파일 쓰기 실패: 되돌리고 500 `workspaces_file_write_failed` | 2-2 결정 10, R77, 2-3 domain-entities §4(실행 중 삭제 보호), 결정 3, 판단 5 |
| R211 | 레포 찾기의 저장(`runScan`)은 기다림(`await`)이 끝난 뒤 트랜잭션을 열기 전에 같은 작업 폴더가 아직 있는지(id와 등록 시각 `registered_at`이 찾기를 시작할 때와 같은지) 보고, 아니면 저장하지 않고 `null`을 돌려준다(경로는 404). 바깥 사본 새로 고침도 쓰기 직전에 같은 확인을 한다. `workspaces.id`는 AUTOINCREMENT가 아니어서 지운 뒤 같은 id로 다시 등록될 수 있기 때문이다 | `WorkspaceRegistry` | 해당 없음 | R210의 경합 |
| R212 | `POST /api/workspaces/:id/default-copy` `{repoKey: string(1~512), path: string(1~4096) \| null}`(Zod `strict`): `path`는 그 레포의 사본 경로 가운데 하나와 글자까지 같아야 하고, 그러면 `default_copy_path=path`, `default_copy_by='owner'`로 쓴다. `null`이면 `default_copy_by='auto'`로 두고 기본 사본을 R55로 저장된 사본에서 다시 고른다(2-2 R55의 `chooseDefaultCopy(key, copies, {root})`를 그대로 씀). 응답은 그 작업 폴더의 `WorkspaceReposResponse`다 | `workspaceRoutes`, `WorkspaceRegistry.setDefaultCopy` | 400 `invalid_id`·`invalid_body`·`copy_not_found`, 404 `workspace_not_found`·`repo_not_found`, 409 `analysis_running`·`scan_running`, 503 `server_stopping` | 2-2 결정 10, domain-model §3 |
| R213 | `GET /api/settings` → `{model: string \| null}`, `POST /api/settings` `{model: string \| null}`(Zod `strict`, `model`은 R104의 `MODEL` 정규식) → 저장한 뒤의 `{model}`. `settings` 표의 `key='model'` 행에 두고, `null`이면 행을 지운다 | `settingsRoutes` | 400 `invalid_body` | 결정 2, 2-3 index §0(모델 선택 UI) |
| R214 | 작업 폴더 등록 폼: 라벨 「새 작업 폴더 경로」, 도움말 「레포들이 들어 있는 폴더의 절대 경로를 적으세요.」(`aria-describedby`), 입력(`name="root"`, `autocomplete="off"`, `spellcheck=false`), 버튼 「작업 폴더 등록」. 보낼 때 검사한다: 비었으면 「경로를 적으세요.」, `/`로 시작하지 않으면 「/로 시작하는 절대 경로를 적으세요.」. 서버 오류: `invalid_path` 「쓸 수 없는 경로입니다. /로 시작하는 절대 경로를 적으세요.」, `path_not_found` 「그 경로에 폴더가 없습니다.」, `not_a_directory` 「파일 경로입니다. 폴더 경로를 적으세요.」, `workspace_overlap` 「이미 등록한 「{conflictId의 이름}」 작업 폴더와 겹칩니다. 겹치지 않는 폴더를 적으세요.」, 503 「서버가 멈추는 중이라 등록하지 못했습니다.」, 그 밖 「작업 폴더를 등록하지 못했습니다. 잠시 뒤 다시 시도하세요.」. 오류는 입력 아래(`aria-invalid`, `aria-describedby`에 더함)에 두고 포커스를 입력으로 옮긴다. 보내는 동안 버튼은 `aria-disabled`, 글 「레포를 찾는 중입니다」. 성공하면 입력을 비우고 상태 글 「「{이름}」 작업 폴더를 등록했습니다. 레포 {n}개를 찾았습니다.」(R217의 메모 포함)를 보이고 포커스를 새 작업 폴더의 제목으로 옮긴다 | `RegisterForm` | 해당 없음 | better-accessibility, 2-2 R44~R47 |
| R215 | 작업 폴더 칸(`section`, 제목 `h3`): 이름, 루트 경로, 「레포 {repoCount}개 · {scannedAt}에 찾음 · 분석 {analysisCount}개」(찾은 적 없으면 「아직 찾지 않음」), 버튼 「레포 다시 찾기」 「작업 폴더 지우기」. 레포 목록은 `GET /api/workspaces/:id/repos`로 읽고, 레포마다 이름, 원격 키(없으면 「원격 없음」), 기본 사본, 「사본 {n}개(worktree {m}개)」를 보인다. 사본이 2개 이상이면 기본 사본은 라벨 「기본 사본」이 붙은 선택이다: 첫 항목 「자동으로 고름」(`defaultCopyBy='auto'`면 「자동으로 고름: {지금 기본 사본}」), 그 뒤 사본마다 「{사본 이름} · {브랜치}」. 사본 이름은 R190의 시작 폴더 이름과 같은 방법으로 만든다 | `WorkspaceCard` | 레포 읽기 실패: 「{이름}의 레포를 불러오지 못했습니다.」와 「{이름} 레포 다시 읽기」 | 2-2 R55, domain-model §3 |
| R216 | 기본 사본 선택을 바꾸면 바로 R212로 보낸다. 성공하면 상태 글 「{레포}의 기본 사본을 바꿨습니다: {사본 이름}」(자동이면 「{레포}의 기본 사본을 자동으로 고르게 했습니다.」), 실패하면 선택을 앞 값으로 되돌리고 오류 글(409 `analysis_running` 「이 작업 폴더의 세션을 분석하는 중이라 바꾸지 못했습니다.」, 409 `scan_running` 「레포를 찾는 중이라 바꾸지 못했습니다.」, 그 밖 「기본 사본을 바꾸지 못했습니다.」)을 선택 아래에 둔다 | `WorkspaceCard` | 해당 없음 | domain-model §3 |
| R217 | 「레포 다시 찾기」: 보내는 동안 `aria-disabled`와 글 「레포를 찾는 중입니다」. 끝나면 상태 글 「레포 {n}개를 찾았습니다.」에 메모를 더한다: 건너뛴 폴더 「레포로 넣지 않은 폴더 {n}개: {경로}({이유})」(이유 `no_commits` 「커밋이 없음」, `not_toplevel` 「레포의 맨 위 폴더가 아님」, `git_failed` 「git이 읽지 못함」, 경로는 R190처럼), `truncated`면 「폴더가 너무 많거나 오래 걸려 일부만 찾았습니다. 더 좁은 폴더를 등록하세요.」. 503 `scan_timeout`은 「레포를 다 찾기 전에 시간 제한(60초)을 넘었습니다. 앞에 찾은 레포를 그대로 둡니다. 레포가 많으면 더 좁은 폴더를 따로 등록하세요.」. 메모는 그 찾기의 응답에만 있어 화면을 다시 열면 사라진다 | `WorkspaceCard` | 해당 없음 | 2-2 W2 |
| R218 | 「작업 폴더 지우기」(`aria-expanded`)는 칸 안에 확인을 펼친다. 제목 「「{이름}」 작업 폴더를 지울까요?」. 분석이 1개 이상이면 본문 「이 작업 폴더의 분석 {analysisCount}개와 흐름 {flowCount}개를 함께 지웁니다. 지운 뒤에는 되돌릴 수 없습니다. 레포와 세션 기록 파일은 그대로 남습니다.」와 입력 「지우려면 작업 폴더 이름을 그대로 적으세요: {이름}」(보낼 때 다르면 「이름이 다릅니다. 위의 이름을 그대로 적으세요.」), 분석이 없으면 본문 「작업 폴더 등록만 지웁니다. 레포와 세션 기록 파일은 그대로 남고, 다시 등록할 수 있습니다.」만 둔다. 버튼은 위험 버튼 「{이름} 지우기」와 「취소」다. 확인을 펼칠 때 작업 폴더 목록을 다시 읽어 최신 개수로 그리고, 보낼 때 그 분석 수를 `expectedAnalyses`로 보낸다(R210). 그 작업 폴더의 실행이 진행 중이면(`status.activeRun.workspaceId`) 본문 대신 「이 작업 폴더의 세션을 분석하고 있어 지금은 지울 수 없습니다.」와 링크 「진행 보기」를 보인다. 409 `analyses_changed`면 새 개수로 확인을 다시 그리고 「그사이 분석 수가 바뀌었습니다. 개수를 확인하고 다시 누르세요.」를 보인다. 그 밖의 409·503은 그 이유 글, 성공하면 상태 글 「「{이름}」 작업 폴더를 지웠습니다.」와 포커스를 「작업 폴더」 제목으로 옮긴다 | `DeleteConfirm` | 해당 없음 | better-writing(되돌릴 수 없는 삭제), 결정 3 |

### 1.7 설정: 분석기와 서버

| ID | 규칙 | 적용 대상 | 위반 시 동작 | 근거 |
|---|---|---|---|---|
| R219 | 분석 모델: 라벨 「분석에 쓸 모델」의 선택(항목 「계정 기본 모델」(null), 「opus」, 「sonnet」, 「haiku」, 「fable」, 「직접 입력」), 도움말 「claude --model에 넘기는 값입니다. 다음 분석부터 씁니다.」. 프리셋을 고르면 바로 저장하고 상태 글 「분석 모델을 바꿨습니다: {값}. 다음 분석부터 씁니다.」(null이면 「분석 모델을 계정 기본 모델로 바꿨습니다.」). 「직접 입력」이면 입력 「모델 이름」과 버튼 「모델 저장」을 보이고, 보낼 때 `MODEL` 정규식에 맞지 않으면 「영문, 숫자와 . _ : / -만 쓸 수 있습니다.」다. 저장된 값이 프리셋이 아니면 「직접 입력」에 그 값을 채워 보인다 | `ModelSetting` | 400: 같은 오류 글 | 결정 2, 계획 중 확인 5, 판단 6 |
| R220 | 분석기 점검(2-1 미룬 항목): 버튼 「분석기 점검」은 점검 중에도 포커스를 잃지 않는다(`disabled` 대신 `aria-disabled="true"`와 글 「점검하는 중입니다」, 눌러도 보내지 않음). 결과 자리(`role="status"`)는 빈 채로 먼저 그린다. 409 `probe_running`이면 「이미 점검하고 있습니다.」를 보이고 상태를 다시 읽는다. 보이는 결과는 화면이 받은 결과와 `status.lastProbe` 가운데 `finishedAt`이 늦은 것이다. 성공 「점검을 통과했습니다. Claude Code {claudeVersion} · {finishedAt} · {durationMs/1000을 소수 한 자리}초」, 실패는 R204의 짧은 글과 할 일, `detail`은 `details` 「분석기가 남긴 내용」 안에 둔다 | `ProbeSection` | 해당 없음 | 2-1 「기한이 있는 미룬 항목」 |
| R221 | 서버 칸(`dl`): 「버전」, 「시작 시각」, 「데이터 폴더」, 「데이터 형식 버전」(`schemaVersion`), 「훅이 남긴 세션 시작 기록」(`sessionStartEvents`개), 「지금 분석」(`activeRun`이 있으면 링크 「진행 보기」, 없으면 「없음」). `GET /api/status`로 읽고 `status` 알림에 다시 읽는다 | `ServerSection` | 읽기 실패: 「서버 상태를 불러오지 못했습니다.」와 「서버 상태 다시 읽기」 | 2-1 자리표시 화면 |

### 1.8 서버 내부(앞 스테이지가 넘긴 것)

| ID | 규칙 | 적용 대상 | 위반 시 동작 | 근거 |
|---|---|---|---|---|
| R222 | 마이그레이션 6: `ALTER TABLE outside_copies ADD COLUMN repo_key TEXT`(예전 행은 NULL), `ALTER TABLE analysis_runs ADD COLUMN stopped_phase TEXT`(예전 행은 NULL), `CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT`. 실패·취소·서버 재시작을 쓰는 UPDATE 세 곳(`failAnalysisRun`, `cancelAnalysisRun`, `markUnfinishedRunsRestarted`)은 같은 문장에서 `stopped_phase = status`를 쓴다(SQLite는 SET의 오른쪽을 바꾸기 전 행으로 계산한다). 마이그레이션 5까지의 DB를 6으로 올리는 테스트를 둔다 | `migrations.ts` | 마이그레이션 실패: 그 마이그레이션을 되돌리고 서버가 시작하지 않음(지금 `migrate`와 같음) | 2-3 판정 14, 결정 2, R205 |
| R223 | 레포 찾기와 바깥 사본 새로 고침은 바깥 사본마다 그 사본을 낸 레포의 키를 `repo_key`에 쓴다(이미 있는 행도 새 키로 고침). 코드 준비(`prepareCode`)는 지워진 바깥 사본의 `repo_key`가 있고 그 레포가 등록돼 있으면 worktree 목록을 보지 않고 그 레포로 잇는다. `repo_key`가 NULL이면 지금처럼 기본 사본의 worktree 목록에 이름이 남아 있을 때만 잇는다 | `WorkspaceRegistry`, `workspaceStore`, `prepareCode` | 해당 없음 | 2-3 판정 14, 결과 승인 4 |
| R224 | 시작 때 복구의 남은 임시 worktree: 공통 git dir(`.git` 파일의 gitdir에서 두 단계 위)의 이름이 `.git`이면 2-3 그대로 그 위 폴더를 주인으로 본다. 이름이 `.git`이 아니면(서브모듈, 분리 git dir) 등록된 레포의 모든 사본(기본 사본과 다른 사본)마다 `git rev-parse --path-format=absolute --git-common-dir`의 실제 경로를 구해 같은 것을 찾는다(임시 worktree는 기본 사본이 아닌 사본에서 만들 수도 있다). 찾으면 그 사본으로 `removeTempWorktree`(이중 force, 2-3 판정 6)를 부른 뒤 폴더를 지우고, 못 찾으면 폴더만 지우고 「recovery left the worktree registration of an unregistered repo」를 남긴다. 이 갈래에서는 `.git` 파일에 적힌 경로를 git의 `--git-dir`이나 `-C`로 직접 쓰지 않는다 | `recovery.ts` | 해당 없음 | 2-3 결과 1차 리뷰 9, 결과 승인 4, 계획 중 확인 4 |
| R225 | 작업 폴더 멈춤(2-2 B4): `WorkspaceRegistry.shutdown()`은 이후의 등록, 찾기, 지우기, 기본 사본 바꾸기를 503 `server_stopping`으로 거절하고, 공유 `AbortController`를 끊어 돌고 있는 찾기와 새로 고침의 git 호출을 멈춘 뒤 그 작업들이 끝나기를 기다린다. `runGit`과 `runGitWrite`는 `signal`을 받아 `execFile`에 넘기고, 끊기면 `{ok:false, reason:"aborted"}`를 돌려준다. 찾기가 부르는 `repoKeyAt`도 `signal`과 `timeoutMs`를 받아 넘기고, 끊긴 git 결과를 `git_failed`로 바꾸지 않고 `aborted`로 올린다. 끊긴 찾기와 새로 고침은 아무것도 저장하지 않는다. 멈춤 순서에서 `shutdown()`은 분석 멈춤보다 먼저 부르고(거절과 중단 신호는 바로), 끝나기를 기다리는 일은 분석 멈춤 뒤에 한다(R182). 그래서 시작 중인 실행이 기다리던 바깥 사본 새로 고침이 끊기면, 시작 요청은 503 `server_stopping`으로 거절하고 실행 행을 만들지 않는다 | `WorkspaceRegistry`, `git.ts`, `repoKey.ts`, `scan.ts`, `serve.ts` | 해당 없음 | 2-2 B4 |
| R226 | 레포 찾기의 시간 상한(2-2 B10): 찾기 하나는 60초(`SCAN_BUDGET_MS`) 안에 끝낸다. git 호출(`repoKeyAt`의 호출 포함)의 시간 제한은 10초와 남은 시간 가운데 짧은 쪽이고, 시간이 다 되면 남은 후보 폴더를 보지 않고 `truncated=true`, 내부 표시 `timedOut=true`로 끝낸다. 등록의 첫 찾기는 찾은 만큼 저장한다. 다시 찾기(`POST …/scan`)는 시간이 다 되면 저장하지 않고 503 `{"error":"scan_timeout"}`이며, 앞의 레포와 오너가 고른 기본 사본이 그대로 남는다 | `scan.ts`, `WorkspaceRegistry`, `workspaceRoutes` | 해당 없음 | 2-2 B10, 판단 4 |
| R227 | 계약 확장: `StatusResponse.activeRun: {runId, workspaceId, sessionId} \| null`(진행 중인 실행), `AnalysisRunSummary.flowCount: number`(그 실행의 흐름 수, 끝나지 않았거나 검증 전이면 0), `AnalysisRunDetail.stoppedPhase`(R205), `WorkspaceListItem.analysisCount`, `WorkspaceListItem.flowCount`, 시작 요청의 `expectedCalls`(선택, R198), 지우기 요청의 `expectedAnalyses`(R210). 흐름 수와 분석 수는 SQL `COUNT`로 센다 | `src/shared/api.ts`, 저장소 함수 | 해당 없음 | R192, R196, R205, R215, R218 |

### 1.9 접근성, 성능, 테스트

| ID | 규칙 | 적용 대상 | 위반 시 동작 | 근거 |
|---|---|---|---|---|
| R228 | 키보드와 포커스: 화면마다 `h1`이 포커스를 받는다(R173). 펼치는 확인은 열 때 제목으로, 닫을 때 누른 버튼으로 포커스를 옮긴다. 보내는 중이거나 쓸 수 없는 버튼은 사용자가 그 위에 있을 수 있으면 `disabled` 대신 `aria-disabled`를 쓴다. 라이브 영역은 빈 채로 먼저 그린다(띠처럼 조건에 따라 생기는 것도 자리를 늘 그려 둔다, R194). 모든 입력과 선택에 보이는 라벨이 있다. 포커스 링은 `:focus-visible`에 2px `var(--accent)`다 | 새 화면 전부 | 리뷰에서 막음 | WCAG 2.4.3, 2.4.7, 4.1.2, 4.1.3 |
| R229 | 320px 폭과 200% 확대에서 가로 스크롤 없이 읽힌다. 세션 칸은 `.screen` 컨테이너가 46rem 이상일 때 두 열(정보, 분석 상태), 그보다 좁으면 한 열이다. 레포 목록은 40rem 이상일 때 세 열이다 | `screens.css` | 리뷰에서 막음 | WCAG 1.4.10, 목업 |
| R230 | 자동으로 바뀌는 내용(WCAG 2.2.2): 화면은 알림이 올 때만 바뀌고 깜박이거나 움직이는 표시를 두지 않는다. 지난 시간은 30초마다 다시 계산하고 라이브 영역 밖에 둔다. 진행 화면의 바뀌는 숫자는 오너가 시작한 일의 상태라서 그 화면의 본래 내용으로 본다 | `ProgressScreen` | 해당 없음 | 판단 7 |
| R231 | 새 화면은 목업(`mockup/`)의 배치와 `mockup/screens.css`의 값을 따르고, 색은 `app.css`의 토큰만 쓴다. 인라인 `<style>`과 외부 주소를 쓰지 않는다(R170) | `screens.css` | 리뷰에서 막음 | 2-5 R170 |
| R232 | 테스트: 서버 경로는 `buildApp`과 실제 HTTP로(스트림이 조각으로 흐름, R21 헤더, 연결 상한, 멈춤 순서에서 처리 중 요청 0과 `close` 끝), 화면 로직은 React 밖의 일반 모듈로 떼어(테스트 환경에 DOM이 없다) 순수 함수(`rowStateOf`, `latestVerifiedFlows`, `filterSessions`, `startFolderLabel`, `stepsOf`, `stoppedStepOf`, `nextLiveState`, `reloadPlanOf`), 가짜 `EventSource`·문서·타이머를 넣은 `LiveConnection`, `ReloadQueue`, `renderToStaticMarkup`으로, 레포 찾기 멈춤과 시간 상한은 늦게 답하는 가짜 `git`으로, 복구의 서브모듈 경우는 임시 git 레포와 서브모듈로 시험한다. 모두 `makeTestHome()`/`scratch()`와 가짜 `claude`만 쓴다(2-3 R105) | `test/` | 해당 없음 | R40, R105 |

## 2. 오류 응답

| 오류 코드 | HTTP | 규칙 |
|---|---|---|
| `too_many_streams` | 503 | R180 |
| `server_stopping` | 503 | R180, R210, R212, R225 |
| `analysis_running` | 409 | R210, R212(그 작업 폴더를 실행기가 쓰는 중) |
| `analyses_changed` | 409 | R210(화면이 본 분석 수와 다름) |
| `confirmation_required` | 409 | R198(2-3 그대로, `expectedCalls`보다 많아진 경우를 더함) |
| `scan_running` | 409 | R210, R212 |
| `scan_timeout` | 503 | R226 |
| `copy_not_found` | 400 | R212 |
| `repo_not_found` | 404 | R212 |
| `session_not_found` | 404 | R199 |
| `invalid_id`, `invalid_body` | 400 | R198, R199, R210, R212, R213 |
| `workspace_not_found` | 404 | R199, R210, R212 |
| `workspaces_file_write_failed` | 500 | R210 |

## 3. 남는 위험

- **보이는 창 여섯 개:** 숨겨진 탭은 연결을 닫지만(R183) 보이는 창이 여섯 개면 HTTP/1.1의 출처당 연결 상한에 걸려 다른 요청이 멈춘다. 로컬 도구라서 그런 사용은 드물다고 본다.
- **`[1m]` 별칭:** `sonnet[1m]`, `opus[1m]`은 R104 정규식이 받지 않는다(판단 6). 긴 세션에서 필요해지면 2-7에서 정규식을 넓힌다.
- **예상 계산의 비용:** 예상(R199)은 세션 파일 전체를 읽는다. 큰 세션은 확인을 펼치는 데 몇 초 걸릴 수 있다. 예상은 한 번에 하나씩 계산하므로 겹쳐 돌지 않는다.
- **id 다시 쓰기:** `workspaces`와 `flows`의 id는 AUTOINCREMENT가 아니어서, 가장 큰 id의 행을 지우면 다음 행이 같은 id를 받는다. 지운 작업 폴더의 흐름 주소(`#/flows/<id>`)를 열어 둔 탭이나 방문 기록이 다른 흐름을 열 수 있다. 옛 결과를 새 작업 폴더에 쓰는 일은 R211로 막는다. 표를 다시 만드는 마이그레이션은 이 스테이지에서 하지 않는다.
- **다른 로컬 포트의 페이지:** 2-1 R20은 상태를 바꾸는 요청만 Origin으로 막는다. 같은 사이트(127.0.0.1의 다른 포트) 페이지가 `GET /api/events`나 예상 경로를 불러 연결 자리를 차지하거나 계산을 되풀이시킬 수 있다(응답은 읽지 못한다). Origin 검사로는 `<img>` 같은 요청을 막지 못하고, `Sec-Fetch-Site` 검사는 `EventSource`에서 확인하지 않아 넣지 않는다.
- **서버가 꺼졌을 때의 연결:** 서버가 꺼졌을 때 `EventSource`가 `CONNECTING`과 `CLOSED` 가운데 어느 쪽이 되는지 직접 시험하지 않았다. R184는 두 경우를 모두 다루고, 작업 12의 브라우저 확인에서 본다.
- **60초 상한:** 레포가 아주 많은 작업 폴더는 다시 찾기가 늘 503 `scan_timeout`이 될 수 있다. 그때는 더 좁은 폴더를 등록하라고 안내한다(R217).
- **서버 재시작:** 서버가 다시 시작되면 화면 세션 쿠키가 무효가 되어 화면은 「세션 없음」이 된다(R184). 열기 명령을 다시 실행해야 한다(2-1 R16~R19 그대로).
