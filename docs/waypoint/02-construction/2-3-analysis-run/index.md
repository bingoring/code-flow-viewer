---
build-spec: 2-3-analysis-run
stage: 02-construction/2-3-analysis-run
status: IMPLEMENTED
depth: standard
updated: 2026-12-15
---

# Build Spec: 2-3 Analysis Run

> 스테이지 문서: [../2-3-analysis-run.md](../2-3-analysis-run.md). 구현 계획: [plan.md](plan.md).
>
> 이 Build Spec은 architecture §3.2(시작 복구), §4.1~§4.5, §6, §7과 domain-model §4, §6~§9, §11을 2-3의 범위에서 바로 구현할 수 있는 수준으로 구체화한다. 규칙 번호는 2-2의 R41~R81에 이어 R82부터 쓴다.

## §0. 개요와 범위

- **목표:** 등록된 작업 폴더의 세션 하나를 골라 분석을 요청하면, 코드 사본·임시 worktree를 준비하고 분석기 입력 파일을 만들어 헤드리스 `claude -p`를 흐름 호출 1회 + 작업 묶음 호출 N회로 나눠 부른 뒤, 결과를 Zod 4 검증·합치기·완전성 검사해 `analysis_runs` 표에 저장한다. 실행 취소, 서버 시작 복구, 인증 실패·사용량 한도 구별, 2-1·2-2에서 넘긴 선결 수정을 포함한다.
- **SoT:** architecture §3.2, §4.1~§4.5, §6, §7, §12. prd §3.2, §6.3, §7.3, §10, §11, §12. domain-model §1, §4, §6.1~§6.2, §7.1~§7.5, §8, §9, §11, §12. 2-1 스테이지 문서(기한이 있는 미룬 항목: 2-3 전). 2-2 스테이지 문서(구현 중 판정 6·14, 다음 스테이지에 넘기는 것).
- **규모와 제약:** 오너 혼자 쓰는 macOS. 한 번에 하나의 분석 실행만 돈다(동시 실행 시 409). 작업이 1,500개 이상인 큰 세션에서도 출력 한도에 걸리지 않게 묶음 크기(기본 100)로 나눠 동시성 제한(기본 2)으로 호출한다. 호출별 기본 시간 제한은 흐름 호출 `600_000ms`(10분), 작업 묶음 호출 `300_000ms`(5분)다(테스트용 주입 옵션 제공). 검증(`확인됨`/`확인 안 됨`)과 서비스 지도 합치기는 2-4, 진행 화면(SSE 포함)·세션 목록 화면은 2-5·2-6에서 만든다.
- **깊이 티어:** `standard`. `domain-entities`, `business-rules`, `business-logic-model`을 쓴다. 2-3은 HTTP API까지만 만들고 화면이 없으므로 `frontend-components`는 N/A다.

### 계획 중에 확인한 것 (실험, 2026-12-14, Claude Code CLI 2.1.330, Agent SDK 0.3.337 타입 정의)

1. **CLI 인증 실패 출력 형태 (직접 실행 확인):** 임시 격리 HOME에서 ① `--bare` + 로그인 없음, ② `ANTHROPIC_API_KEY="sk-ant-invalid-test"`(비로그인)로 `claude -p --restricted --safe-mode --strict-mcp-config --tools Read,Grep,Glob --no-session-persistence --output-format stream-json --verbose --json-schema ...`를 실행했다.
   - `system/init`이 정상 출력된 뒤, `assistant` 메시지에 `"error": "authentication_failed"`, `"is_api_error_message": true`,(API 키 오류 시 `"api_error_status": 401`), `content[0].text`에 `"Not logged in · Please run /login"` 또는 `"Invalid API key · Fix external API key"`가 온다.
   - 이어서 `result` 메시지에 `"subtype": "success"`, **`"is_error": true`**, `"terminal_reason": "api_error"`, `"result": "<위 문구>"`가 오고 종료 코드 1로 끝난다.
   - 기존 `runClaude.ts`는 `subtype === "success"`이지만 `is_error === true`인 경우를 모두 `schema_mismatch`로 분류하므로, 2-3에서 `assistant.error`와 `result.is_error`·`api_error_status`·`startup_failure_reason`을 보아 `auth_failed`와 `usage_limit`를 분리해야 한다(R83).
2. **SDK 타입 정의에서 확인한 오류 코드 (`node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts` 직접 확인):**
   - `SDKAssistantMessageError`: `'authentication_failed' | 'oauth_org_not_allowed' | 'account_on_hold' | 'verification_required' | 'cloud_credential_error' | 'rate_limit' | 'billing_error' | 'overloaded' | 'invalid_request' | 'model_not_found' | 'server_error' | 'unknown' | 'max_output_tokens'`
   - `SDKRateLimitEvent`: `type: 'rate_limit_event'`, `rate_limit_info.status: 'allowed' | 'allowed_warning' | 'rejected'` (및 `overageStatus: 'rejected'`)
   - `SDKResultError`: `startup_failure_reason` (`'org_signin_ended' | 'gateway_signin_required' | 'gateway_access_denied' | 'consumer_terms_review_in_terminal' | 'consumer_terms_accept_on_web'` 등), `terminal_reason` (`'blocking_limit' | 'rapid_refill_breaker' | 'budget_exhausted'` 등)
3. **출력 토큰 상한 환경 변수 (`CLAUDE_CODE_MAX_OUTPUT_TOKENS`):** 공식 문서·커뮤니티 레퍼런스 조회로 Claude Code의 기본 요청당 출력 토큰 상한이 `CLAUDE_CODE_MAX_OUTPUT_TOKENS` 환경 변수(예: `"64000"`)로 조정됨을 확인했다. `AnalyzerCall`에 `maxOutputTokens?: number` 옵션을 두고 허용 목록(2-1 R4) 위에 이 변수만 예외로 전달한다.

### 2-3이 다루는 architecture 조항과 넘기는 조항

| 조항 | 2-3 | 넘김 |
|---|---|---|
| §3.2 시작할 때의 복구(미완료 분석 실행, 자식 프로세스 그룹, `worktrees/`와 `prune`) | 전부(R102) | |
| §4.1 `addDirs`, `model`, 동시 호출 수, 프로세스 그룹 id 기록, CLI 경로·버전 기록, 출력 한도 환경 변수 | 전부(R83, R92, R97, R102) | 모델 선택 UI는 2-6 |
| §4.2 분석기 입력 파일, 흐름 호출 1회 + 작업 묶음 호출 N회, 합치기·완전성 검사·재시도 | 전부(R92~R98) | |
| §4.3 출력 스키마의 원본(Zod 4) — CLI용과 서버 검증(40자 자르기) 두 변형 | 전부(R95) | |
| §4.4 코드 준비(사본 정하기, 수정 비교, 임시 worktree, 지금 코드 폴백, 경고, worktree 정리) | 전부(R87~R91) | 이후 코드 보기·「코드 바뀜」 비교는 2-4·2-5 |
| §4.5 실패 이유 구별(`auth_failed`, `usage_limit`, `incomplete_output`, `server_restart`), 시작 전 예상, 이어서 하기 없음 | 전부(R83, R97, R99, R100) | 진행 화면 표시는 2-6 |
| §6 저장소(마이그레이션 3: `analysis_runs`, 세션 스냅숏·분석기 출력 저장) | `analysis_runs` 표(R101) | 지도 노드·연결·흐름·디버깅 경로 표는 2-4 |
| §7 git 호출 규칙(임시 worktree 생성 `--detach`, 훅·LFS 끄기, 제거·prune) | 전부(R89~R91) | |
| §8 SSE 진행 알림 | | 2-6(진행 화면과 함께 연결) |

### 2-1 · 2-2에서 넘긴 항목의 배정

| 출처 | 항목 | 2-3 처리 |
|---|---|---|
| 2-1 리뷰 6 · 2-2 이월 | `runClaude.ts`의 `node:readline`을 바이트 `\n` 줄 읽기와 줄 길이 상한으로 교체(`U+2028`/`U+2029` 방지 + 300MB 줄 메모리 폭발 방지) | R82 |
| 2-1 기한 미룸 | `onProgress` 콜백 예외 가드, `claude --version`의 SIGKILL 승격·프로세스 그룹 종료 | R82 |
| 2-1 Build Spec §0 | `AnalyzerCall` 출력 한도 환경 변수(`CLAUDE_CODE_MAX_OUTPUT_TOKENS`)와 R4 예외 명시 | R83 |
| 2-2 판정 14 | `R71` 열린 규칙 문제: 앞선 작업의 결과 시각이 없을 때 기준점 창 시작 `Math.max(prev.doneAt, op.at)` | R84 |
| 2-2 넘김 | `identifyRepoAt` 반환 경로(`topLevel`)를 `realPathOrSelf`로 정규화 및 없는 경로 조상 탐색 | R85 |
| 2-2 넘김 | 같은 `sessionId`가 여러 프로젝트 폴더에 있을 때 선택 규칙 고정(목록·분석 공유) | R86 |
| 2-2 넘김 | `Edit` 재생의 따옴표 정규화·CRLF·`userModified` 미재현 | **남는 위험으로 유지:** 실제 파일과 달라지면 R89가 안전하게 `current_fallback`으로 처리 |
| 2-2 판정 6 · 넘김 | `readSession`을 서버 경로에 연결할 때 동기 `diff` 영향(HTTP 요청 W1은 `scanSession`만 사용) 및 `server.mjs`의 `diff` 번들링 재확인 | W1 + 작업 9 검증 |

### 의존성

새 npm 의존성을 추가하지 않는다. 기존 런타임 의존성(`zod@4.6.7`, `fastify@5.12.8`, `diff@9.0.0`, `node:sqlite`)을 그대로 쓴다.

## §1. 분해 (Decomposition)

| 단위 | 파일 | 책임 | 의존 |
|---|---|---|---|
| 선결 이월 수정 | `src/server/analyzer/runClaude.ts`, `claudeBinary.ts`, `src/server/sessions/fileEdits.ts`, `readSession.ts`, `listSessions.ts`, `src/server/repos/repoKey.ts` | 줄 읽기·길이 상한·`onProgress` 가드·`auth_failed`/`usage_limit`·출력 한도 env, `--version` 그룹 종료, R71 창 수정, full `tool_result` 수집 옵션, `identifyRepoAt` 정규화, 중복 세션 선택 | `env`, `paths` |
| 출력 스키마·API 타입 | `src/shared/analyzerSchema.ts`, `src/shared/api.ts` | Zod 4 `flows`/`activities` 스키마, CLI용 JSON Schema 변환, 40자/80자/10개 자르기 검증기, 분석 API 타입 | `zod` |
| git 쓰기/상태 호출 | `src/server/git/git.ts`, `src/server/analysis/worktree.ts` | 임시 worktree 생성(`--detach`, 훅/LFS 끄기)·제거·`prune`, 레포 커밋/브랜치/`dirty` 읽기 | `runGit`, `env` |
| 코드 준비 | `src/server/analysis/prepareCode.ts` | 사본 정하기(R87), 수정 비교(R88), 임시 worktree 시도·폴백(R89), `CodeState`(R90), 최종 `outsideAddDirs` | `repoKey`, `worktree`, `readSession` |
| 분석기 입력·프롬프트 | `src/server/analysis/inputs.ts`, `src/server/analysis/prompts.ts` | `runs/<id>/` 입력 파일 쓰기(원문 `tool_result` 및 `cwd` 포함), 흐름 호출/작업 묶음 호출 프롬프트 | `shared/analyzerSchema` |
| 나눠 부르기·합치기 | `src/server/analysis/merge.ts`, `src/server/analysis/runner.ts` | 흐름 호출 1회, 작업 묶음 호출 N회(동시성·1회 재시도), 완전성/DAG 검사, 셸 수정 보완, 실행 수명주기·취소·대기 | `runClaude`, `prepareCode`, `inputs`, `store` |
| 저장소·복구 | `src/server/store/migrations.ts`(마이그레이션 3), `src/server/store/analysisStore.ts`, `src/server/lifecycle/recovery.ts` | `analysis_runs` 표 CRUD, 활성 pgid 추적, 시작 시 미완료 실행 실패 처리·pgid 종료·`worktrees/` 정리 | `db`, `worktree` |
| HTTP 라우트·서버 조립 | `src/server/http/analysisRoutes.ts`, `src/server/http/app.ts`, `src/server/serve.ts` | 분석 시작(예상/확인 포함)·목록·조회·취소 API, `SessionIndex` 공유, `busy` 상태 연동, 서버 종료 시 취소·대기 | `runner`, `workspaceRoutes` |

## §2. 아티팩트 인덱스 (Manifest)

| 아티팩트 | 상태 | 링크 / N/A 사유 |
|---|---|---|
| domain-entities | ✅ | [domain-entities.md](domain-entities.md) |
| business-rules | ✅ | [business-rules.md](business-rules.md) |
| business-logic-model | ✅ | [business-logic-model.md](business-logic-model.md) |
| frontend-components | N/A | 2-3은 서버·API 스테이지로 화면이 없다. 진행 화면과 세션 목록은 2-5·2-6에서 다룬다 |

## §3. 미해결 질문 (Open Questions)

없다. 오너 확인이 필요한 판단은 스테이지 문서의 「정해야 할 것」에 모았고, 계획 승인과 함께 답을 받는다.

## §4. 구현 체크리스트

구현 단위는 [plan.md](plan.md)의 작업 1~9다. 작업을 마칠 때마다 여기에 표시한다.

- [x] 작업 1: 2-1·2-2 선결 이월 수정 (`runClaude`, `claudeBinary`, `fileEdits`, `readSession`, `repoKey`, `listSessions`)
- [x] 작업 2: Zod 4 분석기 스키마, 40자/80자 자르기 검증, API 타입 확장
- [x] 작업 3: 마이그레이션 3 (`analysis_runs`)과 분석 실행 저장소
- [x] 작업 4: git 상태 조회, 임시 worktree 관리, 시작 복구 확장
- [x] 작업 5: 코드 준비 (`prepareCode`) — 사본 정하기, 수정 비교, 임시 worktree, 폴백
- [x] 작업 6: 분석기 입력 파일 생성기, 프롬프트, 합치기·완전성·DAG 검사기
- [x] 작업 7: 분석 실행 오케스트레이터 (`AnalysisRunner`) — 나눠 부르기, 재시도, 취소, 동시성 제어
- [x] 작업 8: HTTP 분석 API 라우트와 서버 조립(`serve.ts` `SessionIndex` 공유·`busy`·`stop`·복구 연결)
- [x] 작업 9: 통합 테스트, 전체 검사(`scripts/check`), 실제 세션 1회 이상 측정 및 문서 정리

## §5. 검증 계획

- [x] `sh scripts/check`가 통과한다(타입 검사, `vitest run`, `build`로 묶인 `server.mjs`에 `diff`와 새 모듈 포함 확인, `claude plugin validate`).
- [x] PR 브랜치에 base merge 커밋이 없다: `git log --merges origin/main..HEAD`가 비어 있다.
- [x] 단위·통합 테스트: R82~R105의 규칙마다 plan.md의 테스트가 있다. 자동 테스트는 `makeTestHome()`/`scratch()`, `examples/shop` 임시 git 레포, 가짜 `claude`만 쓰며 진짜 `~/.claude`나 진짜 `claude`를 부르지 않는다(R105).
- [x] 스테이지 마무리 실측(오너/실행 환경): 실제 로컬 세션 1개 이상으로 시간·사용량·묶음 크기(100)·동시 호출 수(2)·모델 기본값을 측정하고 집계 수치만 스테이지 문서에 적는다(내용·경로·세션 ID 비공개).

## §6. NFR · 성능

- `runClaude.ts` stdout 버퍼는 줄당 `64 MiB` 상한으로 제한해 개행 없는 대용량 출력으로 RSS가 폭증하지 않게 한다(R82).
- 작업 묶음 호출은 `batchSize = 100`, `concurrency = 2`를 기본값으로 하여(2026-12-15 실측 3회로 확정, 스테이지 문서 판정 18) 응답 1회의 출력 한도 초과와 오너 구독 사용량 급증을 막는다.
- 분석기 입력(`activities-full.jsonl`, `file-edits.json` 등)은 프롬프트에 인라인하지 않고 `runs/<runId>/` 파일로 주어 큰 세션도 `Read`/`Grep`으로 필요한 부분만 읽게 한다.
- 분석 실행은 서버당 한 번에 1건만 실행한다(409 `analysis_running`). `POST /api/workspaces/:id/analyses` 요청 핸들러에서는 동기 `diff` 계산을 하지 않는다.

## §7. 편차 로그 (Deviations)

1. **R72(`shellMentionAfterLastEdit`)의 사본 판단 활용:** architecture §4.4 2번은 "셸 명령으로만 고친 파일은 수정 뒤 내용을 모르므로 판단에서 뺀다"고만 적었으나, 2-2에서 추가한 `shellMentionAfterLastEdit === true`인 파일(도구 수정 뒤 셸 명령이 같은 파일 이름을 언급한 경우)도 사본과 다를 수 있으므로 사본 일치 판단 대상에서 제외하고 경고만 남긴다(스테이지 문서 「정해야 할 것」 1번).
2. **`AnalysisRun.status`의 2-3 범위 값:** domain-model §8은 `대기, 세션 읽는 중, 분석 중, 검증 중, 끝남, 실패, 취소`를 정의한다. 2-3은 검증기(2-4) 전 단계이므로 상태는 `queued`, `reading_session`, `preparing_code`, `analyzing`, `completed`, `failed`, `cancelled`를 쓰며, 2-4가 붙을 때 `verifying` 전이를 추가한다.
3. **`AnalyzerCall.maxOutputTokens`에 대한 R4 예외:** 2-1 Build Spec §0이 예고한 대로, `AnalyzerCall`이 `maxOutputTokens`를 지정하면 2-1 R4의 환경 변수 허용 목록 위에 `CLAUDE_CODE_MAX_OUTPUT_TOKENS`만 예외로 전달한다.
4. **구현 중 고친 규칙 (R83, R98):** R83은 `system/init` 없는 성공 모양 결과를 `start_check_failed`로 두고, 오류 없는 `assistant` 메시지가 오면 앞선 오류 신호를 지운다. R98은 사본 밖 절대 경로·레포 뿌리·다른 사본 안 경로인 수정 대상을 실패 없이 버린다. 근거는 스테이지 문서 「구현 중 판정」 2~5.
5. **CLI용 JSON Schema의 `$schema` 제거:** Claude Code 2.1.330이 draft 2020-12 `$schema`가 든 `--json-schema`를 거부해, `FLOW_CALL_JSON_SCHEMA`·`ACTIVITY_BATCH_JSON_SCHEMA`에서 이 항목을 뺀다(「구현 중 판정」 11).
6. **2-2 계약 확장(R65)과 지워진 `.claude/worktrees` 매칭:** 실측에서 찾은 두 결함을 고치며 2-2 R65와 2-3 R87의 글을 넓혔다(「구현 중 판정」 16·17).
