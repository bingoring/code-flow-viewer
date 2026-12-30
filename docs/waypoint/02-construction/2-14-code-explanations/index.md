---
build-spec: 2-14-code-explanations
stage: 02-construction/2-14-code-explanations
status: IMPLEMENTED
depth: comprehensive
updated: 2026-12-28
---

# Build Spec: 2-14 Code Explanations

> 스테이지 문서: [../2-14-code-explanations.md](../2-14-code-explanations.md). 규칙 번호는 R451부터 쓴다. R-1이 R430까지, 2-13이 R431~R450을 쓴다. 2026-12-28에 R-1이 머지된 코드(`77106d5`)와 다시 대조했다.

## §0. 개요와 범위

- **무엇을:** 흐름을 저장한 뒤 단계마다 코드 설명(동작, 줄 설명, 함께 볼 코드, 찾지 못한 것)을 쓰는 호출을 따로 돌리고, 코드와 대조할 수 있는 부분을 확인해 저장하고, 단계 패널에 보인다.
- **하지 않는 것:** 흐름을 찾는 호출과 작업 묶음 호출의 지시문 변경, 「확인됨」 판정의 변경, 흐름도·카드·목록에 글 더하기, 설명을 숨기는 버튼, 두 단계 이상 따라가 읽기, 설명만 따로 다시 쓰기, 서버를 다시 켰을 때 저절로 이어서 하기.
- **깊이:** `comprehensive`. DB, 실행 관리, API, 화면이 모두 바뀐다.
- **착수 조건:** R-1(PR #37)이 머지되었고(2026-12-28), 이 브랜치를 rebase하고 아래 표를 다시 대조했다. A와 B는 2-13과 같은 파일을 고치지 않아 2-13의 리뷰를 기다리는 동안 먼저 구현한다. 화면(D)은 2-13을 마친 뒤에 한다. 두 스테이지가 `FlowScreen`과 `flow.css`를 함께 고치므로, 2-13이 먼저 머지되면 다시 rebase한다.

### 계획 뒤에 코드에서 확인한 것 (2026-12-24, 2026-12-28에 `77106d5`와 다시 대조)

| 확인한 것 | 설계에 준 영향 |
|---|---|
| 단계의 행(`map_nodes`, `node_observations`)은 `saveVerifiedRun`이 끝난 뒤에야 생긴다. `execute`는 그 전에 임시 worktree와 실행 폴더를 지운다(R91, R92) | 설명은 분석의 한 단계가 아니라, 분석이 끝난 뒤에 시작하는 **두 번째 작업**이다(R465). 임시 worktree는 남겨 두지 않고 같은 커밋으로 다시 만든다(R453) |
| 임시 worktree는 이제 오너의 레포에 등록하지 않는, 데이터 폴더 안의 따로 만든 레포다(R411). `makeTempCopy`는 브랜치 이름을 받는다. 이름은 「임시 worktree」 그대로 쓴다 | 이 함수가 커밋을 가리키는 값을 받게 하고 `refs/heads/`를 붙이는 일은 부르는 쪽(`prepareCode`)으로 옮긴다(R453) |
| `/api/*`는 쿠키와 페이지 열쇠를 함께 본다(R350~R355). 앱이 경로 앞에서 한꺼번에 검사한다 | 새 경로도 `/api/` 아래에 두면 따로 할 일이 없다. 열쇠 없이 부르면 거절되는지만 테스트한다 |
| 한 번에 하나만 실행하는 규칙은 `AnalysisRunner`의 `active`와 `locked` 안에 있다 | 이 자리를 `JobSlot`으로 꺼내 두 작업이 함께 쓴다(R466) |
| `analysis_calls`는 모델을 적지 않고 실행의 모델을 빌려 평균을 낸다 | 버튼으로 시작한 설명은 분석과 다른 모델일 수 있다. 표를 다시 만들 때 `model` 칸을 더한다(R472) |
| 코드 조각 API는 `file_states`에 행이 있고 `loadFlowFiles`가 고른 파일만 준다. 분석한 때의 내용은 저장한 해시로 찾는다(R137) | 함께 볼 코드의 파일도 해시를 저장하고 `loadFlowFiles`에 더한다. 2-9의 트리거(R275)와 같은 방법이다(R478) |
| 저장된 분석이 읽을 사본은 `chooseCopies`가 고른다. `prepareCode`는 세션 기록이 있어야 돈다 | 설명은 `chooseCopies`를 쓴다(R455). 데이터 폴더를 읽지 못하게 막는 검사(R370)는 `prepareCode`에서 함수로 꺼내 함께 쓴다 |
| `ANALYZER_VERSION`을 바꾸면 서버가 켜질 때 옛 버전의 이어서 할 결과를 지운다(R306) | 설명의 지시문은 자기 버전을 따로 쓴다(R457) |
| `COMMON_RULES`는 이름과 요약을 40자로 쓰고 판단을 적지 말라고 한다 | 설명의 지시문은 `COMMON_RULES`를 쓰지 않고 읽기 규칙만 함께 쓴다(R457) |
| `runBatches`는 제한 시간과 모양이 틀린 답에 한 번 더 부른다 | 화면에서는 그대로 쓰고, 승인받은 실제 호출에서는 다시 부르지 않게 한다(R491) |
| 분석이 끝난 알림이 나갈 때 화면은 「실행 중인 것이 없다」고 읽는다(R181) | 알림은 설명이 자리를 잡은 뒤에 보낸다. 그래서 화면은 끝난 분석과 시작된 설명을 함께 읽는다(R465) |
| 실패 이유의 문장(`FAILURE_TEXT`)이 모두 「분석을 …」이다. 예상 시간의 문장(`timeText`)도 분석의 것이다 | 설명의 문장을 따로 둔다([frontend-components.md](frontend-components.md) §4) |
| 설명을 단계(`FlowGraphNode`)에 넣으면 호출이 끝날 때마다 모델과 배치를 새로 만든다(R169) | 설명은 코드 상태처럼 흐름 옆에서 따로 읽는다(R474, R489) |
| 고친 코드(diff)의 줄 설명은 `marksAfterEdit`가 따로 만든다. 목업은 `stepCode`만 고쳤다 | 두 곳이 함수 하나를 쓴다(R480) |

## §1. 분해

| 단위 | 책임 | 신규/기존 |
|---|---|---|
| `src/shared/explainSchema.ts` | 설명 출력의 스키마, 한도, 받아들이는 함수 | 신규 |
| `src/server/explain/pick.ts` | 설명할 단계 고르기, 바뀐 파일 건너뛰기, 묶기 | 신규 |
| `src/server/explain/copies.ts` | 읽을 사본, 임시 worktree 다시 만들기, 읽을 수 있는 폴더 | 신규 |
| `src/server/explain/prompt.ts`, `inputs.ts` | 지시문, 입력 파일 | 신규 |
| `src/server/explain/check.ts` | 코드와 대조하기 | 신규 |
| `src/server/explain/explainer.ts` | 작업의 시작, 진행, 멈춤, 끝 | 신규 |
| `src/server/analysis/jobSlot.ts`, `src/server/analyzer/startCheck.ts`, `src/server/untilAborted.ts` | 한 번에 하나만 실행하는 자리, 시작 전 확인, 멈추면 그만 기다리기 | 신규(`runner.ts`에서 꺼냄) |
| `src/server/mapLimited.ts` | 한꺼번에 N개까지 읽기 | 신규(`flowRoutes.ts`에서 꺼냄) |
| `src/server/store/explainStore.ts` | 설명과 작업의 행 | 신규 |
| `src/server/store/migrations.ts`, `callStore.ts` | 마이그레이션 9, 호출 기록의 종류와 모델 | 기존 |
| `src/server/store/mapStore.ts` | `loadFlowFiles`에 함께 볼 코드의 파일 | 기존 |
| `src/server/analysis/runner.ts`, `worktree.ts`, `prepareCode.ts`, `lifecycle/recovery.ts`, `serve.ts` | 자리 나누어 쓰기, 커밋으로 임시 사본 만들기, 폴더 검사 꺼내기, 다시 켤 때 정리, 끄는 순서 | 기존 |
| `src/server/http/explainRoutes.ts` | 설명, 예상, 시작, 멈춤 | 신규 |
| `src/web/flow/Explained.tsx` | 동작, 함께 볼 코드, 찾지 못한 것 | 신규 |
| `src/web/flow/Explaining.tsx`, `explainState.ts` | 머리글의 진행과 버튼 | 신규 |
| `src/web/flow/ExplainConfirm.tsx`, `explainConfirmState.ts` | 시작 확인 | 신규 |
| `src/web/progress/explaining.ts` | 진행 화면의 설명 상태와 「설명 멈추기」 | 신규 |
| `src/web/flow/StepPanel.tsx`, `nextSteps.ts`, `LineNotes.tsx`, `data.ts`, `FlowScreen.tsx`, `FlowHeader.tsx`, `flow.css` | 설명 끼워 넣기 | 기존 |
| `src/web/progress/`, `src/web/sessions/`, `src/web/settings/` | 끝난 분석의 설명 상태, 막힌 이유의 문장 | 기존 |
| `scripts/explain/main.ts` | 승인받은 실제 호출을 횟수 안에서 돌리기 | 신규 |
| `scripts/demo/explained.ts`, `shopExplanations.ts` | 설명이 한도까지 찬 데모 `explained`, 데모 `normal`의 설명 | 신규 |

## §2. 아티팩트

| 아티팩트 | 상태 | 링크 |
|---|---|---|
| domain-entities | ✅ | [domain-entities.md](domain-entities.md) |
| business-rules | ✅ | [business-rules.md](business-rules.md) |
| business-logic-model | ✅ | [business-logic-model.md](business-logic-model.md) |
| frontend-components | ✅ | [frontend-components.md](frontend-components.md) |

## §3. 미해결 질문

계획의 질문 둘은 2026-12-24에 추천대로 승인되었다(DECISIONS). 스펙을 쓰면서 정한 다섯 가지(§7)도 같은 날 「이대로 확정」으로 승인되었다.

## §4. 구현 체크리스트

- [x] A. 스키마와 한도, 마이그레이션 9, 저장, 확인 규칙(R456, R459~R464)
- [x] B. 자리 나누기, 단계 고르기와 묶기, 지시문, 작업의 시작·멈춤·끝·복구, 예상 시간(R451~R458, R465~R473)
- [x] C. API(R474~R478)
- [x] D. 화면(R479~R490). `activeRun`을 읽는 곳(세션 목록의 `blockerOf`, 진행 화면, 설정의 작업 폴더 카드와 분석기 정보)을 하나씩 확인한다
- [x] E. 실제 호출(R491): 예제 1회, 18번 흐름 1회, 지시문 고침(오너의 답 「네 가지로 고쳐」), 예제 1회, 18번 흐름 1회
- [x] prd.md §4.3과 「글 제한」, domain-model.md §5.2·§8·§9·§11
- [x] 1-2, 2-3, 2-5, 2-6, 2-9, 2-10 스테이지 문서에 계약 확장 링크 한 줄씩, DECISIONS에 항목

A와 B는 화면 없이 테스트로 확인한다. E는 D까지 끝난 빌드로 한다. 오너가 화면에서 읽어야 하기 때문이다.

## §5. 검증

- [x] 타입 검사 0, 전체 테스트, 빌드, 플러그인 검사(`sh scripts/check`)
- [x] PR 브랜치에 base merge 커밋 없음: `git log --merges origin/main..HEAD`가 비어 있음
- [x] 설명이 실패, 멈춤, 서버 종료로 끝난 실행의 분석 행, 흐름, 판정이 시작 전과 같다(테스트 `explainer.test.ts` R464)
- [x] 마이그레이션 9의 SQL을 버전 8의 빈 스키마와 호출 기록 3행에 돌려 봄(2026-12-24): 행과 모델이 맞고, 외래 키 오류가 없고, 작업 폴더를 지우면 함께 지워진다
- [x] 마이그레이션: 오너의 DB 사본에서 올린 뒤 흐름, 단계, 판정, 호출 기록의 수가 같다. 사본은 데이터 폴더 밖에 만들고 문서에는 개수만 적는다(2026-12-28: 버전 8 → 9, 기존 표의 행 수가 모두 같고 호출 기록 21개에 모델이 있다. 외래 키 오류 없음. 사본은 지웠다)
- [ ] (머지 뒤에 할 일) 오너의 서버를 새 버전으로 바꾸기 전에 DB 사본을 남긴다. 옛 서버는 버전 9의 DB를 열지 않는다(R383)
- [x] 브라우저: 1440·960·390·320px과 200%, 두 테마, 고대비, 접근성 트리, 키보드만으로 시작과 멈추기, 설명이 한도까지 찬 긴 함수
- [x] 글의 품질: 실제 호출의 결과를 코드와 대조하고 틀린 수를 스테이지 문서에 적는다(20개를 고르는 대신 18번 흐름의 글을 모두 보았다. 1차 312개, 2차 306개)

## §6. NFR

| 항목 | 값 | 확인 |
|---|---|---|
| 실제 호출 | 이 스테이지를 통틀어 16번 이하(R491) | 스크립트가 센다 |
| 흐름 화면을 여는 시간 | 설명을 기다리지 않는다. 설명은 흐름을 그린 뒤에 온다 | 테스트, 브라우저 |
| 단계 선택 | 단계 100개 흐름에서 100ms 안(R169). 설명이 도착해도 모델, 배치, 노드를 새로 만들지 않는다(R489) | 브라우저에서 잰다 |
| 데이터 | 코드와 설명은 로컬 DB에만 있다. 분석기가 읽는 폴더는 지금의 분석과 같고, 데이터 폴더는 읽지 못한다(R455) | 테스트 |
| 폭 | 320px에서 가로 스크롤 없음(R166) | 브라우저 |

## §7. 편차와 새로 정한 것

승인된 계획과 다르거나, 계획에 없어서 스펙에서 정한 것이다. 2026-12-24에 오너가 다섯 가지를 모두 「이대로 확정」으로 승인했다.

| 정한 것 | 이유 |
|---|---|
| **자동으로 쓸 때는 그 분석의 모델, 버튼으로 쓸 때는 설정의 모델을 쓴다(R472).** 계획은 「분석과 같은 모델」이다 | 옛 흐름의 모델은 더 쓸 수 없거나 지금 설정과 다를 수 있다. 새 분석도 설정의 모델로 시작한다. 시작 전에 모델을 보인다 |
| **빈 줄을 가리킨 줄 설명도 버린다(R462).** 계획은 범위만 본다 | 빈 줄에는 설명할 것이 없으므로 줄 번호가 틀린 것이다 |
| **함께 볼 코드의 파일이 분석한 때와 다르면 그 항목을 버린다(R460)** | 같은 실행에서 파일 하나의 내용이 둘이 되면, 화면이 어느 쪽을 보일지 정할 수 없다 |
| **진행 화면에도 설명의 상태와 「설명 멈추기」를 둔다(R486)** | 다른 분석을 시작하려다 막힌 사람은 진행 화면으로 온다. 멈추는 버튼이 거기에 있어야 한다 |
| **분석 시작 확인에 문장 하나를 더한다(R485)** | 분석이 끝난 뒤에도 모델을 더 부른다는 것을 누르기 전에 알아야 한다 |

### 목업에서 옮기지 않는 것

| 목업의 지름길 | 대신 |
|---|---|
| 설명을 단계 안(`node.explained`)에 넣었다 | 흐름 옆에서 따로 읽는다(R474) |
| 「함께 볼 코드」의 단계 번호를 글에 함께 적어 두었다 | 화면이 위치로 단계를 찾는다(R481) |
| 코드의 끝을 들여쓰기로 짐작했다 | 서버가 `bodyEnd`로 정한다(R460) |
| 고친 코드(diff)에는 새 줄 설명이 없다 | R480 |
| 진행 중에 멈추는 버튼과 시작 확인이 없다 | R484, R485 |
| `Words`가 역따옴표의 짝을 세지 않는다 | 서버가 짝이 맞지 않는 글을 버린다(R461) |
