---
id: 2-6
phase: 02-construction
stage: 2-6-session-list
---

# [Stage 2-6] Session List and Settings

## 검토 요약

> 계획 검토를 요청하기 전에 채운다.

## 목적

오너가 화면에서 세션을 골라 분석을 시작하고, 진행을 지켜보고, 끝난 흐름을 여는 길을 만든다. 첫 버전의 화면 세 개(prd §6.4) 가운데 남은 두 개인 세션 목록과 설정을 만들고, 분석 진행을 SSE로 화면에 밀어 준다.

산출물은 세션 목록 화면(첫 화면), 분석 진행 표시, 설정 화면(작업 폴더 등록·지우기·다시 찾기, 기본 사본 바꾸기, 서버 상태와 분석기 점검), 작업 폴더 지우기와 기본 사본 바꾸기 API, SSE 진행 알림, 앞 스테이지가 넘긴 항목의 처리다. 실제 세션으로 해 보는 첫 시험은 2-7이다.

## 입력 (Inputs)

- 설계 문서: [../prd.md](../prd.md)의 §3.2(10분 목표), §4.3(실패로 볼 것), §5(화면 디자인, 같은 레포의 사본), §6.4(화면 목록), §7.3(주요 흐름), §10(보안, 분석 시간)
- 도메인 모델: [../domain-model.md](../domain-model.md)의 §3(작업 폴더와 레포, 기본 사본), §7.1(세션), §8(분석 실행)
- 아키텍처: [../architecture.md](../architecture.md)의 §3.1(데이터 폴더와 `workspaces`), §3.2(시작 복구), §4.1(모델, 동시 실행), §4.4(코드 준비), §4.5(실패 이유, 시작 전 예상), §7(git 호출), §8(HTTP, SSE, 보안, 웹 화면), §10(버전 정책)
- 2-1: [2-1-walking-skeleton.md](2-1-walking-skeleton.md)의 「구현 스테이지 나누기」와 「기한이 있는 미룬 항목」(2-6에서), [2-1 business-logic-model §6](2-1-walking-skeleton/business-logic-model.md)(자리표시 화면), [2-1 business-rules](2-1-walking-skeleton/business-rules.md) R14~R23, R32
- 2-2: [2-2-session-reader.md](2-2-session-reader.md)의 「정해야 할 것」 10, [2-2 business-rules](2-2-session-reader/business-rules.md) R45~R64, R77, R78, [2-2 domain-entities](2-2-session-reader/domain-entities.md)의 `defaultCopyBy`
- 2-3: [2-3-analysis-run.md](2-3-analysis-run.md)의 「구현 중 판정」 14, 「독립 리뷰」 결과 1차 9, 「결과 승인」 4, [2-3 business-logic-model](2-3-analysis-run/business-logic-model.md)의 통합 지점, [2-3 domain-entities](2-3-analysis-run/domain-entities.md)의 분석 실행과 HTTP 타입
- 2-5: [2-5-flow-screen.md](2-5-flow-screen.md)의 「정해야 할 것」 5, [2-5 Build Spec](2-5-flow-screen/index.md)의 R129~R131, [2-5 frontend-components](2-5-flow-screen/frontend-components.md), `src/web/app.css`의 디자인 토큰
- 결정 로그: [../DECISIONS.md](../DECISIONS.md)

## 체크리스트

- [x] 앞 스테이지가 넘긴 항목 모으기
- [x] 계획 중 확인
- [x] 화면 목업
- [ ] Build Spec 작성
- [ ] 구현 계획 작성
- [ ] 계획 독립 리뷰와 반영
- [ ] 계획 검토 요청

## AI 제안 (AI Proposal)

> ⚠️ 이 섹션은 AI가 작성합니다. 사람이 직접 수정하지 마세요.

계획을 쓰는 중이다.

## 독립 리뷰

| 회차(head) | # | 심각도 | 지적 | 처리(수정·반박) | 근거·커밋 |
|-----------|---|--------|------|----------------|-----------|

## 검토 게이트 (Human Gate)

- [ ] AI 제안이 PRD 요구사항과 일치하는가?
- [ ] 다음 스테이지 진행에 필요한 결정이 모두 내려졌는가?
- [ ] 산출물이 명확하게 정의되었는가?

### 승인 결과

#### 계획 승인 (YYYY-MM-DD, 결정자)

| # | 답변 |
|---|------|

#### 결과 승인 (YYYY-MM-DD, 결정자)

| # | 답변 |
|---|------|

## 다음 단계

계획이 승인되면 2-7(First Real Trial)을 시작할 수 있다(`waypoint:stage`의 「시작 조건」).

## 진행 기록

- 2026-12-18 스테이지 문서 초안 (9b5f49d) / 다음: 계획 중 확인, 화면 목업
