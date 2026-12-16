---
artifact: business-rules
build-spec: 2-4-verifier-and-map
status: DRAFT
updated: 2026-12-16
---

# Business Rules: 2-4 Verifier and Map

> 규칙 번호는 2-3의 R82~R105에 이어 R106부터 쓴다. 앞 스테이지 규칙은 「2-3 R98」처럼 적는다.
> 사용자에게 보이는 문구는 한국어로, 코드 주석과 로그 문자열은 영어로 쓴다. 이유 코드의 영문 이름과 한국어 문구는 [domain-entities.md](domain-entities.md) §2.1에 있다.

## 1. 규칙 표

### 1.1 분석기 출력 (2-3에서 넘김 포함)

| ID | 규칙 | 적용 대상 | 위반 시 동작 | 근거 |
|---|---|---|---|---|
| R106 | 흐름 프롬프트에 다음을 적는다. ① 종류마다 §5.1 위치자 문법과 예 하나(엔드포인트 `POST /orders/:id/pay`, 함수 `src/middleware/auth.ts#requireUser`, 보내기 `send:action:paymentRequested@src/orders/service.ts#OrderService.pay`, DB 조회 `src/a.ts#Repo.find@db:orders` 등). ② 연결 종류마다 근거 줄 수: 호출·필터 등록·경계는 1개, 포함·핸들러 등록은 0개. 경계에는 `linkKey`가 반드시 있다. ③ 테스트 코드(테스트 파일과 `test(…)`, `it(…)`, `describe(…)` 블록)는 단계로 넣지 않고, 테스트 실패는 `debug.symptom`의 출처로만 쓴다. ④ Next.js 서버 액션처럼 화면이 직접 부르는 서버 함수는 `function` 노드이고, 부르는 곳은 근거 줄이 있는 `call` 연결이다. `ANALYZER_VERSION`을 `"2.4.0-v1"`로 올린다 | `buildFlowPrompt` | 해당 없음 | 스테이지 문서 「계획 중에 확인한 것」 1, 「정해야 할 것」 3 |
| R107 | `parseLocator(kind, locator)`는 §5.1 문법만 받는다. 엔드포인트는 `^(GET\|POST\|PUT\|PATCH\|DELETE\|HEAD\|OPTIONS) (/\S*)$`(메서드는 대문자로 바꿔 비교), 소켓·큐·예약은 `socket:`·`action:`·`cron:` 뒤 공백 없는 이름, 화면은 `screen:` 뒤 `/`로 시작하면 라우트, 아니면 컴포넌트 이름, 함수·필터는 `<파일>#<심볼>`, DB 조회·외부 호출은 `<파일>#<심볼>@<대상>`(대상은 `db:`나 `http:`로 시작), 보내기는 `send:<연결 고리>@<파일>#<심볼>`이다. 파일 자리는 R108의 상대 경로 검사도 통과해야 한다. 노드 키는 `nodeKey(repoKey, kind, locator)`다 | 검증기의 노드 판정 | 해석 실패: 노드는 저장하고 위치 판정은 `locator_invalid` | domain-model §5.1, 「정해야 할 것」 2 |
| R108 | 흐름 출력의 모든 경로(`node.path`, `evidence[].path`, `symptom.stackFiles[].path`, `causes[].line.path`)는 상대 경로이고 `..` 조각이 없어야 하며, 사본 안에서 실제 경로(`realPathWithMissingTail`)로 풀어도 그 레포 사본의 실제 경로 안에 있어야 한다. 위치자의 파일 자리도 같다 | `sanitizeFlows` | 실행을 실패시키지 않는다. 그 경로를 쓰는 판정은 `path_outside_copy`이고 파일을 읽지 않으며 파일 상태를 남기지 않는다. 스택 파일은 목록에서 뺀다 | 2-3 독립 리뷰 결과 1차 5번 |
| R109 | 순번 참조 검사: `entries[].basisActivitySeq`, `symptom.activitySeq`, `causes[].activitySeqs`는 세션 작업 순번 집합에 있어야 한다. `sessionTaskIndex`는 세션 지시 순번(1부터) 가운데 하나여야 한다 | `sanitizeFlows` | 없는 순번은 지우고 경고에 개수를 더한다. 근거 순번이 지워진 진입 경로의 근거 판정은 `rejected`다. 맞지 않는 `sessionTaskIndex`는 `null`로 저장한다 | 2-3 독립 리뷰 결과 1차 5번 |

### 1.2 코드 읽기와 내용 해시

| ID | 규칙 | 적용 대상 | 위반 시 동작 | 근거 |
|---|---|---|---|---|
| R110 | 검증기는 실행의 코드 상태가 정한 사본(`RepoCodeState.copyPath`, 임시 worktree면 그 폴더)의 파일만 읽는다. 검증은 실행기가 임시 worktree를 지우기 전에 끝난다. 파일 하나는 8 MiB까지 읽고, 실행 안에서는 파일마다 한 번만 읽는다. 내용에 NUL 바이트가 있으면 이진 파일로 본다 | `CodeReader` | 파일이 없으면 `file_missing`. 8 MiB 초과, 이진, 권한 오류 같은 읽기 실패는 `file_unreadable` | architecture §7, 「정해야 할 것」 1 |
| R111 | 내용 해시는 파일의 원래 바이트로 계산한 `sha1("blob " + 바이트 수 + "\0" + 내용)`의 16진수 소문자다. 판정에 쓴 모든 파일(노드 위치, 근거 줄, 등록 문장, 상태 모양 원인 줄)마다 `file_states`에 (실행, 레포 키, 경로)로 한 줄을 남긴다. 검증 때 파일이 없었으면 `blob_sha1`은 NULL이다 | `CodeReader`, 지도 저장 | 해당 없음 | domain-model §4, §11의 7 |
| R112 | 줄은 `\n`으로 나누고 각 줄 끝의 `\r` 하나를 지운다. 줄 번호는 1부터다. 파일이 `\n`으로 끝나면 마지막 빈 줄은 세지 않는다. 문자열 찾기는 대소문자를 구별하되, 엔드포인트와 http 연결 고리의 메서드 이름만 대소문자를 무시한다 | 모든 판정 | 해당 없음 | domain-model §5.5 |

### 1.3 노드 위치 판정

| ID | 규칙 | 적용 대상 | 위반 시 동작 | 근거 |
|---|---|---|---|---|
| R113 | 위치 판정 순서: ① 위치자 해석(R107) ② 경로 검사(R108) ③ 파일 읽기(R110) ④ `1 ≤ lineStart ≤ lineEnd ≤ 줄 수` ⑤ 종류별 찾기. 함수·필터는 관찰 범위 첫 줄에 심볼의 마지막 이름, DB 조회는 범위 안에 마지막 이름과 테이블 이름(`db:` 뒤 값), 외부 호출은 범위 안에 마지막 이름, 보내기는 범위 안에 연결 고리의 등록 문자열 모두, 시작점(엔드포인트·소켓·큐·예약, 라우트 화면)은 등록 문장에 등록 문자열 모두, 컴포넌트 화면은 첫 줄에 컴포넌트 이름이다. 라우트 화면의 등록 문장에 라우트가 없으면 파일 기반 라우팅으로 보고, 파일 경로에서 `pages/`나 `app/` 뒤의 조각(확장자, `index`, `page`, `(그룹)` 조각을 뺀 것)을 이은 것이 라우트의 정적 조각과 같으면 확인됨이다. **등록 문장**은 범위 첫 줄부터 `=>`, `{`, `function` 가운데 하나가 처음 나오는 줄까지이고, 많아야 5줄이며 범위를 넘지 않는다. 엔드포인트의 등록 문자열은 메서드 이름(소문자)과 경로의 마지막 정적 조각(`/pay`처럼 앞 `/` 포함, 매개변수 조각 `:id`, `{id}`, `${…}`, `[id]`에서 끊음, 정적 조각이 없으면 메서드만)이다 | `verifyNode` | 실패한 단계의 코드: ① `locator_invalid` ② `path_outside_copy` ③ `file_missing`/`file_unreadable` ④ `line_out_of_range` ⑤ 시작점과 보내기는 `not_in_registration`, 나머지는 `symbol_missing` | domain-model §5.3, §5.5, 「정해야 할 것」 5 |

### 1.4 연결 판정

| ID | 규칙 | 적용 대상 | 위반 시 동작 | 근거 |
|---|---|---|---|---|
| R114 | 근거 줄 허용 범위: 적힌 줄에서 찾을 문자열이 모두 있는 줄을 찾고, 없으면 거리 1, 2 순으로 찾는다. 거리가 같으면 앞 줄을 쓴다. 찾은 줄이 판정에 쓴 줄(`evidence`)이고, 적힌 줄은 `claimedLine`에 남긴다 | 근거 줄이 있는 연결 | 범위 안에 없으면 `string_missing` | 「정해야 할 것」 4 |
| R115 | 연결 종류별 판정. 근거 줄이 필요한 종류(호출, 필터 등록, 경계)에 근거가 없으면 `no_evidence`이고, 둘 이상이면 첫 번째만 쓴다. 근거가 필요 없는 종류(포함, 핸들러 등록)의 근거는 무시한다. ① **호출:** 출발 노드 확인됨, 근거 파일이 출발 노드 파일과 같고 찾은 줄이 출발 범위(시작점이면 등록 문장 다음 줄부터) 안, 그 줄에 도착 노드의 찾을 이름(함수류는 심볼의 마지막 이름, 시작점·보내기는 등록 문자열). ② **등록(도착이 `filter`):** 근거 줄이 출발 시작점의 등록 문장 안이면 필터 이름과 시작점의 등록 문자열이 그 문장에 모두 있어야 한다. 아니면 같은 파일에서 등록 문장보다 앞의 `<변수>.use(` 줄이어야 하고, 등록 문장 첫 줄이 같은 `<변수>.`로 시작해야 하며, 그 줄에 필터 이름이 있어야 한다. `.use(` 다음 첫 인자가 문자열이면 그 경로가 엔드포인트 경로의 앞부분이어야 한다. ③ **등록(도착이 `function`):** 출발 시작점의 등록 문장에 도착 심볼의 마지막 이름이 있다. ④ **포함:** 출발 노드 확인됨, 도착(보내기) 위치자의 심볼 자리가 출발 노드의 심볼 경로(시작점이면 그 위치자)와 같고, 도착 범위가 출발 범위(시작점이면 등록 문장 다음 줄부터) 안. ⑤ **경계:** `linkKey`가 있고 출발(보내기) 노드 확인됨, 찾은 줄이 출발 범위 안이고 연결 고리의 등록 문자열이 모두 있다. 받는 쪽은 도착 시작점의 등록 문장에 같은 문자열이 모두 있다 | `verifyLink` | ①④⑤ 출발 노드가 확인 안 됨: `from_unconfirmed`. 파일이 다르거나 범위 밖: `evidence_outside_from`. 문자열 없음: `string_missing`. ② 자리가 맞지 않음: `registration_misplaced`, 이름 없음: `string_missing`. ③ `not_in_registration`. ④ 심볼 자리가 다르거나 범위 밖: `evidence_outside_from`. ⑤ `linkKey` 없음: `no_evidence`, 받는 쪽 실패: `not_in_registration` | domain-model §5.3, §5.5, §11의 4 |

### 1.5 진입 경로, 작업 대응, 원인 줄

| ID | 규칙 | 적용 대상 | 위반 시 동작 | 근거 |
|---|---|---|---|---|
| R116 | 진입 경로마다 「그 진입 경로에서만 도달하는 단계」 집합(흐름 연결을 따라 도달하되 다른 진입 단계에서는 도달하지 않는 단계, 진입 단계 자신 포함)을 구한다. 근거 판정: `error_request`는 증상의 `requestPath`가 그 집합의 엔드포인트 단계 경로 패턴과 맞음(`/` 조각 수가 같고 매개변수가 아닌 조각이 모두 같음, 쿼리 문자열은 뗀다), `message`는 증상의 `messageAction`이 그 집합 안 경계 연결(출발과 도착이 모두 집합 안)의 `action` 연결 고리 값과 같음, `stack`은 증상의 스택 파일(레포 키, 경로) 가운데 하나가 그 집합 단계의 노드 파일, `session_activity`는 근거 작업이 그 집합 단계에 `match`로 대응함이다. 근거가 `none`이면 판정하지 않는다. 주 경로는 인정된 근거가 있는 진입 경로 가운데 우선순위(에러 요청 경로 > 메시지 > 스택 > 세션 작업)가 가장 높은 것이 하나일 때 그것이고, 같은 순위가 둘 이상이거나 없으면 모두 `other`다 | `verifyEntries` | 근거 불충족: `rejected` | domain-model §6.2, §9 |
| R117 | 작업 대상 확인: 작업의 대상마다 대상 파일 이름(경로의 마지막 조각)이 작업의 원래 입력 전체(`JSON.stringify(activity.input)`)에 있으면 `mentioned: true`다. 작업 대응 판정: 단계가 있는 대응은 대상 가운데 하나가 `mentioned`이고, 그 대상의 (레포 키, 경로)가 단계 노드의 (레포 키, 경로)와 같고, 대상과 노드 모두 줄 범위가 있으면 겹칠 때 `match`, 아니면 `guess`다. 묶음 단계(노드 없음)에 대응하면 `guess`다. 「흐름 밖」(`step: null`) 대응은 판정하지 않는다(NULL) | `verifyActivities` | 해당 없음 | domain-model §7.2, §7.3 |
| R118 | 원인 줄 판정: 상태 모양(`line`)은 R108·R110을 거쳐 `1 ≤ line ≤ 줄 수`이면 확인됨이다. 수정 전 모양(`beforeLine`)은 세션 스냅숏의 `fileEdits`에서 같은 파일(레포 사본 경로 + 상대 경로)의 수정 가운데 `hunks`의 수정 전 줄(`' '`나 `'-'`로 시작하는 줄을 `oldStart`부터 센 번호)에 `beforeLine`이 있는 마지막 것을 찾아 `{ kind: "edit", fileEditIndex, beforeLine }`으로 바꾸고 확인됨이다 | `verifyCauses` | 상태 모양: R108·R110의 코드 또는 `line_out_of_range`. 수정 전 모양에서 맞는 수정이 없거나 `hunks`가 없음: `{ kind: "unresolved" }`로 두고 `edit_not_found` | domain-model §7.5, 「정해야 할 것」 1 |

### 1.6 지도 합치기와 실행 상태

| ID | 규칙 | 적용 대상 | 위반 시 동작 | 근거 |
|---|---|---|---|---|
| R119 | 검증 결과는 실행을 `completed`로 바꾸는 쓰기와 같은 한 트랜잭션으로 저장한다. 실패·취소된 실행은 지도와 흐름 표에 아무것도 남기지 않는다. 같은 실행 안에서 같은 노드 키가 여러 단계에 나오면 노드 관찰은 하나이고, 위치가 서로 다르면 처음 나온 단계의 위치를 쓰고 경고에 더한다. 연결 관찰도 (출발 키, 도착 키, 종류)마다 하나다 | `saveVerifiedRun` | 저장 실패: 트랜잭션을 되돌리고 실행을 `failed`(`process_exit`, 상세 「검증 결과를 저장하지 못했습니다」)로 둔다 | domain-model §8, architecture §6 |
| R120 | 노드는 (작업 폴더, 노드 키)로 찾아 없으면 더하고, 있으면 `name`과 `last_run_id`를 이번 실행 값으로 바꾼다. 연결은 (작업 폴더, 출발 노드, 도착 노드, 종류)로 찾아 없으면 더한다. 관찰은 늘 새로 더한다 | `saveVerifiedRun` | 해당 없음 | domain-model §5.1, §8 |
| R121 | 새 실행을 저장할 때, 같은 작업 폴더와 같은 세션 id의 `latest` 흐름을 모두 `superseded`로 바꾼다. 흐름을 지우지 않는다 | `saveVerifiedRun` | 해당 없음 | domain-model §6.1, §8 |
| R122 | 실행 상태 전이에 `verifying`을 더한다: `analyzing → verifying → completed`. 합치기와 순번·경로 검사가 끝나면 `verifying`으로 바꾸고 검증한다. `verifying` 중 취소나 서버 멈춤은 `cancelled`이고 아무것도 저장하지 않는다. 서버가 다시 시작할 때 `verifying`으로 남은 실행은 다른 진행 중 상태와 같이 `failed`(`server_restart`)다(2-3 R102) | `AnalysisRunner`, `recoverOnStart` | 해당 없음 | 2-3 「정해야 할 것」 6 |
| R123 | `analysis_runs.verified`는 검증 결과를 저장한 실행만 1이다. 2-3에서 저장된 `completed` 실행은 0으로 남고 옮기지 않는다. 요약·상세 API는 `verified`를 내보낸다 | 마이그레이션 4, API | 해당 없음 | 「정해야 할 것」 7 |

### 1.7 읽기 API와 계산

| ID | 규칙 | 적용 대상 | 위반 시 동작 | 근거 |
|---|---|---|---|---|
| R124 | `GET /api/analyses/:id/flows`는 그 실행의 흐름 목록을, `GET /api/workspaces/:id/sessions/:sessionId/flows`는 그 세션의 흐름 목록(최신 먼저, `superseded` 포함)을 준다. `GET /api/flows/:flowId`는 `FlowGraph`와 `computeStepVerdicts` 결과를 준다. 노드의 판정은 그 흐름을 만든 실행의 관찰을 쓴다. 모두 2-1의 쿠키·Host 검사를 거치는 읽기 요청이다 | `flowRoutes` | 없는 실행·흐름: 404 `analysis_not_found`/`flow_not_found`. `verified`가 0인 실행: 빈 목록 | domain-model §6, 「정해야 할 것」 6 |
| R125 | `GET /api/flows/:flowId/code-status`는 그 흐름의 실행이 남긴 `file_states` 가운데 그 흐름 단계·연결·원인 줄이 쓴 파일만 지금 해시와 비교한다. 레포마다 실행이 쓴 사본(`copyPath`)이 있으면 그 사본, 없으면(임시 worktree 등) 레포의 기본 사본과 비교하고 `comparedWithDefault: true`로 알린다. 해시가 같으면 `same`, 다르면 `changed`, 파일이 없으면 `missing`, 저장된 해시가 NULL이면 계속 `missing`이다. 기본 사본도 없거나 레포가 등록에서 빠졌으면 `repo_missing`이다. 결과는 저장하지 않는다 | `flowRoutes` | 해당 없음 | domain-model §4, 「정해야 할 것」 8 |
| R126 | `computeStepVerdicts`(순수 함수, 서버와 화면이 함께 쓴다): 계산 범위는 주 경로가 있으면 그 진입 단계에서 흐름 연결을 따라 도달하는 단계와 연결, 없으면 모든 진입 단계에서 도달하는 것이다(`entryStepId`를 주면 그 진입에서 계산). 진입 단계는 노드 판정 그대로다. 그 밖의 단계는 노드 판정이 확인됨이고 계산 범위 안에서 들어오는 연결 가운데 확인됨이 하나 이상이면 확인됨이다. 묶음 단계는 하위 단계가 모두 확인됨이면 확인됨으로 보이되 비율에 세지 않는다. 분모는 계산 범위의 단계 가운데 묶음 자체를 뺀 수(하위 단계 포함), 분자는 그 가운데 확인됨인 수다 | `src/shared/flowVerdicts.ts` | 해당 없음 | domain-model §6.4, prd §3.2 |

### 1.8 테스트와 문서

| ID | 규칙 | 적용 대상 | 위반 시 동작 | 근거 |
|---|---|---|---|---|
| R127 | `examples/shop` 통합 테스트는 domain-model §12의 1~6을 그대로 확인한다: 주 경로(에러 요청 경로)와 다른 경로, 결제 쪽 경계 실패 시 `action:paymentRequested`만 확인 안 됨, `requireAdmin` 세 경우가 모두 확인 안 됨이고 번지지 않음, 「코드 바뀜」(같은 사본, 수정 뒤 `changed`), 세션 작업 `match`와 실선, 수정 전 원인 줄 확인됨. 테스트로 확정한 근거 줄 자리 규칙과 찾을 문자열을 domain-model §5.3·§5.5에 반영하고 「초안」 표시를 뗀다 | 통합 테스트, domain-model | 해당 없음 | 2-1 「기한이 있는 미룬 항목」 |
