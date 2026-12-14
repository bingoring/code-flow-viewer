# 2-3 Analysis Run Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 등록된 작업 폴더의 세션을 골라 코드 준비 → 분석기 입력 파일 생성 → 헤드리스 `claude -p` 나눠 부르기(흐름 1회 + 작업 묶음 N회) → Zod 검증·합치기·셸 수정 보완 → `analysis_runs` 저장·복구·취소·HTTP API를 완성한다.

**Architecture:** 2-1의 `runClaude`/`recoverOnStart`/`serve`와 2-2의 `WorkspaceRegistry`/`readSession`/`identifyRepoAt` 위에 `src/server/analysis/` 모듈과 마이그레이션 3(`analysis_runs`)을 얹는다. 분석기 출력 스키마는 Zod 4로 `src/shared/analyzerSchema.ts`에 두고 CLI용 JSON Schema와 서버 40자 자르기 검증을 함께 만든다.

**Tech Stack:** Node 24, TypeScript 7.0.2(strict, ESM), Fastify 5.12.8, Zod 4.6.7, `node:sqlite`, `diff` 9.0.0, Vitest 5.1.2, esbuild 0.28.2.

**Spec:** [index.md](index.md), [domain-entities.md](domain-entities.md), [business-rules.md](business-rules.md), [business-logic-model.md](business-logic-model.md). 규칙 번호(R82~R105)는 business-rules의 것이다.

## Global Constraints

- 사용자에게 보이는 문구는 한국어, 코드 주석과 로그 문자열은 영어다. 로그에는 세션 원문, 접근 키, 토큰을 쓰지 않는다(2-1 R23, 2-2 R60).
- `os.homedir()`와 `process.env`는 `src/server/cli/main.ts`만 읽는다(2-1 R1, R43). 다른 모듈은 `home`과 `env`를 인자로 받는다.
- git 쓰기·상태 호출은 셸 없이 인자 배열(`execFile("git", ...)`)로 부르고, 상태 조회에는 `--no-optional-locks`를 붙인다(R90).
- 자동 테스트는 `makeTestHome()`/`scratch()`, `examples/shop` 임시 git 레포(`materializeShop`), 가짜 `claude`만 쓰며 진짜 `~/.claude`나 진짜 `claude`를 부르지 않는다(R105).
- 테스트 이름은 규칙 번호로 시작한다(예: `it("R83: ...")`).
- 커밋 메시지는 conventional-commit 한 줄이고 공동작업 트레일러를 넣지 않는다. 작업마다 `sh scripts/check`가 통과한 뒤 커밋한다.

## Review Focus

1. **인증 실패·사용량 한도 오분류 방지:** `claude -p`가 `subtype: "success", is_error: true`로 인증·한도 오류를 내보내도 `schema_mismatch`가 아니라 `auth_failed`/`usage_limit`로 구분되는가 → 작업 1.
2. **`U+2028` 및 64MiB 줄 보호:** `runClaude`가 `U+2028`/`U+2029`가 든 JSON 줄을 잃지 않고, 개행 없는 초대형 출력으로 메모리가 터지지 않는가 → 작업 1.
3. **임시 worktree 수명과 격리:** `--detach`·훅/LFS 끄기·`finally` 정리·비정상 종료 뒤 `recoverOnStart` 정리까지 빠짐이 없는가 → 작업 4, 5, 7.
4. **나눠 부르기 완전성·부분 결과 미반영:** `seq` 누락/중복이나 잘못된 `(flow, step)`을 1회만 재시도하고, 실패 시 `output_json = null`로 유지하는가 → 작업 6, 7.

---

### Task 1: 2-1 · 2-2 선결 이월 수정 (`runClaude`, `claudeBinary`, `fileEdits`, `repoKey`, `listSessions`)

**Files:**
- Modify: `src/server/analyzer/runClaude.ts`, `src/server/analyzer/claudeBinary.ts`, `src/server/sessions/fileEdits.ts`, `src/server/repos/repoKey.ts`, `src/server/sessions/listSessions.ts`, `test/fixtures/fake-claude/claude`
- Test: `test/server/analyzer/runClaude.test.ts`, `test/server/analyzer/claudeBinary.test.ts`, `test/server/sessions/fileEdits.test.ts`, `test/server/repos/repoKey.test.ts`, `test/server/sessions/listSessions.test.ts`

**Interfaces:**
- Produces: `AnalyzerCall.maxOutputTokens?: number`, `AnalyzerCall.maxLineBytes?: number`, `dedupeSessionSummaries(summaries: SessionSummary[]): SessionSummary[]` (R86, `listSessions.ts`).
- Updates: `runClaude` stdout line reader(바이트 `\n` 기반 + 64MiB 상한, `onProgress` try/catch, `auth_failed`/`usage_limit` 분류, `CLAUDE_CODE_MAX_OUTPUT_TOKENS` 예외 전달), `claudeVersion`(`detached: true` + SIGKILL 승격), `buildFileEdits`(R84 `Math.max(prev.doneAt, op.at)`), `identifyRepoAt`(R85 `realPathOrSelf`).

- [ ] **Step 1: 실패하는 테스트 작성**
  - `runClaude.test.ts`:
    - `R82: keeps a JSON line containing U+2028/U+2029 intact`
    - `R82: drops an oversized stdout line past maxLineBytes and keeps reading`
    - `R82: ignores exceptions thrown by onProgress`
    - `R83: classifies assistant error authentication_failed (and api_error_status 401) with is_error result as auth_failed`
    - `R83: classifies rate_limit_event rejected and rate_limit assistant error as usage_limit`
    - `R83: passes CLAUDE_CODE_MAX_OUTPUT_TOKENS when maxOutputTokens is set`
  - `claudeBinary.test.ts`:
    - `R82: escalates to SIGKILL when claude --version ignores SIGTERM` (가짜 `claude` `versionStubborn` 시나리오)
  - `fileEdits.test.ts`:
    - `R84: keeps earlier untimed edit when a later-done op was called earlier`
  - `repoKey.test.ts`:
    - `R85: identifyRepoAt returns realPathOrSelf-normalized topLevel` (심볼릭 링크 경로 테스트)
  - `listSessions.test.ts`:
    - `R86: deduplicates same session id across two project dirs by endedAt, mtime, then path`

- [ ] **Step 2: 구현**
  - `runClaude.ts`: `createInterface` 제거, `Buffer` `\n`(0x0a) 스트림 분리기 구현(`maxLineBytes = call.maxLineBytes ?? 64 * 1024 * 1024`), `onProgress` `try/catch`, `auth_failed`/`usage_limit` 분류기(R83), `maxOutputTokens` 설정 시 `CLAUDE_CODE_MAX_OUTPUT_TOKENS` env 추가.
  - `claudeBinary.ts`: `spawn` with `detached: true` + `SIGTERM` 후 3초 뒤 `SIGKILL` 승격(abort/timeout 시 프로세스 그룹 `-pid` 종료).
  - `fileEdits.ts`: line 213의 창 시작을 `Math.max(prev.doneAt, op.at)`로 수정.
  - `repoKey.ts`: `identifyRepoAt`의 `topLevel`을 `await realPathOrSelf(topLevel)`로 정규화.
  - `listSessions.ts`: `dedupeSessionSummaries` 추가 및 `listSessions`에 적용(`fs.statSync`/전달된 `mtimeMs` 또는 `endedAt` 비교).

- [ ] **Step 3: 검증 및 커밋**
  - `sh scripts/check` 통과 확인 후 `fix(analyzer,sessions): 2-1·2-2 이월 결함 및 인증·한도 분류 구현` 커밋.

---

### Task 2: Zod 4 분석기 스키마, 40자 자르기 검증, API 타입 확장

**Files:**
- Create: `src/shared/analyzerSchema.ts`
- Modify: `src/shared/api.ts`
- Test: `test/shared/analyzerSchema.test.ts`

**Interfaces:**
- Produces:
  - `FLOW_CALL_JSON_SCHEMA: Record<string, unknown>`, `ACTIVITY_BATCH_JSON_SCHEMA: Record<string, unknown>`
  - `parseFlowCallOutput(raw: unknown): { ok: true; data: FlowCallOutput; truncatedFields: TruncatedField[] } | { ok: false; error: string }`
  - `parseActivityBatchOutput(raw: unknown): { ok: true; data: ActivityBatchOutput; truncatedFields: TruncatedField[] } | { ok: false; error: string }`
  - `AnalysisRunStatus`, `CodeBasis`, `CodeState`, `RepoCodeState`, `AnalysisEstimate`, `AnalysisRunSummary`, `AnalysisRunDetail`, `StartAnalysisRequest`, `StartAnalysisResponse`, `AnalysisListResponse`, `AnalysisDetailResponse` in `src/shared/api.ts`.

- [ ] **Step 1: 실패하는 테스트 작성** (`test/shared/analyzerSchema.test.ts`)
  - `R95: JSON schemas generated for CLI omit maxLength and maxItems constraints`
  - `R95: server validator truncates >40 code-point names/titles/summaries and >80 char symptom messages instead of rejecting, and records truncatedFields`
  - `R95: rejects structurally invalid flow or activity output`

- [ ] **Step 2: 구현**
  - `src/shared/analyzerSchema.ts`: Zod 4 스키마 작성(CLI용 무제한 변형으로 `z.toJSONSchema()` 생성, 서버 파서로 구조 검증 후 코드 포인트 기준 `40`/`80`/`10` 자르기 + `truncatedFields` 수집).
  - `src/shared/api.ts`: `AnalysisRun*`, `CodeState`, `AnalysisEstimate` 등 타입 추가.

- [ ] **Step 3: 검증 및 커밋**
  - `sh scripts/check` 통과 후 `feat(shared): Zod 4 분석기 출력 스키마와 분석 실행 API 타입 추가` 커밋.

---

### Task 3: 마이그레이션 3 (`analysis_runs`)과 분석 실행 저장소

**Files:**
- Modify: `src/server/store/migrations.ts`
- Create: `src/server/store/analysisStore.ts`
- Modify: `test/server/store.test.ts`
- Test: `test/server/store/analysisStore.test.ts`

**Interfaces:**
- Produces: `insertAnalysisRun`, `updateAnalysisPhase`, `updateAnalysisProgress`, `setAnalysisPgids`, `completeAnalysisRun`, `failAnalysisRun`, `cancelAnalysisRun`, `getAnalysisRun`, `listAnalysisRuns`, `listUnfinishedRuns`, `markUnfinishedRunsRestarted` in `src/server/store/analysisStore.ts`.

- [ ] **Step 1: 실패하는 테스트 작성**
  - `test/server/store.test.ts`: `migrate(db)` 버전 `3` 검증 및 잘못된 마이그레이션 버전 `4` 롤백 검증으로 갱신.
  - `test/server/store/analysisStore.test.ts`:
    - `R101: creates, updates progress/pgids, completes with snapshot and output, lists in descending started_at order`
    - `R100: failAnalysisRun clears/keeps output_json null`
    - `R102: markUnfinishedRunsRestarted marks queued/reading_session/preparing_code/analyzing rows as server_restart and returns their pgids`

- [ ] **Step 2: 구현**
  - `src/server/store/migrations.ts`: 마이그레이션 3 (`analysis_runs` 테이블 + 인덱스) 추가.
  - `src/server/store/analysisStore.ts`: CRUD, 진행률/pgid 갱신, 완료/실패/취소/재시작 복구 함수 구현.

- [ ] **Step 3: 검증 및 커밋**
  - `sh scripts/check` 통과 후 `feat(store): 마이그레이션 3 analysis_runs 표와 저장소 추가` 커밋.

---

### Task 4: git 상태 조회, 임시 worktree 관리, 시작 복구 확장

**Files:**
- Modify: `src/server/git/git.ts`, `src/server/lifecycle/recovery.ts`
- Create: `src/server/analysis/worktree.ts`
- Test: `test/server/analysis/worktree.test.ts`, `test/server/recovery.test.ts`

**Interfaces:**
- Produces:
  - `runGitWrite(cwd, args, opts)` in `src/server/git/git.ts` (allowlistedEnv + `GIT_TERMINAL_PROMPT=0`, `LC_ALL=C`, `GIT_LFS_SKIP_SMUDGE=1`, no shell)
  - `readRepoGitState(copyPath, env)`, `hasLocalBranch(repoPath, branch, env)`, `addDetachedWorktree(repoPath, wtDir, branch, env)`, `removeTempWorktree(repoPath, wtDir, env)`, `pruneWorktrees(repoPath, env)` in `src/server/analysis/worktree.ts`.
  - `killProcessGroup(pid)` exported helper (from `runClaude.ts` or shared `lifecycle/processGroup.ts`) for `recovery.ts` (R102).

- [ ] **Step 1: 실패하는 테스트 작성**
  - `test/server/analysis/worktree.test.ts`:
    - `R90: reads commit, branch, dirty with --no-optional-locks`
    - `R89/R90: creates a detached worktree with hooks disabled and removes + prunes it cleanly`
  - `test/server/recovery.test.ts`:
    - `R102: marks unfinished analysis_runs as failed(server_restart), kills recorded live pgids, removes leftover worktrees/ and runs git worktree prune`

- [ ] **Step 2: 구현**
  - `worktree.ts` 및 `git.ts` 쓰기 호출 구현.
  - `recovery.ts` 확장: 미완료 실행 처리, 살아있는 pgid 그룹 종료, `worktrees/` 정리 + 등록된 레포 `prune`, `runs/` 비우기, `inbox/` 처리.

- [ ] **Step 3: 검증 및 커밋**
  - `sh scripts/check` 통과 후 `feat(analysis): 임시 worktree 관리와 시작 복구 확장` 커밋.

---

### Task 5: 코드 준비 (`prepareCode`)

**Files:**
- Create: `src/server/analysis/prepareCode.ts`
- Test: `test/server/analysis/prepareCode.test.ts`

**Interfaces:**
- Produces: `prepareCode({ runId, workspace, repos, outsideCopies, session, dataDir, env }): Promise<PreparedCode>` where `PreparedCode` has `{ codeState, repoCopies, addDirs, warnings, tempWorktrees }`.

- [ ] **Step 1: 실패하는 테스트 작성** (`test/server/analysis/prepareCode.test.ts`, `materializeShop` 활용)
  - `R87: selects session copy for edited/cwd repos and default copy for others, including outside worktree in addDirs`
  - `R88: matches modified files on disk and skips unknown/shellMentionAfterLastEdit files -> session_copy`
  - `R89: creates temp worktree on last session branch when copy lacks edits -> temp_worktree`
  - `R89: cleans temp worktree and falls back with warning when branch also lacks edits -> current_fallback`

- [ ] **Step 2: 구현**
  - `prepareCode.ts`: R87~R90 로직 구현(실제 파일 비교는 `relative` 경로 기준; 삭제 수정 `after.text === null`도 ENOENT 일치로 검사).

- [ ] **Step 3: 검증 및 커밋**
  - `sh scripts/check` 통과 후 `feat(analysis): 코드 준비(사본 선택, 수정 비교, 임시 worktree, 폴백)` 커밋.

---

### Task 6: 분석기 입력 파일 생성기, 프롬프트, 합치기·완전성·DAG 검사기

**Files:**
- Create: `src/server/analysis/inputs.ts`, `src/server/analysis/prompts.ts`, `src/server/analysis/merge.ts`
- Test: `test/server/analysis/inputs.test.ts`, `test/server/analysis/merge.test.ts`

**Interfaces:**
- Produces:
  - `writeRunInputs(runDir, { repos, session })`, `writeBatchInputs(runDir, { flows, batchIndex, activities, evidenceHints })` in `inputs.ts`
  - `buildFlowPrompt(runDir, workspaceRoot)`, `buildBatchPrompt(runDir, batchIndex, count)`, `ANALYZER_VERSION` in `prompts.ts`
  - `validateFlowOutput(flows, allowedRepos)`, `validateBatchOutput(batch, expectedSeqs, flows, allowedRepos)`, `mergeAnalysisResults({ flows, batches, sessionFileEdits, truncatedFields })` in `merge.ts`.

- [ ] **Step 1: 실패하는 테스트 작성**
  - `inputs.test.ts`: `R92/R93: writes 0700 runDir with repos, instructions, summary/full jsonl, file-edits, and batch files`
  - `merge.test.ts`:
    - `R96: rejects duplicate step ref across flows, unknown repo, dangling step/groupRef, and cycle`
    - `R96: normalizes repo copy path to repoKey`
    - `R97: detects missing/duplicate/extra seq or invalid (flow, step) in batch`
    - `R98: appends none-source FileEdit for edit activities not in 2-2 fileEdits`

- [ ] **Step 2: 구현**
  - `inputs.ts`, `prompts.ts`, `merge.ts` 구현.

- [ ] **Step 3: 검증 및 커밋**
  - `sh scripts/check` 통과 후 `feat(analysis): 분석기 입력 생성기, 프롬프트, 합치기·완전성 검사기` 커밋.

---

### Task 7: 분석 실행 오케스트레이터 (`AnalysisRunner`)

**Files:**
- Create: `src/server/analysis/runner.ts`
- Test: `test/server/analysis/runner.test.ts`

**Interfaces:**
- Produces: `AnalysisRunner` class with `running`, `activeRunId`, `estimate({ workspaceId, sessionId })`, `start({ workspaceId, sessionId, model?, confirm? })`, `cancel(runId)`, `shutdown()`, `get(runId)`, `listByWorkspace(workspaceId)`.

- [ ] **Step 1: 실패하는 테스트 작성** (가짜 `claude` + `materializeShop` + `sessionBuilder`)
  - `R97/R99: runs 1 flow call + N concurrent batch calls and stores completed snapshot + output`
  - `R97: retries a mismatched batch once, and fails with incomplete_output on second mismatch`
  - `R97: skips batch calls for 0-activity session`
  - `R99: rejects concurrent run with busy error and requires confirmation above threshold`
  - `R83/R100: records auth_failed / usage_limit cleanly without saving output_json`
  - `R91/R92/R103: cleans up runs/ and temp worktrees on success, failure, cancel, and shutdown`

- [ ] **Step 2: 구현**
  - `runner.ts`: 세션 해석(R86), 예상 계산(R99), 비동기 파이프라인(W2), 동시성 제한 워커 풀(`concurrency = 2`), 묶음 1회 재시도(R97), pgids 실시간 DB 기록, 취소·종료 처리, `finally` worktree/runsDir 정리.

- [ ] **Step 3: 검증 및 커밋**
  - `sh scripts/check` 통과 후 `feat(analysis): 나눠 부르기·재시도·취소 오케스트레이터 구현` 커밋.

---

### Task 8: HTTP 분석 API 라우트와 서버 조립

**Files:**
- Create: `src/server/http/analysisRoutes.ts`
- Modify: `src/server/http/app.ts`, `src/server/serve.ts`
- Test: `test/server/http/analysisRoutes.test.ts`, `test/integration/serve.test.ts`

**Interfaces:**
- Produces: `registerAnalysisRoutes(app, deps)` in `analysisRoutes.ts`; `AppDeps.analyses?: AnalysisRouteDeps`.
- Updates: `serve.ts` wires `AnalysisRunner`, passes it to `buildApp` and `recoverOnStart`, includes `analysisRunner.running` in `/cli/health.busy`, and calls `analysisRunner.shutdown()` inside `stop()`.

- [ ] **Step 1: 실패하는 테스트 작성**
  - `analysisRoutes.test.ts`:
    - `R104: enforces cookie/Origin/security headers, 400 invalid_id/invalid_body, 404 workspace/session/analysis not found`
    - `R99: returns 409 confirmation_required with estimate and starts on confirm=true`
    - `R99/R103: returns 409 analysis_running on concurrent start and cancels via POST /api/analyses/:id/cancel`
  - `serve.test.ts`:
    - `R102/R103: health reports busy=true during analysis, stop cancels running analysis, next start recovers unfinished runs`

- [ ] **Step 2: 구현**
  - `analysisRoutes.ts`, `app.ts`, `serve.ts` 연결 (`readSession`이 서버 번들에 포함되어 `diff`가 묶이는지 확인).

- [ ] **Step 3: 검증 및 커밋**
  - `sh scripts/check` 통과 후 `feat(http,serve): 분석 실행 API 라우트 및 서버 복구·종료 연결` 커밋.

---

### Task 9: 통합 테스트, 전체 검사, 실측 및 문서 정리

**Files:**
- Create: `test/integration/analysisRun.test.ts`
- Modify: `docs/waypoint/02-construction/2-3-analysis-run/index.md`, `docs/waypoint/02-construction/2-3-analysis-run.md`

- [ ] **Step 1: End-to-End 통합 테스트 작성 (`examples/shop` + 가짜 `claude` + `startServer`)**
  - 작업 폴더 등록 → 세션 목록 조회 → 분석 시작 → 폴링 완료 확인 → DB `session_snapshot_json`/`output_json` 내용 및 임시 폴더 정리 확인.
  - `plugin/dist/server.mjs` 번들에 `diff` 포함 및 외부 패키지 import 없음 확인.
- [ ] **Step 2: `sh scripts/check` 실행 및 `git log --merges origin/main..HEAD` 빈 출력 확인**
- [ ] **Step 3: 실제 세션 1회 이상 실측(수동) 후 집계 수치(시간, 사용량, 묶음 크기·동시성·모델 기본값 검증 결과)만 스테이지 문서에 기록**
- [ ] **Step 4: Build Spec `status: IMPLEMENTED`, 체크리스트 완료, 문서 커밋 및 결과 독립 리뷰 진행**
