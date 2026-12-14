---
artifact: business-rules
build-spec: 2-3-analysis-run
status: DRAFT
updated: 2026-12-14
---

# Business Rules: 2-3 Analysis Run

> 규칙 번호는 2-2의 R41~R81에 이어 R82부터 쓴다. 2-1·2-2 규칙은 「2-1 R30」, 「2-2 R71」처럼 적는다.
> 사용자에게 보이는 문구는 한국어로, 코드 주석과 로그 문자열은 영어로 쓴다.

## 1. 규칙 표

### 1.1 2-1 · 2-2 선결 이월 항목

| ID | 규칙 | 적용 대상 | 위반 시 동작 | 근거 |
|---|---|---|---|---|
| R82 | `runClaude`의 표준 출력 읽기는 `node:readline` 대신 바이트 `\n` 기준으로 줄을 나눈다(`U+2028`·`U+2029`로 줄이 끊기지 않는다). 한 줄이 `maxLineBytes`(기본 64MiB)를 넘으면 다음 `\n`까지 버리고 계속 읽는다. `onProgress` 콜백은 `try/catch`로 감싸 콜백 예외가 분석 실행을 깨뜨리지 않게 한다. `claudeVersion`은 `detached: true`로 띄우고 취소·시간 초과 시 `killGroup`(SIGTERM → 3초 뒤 SIGKILL)으로 프로세스 그룹을 끝낸다 | `runClaude`, `claudeVersion` | 해당 없음 | 2-1 리뷰 6 · 기한 미룸, 2-2 넘김 |
| R83 | `runClaude`의 실패 분류 확장: ① `timeout`, `cancelled`, `start_check_failed`를 먼저 본다. ② `assistant`/`api_retry`의 `error`가 `'authentication_failed' \| 'oauth_org_not_allowed' \| 'account_on_hold' \| 'verification_required' \| 'cloud_credential_error'`이거나, `result.startup_failure_reason`이 `'org_signin_ended' \| 'gateway_signin_required' \| 'gateway_access_denied' \| 'consumer_terms_review_in_terminal' \| 'consumer_terms_accept_on_web'`이거나, `result.is_error`가 참이고 `api_error_status === 401` 또는 인증 실패 문구(`not logged in`, `please run /login`, `invalid api key`)면 `auth_failed`다. ③ `assistant`/`api_retry`의 `error`가 `'rate_limit' \| 'billing_error'`이거나, `rate_limit_event`의 `rate_limit_info.status === 'rejected'` 또는 `overageStatus === 'rejected'`인 채 오류로 끝났거나, `result.is_error`가 참이고 `api_error_status === 429` 또는 `terminal_reason`이 `'blocking_limit' \| 'rapid_refill_breaker' \| 'budget_exhausted'`이거나 한도 문구(`rate limit`, `usage limit`, `quota exceeded`)면 `usage_limit`다. ④ `result`가 있으나 성공 조건에 맞지 않으면 `schema_mismatch`, ⑤ `result` 없이 종료 시 ②·③ 신호를 이미 봤으면 그 코드, 아니면 `process_exit`다. `AnalyzerCall.maxOutputTokens`가 주어지면 2-1 R4 허용 목록 위에 `CLAUDE_CODE_MAX_OUTPUT_TOKENS`만 예외로 더한다 | `runClaude` | 해당 없음 | architecture §4.1, §4.5, 계획 중 확인 1~3 |
| R84 | `2-2 R71` 열린 규칙 문제 수정: `buildFileEdits`의 기준점 창 시작은 `prev === null ? -Infinity : (prev.result === "missing" \|\| !prev.timedResult) ? Math.max(prev.doneAt, op.at) : prev.doneAt`다. 앞 작업의 결과 시각이 없을 때 뒤 작업이 먼저 호출되었어도 `prev.doneAt` 이전의 백업이 앞 수정을 덮지 않는다 | `buildFileEdits` | 해당 없음 | 2-2 판정 14 |
| R85 | `identifyRepoAt`은 `git rev-parse --show-toplevel` 결과를 `realPathOrSelf`로 정규화해 반환한다 | `identifyRepoAt` | 해당 없음 | 2-2 넘김 |
| R86 | 같은 `sessionId`의 세션 파일이 여러 프로젝트 폴더에 있으면, `endedAt`이 가장 늦은 것, 같으면 파일 `mtimeMs`가 큰 것, 같으면 파일 경로가 사전순으로 앞선 것 하나를 고른다. `listSessions`의 중복 제거와 분석 시작 시 세션 파일 조회가 같은 규칙을 쓴다 | `listSessions`, 세션 해석기 | 해당 없음 | 2-2 남는 위험 · 넘김 |

### 1.2 코드 준비 (`architecture §4.4`)

| ID | 규칙 | 적용 대상 | 위반 시 동작 | 근거 |
|---|---|---|---|---|
| R87 | 사본 정하기: 세션의 `cwds`와 `FileEdit` 경로에 `identifyRepoAt`을 적용해 작업 폴더의 등록 레포와 맞춘다. 세션이 작업한 레포(수정한 파일이 있거나 세션 `cwds`가 그 사본 안인 레포)는 세션이 가장 많이/마지막으로 가리킨 사본을, 나머지 레포는 `defaultCopyPath`를 쓴다. 등록된 사본 목록에 없는 작업 폴더 밖 worktree(이미 등록됐으나 `repo_copies`에 없는 경우 등)도 `identifyRepoAt` 결과 키가 등록 레포와 일치하면 사본으로 인정하고 `--add-dir`에 넣는다 | `prepareCode` | 등록 레포를 하나도 찾지 못하거나 세션 파일을 읽지 못하면 실패 처리 | architecture §4.4 1번, domain-model §3 |
| R88 | 수정 일치 판단: `FileEdit` 중 `after.state === "known"`이고 `!shellMentionAfterLastEdit`인 파일마다 사본의 현재 작업 트리 파일을 읽어 비교한다(`after.text === null`이면 사본에 파일이 없어야 일치). `after.state === "unknown"`(셸 수정 포함)이거나 `shellMentionAfterLastEdit`가 참인 파일은 `skippedEditFiles`에 적고 판단에서 뺀다 | `prepareCode` | 일치하지 않거나 읽지 못하면 불일치 목록에 넣는다 | architecture §4.4 2번, 2-2 R72 |
| R89 | 임시 worktree 시도 및 폴백: 불일치가 하나라도 있으면 수정 파일이 속한 레포(들)에서 `summary.branches`의 마지막 비어 있지 않은 브랜치가 `refs/heads/<branch>`로 존재하는지 확인한다. 존재하면 `~/.code-flow-viewer/worktrees/<runId>-<idx>`에 `git worktree add --detach`로 임시 worktree를 만들고 R88을 다시 확인한다. 임시 worktree에서 모두 일치하면 `codeBasis = "temp_worktree"`와 경고(임시 worktree 사용)를 남긴다. 여전히 일치하지 않거나 브랜치가 없으면 임시 worktree를 즉시 지우고 원래 사본으로 돌아가 `codeBasis = "current_fallback"`으로 진행하며 경고(`세션의 수정이 이 코드에 없음` + 빠진 파일 목록)를 남긴다 | `prepareCode` | 분석을 멈추지 않고 폴백으로 진행(단, worktree 생성 실패 자체는 폴백 사유에 포함하고 계속 진행) | architecture §4.4 3~5번 |
| R90 | git 쓰기·상태 호출: `worktree add`/`remove`/`prune`은 셸 없이 인자 배열로 `git`을 부르고, 2-1 R4 허용 목록 환경 변수에 `GIT_TERMINAL_PROMPT=0`, `LC_ALL=C`, `GIT_LFS_SKIP_SMUDGE=1`을 더하며 `worktree add`에는 `-c core.hooksPath=/dev/null`을 붙인다. `CodeState`의 각 레포마다 `rev-parse HEAD`, `symbolic-ref --quiet --short HEAD`, `status --porcelain`(`--no-optional-locks`)으로 `commit`, `branch`, `dirty`를 채운다 | `worktree.ts`, `prepareCode` | git 호출 시간 제한(기본 30초). 생성 실패 시 해당 레포는 폴백으로 넘긴다 | architecture §7 |
| R91 | 임시 worktree 정리: 실행이 성공·실패·취소 어느 쪽으로 끝나든 `finally`에서 그 실행이 만든 모든 임시 worktree를 `git worktree remove --force`로 지우고(실패 시 폴더 강제 삭제), 해당 레포에서 `git worktree prune`을 실행한다 | `AnalysisRunner` | 지우지 못한 경우 로그 한 줄을 남기고 다음 서버 시작 복구(R102)에서 정리한다 | architecture §3.2, §4.4 6번 |

### 1.3 분석기 입력과 스키마 (`architecture §4.1~§4.3`)

| ID | 규칙 | 적용 대상 | 위반 시 동작 | 근거 |
|---|---|---|---|---|
| R92 | 실행 폴더 `~/.code-flow-viewer/runs/<runId>/`는 `0700`으로 생성하고, 실행 완료·실패·취소 시 `finally`에서 삭제한다. 분석기 `cwd`는 작업 폴더 `root`이고, `--add-dir`에는 `runs/<runId>`와 작업 폴더 `root` 밖에 있는 사본 경로만 넣는다. 데이터 폴더 루트(`~/.code-flow-viewer`)는 절대 `--add-dir`에 넣지 않는다 | `inputs.ts`, `AnalysisRunner` | 해당 없음 | architecture §4.1, §4.2 |
| R93 | 입력 파일은 `repos.json`, `instructions.json`, `activities-summary.jsonl`, `activities-full.jsonl`, `file-edits.json`을 흐름 호출 전에 쓰고, 묶음 호출 전에 `flows-summary.json`과 `batch-<k>.json`을 쓴다. `activities-full.jsonl`의 `input`은 원문을 남기되 파일 전체를 프롬프트에 넣지 않는다 | `inputs.ts` | 해당 없음 | architecture §4.2 |
| R94 | `ANALYZER_VERSION` 상수(예: `"2.3.0-v1"`)를 정의하고 실행마다 저장한다. 흐름 호출 프롬프트와 작업 묶음 호출 프롬프트는 읽기 전용 도구(`Read`, `Grep`, `Glob`)로 사본 표(`repos.json`)의 경로만 읽고 `StructuredOutput`으로 답하도록 지시한다 | `prompts.ts` | 해당 없음 | domain-model §8 |
| R95 | Zod 4 스키마(`src/shared/analyzerSchema.ts`): CLI용 `z.toJSONSchema()` 생성 스키마에는 문자열 길이(`.max`)와 배열 `.max` 제한을 빼고 설명만 둔다. 서버 검증에서는 초과 문자열을 코드 포인트 기준으로 자르고(`40`자: `title`, `node.name`, `group.name`, `inputs[]`, `outputs[]`, `symptom.source`, `symptom.errorType`, `causes[].name`, `activity.summary`; `80`자: `symptom.message`; `10`개: `stackFiles`), `truncatedFields`에 기록한다 | `analyzerSchema.ts` | Zod 구조 불일치는 `schema_mismatch`, 길이 초과는 자르기 | architecture §4.3, domain-model §1 5번 |

### 1.4 나눠 부르기, 합치기, 셸 수정 보완 (`architecture §4.2`, `§4.5`)

| ID | 규칙 | 적용 대상 | 위반 시 동작 | 근거 |
|---|---|---|---|---|
| R96 | 흐름 호출 결과 검증(`validateFlowOutput`): ① 모든 `step.ref`가 흐름 호출 출력 전체(`flows` 간 포함)에서 고유해야 한다. ② 모든 `node.repo`, `evidence[].repo`, `stackFiles[].repo`, `causes[].line.repo`는 사본 표의 `repoKey`이거나 `copyPath`(정규화 후)여야 하며 `repoKey`로 정규화한다. ③ `links`, `entries`, `debug.errorStep`, `debug.causes[].step`은 같은 흐름의 존재하는 `step.ref`를, `child.groupRef`는 같은 흐름의 `group` 단계를 가리켜야 한다. ④ `node`와 `group`은 배타적이고, `group`이면 `child`가 없어야 한다. ⑤ 각 흐름의 `links` 방향 그래프에 순환(cycle)이 없어야 한다 | `merge.ts` | 하나라도 어긋나면 `schema_mismatch`로 실행 실패 | architecture §4.2, domain-model §6.2, §11 |
| R97 | 작업 묶음 호출: `activities`를 `seq` 순으로 `batchSize`(기본 `100`)씩 나눠 `concurrency`(기본 `2`)로 동시 실행한다(`activities`가 0개면 묶음 호출 0회). 각 묶음 응답은 그 묶음에 넘긴 `seq` 집합과 정확히 일치(누락·중복·외부 `seq` 없음)해야 하며, `mapping[].flow`는 유효한 흐름 인덱스(`0 <= flow < flows.length`), `mapping[].step`은 `null` 또는 그 흐름에 존재하는 `step.ref`, `targets[].repo`는 사본 표에 있어야 한다 | `merge.ts`, `AnalysisRunner` | 어긋난 묶음은 **그 묶음만 1회 재시도**한다. 재시도도 어긋나면 `incomplete_output`으로 실행 실패 | architecture §4.2, §4.5 |
| R98 | 셸 수정 보완: 합쳐진 `activities` 가운데 `kind === "edit"`의 `targets`가 가리키는 파일이 2-2의 `fileEdits` 목록에 없으면, 해당 경로에 대해 `source: "none"`, `before/after: { state: "unknown", reason: "no_base" }`, `hunks: null`, `afterRanges: null`, `shellMentionAfterLastEdit: false`인 `FileEdit` 항목을 `session_snapshot_json`에 추가한다(같은 파일의 여러 작업 `seq`는 묶는다) | `merge.ts` | 해당 없음 | 2-2 R76, domain-model §7.4 |
| R99 | 동시 실행 제한과 시작 전 예상: 한 번에 하나의 분석 실행만 돈다. 실행 중 새 요청이 오면 `409 analysis_running`을 돌려준다. 작업 수 `N`에 대해 `estimatedBatches = ceil(N / batchSize)`, `estimatedCalls = 1 + estimatedBatches`를 계산한다. `estimatedCalls > confirmThreshold`(기본 `6`, 즉 작업 500개 초과)이고 요청 본문에 `confirm: true`가 없으면 실행을 만들지 않고 `409 confirmation_required`와 `estimate`를 돌려준다 | `AnalysisRunner`, `analysisRoutes` | 409 응답 | architecture §4.1, §4.5 |
| R100 | 실패·취소 시 부분 결과 미반영: 어떤 단계에서든 실패하거나 취소되면 `output_json`은 `null`로 두고(재시도/이어서 하기 없음) 지도에 아무것도 합치지 않는다 | `AnalysisRunner`, `analysisStore` | 해당 없음 | architecture §4.5, domain-model §8 |

### 1.5 저장소, 복구, 취소, HTTP API (`architecture §3.2`, `§8`)

| ID | 규칙 | 적용 대상 | 위반 시 동작 | 근거 |
|---|---|---|---|---|
| R101 | 마이그레이션 3 (`analysis_runs`)을 적용한다. 세션 정보(`session_snapshot_json`)와 합쳐진 분석 출력(`output_json`)은 분석 실행이 완료될 때 저장한다 | `migrations.ts`, `analysisStore.ts` | 해당 없음 | architecture §6, domain-model §1 4번, §8 |
| R102 | 시작 복구 확장(`recoverOnStart`): ① `analysis_runs`에서 `status NOT IN ('completed', 'failed', 'cancelled')`인 행을 모두 `status = 'failed'`, `failure_code = 'server_restart'`, `failure_detail = '서버가 다시 시작되어 분석이 중단되었습니다.'`, `finished_at = now`로 바꾼다. ② 그 행들의 `pgids_json`에 기록된 pid 중 살아 있는 프로세스 그룹마다 `killGroup`(SIGTERM → 3초 뒤 SIGKILL)을 호출한다. ③ `worktrees/` 아래 남은 모든 폴더를 찾아 레포의 `git worktree remove --force` + `prune`(또는 폴더 삭제)으로 정리한다. ④ `runs/` 안을 모두 비운다 | `recovery.ts` | 개별 정리 실패는 로그 한 줄을 남기고 계속 진행 | architecture §3.2, 2-1 R13 |
| R103 | 취소 및 서버 멈춤: `POST /api/analyses/:id/cancel`은 실행 중인 실행의 `AbortController`를 중단해 모든 활성 `claude` 프로세스 그룹(R31)과 임시 worktree(R91)를 끝내고 상태를 `cancelled`로 저장한다. 서버 `stop` 시 `analysisRunner.shutdown()`을 `probe.shutdown()`과 함께 먼저 호출한다. `/cli/health`의 `busy`는 `probe.running \|\| analysisRunner.running`이다 | `AnalysisRunner`, `serve.ts` | 이미 끝난 실행을 취소하려 하면 409 `analysis_not_running` | 2-1 R7, R11, architecture §3.2 |
| R104 | HTTP 라우트: `GET /api/workspaces/:id/analyses`, `POST /api/workspaces/:id/analyses`, `GET /api/analyses/:id`, `POST /api/analyses/:id/cancel`. 모두 `2-1 R19`(쿠키), `R20`(POST의 Origin), `R21`(보안 헤더), `2-2 R78`(예기치 않은 오류 500 `internal_error`)을 따른다. `:id`가 양의 정수가 아니거나 분석 ID 형식이 틀리면 400 `invalid_id`, 없는 작업 폴더는 404 `workspace_not_found`, 없는 세션은 404 `session_not_found`, 없는 분석 실행은 404 `analysis_not_found`, 잘못된 본문은 400 `invalid_body`다 | `analysisRoutes.ts` | 위 상태 코드와 오류 코드 | architecture §8, 2-2 R77~R78 |
| R105 | 테스트 격리: 자동 테스트는 `makeTestHome()`/`scratch()`, `examples/shop` 임시 git 레포, 가짜 `claude`만 쓰며 진짜 `~/.claude`와 진짜 `claude`를 부르지 않는다. 실제 로컬 세션 측정은 수동 검증으로 수행하고 집계 수치만 기록한다 | `test/**` | 해당 없음 | 2-1 R40, 2-2 R80, 공개 레포 규칙 |

## 2. HTTP 오류 코드 표

| 코드 | 상태 | 규칙 |
|---|---|---|
| `invalid_id`, `invalid_body` | 400 | R104 |
| `workspace_not_found`, `session_not_found`, `analysis_not_found` | 404 | R104 |
| `analysis_running`, `confirmation_required`, `analysis_not_running` | 409 | R99, R103 |
| `internal_error` | 500 | 2-2 R78 |

## 3. 엣지케이스

| 경우 | 처리 | 규칙 |
|---|---|---|
| 같은 `sessionId` 파일이 두 프로젝트 폴더에 존재 | 가장 늦은 `endedAt` → 큰 `mtimeMs` → 사전순 파일 경로 1개 선택 | R86 |
| `tools` 없는 0-작업 세션 분석 | 흐름 호출 1회만 수행, 작업 묶음 호출 0회, 빈 `activities`로 완료 | R97 |
| 세션 수정 중 일부는 사본에 있고 일부는 없음(단, 브랜치에는 다 있음) | 임시 worktree 생성 후 일치 시 `temp_worktree`로 분석, 종료 시 제거 | R89, R91 |
| 세션 수정이 커밋되지 않았고 사본에서도 되돌려졌거나 다른 브랜치에 있음 | 임시 worktree에서도 불일치 → `current_fallback`으로 분석하고 경고 목록 기록 | R89 |
| 셸 명령으로만 고친 파일이 있어 `2-2 FileEdit`에 없음 | 작업 묶음의 `kind === "edit"` 대상을 출처 `none`의 `FileEdit`으로 보충 | R98 |
| 묶음 하나가 일부 `seq`를 누락하거나 잘못된 `(flow, step)` 반환 | 그 묶음만 1회 재시도; 다시 어긋나면 `incomplete_output` 실패, 지도 반영 없음 | R97, R100 |
| 분석기 호출 중 `claude`가 `rate_limit_event(rejected)` 또는 `error: "rate_limit"` 반환 | `usage_limit`로 기록해 `schema_mismatch`와 구분해 안내 | R83 |
| 분석기 호출 중 로그인 만료/API 키 오류(`error: "authentication_failed"`) | `auth_failed`로 기록해 따로 안내 | R83 |
| 서버가 분석 도중 비정상 종료(`SIGKILL`/재시작) | 다음 시작 시 `server_restart` 실패로 바꾸고 남은 pgid 그룹·`worktrees/`·`runs/` 정리 | R102 |
