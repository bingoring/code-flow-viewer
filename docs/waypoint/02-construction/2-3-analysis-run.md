---
id: 2-3
phase: 02-construction
stage: 2-3-analysis-run
---

# [Stage 2-3] Analysis Run

## 검토 요약

- **정해야 할 것:** 2-3 결과(PR #19) 승인. 승인하면 머지한다.
- 이번 결과: 분석 실행(코드 준비, 흐름 1회와 작업 묶음 N회 나눠 부르기, 합치기·Zod 검증, 저장·취소·시작 복구, 실패 이유 구별, HTTP API 4개), 2-1·2-2 이월 수정, 실제 세션 실측 3회와 실측에서 찾은 결함 2건(R65 지시 누락, 지워진 `.claude/worktrees` 매칭) 수정
- 테스트: sh scripts/check → typecheck·build·plugin validate 통과, 504 passed / 1 skipped
- **실측(Claude Code 2.1.330, 집계만):** 작업 137개 3회 호출 95초(문서만 고친 세션이라 흐름 0개), 작업 806개 10회 호출 638초(오너 확인 뒤 실행, 지시 누락 결함 발견), 작업 31개 2회 호출 105초(흐름 1개, 단계 7, 연결 6, 디버그 원인 1, 작업 31개 모두 매핑, 노드 줄 범위 7개 모두 코드와 일치). `auth_failed`, `usage_limit`도 실제 CLI에서 정확히 분류됐다.
- **기본값 확정(「정해야 할 것」 3):** 묶음 `100`, 동시 `2`, `maxOutputTokens 64000`, 타임아웃 흐름 `10분`/묶음 `5분`, 모델은 CLI 기본값. 실측에서 바꿀 근거가 나오지 않았다(판정 18).
- **확인 요청:** 오너 대신 정한 「구현 중 판정」 1~18, 특히 규칙 글을 고친 것(R83, R87, R98, R102, R104, 2-2 R65 계약 확장).
- **독립 리뷰:** 결과 1차(9f8de7b) 지적 14건 가운데 수정 11건, 넘김 2건(2-4, 2-6), 반박 1건. 실측 수정 2건은 범위를 좁힌 재리뷰를 통과했다.
- **근거:** [Build Spec](2-3-analysis-run/index.md), [구현 계획](2-3-analysis-run/plan.md), PR https://github.com/bingoring/code-flow-viewer/pull/19

## 목적

2-2가 만든 세션 읽기 결과와 레포·사본 표를 바탕으로, 코드 준비(사본 선택·임시 worktree), 분석기 입력 파일 생성, 헤드리스 `claude -p` 나눠 부르기(흐름 호출 1회 + 작업 묶음 호출 N회), 결과 합치기·완전성 검사·Zod 검증, 분석 실행 저장·취소·시작 복구, 실패 이유 구별을 구현한다. 검증과 서비스 지도 합치기는 2-4, 화면은 2-5·2-6에서 만든다.

산출물은 2-1·2-2 선결 이월 수정(`runClaude`·`claudeVersion`·`fileEdits` R71·`readSession`·`identifyRepoAt`·`listSessions`), Zod 4 스키마(`src/shared/analyzerSchema.ts`), 마이그레이션 3(`analysis_runs`), 임시 worktree 관리와 시작 복구 확장, 코드 준비(`prepareCode`), 입력·프롬프트·합치기·오케스트레이터, 분석 HTTP API 4개다. 마칠 때 실제 세션으로 시간과 사용량·묶음 크기·동시 호출 수·기본 모델을 측정한다.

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
| 3 | 기본 `batchSize`, `concurrency`, `maxOutputTokens`, `timeoutMs`, 기본 `model` | `batchSize = 100`, `concurrency = 2`, `maxOutputTokens = 64000`, `timeoutMs = 600_000 / 300_000`, `model = undefined`(CLI 기본 모델)로 두고 2-3 마칠 때 실제 세션으로 실측해 확정 | 처음부터 임의로 줄이거나 고정: 1-3 승인 결과 5가 첫 실제 시험/2-3 말 측정으로 정한다고 했다 | R83, R97, 2-1 배정 표 |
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
- [x] 계획 독립 리뷰와 반영
- [x] 계획 검토 요청
- [x] 작업 1~9 구현(작업마다 리뷰), 최종 전체 리뷰와 수정
- [x] 결과 전 독립 리뷰와 반영
- [x] 실제 세션 실측과 기본값 확정
- [x] 결과 검토 요청

## AI 제안 (AI Proposal)

- [Build Spec](2-3-analysis-run/index.md): [domain-entities](2-3-analysis-run/domain-entities.md), [business-rules](2-3-analysis-run/business-rules.md)(R82~R105), [business-logic-model](2-3-analysis-run/business-logic-model.md)
- [구현 계획](2-3-analysis-run/plan.md): 작업 1~9

## 구현 중 판정

구현을 서브에이전트에게 맡기는 동안 컨트롤러 세션(과 작업 서브에이전트)이 오너 대신 정한 것이다. 규칙 글을 고친 것(3, 4)은 결과 검토 때 「구현 중 고친 규칙」으로 함께 본다.

| # | 판정 | 근거 | 틀렸을 때 드는 비용 |
|---|------|------|--------------------|
| 1 | 작업 9의 Step 1~2(종단 간 테스트·번들 검사)는 서브에이전트가, Step 3~4(실측·문서)는 컨트롤러가 한다 | 실측은 오너의 claude 로그인을 쓰는 수동 단계이고, R105는 자동 테스트에서만 진짜 claude를 막는다 | 실측을 한 번 더 돌린다 |
| 2 | R83에서 `system/init` 없이 성공 모양의 `result`가 오면 성공이 아니라 `start_check_failed`로 둔다 | 2-1 R28 동작과 그 테스트를 지킨다. R83 ②를 글자대로 읽으면 성공이라 서로 어긋난다 | 오너가 다르게 보면 한 줄 수정 |
| 3 | R83을 고쳤다: 오류 없는 `assistant` 메시지가 오면 그 전의 `api_retry`·`assistant` 오류 신호와 API 상태 코드를 지운다 | 최종 리뷰 Important 3. 지나간 일시적 한도 신호 때문에 재시도할 수 있는 묶음이 「사용량 한도」로 실행 전체를 실패시켰다 | 인증·한도 오류 뒤 정상 응답이 오고 다시 다른 이유로 실패하면 `schema_mismatch`로 분류되어 한 번 재시도된다 |
| 4 | R98을 고쳤다: 수정 대상이 모든 사본(원래 사본 포함) 밖의 절대 경로이거나 레포 뿌리 자체면 실패하지 않고 그 대상만 버린다. 상대 경로의 `..`는 그대로 거부(묶음 재시도 대상)한다. 묶음 프롬프트에 「repos.json 사본 밖 파일은 targets에 넣지 않는다」를 더했다 | 최종 리뷰 Important 2. 셸로 레포 밖 파일(설정 파일 등)을 고친 기록 하나 때문에 비용을 다 쓴 실행 전체가 재시도 없이 실패했다. R98이 정한 것은 `..` 탈출 차단뿐이다 | 그런 수정은 어느 단계에도 이어지지 않는다(흐름은 등록한 레포만 다룬다) |
| 5 | `repo`가 A인데 절대 경로가 B 사본 안에 있는 대상은 B로 옮기지 않고 버린다 | 검증과 합치기가 같은 결과를 내고 합치기 오류가 나지 않는다 | 그 수정이 단계에 이어지지 않는다 |
| 6 | 임시 worktree 생성이 실패하면 `--force --force`로 지우고 prune하며, 폴더 이름은 실행 안 카운터로 짓는다 | 최종 리뷰 Minor 1. 중단된 `worktree add`가 사용자 레포에 잠긴 항목을 남기고, 다음 레포가 같은 이름을 다시 써 실패했다 | 이번 실행 UUID가 붙은 `worktrees/` 아래 폴더만 지우므로 비용 없음 |
| 7 | 묶음 재시도는 응답이 어긋난 경우(`schema_mismatch`, 파싱 실패, 검증 실패)에만 한다. 합치기 오류는 `schema_mismatch`, 예상 못 한 예외는 `process_exit`로 기록한다. 최종 상태는 정리를 마친 뒤 한 번만 쓰고 사용자 취소를 우선한다 | 스펙에 없는 경우를 작업 7이 정했다. architecture §4.2의 「어긋난 묶음만 다시 부른다」와 맞다 | 실패 코드 하나가 덜 구체적으로 보인다 |
| 8 | 취소한 실행은 `failure_code = 'cancelled'`로 저장한다 | 스펙에 값이 없어서 작업 3이 정했다. `FailureCode`에 `cancelled`가 있다 | 한 줄 수정(null로) |
| 9 | 코드 준비 중 취소되면 예외 없이 정리·폴백하고, 실행기가 `prepareCode` 직후 취소 신호를 다시 본다 | 작업 5·7의 인터페이스. 정리 경로를 한곳에 모은다 | 없음(실행기가 취소를 확인한다) |
| 10 | 묶음 프롬프트를 고쳤지만 `ANALYZER_VERSION`(`2.3.0-v1`)은 올리지 않는다 | 옛 프롬프트로 저장된 실행이 아직 없다 | 나중에 버전을 한 번 올린다 |
| 11 | CLI에 넘기는 JSON Schema에서 `$schema` 항목을 뺀다 | 첫 실제 실행에서 Claude Code 2.1.330이 draft 2020-12 `$schema`가 든 `--json-schema`를 거부했다 | 없음(스키마 내용은 그대로다) |
| 12 | R87을 넓혔다: 작업 폴더 밖이면서 어느 등록 레포에도 속하지 않는 수정 파일(예: `~/.claude/plans`, `/tmp`의 파일)은 사본 일치 판단에서 빼고 `skippedEditFiles`에 남긴다. 경고에는 개수만 적는다 | 결과 전 독립 리뷰 MEDIUM. 이런 파일 하나 때문에 세션 사본과 임시 worktree를 쓸 수 없게 되어 결과가 늘 `current_fallback`이 되었다 | 작업 폴더 밖 등록 안 된 레포에서 고친 파일이 비교에서 빠진다 |
| 13 | R102를 고쳤다: 시작 복구는 기록된 pid의 명령줄(`ps -o command=`)에 `claude`가 있을 때만 그 프로세스 그룹을 끈다. 확인이 실패하면 끄지 않고 로그 한 줄을 남긴다. 리더 프로세스가 이미 없으면(출력 없음) 그룹 kill을 그대로 보낸다(그룹 id는 구성원이 살아 있는 동안에만 유지되므로 남의 그룹이 될 수 없다) | 결과 전 독립 리뷰 HIGH. 재부팅 뒤 pid가 재사용되면 사용자의 무관한 프로세스 그룹을 끌 수 있었다 | 남은 claude 자식을 못 끄는 경우가 생긴다(다음 재부팅 때 사라진다) |
| 14 | 지워진 바깥 사본은 git에 등록 흔적(prunable)이 남아 있을 때만 레포와 이어진다. prune 뒤에는 그 수정이 빠진 파일로 남아 `current_fallback`이 된다 | 확실히 고치려면 `outside_copies`에 레포 키 열을 더하는 마이그레이션이 필요하다. 2-3 범위를 넘으므로 2-6(작업 폴더 관리)으로 넘긴다 | 그런 세션은 폴백 경고와 함께 지금 코드로 분석된다 |
| 15 | `503 server_stopping`을 HTTP 오류에 더한다(서버가 멈추는 중에 분석 시작 요청이 오면) | 실행기가 shutdown 뒤 시작을 거부하는 결과를 R104 표에 없던 코드로 돌려준다 | 없음 |
| 16 | 2-2 계약 확장(R65): 글이 완전한 `<system-reminder>…</system-reminder>` 블록으로 시작하면 앞쪽 블록을 떼고 남은 글에 R65의 다른 검사를 모두 적용한다. 남은 글이 비었거나 블록이 닫히지 않았으면 전과 같이 지시가 아니다 | 실측 2에서 지시가 0개라 흐름이 나오지 않았다. 데스크톱 앱이나 `--worktree`로 시작한 세션은 첫 지시가 이 블록 뒤에 붙어 오고, 로컬 세션 155개 가운데 30개가 이 형태였다 | 블록 뒤의 글이 사용자 지시가 아닌 경우 지시가 하나 늘어난다 |
| 17 | R85·R87: 등록 사본에 없고 지금은 없는 `<레포 뿌리>/.claude/worktrees/<이름>` 아래 경로는 그 폴더를 뿌리로, 레포 뿌리를 기준 사본으로 매칭한다. Claude Code의 worktree 관례에만 적용한다 | 실측 2에서 레포 찾기가 메인 레포까지 올라가 상대 경로에 `.claude/worktrees/<이름>/`이 붙고, master에 있는 파일이 빠진 파일로 잘못 나왔다(판정 14가 덮지 못한 경우) | 다른 이름의 지워진 사본은 여전히 폴백된다 |
| 18 | 「정해야 할 것」 3의 기본값을 그대로 확정한다(묶음 100, 동시 2, 64000, 10분/5분, 모델은 CLI 기본값) | 실측 3회에서 출력 한도 초과·시간 초과가 없었고, 묶음 100개 호출은 5분 안에 끝났다(작업 806개 세션에서 묶음 9개가 동시 2로 638초) | 더 큰 세션에서 시간 초과가 나면 묶음 크기를 줄인다 |

## 독립 리뷰

| 회차(head) | # | 심각도 | 지적 | 처리(수정·반박) | 근거·커밋 |
|-----------|---|--------|------|----------------|-----------|
| 계획 1차(a139b1f) | 1 | 높음 | `activities-full.jsonl`·`activities-summary.jsonl`에 `cwd`와 `tool_result` 텍스트 본문(`resultHead`, `resultText`)이 빠져 에러 조회·증상 추출이 불가 | 수정: `scanSession`에 `resultTextLimitBytes` 옵션을 더하고 입력 파일에 `cwd`, `resultHead`, `resultText`(32KiB/32MiB 상한) 포함(R93, §2.5) | 반영 |
| 계획 1차(a139b1f) | 2 | 높음 | `W1`이 `refreshOutsideCopies`·`scanSession` `await` 뒤 실행을 등록해 동시 시작 요청이 모두 통과 | 수정: `AnalysisRunner.start()` 첫 `await` 전 동기 잠금 `starting` 추가(R99, W1) | 반영 |
| 계획 1차(a139b1f) | 3 | 높음 | `W3`에서 `outsideAddDirs`를 임시 worktree 생성 전에 모아 `wtDir`가 `--add-dir`에서 빠지고 도중 실패 시 미정리 | 수정: W3 최종 단계에서 `outsideAddDirs` 계산, `signal` 전달 및 `catch` 정리 추가(R89, R90) | 반영 |
| 계획 1차(a139b1f) | 4 | 높음 | `identifyRepoAt`이 `ENOENT` 경로를 `not_a_repo`로 버리고, 두 사본을 거친 수정의 상대 경로가 어긋남 | 수정: 최장 조상 폴더로 `topLevel` 탐색 + `realPathWithMissingTail`, 수정별 `topLevel` 기준 상대 경로 계산, 미매핑 파일 `current_fallback` 강제(R85, R87) | 반영 |
| 계획 1차(a139b1f) | 5 | 높음 | `shutdown()`/`cancel()`이 `activePromise` 종료를 기다리지 않아 `db.close()` 레이스, 배치 실패가 `cancelled`로 오분류 | 수정: `shutdown`/`cancel`이 프로미스 종료 대기, `runController`와 `batchController` 분리(R103, W2) | 반영 |
| 계획 1차(a139b1f) | 6 | 높음 | `serve.ts`에서 `sessionsLister`와 `AnalysisRunner`가 `SessionIndex`를 따로 만들면 SQLite 중첩 트랜잭션 충돌 | 수정: `serve.ts`가 단일 `SessionIndex` 인스턴스를 공유 주입(Task 7, 8) | 반영 |
| 계획 1차(a139b1f) | 7 | 높음 | `R98` 셸 수정 보완 시 `FileEdit.path`(절대)와 `target.path`(상대) 비교 불일치 및 `repoCopies` 인자 누락 | 수정: `mergeAnalysisResults`가 `repoCopies`를 받아 절대·정규화 경로로 변환(`..` 차단) 후 대조(R98) | 반영 |
| 계획 1차(a139b1f) | 8 | 중간 | `R83` 판정 순서에서 `!sawInit`이 `startup_failure_reason`을 가림, `rate_limit_event` 복구·개행 없는 EOF 처리 누락 | 수정: `auth_failed`·`usage_limit`을 `!sawInit`보다 앞서 검사, `allowed` 시 해제, EOF 버퍼 플러시(R82, R83) | 반영 |
| 계획 1차(a139b1f) | 9 | 중간 | `R96`에 `group.ownerRef`, `node`-대상 타입, `steps.length > 0 => entries.length >= 1` 검증 누락 | 수정: R96 ③·④ 보강 | 반영 |
| 계획 1차(a139b1f) | 10 | 중간 | `flows = []`일 때 `mapping` 규약 충돌, `flows-summary.json`의 `group` 처리·동시 쓰기 경합 | 수정: `flows.length === 0 => mapping: []`(R97), `flows-summary.json`은 배치 풀 전 `node` 단계만 1회 작성(W2) | 반영 |
| 계획 1차(a139b1f) | 11 | 중간 | `R86` `dedupeSessionSummaries`의 `mtimeMs` 출처·비동기 여부·`Date.parse` 비교·필터 순서 모호 | 수정: `getMtimeMs` 주입 가능한 비동기 시그니처, `Date.parse` 수치 비교, 필터 후 중복 제거(R86) | 반영 |
| 계획 1차(a139b1f) | 12 | 중간 | `domain-entities.md` §2.6 HTTP 요청·응답 상세 타입 미정의 및 `truncatedFields` 명칭 모호 | 수정: 8개 타입 전체 정의, `sessionFile` 비노출, `truncatedFields: TruncatedField[]` 단일화(§2.3, §2.6) | 반영 |
| 계획 1차(a139b1f) | 13 | 중간 | `recoverOnStart` `async`·`env` 전환 시 `serve.ts` 반영이 Task 8로 밀림, `killProcessGroup` PID 가드 누락 | 수정: Task 4에서 `serve.ts`와 `recovery.test.ts` 함께 갱신, `pid <= 1 \|\| pid === process.pid` 가드 추가(R82, R102) | 반영 |
| 계획 1차(a139b1f) | 14 | 중간 | 호출 `timeoutMs` 기본값 누락 및 `R87` 실패 코드·읽기 전용 세션 허용 불명확 | 수정: 흐름 `600_000ms`/묶음 `300_000ms` 기본값, `repos.length === 0`만 `start_check_failed` 실패, 읽기 전용 세션 정상 진행(R87) | 반영 |
| 계획 1차(a139b1f) | 15 | 낮음 | `-c core.hooksPath=/dev/null` 위치(`worktree` 앞) 및 `--` 구분자 누락 | 수정: R90·Task 4에 정확한 git 인자 순서 명시 | 반영 |
| 계획 1차(a139b1f) | 16 | 낮음 | `Edit` CRLF/따옴표/userModified 처리 결정, `작업 10` 오타, `W1` 동기 `diff` 방지 | 수정: `Edit` 미재현을 남는 위험으로 명시, `작업 9`로 수정, W1은 `scanSession`만 사용(W1, `index.md`) | 반영 |
| 계획 1차(a139b1f) | 17 | 낮음 | `StartAnalysisRequest`의 `sessionId`·`model` 문자열 검증 미명세 | 수정: UUID·허용 모델 문자열 패턴 검증(R104) | 반영 |
| 계획 1차(a139b1f) | 18 | 낮음 | `store.test.ts` 테이블 단언과 `R83` 테스트 커버리지 보강 필요 | 수정: Task 1·3 Step 1 테스트 케이스 추가 | 반영 |
| 계획 1차(a139b1f) | 19 | 사소 | `R95` 코드 포인트 단위 통일 및 `stackFiles` 10개 절단 테스트 누락 | 수정: R95·Task 2 코드 포인트 기준 통일 및 테스트 추가 | 반영 |
| 계획 1차(a139b1f) | 20 | 사소 | `R102` `pgids_json = '[]'` 및 `duration_ms` 정수(`Math.trunc`) 누락 | 수정: R101·R102·W4에 명시 | 반영 |
| 결과 1차(9f8de7b) | 1 | 높음 | 지워진 세션 worktree에서 상대 경로가 메인 레포 기준으로 잘못 계산되고, 없는 사본이 기준 사본이 되어 임시 worktree를 못 만든다 | 수정: 등록 사본 접두사를 먼저 매칭하고 실제로 있는 사본만 기준으로 쓴다. 바깥 사본의 prune 뒤 경우는 판정 14로 넘김 | 809e1fa, 7d1c8f2 |
| 결과 1차(9f8de7b) | 2 | 높음 | 시작 복구가 재사용된 pid의 무관한 프로세스 그룹을 끌 수 있다 | 수정: 명령줄에 claude가 있을 때만 끈다(판정 13) | ad664c9 |
| 결과 1차(9f8de7b) | 3 | 중간 | 목록·폴링 API가 매번 수 MB의 스냅샷·결과 열을 파싱한다 | 수정: 목록은 대용량 열을 읽지 않는다 | a6306aa |
| 결과 1차(9f8de7b) | 4 | 중간 | 작업 폴더 밖 파일 하나로 결과가 늘 폴백이 된다 | 수정: 비교에서 빼고 개수만 경고(판정 12) | cf70f10, 7d1c8f2 |
| 결과 1차(9f8de7b) | 5 | 낮음 | 흐름 출력의 `node.path` 등 경로와 seq 존재 여부를 검사하지 않는다 | 넘김: 흐름 호출은 재시도가 없어 여기서 거부하면 실행 전체가 실패한다. 경로를 읽는 2-4 검증기가 위치 확인 때 걸러 「확인 안 됨」으로 둔다 | 2-4 |
| 결과 1차(9f8de7b) | 6 | 낮음 | 사본 안 심볼릭 링크로 사본 밖을 가리키는 수정 대상이 들어간다 | 수정: 정규화 뒤 사본 안인지 다시 확인해 버린다 | 8c763b0, b3b587a |
| 결과 1차(9f8de7b) | 7 | 낮음 | 마지막 상태 쓰기가 실패하면 행이 진행 중으로 남는다 | 수정: 한 번 더 실패로 기록한다 | f5fc92a |
| 결과 1차(9f8de7b) | 8 | 낮음 | `status --porcelain` 출력이 상한을 넘으면 git 상태 전체가 비어 틀린 상태가 기록된다 | 수정: 커밋·브랜치는 두고 dirty로 본다 | f78d35c |
| 결과 1차(9f8de7b) | 9 | 낮음 | 서브모듈·분리 git dir의 worktree 등록을 복구가 정리하지 못한다 | 넘김: 임시 worktree는 등록된 사본에서만 만들고, 잠긴 항목은 판정 6의 이중 force로 지운다. 서브모듈 레포 지원은 2-6에서 본다 | 2-6 |
| 결과 1차(9f8de7b) | 10 | 낮음 | `503 server_stopping`이 오류 표에 없다 | 수정: 판정 15로 문서에 더함 | 문서 |
| 결과 1차(9f8de7b) | 11 | 사소 | 대문자 UUID가 404가 된다 | 수정: 소문자로 바꿔 찾는다 | ef4e77e |
| 결과 1차(9f8de7b) | 12 | 사소 | 내부 예외가 `process_exit`로 기록되어 분석기 종료와 구별되지 않는다 | 반박: 판정 7에서 정했다. 실패 상세(`failureDetail`)에 원인이 남는다 | - |
| 결과 1차(9f8de7b) | 13 | 사소 | 매칭 안 된 수정이 있어 폴백이 정해졌는데도 임시 worktree를 만들었다 지운다 | 수정 | c233a4a |
| 결과 1차(9f8de7b) | 14 | 테스트 | 흐름 호출 불일치·묶음 시간 초과의 재시도 없음이 실행기 수준에서 검증되지 않았다 | 수정: 테스트 추가 | ac372d2 |

## 검토 게이트 (Human Gate)

- [x] AI 제안이 PRD 요구사항과 일치하는가?
- [x] 다음 스테이지 진행에 필요한 결정이 모두 내려졌는가?
- [x] 산출물이 명확하게 정의되었는가?

### 승인 결과

#### 계획 승인 (2026-12-15, 오너)

오너는 채팅으로 「추천안대로 가자」라고 답했고, 추천안이 없던 구현 방식은 질문에 「서브에이전트 방식」으로 답했다.

| # | 답변 |
|---|------|
| 1 | Build Spec과 구현 계획(작업 1~9): 승인. Build Spec의 상태를 `READY`로 바꾼다 |
| 2 | 구현 방식: 작업마다 새 서브에이전트가 구현하고 리뷰어가 확인하는 방식(subagent-driven) |
| 3 | 「정해야 할 것」 1~6: 추천대로 승인(다른 답 없음). 3번의 기본값은 2-3을 마칠 때 실제 세션으로 실측해 결과 검토에서 확정한다 |
| 4 | Build Spec §7 편차 1·2(셸 명령 언급 파일 제외, 완료 상태 `completed`): 「정해야 할 것」 1·6과 함께 승인 |

#### 결과 승인 (2026-12-16, 오너)

오너는 채팅으로 「승인, 머지해」라고 답했다.

| # | 답변 |
|---|------|
| 1 | 2-3 결과(PR #19): 승인하고 머지한다 |
| 2 | 「구현 중 판정」 1~18과 구현 중 고친 규칙(R83, R87, R98, R102, R104, 2-2 R65 계약 확장): 받아들인다 |
| 3 | 「정해야 할 것」 3의 기본값(묶음 100, 동시 2, 64000, 10분/5분, 모델은 CLI 기본값): 판정 18대로 확정 |
| 4 | 넘긴 항목(흐름 출력 경로 검증은 2-4, 서브모듈 worktree 정리와 prune 뒤 바깥 사본 연결은 2-6): 그대로 넘긴다 |

> 2-6 계약 확장: `model` 없는 시작은 저장된 설정값을 쓰고, `expectedCalls`, `flowCount`, `stoppedPhase`, 예상만 읽는 경로를 더했으며, 지워진 바깥 사본을 `repo_key`로 잇는다(판정 14의 「prune 뒤에는 잇지 못함」을 고침)([2-6](2-6-session-list.md), [Build Spec §7 편차 3](2-6-session-list/index.md)).

> 2-10 계약 확장: 호출의 시간 제한을 흐름 30분, 묶음 15분으로 늘리고 묶음은 시간이 넘어도 한 번 다시 부른다. 묶음 하나가 형식에 맞지 않아도 나머지는 마친다. API 오류는 형식 오류(R83)로 보지 않는다. 마친 호출의 결과를 저장해 멈춘 분석을 이어서 할 수 있다([2-10](2-10-trial-follow-ups.md), [규칙 R298~R316, R328](2-10-trial-follow-ups/business-rules.md)).

> 2-11 계약 확장: 흐름 호출의 지시에 이름 없는 필터를 적는 방법을 더하고 `ANALYZER_VERSION`을 `2.11.0-v1`로 올렸다([2-11](2-11-unnamed-filters.md), [규칙 R339](2-11-unnamed-filters/business-rules.md)).

> 2-14 계약 확장: 한 번에 하나만 실행하는 규칙(R99)은 코드 설명을 쓰는 작업도 센다. 분석이 끝나면 설명 작업이 그 자리를 이어받는다([2-14](2-14-code-explanations.md), [규칙 R465~R470](2-14-code-explanations/business-rules.md)).

## 진행 기록

- 2026-12-14 스테이지 시작, 스테이지 문서와 초안 PR #19 (2406d2e) / 다음: 계획 중 실험 및 Build Spec
- 2026-12-14 계획 중 실험(CLI 인증 실패·SDK 오류 코드·출력 토큰 env) 및 Build Spec·구현 계획(작업 1~9) 초안 작성 (a139b1f) / 다음: 계획 독립 리뷰
- 2026-12-15 계획 독립 리뷰 지적 20건 반영, 계획 검토 요청 / 다음: 오너 계획 승인
- 2026-12-15 계획 승인(추천안대로, 서브에이전트 방식), Build Spec READY (ca28b94) / 다음: 작업 1 구현
- 2026-12-15 작업 1~8 구현(서브에이전트, 작업마다 리뷰 통과) (c935e01, 9891110, 3f6b0b9, e201201, 46198c6, 3c5d424, 1282a76, 70622a9) / 다음: 작업 9
- 2026-12-15 작업 9 Step 1~2 종단 간 테스트·번들 검사 (795ec05), 브랜치 전체 리뷰 Important 3건·Minor 2건 수정 (b4c83ed..cc0c9ca), 재리뷰 통과, sh scripts/check 479 통과 / 다음: 실제 세션 실측(작업 9 Step 3)
- 2026-12-15 첫 실제 실행(임시 데이터 폴더, 개인 레포 세션 1개): 흐름 호출이 `process_exit`로 실패. Claude Code 2.1.330이 `--json-schema`의 `$schema`(draft 2020-12)를 받지 않음 / 다음: 생성 JSON Schema에서 `$schema`를 빼고 실측 재시도
- 2026-12-15 `$schema` 제거 (9f8de7b) 뒤 재실측은 헤드리스 claude 로그인 기한 만료로 `auth_failed`(분류는 정확), 결과 전 독립 리뷰(opus) 지적 14건 가운데 수정 11건·넘김 2건·반박 1건 (809e1fa..b3b587a), 재리뷰 통과, sh scripts/check 492 통과 / 다음: 오너 재로그인 뒤 실측
- 2026-12-15 오너 재로그인 뒤 실측 1(작업 137개, 3회, 95초, 완료, 흐름 0개: 문서만 고친 세션) / 다음: 코드를 고친 세션으로 실측
- 2026-12-15 실측 2(작업 806개, 10회, 오너 확인 뒤 실행, 638초, 완료): 지시 0개로 흐름 0개, 지워진 `.claude/worktrees` 매칭 오류 발견 → 수정(a17ae7a, e443037), 재리뷰 통과(sonnet) / 다음: 작은 세션으로 실측
- 2026-12-15 실측 3 첫 시도는 오너 계정 5시간 한도로 `usage_limit`(분류 정확), 한도가 풀린 뒤 다시 실행해 완료(작업 31개, 2회, 105초, 흐름 1개, 단계 7, 매핑 31/31, 노드 줄 범위 7/7 일치) / 다음: 결과 검토 요청
- 2026-12-15 결과 검토 요청: sh scripts/check 504 통과, PR 검토 준비, STATUS AI_PROPOSED
- 2026-12-16 결과 승인(오너, 「승인, 머지해」) / 다음: PR #19 머지
