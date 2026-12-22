---
build-spec: 2-9-step-roles-and-triggers
stage: 02-construction/2-9-step-roles-and-triggers
status: IMPLEMENTED
depth: comprehensive
updated: 2026-12-22
---

# Build Spec: 2-9 Step Roles and Outside Triggers

> 스테이지 문서: [../2-9-step-roles-and-triggers.md](../2-9-step-roles-and-triggers.md). 규칙 번호는 2-8의 R235~R260에 이어 R261부터 쓴다. 모양과 색은 [design.md](design.md)와 목업 사진을 따른다. 목업이 지름길로 그린 것(트리거를 단계로 넣은 것, 필터의 역할을 「왜 부르는지」로 보인 것)은 옮기지 않는다.

## §0. 개요와 범위

- **무엇을:** 단계를 고르면 이어진 선을 강조하고, 분석기가 단계의 역할, 「왜 부르는지」, 줄 설명을 적어 패널에 보이고, 코드 밖에서 시작하는 흐름의 트리거를 단계가 아닌 것으로 그린다.
- **하지 않는 것:** 검증기 결함 수정(2-10), 글의 내용 확인, 이미 저장된 흐름에 글 채우기, 카드에 글 더하기, 새 색, 확인 비율(§6.4) 변경.
- **깊이:** `comprehensive`. DB, API, 분석기 출력의 모양과 프롬프트가 함께 바뀐다.

### 계획 뒤에 코드에서 확인한 것 (2026-12-22)

| 확인한 것 | 설계에 준 영향 |
|---|---|
| 모르는 레포를 적으면 `validateFlowOutput`이 답 전체를 거절하고 분석이 실패한다 | 트리거의 줄은 이 검사에 넣지 않는다. 뒤의 정리 단계에서 그 줄만 버린다(R274). 새 칸 때문에 분석이 실패하는 일이 없어야 한다 |
| 같은 연결을 두 번 적으면 검증 전에 정리 단계가 뒤의 것을 지운다(R110) | 첫 글 고르기를 정리 단계와 검증 단계 두 곳에서 한다(R269) |
| 들어오는 연결이 있는 진입 경로는 정리 단계가 통째로 지운다(R110) | 거기 붙은 트리거도 버린 개수에 센다(R273) |
| 실행 기록에 분석기의 답(자른 뒤)과 자른 칸의 목록이 남는다(`output_json`의 `truncatedFields`) | 40자에서 잘린 개수를 실행 뒤에 셀 수 있다. 새 칸도 같은 목록에 적는다(R268) |
| 프롬프트의 공통 규칙에 「짐작하지 말 것, 판단하는 칸을 더하지 말 것」이 있다 | 새 칸은 이 규칙의 예외라고 프롬프트에 적는다(R271). 그러지 않으면 비워 둘 수 있다 |
| 선 하나에 걸린 연결은 `FlowWire.links`에 있지만, 묶음을 지나는 연결은 마지막 선에만 걸려 있다(R140) | 연결마다 지나는 선의 목록을 선을 만들 때 함께 적는다(R261) |
| 선의 상태는 확인됨과 확인 안 됨 둘뿐이고, 연결이 없는 선은 확인 안 됨이 되어 「?」와 연결 패널을 얻는다 | 트리거의 선은 셋째 상태로 둔다(R282) |
| 선택의 종류로 갈라지는 함수들은 마지막 갈래를 조건 없이 단계나 선으로 본다(`cardIdsOf`, `keysOf`, `selectionBox`, `focusTarget`) | 새 종류를 넣을 때 네 함수를 모두 고치고 테스트로 확인한다(R283) |
| 수정 비교에 다는 메모는 `marksAfterEdit`가 다음 단계만 돌려준다 | 줄 설명도 같은 조건으로 함께 돌려준다(R279) |

## §1. 분해

| 단위 | 책임 | 신규/기존 |
|---|---|---|
| `src/shared/analyzerSchema.ts` | 새 칸, 글 다듬기와 자르기 | 기존 |
| `src/shared/labels.ts`, `src/shared/api.ts` | 트리거 종류의 이름, 응답의 타입 | 기존 |
| `src/server/analysis/prompts.ts`, `merge.ts` | 프롬프트, 트리거 줄의 레포 이름 바꾸기 | 기존 |
| `src/server/verify/sanitize.ts` | 중복 연결의 글, 트리거를 버리는 경우, 줄의 경로 검사 | 기존 |
| `src/server/verify/verifier.ts`, `entries.ts`, `types.ts` | 첫 글 고르기, 줄 설명의 범위, 트리거 줄의 파일 읽기 | 기존 |
| `src/server/store/migrations.ts`, `mapStore.ts` | 마이그레이션 7, 저장과 읽기, 흐름의 파일 | 기존 |
| `src/web/flow/tones.ts` | 고른 것에서 강조할 선 | 신규 |
| `src/web/flow/model.ts` | 연결이 지나는 선, 트리거, 흐름의 파일 | 기존 |
| `src/web/flow/layout.ts` | 「코드 밖」 레인으로 내려오는 선의 자리 | 기존 |
| `src/web/flow/TriggerCard.tsx`, `TriggerPanel.tsx` | 트리거의 카드와 패널 | 신규 |
| `src/web/flow/FlowEdge.tsx`, `FlowCanvas.tsx`, `FlowScreen.tsx`, `Legend.tsx` | 선의 모양, 트리거 그리기, 범례 | 기존 |
| `src/web/flow/screenState.ts`, `focus.ts`, `useCamera.ts` | 트리거를 고른 상태 | 기존 |
| `src/web/flow/nextSteps.ts`, `lineMarks.ts`, `LineNotes.tsx`, `StepPanel.tsx`, `StepEdits.tsx`, `StepLists.tsx`, `WirePanel.tsx` | 역할, 이유, 줄 설명 | 기존 |
| `examples/shop`, `scripts/demo/main.ts` | 정산 작업 예제와 데모 `outside` | 기존 |

## §2. 아티팩트

| 아티팩트 | 상태 | 링크 / 사유 |
|---|---|---|
| domain-entities | ✅ | [domain-entities.md](domain-entities.md) |
| business-rules | ✅ | [business-rules.md](business-rules.md) |
| business-logic-model | ✅ | [business-logic-model.md](business-logic-model.md) |
| frontend-components | ✅ | [frontend-components.md](frontend-components.md) |

## §3. 미해결 질문

없음. 계획의 질문 두 개는 2026-12-22에 추천대로 승인되었다(DECISIONS).

## §4. 구현 체크리스트

- [x] A. 선 강조(R261~R266)
- [x] B. 출력, 프롬프트, 검증, 저장, API(R267~R276)
- [x] C. 패널의 역할, 이유, 줄 설명(R277~R280)
- [x] D. 외부 트리거의 화면(R281~R285)
- [x] E. 예제의 정산 작업과 데모
- [x] F. 브라우저 확인, 디자인 점검, 독립 리뷰, 실제 분석 두 번

실제 분석은 독립 리뷰와 네 검사를 통과한 뒤에 돌린다. 승인받은 것은 두 번뿐이라, 돌린 뒤에 프롬프트나 정리 단계를 고치면 다시 승인을 받아야 하기 때문이다.

## §5. 검증

- [x] 타입 검사 0, 전체 테스트, 빌드, 플러그인 검사(`sh scripts/check`)
- [x] 고친 기존 테스트의 단정은 옮기기만 하고 버리지 않는다
- [x] PR 브랜치에 base merge 커밋 없음: `git log --merges origin/main..HEAD`가 비어 있음
- [x] 마이그레이션 7이 6까지 적용된 DB에서 돌고, 옛 흐름이 새 칸 없이 그대로 읽힘
- [x] 브라우저: 1440·960·390·320px, 200%, 밝은·어두운 테마, 고대비 모드, 접근성 트리, 단계 100개 흐름의 선택 시간
- [x] 실제 분석 ㉮, ㉯([결과](../2-9-step-roles-and-triggers.md#실제-분석-결과-2026-12-22)). 데이터 폴더는 오너가 쓰는 것과 따로 만든다. 이 브랜치의 서버가 오너의 DB에 마이그레이션 7을 먼저 적용하지 않게 하기 위해서다. 문서에는 개수와 시간만 적는다

## §6. NFR

| 항목 | 값 | 확인 |
|---|---|---|
| 단계 선택 | 단계 100개 흐름에서 100ms 안(R169). 고를 때 노드, 엣지, 배치를 새로 만들지 않는다 | 브라우저에서 잰다 |
| 폭 | 320px에서 가로 스크롤 없음(R166) | 브라우저 |
| 분석 시간 | 세션 하나 10분 이내(prd §3.2). ㉮가 지난 실행보다 30% 넘게 길면 오너에게 알린다. 같은 세션을 같은 모델로 돌린 지난 두 번이 150초와 172초여서, 이 차이보다 작으면 늘었다고 말하지 않는다 | 실행 기록 |
| 실패하지 않기 | 서버가 받은 답에서 새 칸의 내용이 틀려도 분석은 실패하지 않는다. 틀린 부분만 버리고 개수를 경고에 적는다 | 테스트 |

## §7. 편차

- **「왜 부르는지」를 「다음 단계」 목록에 늘 적는다(R278).** 계획 §2와 사진 4는 연결의 줄이 이 파일에 없을 때만 목록에 적는다고 했다. 그대로 만들었더니 코드가 접혀 있거나 바뀌었거나 읽히지 않을 때 이유가 화면 어디에도 없었다(독립 리뷰). 코드가 보일 때는 같은 글이 줄 아래와 목록에 한 번씩 나온다. 이름, 줄 번호, 확인 안 됨도 지금 두 곳에 나온다. 결과 검토에서 오너가 확인한다.
- **안내 문장에서 「줄 아래」를 뺐다(R280).** 「역할과 줄 아래 설명은…」이 「역할과 설명은…」이 되었다. 설명이 목록에도 나오기 때문이다.
