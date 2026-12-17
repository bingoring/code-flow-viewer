---
build-spec: 2-5-flow-screen
stage: 02-construction/2-5-flow-screen
status: IMPLEMENTED
depth: comprehensive
updated: 2026-12-17
---

# Build Spec: 2-5 Flow Screen

> 스테이지 문서: [../2-5-flow-screen.md](../2-5-flow-screen.md). 규칙 번호는 2-4의 R106~R128에 이어 R129~R172를 쓴다.

## §0. 개요와 범위

- **무엇을:** 2-4가 저장한 흐름 하나를 그리는 화면을 만든다. 레포마다 가로줄을 둔 레인 흐름도, 세션 타임라인, 세부 패널이 있다. 패널에 필요한 읽기 API 두 개(세션 보기, 코드 조각)를 더하고, 분석기가 근거로 댄 줄을 저장한다.
- **왜:** prd §3.1의 「문단을 읽지 않고 단계를 눌러 펼치는 것만으로 답할 수 있다」를 처음으로 눈으로 확인할 수 있게 한다.
- **규모와 제약:** 흐름 하나는 단계 100개 수준이다(prd §10). 분석기는 부르지 않는다. CSP는 `default-src 'self'`다.

### 2-5가 다루는 조항과 넘기는 조항

| 조항 | 2-5 | 넘김 |
|---|---|---|
| prd §6.3 「확인됨 / 확인 안 됨」과 이유, 「코드 바뀜」 표시 | 전부(R149~R151, R154) | |
| prd §6.4 레인 흐름도, 타임라인, 표시 규칙, 묶음 펼치기, 세부 패널 | 전부(R139~R162) | 지도 보기는 세 번째 버전 |
| prd §6.4 화면 목록의 (1) 세션 목록, (3) 설정 | 최근 흐름 링크 목록만(R131) | 2-6 |
| prd §10 화면 반응 | R169 | 실제 세션 흐름은 2-7 |
| domain-model §4 「코드 바뀜」과 비교한 사본 알림 | 표시(R151) | |
| domain-model §6.3, §6.4 세션이 본 단계, 단계 판정, 확인 비율, 연결 표시 | 표시(R148~R150, R153) | |
| domain-model §7.4, §7.5 파일 수정 diff, 원인 줄 | 표시(R160) | 셸로만 고친 파일의 diff는 v2 |
| architecture §4.4의 6 임시 worktree의 코드 보기 | R136~R138(편차 4) | |
| architecture §8 React Flow, 레인 배치 시험 | 시험 완료(R141~R147, 편차 1) | SSE는 2-6 |

### 앞 스테이지에서 넘겨받은 항목

| 출처 | 항목 | 2-5 처리 |
|---|---|---|
| 2-1 「기한이 있는 미룬 항목」 | elkjs 레인 배치 시험 | 계획 중에 시험했다. 결과는 스테이지 문서의 「계획 중에 확인한 것」 2, 처리는 R141~R147 |
| 2-4 Build Spec §0 | 「코드 바뀜」 표시, 이유 문구 표시, 실선·점선 그리기 | R148~R151, R154 |
| 2-4 남는 위험 | 비율에 들지 않는 단계 수가 실행 경고에만 나옴 | R153(편차 2) |

### 의존성

| 패키지 | 버전 | 쓰는 곳 |
|---|---|---|
| `@xyflow/react` | 13.1.0(결정 1) | 흐름도의 화면 이동, 확대, 노드·연결선 그리기 |

elkjs는 넣지 않는다(결정 2). 테스트용 패키지도 더하지 않는다.

## §1. 분해 (Decomposition)

| 모듈 | 파일 | 책임 |
|---|---|---|
| 공유 타입과 문구 | `src/shared/api.ts`, `src/shared/labels.ts`, `src/shared/verdicts.ts`, `src/shared/hunks.ts` | 새 API 타입, 종류 이름표, 이유 문구(R154), 바뀐 줄 범위 계산(`src/server/sessions/diff.ts`에서 옮김) |
| 세션 보기 | `src/server/flow/sessionView.ts` | 스냅숏에서 허용한 칸만 골라내는 순수 함수(R134, R135) |
| 사본 고르기 | `src/server/flow/copies.ts` | 코드 상태 API에서 빼낸 `chooseCopies`(2-4 R126, R136) |
| 근거로 댄 줄 | `src/server/verify/links.ts`, `src/server/verify/verifier.ts`, `src/server/verify/types.ts`, `src/server/store/migrations.ts`, `src/server/store/mapStore.ts` | `claimed` 저장과 조회(R172) |
| 코드 조각 | `src/server/flow/snippet.ts`, `src/server/git/git.ts`, `src/server/verify/codeReader.ts` | 해시로 내용 찾기, 줄 자르기, `readGitBlob`(R137, R138) |
| HTTP | `src/server/http/flowRoutes.ts` | 경로 두 개(R134, R136) |
| 흐름 모델 | `src/web/flow/model.ts`, `src/web/flow/edits.ts` | 카드·연결선·번호·이유·수정 고르기(R139, R140, R148~R152, R160) |
| 배치와 화면 이동 | `src/web/flow/layout.ts`, `src/web/flow/camera.ts` | 좌표 계산(R141~R147, R163) |
| 주소와 읽기 | `src/web/route.ts`, `src/web/flow/data.ts`, `src/web/api.ts` | 해시 읽기, API 호출(R129, R130) |
| 첫 화면 | `src/web/App.tsx`, `src/web/ErrorBoundary.tsx`, `src/web/HomePage.tsx`, `src/web/RecentFlows.tsx` | 서버 상태, 최근 흐름(R131), 그리기 오류(R129) |
| 흐름도 | `src/web/flow/FlowCanvas.tsx`, `useCamera.ts`, `StepCard.tsx`, `FlowEdge.tsx`, `icons.tsx` | 그리기(R146~R152, R162~R165) |
| 머리글과 타임라인 | `src/web/flow/FlowHeader.tsx`, `RetryButton.tsx`, `Legend.tsx`, `Timeline.tsx` | R132, R152, R153, R155 |
| 세부 패널 | `src/web/flow/DetailPanel.tsx`, `StepPanel.tsx`, `StepEdits.tsx`, `StepLists.tsx`, `WirePanel.tsx`, `ActivityPanel.tsx`, `PanelParts.tsx`, `panelRows.ts`, `CodeBlock.tsx`, `CodeLines.tsx`, `codeReader.ts`, `DiffView.tsx`, `causeLines.ts`, `src/shared/evidence.ts`, `src/shared/limits.ts` | R157~R161 |
| 조립 | `src/web/flow/FlowScreen.tsx`, `screenState.ts`, `focus.ts`, `flow.css` | 선택, 포커스, 좁은 화면, 색(R156, R164, R166, R167) |
| 데모 | `scripts/demo.mjs`, `scripts/demo/main.ts`, `test/helpers/shopRun.ts` | 예제 흐름으로 서버 띄우기(R171) |

## §2. 아티팩트 인덱스 (Manifest)

| 아티팩트 | 파일 | 상태 |
|---|---|---|
| domain-entities | [domain-entities.md](domain-entities.md) | IMPLEMENTED |
| business-rules | [business-rules.md](business-rules.md) | IMPLEMENTED |
| business-logic-model | [business-logic-model.md](business-logic-model.md) | IMPLEMENTED |
| frontend-components | [frontend-components.md](frontend-components.md) | IMPLEMENTED |
| 배치 참조 구현 | [layout-reference.md](layout-reference.md) | IMPLEMENTED |
| 화면 목업 | [mockup/](mockup/) | IMPLEMENTED |
| 구현 계획 | [plan.md](plan.md) | IMPLEMENTED |

## §3. 미해결 질문 (Open Questions)

없다. 스테이지 문서의 「정해야 할 것」 1~5는 2026-12-17에 오너가 추천안대로 정했다.

## §4. 구현 체크리스트

구현 단위는 [plan.md](plan.md)의 작업 1~12다. 작업을 마칠 때마다 여기에 표시한다.

- [x] 작업 1: 의존성, 테스트 설정, 공유 타입과 문구
- [x] 작업 2: 흐름 모델과 수정 고르기
- [x] 작업 3: 배치와 화면 이동 계산
- [x] 작업 4: 근거로 댄 줄의 저장과 세션 보기 API
- [x] 작업 5: 코드 조각 API
- [x] 작업 6: 예제 실행 도우미와 데모 서버
- [x] 작업 7: 화면 주소, 데이터 읽기, 최근 흐름
- [x] 작업 8: 흐름도
- [x] 작업 9: 머리글, 범례, 타임라인
- [x] 작업 10: 세부 패널
- [x] 작업 11: 조립(선택, 포커스, 좁은 화면)
- [x] 작업 12: 브라우저 확인, `better-*` 리뷰, 반응 시간 측정, 설계 문서 반영

## §5. 검증 계획

- `sh scripts/check`가 통과한다(타입 검사, `vitest run`, build, plugin validate).
- PR 브랜치에 base merge 커밋이 없다: `git log --merges origin/main..HEAD`가 비어 있다.
- 단위 테스트: 순수 함수(R129, R139~R147, R150~R152, R160, R163), API(R134~R138, R172), 정적으로 그린 컴포넌트(R148, R149, R152~R155, R157~R162, R165). 테스트 이름은 규칙 번호로 시작한다.
- 브라우저 확인(작업 12): 데모 서버로 R164~R167과 R169, R170을 확인하고 결과를 스테이지 문서의 「확인 결과」 표에 적는다. 폭은 1440, 960, 520, 320px이고 라이트와 다크를 모두 본다.
- `better-interface` 묶음(접근성, 배치, 문구, 글자, 색, 마감)으로 화면을 한 번 리뷰하고 HIGH를 모두 고친다.
- 실제 세션의 흐름은 2-7의 첫 시험에서 본다. 2-5는 실제 `claude`를 부르지 않는다.

## §6. NFR · 성능

- 단계 100개 흐름에서 선택과 펼치기가 100ms 안에 보인다(R169). 목업을 헤드리스 Chrome에서 쟀을 때 선택은 14~35ms, 펼치기는 12~37ms였다. 아무 일도 하지 않을 때의 두 프레임이 17~34ms이므로 잰 값은 측정 한계에 가깝다.
- 배치 계산은 무작위 흐름에서 가장 오래 걸린 것이 5.1ms였다(10,500개 흐름의 네 가지 모습).
- 화면 묶음의 크기는 시험 빌드에서 JS 약 528KB(gzip 약 167KB), CSS 약 27KB였다. 로컬 서버에서 읽으므로 나누지 않는다.
- 코드 조각 요청 하나는 파일을 한 번 읽고, git은 많아야 두 번 부른다(R137). 세션 스냅숏은 읽지 않는다.
- 세션 보기 요청은 스냅숏 전체를 한 번 파싱한다. 합성 스냅숏에서 5MB는 12ms 이하, 50MB는 약 72ms였다(계획 리뷰의 측정).

## §7. 편차 로그 (Deviations)

계획 승인과 함께 확정한다.

1. **배치(architecture §8):** elkjs 대신 직접 만든 레인 배치를 쓴다. §8이 「원하는 모양이 나오지 않으면」 바꾸도록 정해 둔 대안이다(결정 2).
2. **비율 밖 단계의 표시(domain-model §5.7, §6.4):** 「그 수는 실행 경고에만 나온다」를 「머리글의 『떨어진 단계 N개』와 실행 경고에 나온다」로 넓힌다(결정 4). 작업 12에서 domain-model의 그 줄을 고친다.
3. **세션 스냅숏(2-3):** 스냅숏 전체는 지금처럼 API로 내보내지 않는다. 한 흐름에 대응된 작업의 여섯 칸과 관련된 수정의 diff만 R134·R135로 내보낸다.
4. **임시 worktree의 코드 보기(architecture §4.4의 6):** `git show <커밋>:<경로>` 대신 판정 때의 내용 해시로 찾는다(R137). 작업 12에서 architecture의 그 줄을 고친다.
5. **닿지 않는 단계의 판정(domain-model §6.4):** 주 경로가 없을 때 「어느 진입 단계에서도 도달하지 않는 단계는 『확인 안 됨』으로 센다」고 적혀 있지만, 2-4의 `computeStepVerdicts`와 테스트는 확인된 연결이 들어오면 확인됨으로 센다. prd §6.3의 「확인됨」 정의(위치와 앞 단계에서 오는 근거)에는 코드가 맞으므로 함수를 바꾸지 않고, 작업 12에서 domain-model의 문장을 코드에 맞춘다.
6. **근거로 댄 줄(2-4 R118, R124, R125 확장):** 판정과 상관없이 `claimed`를 저장하고 흐름 API로 준다(R172). 마이그레이션 5가 칸 하나를 더한다.
7. **이유 문구(2-4 domain-entities §2.1):** 여섯 문구와 검증기 경고 하나를 바꾼다(R154). 이유 코드는 그대로다.
8. **흐름 밖 작업(prd §6.3):** 이 흐름에 대응됐지만 단계가 없는 작업은 타임라인에 「단계 없음」으로 보이고, 이 흐름과 이어지지 않은 작업은 수만 적는다(R152). 따로 모은 목록은 만들지 않는다.
