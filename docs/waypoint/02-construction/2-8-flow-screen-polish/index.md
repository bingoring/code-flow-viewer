---
build-spec: 2-8-flow-screen-polish
stage: 02-construction/2-8-flow-screen-polish
status: IMPLEMENTED
depth: standard
updated: 2026-12-22
---

# Build Spec: 2-8 Flow Screen Polish

> 스테이지 문서: [../2-8-flow-screen-polish.md](../2-8-flow-screen-polish.md). 규칙 번호는 2-6의 R173~R234에 이어 R235부터 쓴다. 모양과 색은 [design.md](design.md)와 목업 사진을 따른다. 목업의 부품은 단순한 데이터로 그린 것이라 2-5에서 승인된 내용 일부가 빠져 있다. 목업과 2-5가 다르면 2-5의 내용을 지키고 자리와 모양만 바꾼다.

## §0. 개요와 범위

- **무엇을:** 요청 1~4를 만든다. 세션 목록이 보던 자리를 기억하고, 패널의 너비를 바꾸고 크게 볼 수 있으며, 코드에서 다음 단계로 넘어가고, 크게 본 패널에서 수정 전후를 나란히 보거나 파일 전체를 본다. 2-6 후속 두 가지(흐름 화면의 「·」, 읽기 실패 화면의 링크)도 함께 한다.
- **하지 않는 것:** 역할 설명과 외부 트리거(2-9), 문법 색칠, 줄 안의 바뀐 글자 표시, 새 색, 서버·API·DB 변경.
- **깊이:** `standard`. 화면만 바꾸고 되돌리기 쉽다. 순서와 계산이 있는 부분(자리 되살리기, 다음 단계 줄, 짝짓기, 앞뒤로 읽기)은 business-logic-model에 적는다.

### 계획 뒤에 코드에서 확인한 것 (2026-12-22)

| 확인한 것 | 설계에 준 영향 |
|---|---|
| 분석 기준 코드를 정하는 `findMismatches`는 파일 전체를 글자까지 견준다. 다만 마지막 수정 뒤에 셸 명령이 다룬 파일(`shellMentionAfterLastEdit`)은 견주지 않는다 | 수정 뒤의 줄이 분석한 코드와 같다고 볼 조건은 「`codeBasis`가 `session_copy`나 `temp_worktree`이고, 그 수정이 `shellMentionAfterLastEdit`가 아님」이다(R252) |
| 확인된 연결은 흐름도에서 누를 수 없고 「앞 단계」 줄이 그 연결의 근거를 보는 유일한 길이다(R158) | 「앞 단계」 줄은 지금처럼 연결 패널로 간다. 단계로 바로 가는 것은 「다음 단계」 줄뿐이다(R253) |
| `outOfViewText`는 「원인 줄」이라고 고정해 말한다 | 다음 단계의 줄은 이 문장의 계산에 넣지 않는다(R258) |
| 머리의 토글이 고른 것을 숨기면 선택이 지워진다(R139) | 크게 보기는 선택과 같은 상태에 두고 함께 지운다(R244) |
| 2-7 브랜치는 R235 이후 번호를 쓰지 않았고 `src/web`을 고치지 않았다 | 번호와 파일이 겹치지 않는다 |

## §1. 분해

| 단위 | 책임 | 신규/기존 |
|---|---|---|
| `src/web/MetaRow.tsx` | 간격으로 나눈 사실 줄. 버튼 안에서 쓸 `HiddenComma`를 내보낸다 | 기존 |
| `src/web/sessions/listPlace.ts`, `useListPlace.ts` | 목록의 자리(거르기, 쪽, 펼침, 위치, 누른 칸)를 메모리에 둔다. 앞의 것은 계산과 붙잡기(DOM 없음), 뒤의 것은 이벤트와 포커스 | 신규 |
| `src/web/sessions/SessionListScreen.tsx` | 자리를 적고 되살린다 | 기존 |
| `src/web/flow/screenState.ts` | `full`과 그 동작 | 기존 |
| `src/web/flow/panelWidth.ts` | 너비의 한계, 키보드, 끌기와 누르기만 했을 때의 값 | 신규 |
| `src/web/flow/PanelHandle.tsx` | 손잡이, 정한 너비의 기억 | 신규 |
| `src/web/flow/DetailPanel.tsx`, `PanelParts.tsx` | 손잡이 + 스크롤하는 몸, 제목·사실·버튼 | 기존 |
| `src/web/flow/focus.ts`, `useCamera.ts`, `FlowCanvas.tsx`, `Timeline.tsx`, `FlowScreen.tsx` | Esc 순서, 덮였을 때의 포커스, 카메라 멈춤, `inert` | 기존 |
| `src/web/flow/nextSteps.ts` | 다음 단계와 그 줄 | 신규 |
| `src/web/flow/lineMarks.ts` | 줄에 대한 말의 순서, 줄의 종류, 누르면 가는 곳, 들여쓰기 | 신규 |
| `src/web/flow/LineNotes.tsx` | 줄 아래의 메모 | 신규 |
| `src/web/flow/splitRows.ts`, `SplitDiff.tsx` | 짝짓기, 좌우 비교 | 신규 |
| `src/web/flow/codeReader.ts`, `CodeBlock.tsx`, `CodeLines.tsx`, `DiffView.tsx`, `causeLines.ts` | 앞뒤로 읽기, 메모, 창 | 기존 |
| `src/web/flow/StepPanel.tsx`, `StepEdits.tsx`, `StepLists.tsx`, `WirePanel.tsx`, `ActivityPanel.tsx` | 새 순서와 「다음 단계」 | 기존 |
| `src/web/flow/flow.css` | 위의 모양 | 기존 |

## §2. 아티팩트

| 아티팩트 | 상태 | 링크 / 사유 |
|---|---|---|
| domain-entities | N/A | 저장하는 데이터와 API가 바뀌지 않는다. 화면 안에서만 쓰는 타입은 business-logic-model에 함께 적는다 |
| business-rules | ✅ | [business-rules.md](business-rules.md) |
| business-logic-model | ✅ | [business-logic-model.md](business-logic-model.md) |
| frontend-components | ✅ | [frontend-components.md](frontend-components.md) |

## §3. 미해결 질문

없음. 계획의 질문 다섯 개는 2026-12-22에 추천대로 승인되었다(DECISIONS).

## §4. 구현 체크리스트

- [x] A. 사실 줄과 「·」(R235), 읽기 실패 화면의 링크(R236)
- [x] B. 목록의 자리(R237~R240)
- [x] C. 너비, 크게 보기, 닫기(R241~R247)
- [x] D. 다음 단계와 줄 아래 메모(R248~R254)
- [x] E. 좌우 비교(R255, R256), 파일 전체(R257~R260)
- [x] F. 브라우저 확인, 디자인 점검, 독립 리뷰

## §5. 검증

- [x] 타입 검사 0, 전체 테스트, 빌드(`sh scripts/check`)
- [x] 고친 기존 테스트의 단정은 옮기기만 하고 버리지 않는다. 규칙 번호가 붙은 테스트 수가 파일마다 줄지 않는다(줄면 이유를 편차에 적는다)
- [x] PR 브랜치에 base merge 커밋 없음: `git log --merges origin/main..HEAD`가 비어 있음
- [x] 브라우저: 목록으로 돌아오는 세 길, 끌기·키보드·누르기만 하기, 1440·960·720·390·320px, 밝은·어두운 테마, 수천 줄 파일, 단계 100개 흐름의 끌기와 선택 시간, 접근성 트리

## §6. NFR

`standard`라 따로 두지 않는다. 지켜야 할 값은 R169(선택 100ms, 다시 배치하지 않음)와 R166(폭 320px)이고 §5에서 잰다.

## §7. 편차

| SoT | 실제 구현 | 사유 |
|---|---|---|
| 계획 §1: 돌아왔을 때 누른 칸이 없으면 제목에 포커스 | 목록 중간으로 돌아왔는데 누른 칸이 없으면 맨 위에 걸린 세션의 제목에 둔다. 목록 맨 위로 돌아왔으면 화면 제목이다 | 화면은 중간인데 포커스가 맨 위에 있으면 Tab 한 번에 화면이 위로 튄다 |
| 계획에 없음 | 패널의 제목과 버튼을 스크롤해도 위에 남긴다(흐름도 아래에 낮게 열렸을 때는 제외) | 파일 전체를 읽다 보면 「작게 보기」와 「세부 닫기」가 사라진다 |
| 목업: 「앞 단계」의 줄은 그 단계로 가는 버튼 하나 | 이름은 그 단계로, 옆의 「{종류} 연결」은 연결 패널로 간다 | 확인된 연결의 근거를 보는 길이 「앞 단계」뿐이다(R158) |
| 계획 §4: 줄을 누르면 넘어감 | 0.3초 기다렸다가 넘어간다. 두 번 누르면 낱말만 선택한다 | 코드에서 낱말을 더블클릭해 복사하려다 다른 단계로 넘어갔다(독립 리뷰) |
