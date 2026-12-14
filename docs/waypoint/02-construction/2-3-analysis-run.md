---
id: 2-3
phase: 02-construction
stage: 2-3-analysis-run
---

# [Stage 2-3] Analysis Run

## 검토 요약

- **정해야 할 것:** 계획(Build Spec + 작업 1~9)과 아래 「정해야 할 것」 1~6, 구현 방식(서브에이전트 구현 또는 직접 구현). 승인되면 Build Spec을 `READY`로 바꾸고 구현한다.
- **선택지와 추천:**
  1. 셸 명령 언급 파일(`shellMentionAfterLastEdit`)을 사본 일치 판단에서 빼고 경고만 남기기(추천: 뺌, 다른 안과 이유 아래 표)
  2. 시작 전 확인 임계값: 총 호출 `6`회 초과(작업 `500`개 초과) 시 확인 요청
  3. 작업 묶음 크기 `100` · 동시 호출 수 `2` · 흐름/묶음 `maxOutputTokens = 64000` (실제 세션 실측 후 2-3 결과 검토에서 확정)
  4. 흐름 호출 `schema_mismatch` 시 재시도 없이 실패(묶음 호출만 1회 재시도)
  5. 동일 `sessionId` 중복 처리: `listSessions`와 분석 시작 모두 `endedAt` 최신 → `mtimeMs` → 파일 경로 순으로 1개만 선택
  6. 2-3 상태 완료 명칭(`completed`, 2-4 연결 시 `verifying` 추가)
- **계획 중 확인한 것:** Claude Code CLI 2.1.330 직접 실행으로 인증 실패 시 `assistant.error = "authentication_failed"`와 `result` (`subtype: "success"`, `is_error: true`)가 함께 옴을 확인했고, Agent SDK 0.3.337 타입 정의에서 `rate_limit`·`rate_limit_event`·`startup_failure_reason`·`terminal_reason`을 확인했다.
- **독립 리뷰:** 계획 1차·수정 반영 완료(아래 「독립 리뷰」 표 참조).
- **근거:** [Build Spec](2-3-analysis-run/index.md), [구현 계획](2-3-analysis-run/plan.md), PR https://github.com/bingoring/code-flow-viewer/pull/19

## 목적

2-2가 만든 세션 읽기 결과와 레포·사본 표를 바탕으로, 코드 준비(사본 선택·임시 worktree), 분석기 입력 파일 생성, 헤드리스 `claude -p` 나눠 부르기(흐름 호출 1회 + 작업 묶음 호출 N회), 결과 합치기·완전성 검사·Zod 검증, 분석 실행 저장·취소·시작 복구, 실패 이유 구별을 구현한다. 검증과 서비스 지도 합치기는 2-4, 화면은 2-5·2-6에서 만든다.

산출물은 2-1·2-2 선결 이월 수정(`runClaude`·`claudeVersion`·`fileEdits` R71·`identifyRepoAt`·`listSessions`), Zod 4 스키마(`src/shared/analyzerSchema.ts`), 마이그레이션 3(`analysis_runs`), 임시 worktree 관리와 시작 복구 확장, 코드 준비(`prepareCode`), 입력·프롬프트·합치기·오케스트레이터, 분석 HTTP API 4개다. 마칠 때 실제 세션으로 시간과 사용량·묶음 크기·동시 호출 수·기본 모델을 측정한다.

## 입력 (Inputs)

- 아키텍처: [../architecture.md](../architecture.md)의 §3.2(시작 복구), §4.1~§4.5(분석기 호출·입력·나눠 부르기·Zod 4 스키마·코드 준비·실패와 사용량), §6(저장소), §7(git 호출 규칙), §12(테스트)
- 설계 문서: [../prd.md](../prd.md)의 §3.2, §6.3, §7.3, §10, §11, §12
- 도메인 모델: [../domain-model.md](../domain-model.md)의 §1, §4, §5.1~§5.4, §6.1~§6.2, §7.1~§7.5, §8, §9, §11, §12
- 2-1의 배정과 미룬 항목: [2-1-walking-skeleton.md](2-1-walking-skeleton.md)의 「구현 스테이지 나누기」, 「1-3이 「첫 구현 스테이지」에 맡긴 항목의 배정」, 「기한이 있는 미룬 항목」(2-3 전)
- 2-2의 통합 지점과 넘긴 항목: [2-2-session-reader.md](2-2-session-reader.md)의 「구현 중 판정」 6·14, 「다음 스테이지에 넘기는 것」, [2-2 Build Spec](2-2-session-reader/index.md)

## 계획 중에 확인한 것

1. **CLI 인증 실패 출력 형태 (2026-12-14, Claude Code 2.1.330 직접 실행):** 격리된 임시 HOME에서 `--bare` + 비로그인 상태 및 `ANTHROPIC_API_KEY="sk-ant-invalid-test"` + `--restricted --safe-mode --strict-mcp-config --tools Read,Grep,Glob --no-session-persistence --output-format stream-json --verbose --json-schema ...`로 실행했다. 두 경우 모두 `system/init` 직후 `assistant` 메시지에 `error: "authentication_failed"`, `is_api_error_message: true`, `content[0].text`에 `"Not logged in · Please run /login"` 또는 `"Invalid API key · Fix external API key"`가 나오고, 이어지는 `result` 메시지에 `subtype: "success"`, `is_error: true`, `terminal_reason: "api_error"`가 온 뒤 종료 코드 1로 끝났다. 기존 `runClaude.ts`는 `is_error: true`를 모두 `schema_mismatch`로 분류하므로 `auth_failed`와 `usage_limit` 분리가 필수다(R83).
2. **SDK 0.3.337 타입 정의 (`sdk.d.ts` 직접 확인):** `SDKAssistantMessageError`에 `authentication_failed`, `oauth_org_not_allowed`, `account_on_hold`, `verification_required`, `cloud_credential_error`, `rate_limit`, `billing_error`가 있고, `SDKRateLimitEvent`에 `status: 'rejected'`·`overageStatus: 'rejected'`, `SDKResultError`에 `startup_failure_reason`·`terminal_reason`이 정의되어 있다.
3. **출력 토큰 상한 환경 변수 (`CLAUDE_CODE_MAX_OUTPUT_TOKENS`):** 공식/레퍼런스 조회로 Claude Code의 요청당 출력 토큰 상한을 `CLAUDE_CODE_MAX_OUTPUT_TOKENS`로 지정함을 확인했다. `AnalyzerCall.maxOutputTokens`를 두고 2-1 R4 허용 목록 위에 예외로 전달한다(R83).

## 정해야 할 것

계획 승인 때 기본안대로 승인하면 아래 추천이 그대로 적용된다. 다른 답을 원하는 항목만 알려 주면 된다.

| # | 정할 것 | 추천 | 다른 안과 탈락 이유 | 근거 |
|---|---|---|---|---|
| 1 | R72의 `shellMentionAfterLastEdit`가 참인 파일을 코드 준비(사본 일치 판단)에서 어떻게 다룰지 | 사본 일치 비교에서 **제외**하고 `skippedEditFiles`에 남긴다(Build Spec §7 편차 1) | 그대로 비교: 2-2 실험 3·4에서 도구 수정 뒤 셸 명령이 파일을 다시 고친 경우가 불일치의 대부분이었다. 그대로 비교하면 실제 사본을 두고도 불필요한 임시 worktree를 만들거나 `current_fallback` 경고가 난다 | R88, 2-2 실험 3·4 |
| 2 | 시작 전 확인 임계값 (architecture §4.5) | 총 예상 호출 **`6`회 초과**(`batchSize = 100` 기준 작업 500개 초과)이면 `confirm: true` 없이 409 `confirmation_required` | 매번 확인: 작은 세션(중앙값 125회 = 3호출)도 두 번 클릭해야 한다. 너무 큰 값(예: 20회): 2,000회 세션이 확인 없이 바로 돈다 | R99, architecture §4.2·§4.5 |
| 3 | 기본 `batchSize`, `concurrency`, `maxOutputTokens`, 기본 `model` | `batchSize = 100`, `concurrency = 2`, `maxOutputTokens = 64000`, `model = undefined`(CLI 기본 모델)로 두고 2-3 마칠 때 실제 세션으로 실측해 확정 | 처음부터 임의로 줄이거나 고정: 1-3 승인 결과 5가 첫 실제 시험/2-3 말 측정으로 정한다고 했다 | R83, R97, 2-1 배정 표 |
| 4 | 흐름 호출 실패 시 재시도 여부 | 흐름 호출은 재시도하지 않고 즉시 실패(`schema_mismatch` 등) 처리하며, **작업 묶음 호출만 1회 재시도**한다 | 흐름 호출도 재시도: 비용이 큰 전체 흐름 호출이 반복된다. architecture §4.2도 "어긋난 묶음은 그 묶음만 한 번 다시 부른다"고 정했다 | R96, R97, architecture §4.2 |
| 5 | 같은 `sessionId`가 두 프로젝트 폴더에 있을 때(2-2 이월) | `listSessions`와 분석 시작 모두 `endedAt` 최신 → `mtimeMs` → 파일 경로 사전순으로 **1개만 선택**해 중복을 없앤다 | 목록에 두 줄 두고 분석 시에만 고르기: 사용자가 같은 세션을 두 줄로 보고 어느 쪽이 분석되는지 헷갈린다 | R86, 2-2 남는 위험 |
| 6 | 2-3 완료 상태 명칭(Build Spec §7 편차 2) | 2-3에서는 `completed`로 완료하고 `output_json`을 저장한다. 2-4가 검증기를 붙일 때 `analyzing → verifying → completed`로 전이를 확장한다 | `ready_for_verify` 같은 임시 상태: 2-4와 API 상태 열거형을 다시 뜯어야 한다 | domain-model §8 |

## 외부 사실

| 사실 | 조회일 | 출처 | 확인 수준 |
|---|---|---|---|
| Claude Code 2.1.330 인증 실패 시 `assistant.error = "authentication_failed"`와 `result`(`subtype: "success"`, `is_error: true`, `terminal_reason: "api_error"`)가 출력된다 | 2026-12-14 | 로컬 `claude -p --output-format stream-json --verbose` 직접 실행 | 직접 확인(실행) |
| Agent SDK 0.3.337 타입 정의의 `SDKAssistantMessageError`, `SDKRateLimitEvent`, `SDKStartupFailureReason`, `TerminalReason` 필드 및 열거형 | 2026-12-14 | `node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts` | 공식 확인(패키지 타입 선언) |
| Claude Code 출력 토큰 상한 환경 변수 `CLAUDE_CODE_MAX_OUTPUT_TOKENS` | 2026-12-14 | 웹 검색 (`code.claude.com` 및 레퍼런스) | 2차 자료(구현 말 실제 세션에서 검증) |

## 체크리스트

- [x] 계획 중 실험: CLI 인증 실패·사용량 한도 메시지, 출력 줄/토큰 한도 및 `runClaude`·`readSession` 이월 조건 확인
- [x] Build Spec 작성
- [x] 구현 계획 작성
- [ ] 계획 독립 리뷰와 반영
- [ ] 계획 검토 요청

## AI 제안 (AI Proposal)

- [Build Spec](2-3-analysis-run/index.md): [domain-entities](2-3-analysis-run/domain-entities.md), [business-rules](2-3-analysis-run/business-rules.md)(R82~R105), [business-logic-model](2-3-analysis-run/business-logic-model.md)
- [구현 계획](2-3-analysis-run/plan.md): 작업 1~9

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

## 진행 기록

- 2026-12-14 스테이지 시작, 스테이지 문서와 초안 PR #19 (2406d2e) / 다음: 계획 중 실험 및 Build Spec
