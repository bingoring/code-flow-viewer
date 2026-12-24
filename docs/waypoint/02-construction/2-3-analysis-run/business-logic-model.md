---
artifact: business-logic-model
build-spec: 2-3-analysis-run
status: DRAFT
updated: 2026-12-14
---

# Business Logic Model: 2-3 Analysis Run

> 실행 순서, 상태 전이, 알고리즘, 통합 지점이다. 데이터 모양은 [domain-entities.md](domain-entities.md), 규칙은 [business-rules.md](business-rules.md)에 있다.

## 1. 주요 워크플로

### W1. 분석 시작 요청 (`POST /api/workspaces/:id/analyses`)

1. 작업 폴더 조회(없으면 404 `workspace_not_found`), 본문 Zod 검사(`StartAnalysisRequest`). 등록 레포가 0개면 바로 실패/거절 조건 확인(W2의 1단계 또는 사전 검사).
2. **동기 동시성 가드(R99):** 첫 `await` 전에 `if (this.starting || this.active !== null)`이면 즉시 `409 analysis_running` (`activeRunId: this.active?.runId ?? null`) 반환. 아니면 `this.starting = true`로 설정하고 `try/finally`로 감싼다.
3. 공유 `SessionIndex`(서버 전역 1개, `serve.ts`가 주입)를 써서 `refreshOutsideCopies` + `candidateProjectDirs` + `SessionIndex.refresh`를 수행한 뒤, `sessionId`에 해당하는 파일들을 R86 규칙(`dedupeSessionSummaries`)으로 1개 고른다. 없으면 404 `session_not_found`.
4. **시작 전 예상(R99):** 동기 `diff` 계산을 피하기 위해 `scanSession(home, sessionFile, { resultTextLimitBytes: 32_768 })`만 호출해 `activities` 수 `N`을 구한다. `estimatedBatches = Math.ceil(N / batchSize)`, `estimatedCalls = 1 + estimatedBatches`. `estimatedCalls > confirmThreshold`이고 `!confirm`이면 `409 confirmation_required` + `{ estimate }` 반환(`finally`에서 `starting = false`).
5. `analysis_runs`에 새 행(`id = randomUUID()`, `status = "queued"`)을 넣고 `this.active`를 등록한 뒤 `this.starting = false`로 풀고, 비동기 파이프라인(W2)을 시작해 즉시 `202 { analysis }`를 반환한다.

### W2. 분석 실행 파이프라인 (`AnalysisRunner.execute`)

1. **초기화:** `runController = new AbortController()`, `batchController = new AbortController()` (`runController` 중단 시 `batchController`도 중단). `findClaude`, `claudeVersion` 확인(R24, R25, R82). 실패 시 `status = "failed"`, `failure_code = "start_check_failed"`로 끝낸다.
2. **세션 읽기 (`status = "reading_session"`):** W1에서 얻은 `scan` 결과로 `collectActivities` + `buildFileEdits`를 실행해 `SessionRead`와 `tool_result` 원문 맵(`resultTexts`)을 완성한다(세션 파일을 다시 읽지 않는다).
3. **코드 준비 (`status = "preparing_code"`, W3):** 등록 레포가 0개면 `start_check_failed`로 실패(R87). 아니면 사본 표(`repoCopies`), `CodeState`, 최종 `outsideAddDirs`, 경고 목록, 생성된 임시 worktree 목록을 얻는다.
4. **입력 파일 쓰기 (`runs/<runId>/`, R92~R93):** `repos.json`, `instructions.json`, `activities-summary.jsonl`, `activities-full.jsonl`, `file-edits.json` 작성.
5. **흐름 호출 (`status = "analyzing"`, R96):**
   - `runClaude` 1회 호출(`cwd = workspace.root`, `addDirs = [runDir, ...outsideAddDirs]`, `jsonSchema = FLOW_CALL_JSON_SCHEMA`, `timeoutMs = 600_000`, `maxOutputTokens = 64_000`, `signal = runController.signal`, `onSpawn`으로 `pgids_json` 갱신).
   - 실패 시 즉시 실패 처리. 성공 시 `parseAndClampFlowOutput`(R95) + `validateFlowOutput`(R96). 실패하면 `failure_code = "schema_mismatch"`.
6. **작업 묶음 호출 (`status = "analyzing"`, R97):**
   - `flows-summary.json`을 배치 풀 시작 전 **1회만** 작성(`node`가 있는 단계만 포함).
   - `activities`를 `batchSize`(100) 단위로 나눠 `batch-<k>.json` 작성 후, `concurrency`(2) 한도로 `runClaude` 병렬 호출(`timeoutMs = 300_000`, `maxOutputTokens = 64_000`, `signal = batchController.signal`).
   - 각 묶음 응답을 `parseAndClampBatchOutput` + `validateBatchOutput`(R97)로 검사. 어긋난 묶음은 **그 묶음만 1회 재시도**한다. 재시도도 어긋나면 `incomplete_output`으로 `batchController.abort()`를 호출해 형제 배치를 멈추고 전체 실행을 `failed` 처리한다(단, `runController.signal.aborted`가 참이면 사용자 취소 `cancelled`를 우선한다).
7. **합치기·보완 및 완료 (`status = "completed"`, R98):**
   - `mergeAnalysisResults({ flows, batches, sessionFileEdits, repoCopies, truncatedFields })`로 셸 수정(`kind === "edit"`) 파일을 절대 경로 정규화해 `fileEdits`에 보충.
   - `analysis_runs`에 `session_snapshot_json`, `output_json`, `status = "completed"`, `finished_at`, `duration_ms = Math.trunc(...)` 저장.
8. **정리 (`finally`, R91~R92):**
   - 생성한 모든 임시 worktree 제거(`git worktree remove --force --force`, R-1 R349) 및 `runs/<runId>/` 폴더 삭제, `pgids_json = "[]"`.
   - `runController.signal.aborted`였으면 `status = "cancelled"` 저장을 보장한 뒤 `activePromise`를 완료한다(`shutdown()`/`cancel()`은 이 프로미스가 끝날 때까지 `await`한다, R103).

### W3. 코드 준비 (`prepareCode`, R87~R91)

```
1. if repos.length == 0: fail("start_check_failed", "등록된 레포가 없습니다...")
2. session의 FileEdit 경로들과 cwds마다 identifyRepoAt(path) (실패 시 repo_copies/outside_copies 최장 접두사 매칭)으로 (repoKey, topLevel, relPath)을 구한다.
   (경로 정규화는 존재하는 최장 조상에 realPathOrSelf 적용 + 잔여 상대 경로 잇기, R85)
3. 각 등록 repo에 대해:
   - 세션의 수정 파일이나 cwds가 가리킨 사본 중 가장 많이/마지막으로 등장한 사본 선택
   - 없으면 repo.defaultCopyPath 선택
4. unmappedEdits = 어떤 등록 repo에도 매칭되지 않은 targetEdits
5. targetEdits = fileEdits.filter(e => e.after.state === "known" && !e.shellMentionAfterLastEdit)
6. mismatches = findMismatches(targetEdits, selectedCopyPathOfRepo, relPath)
7. try:
     if mismatches.length == 0 && unmappedEdits.length == 0:
       basis = "session_copy"
     else:
       branch = lastNonEmpty(summary.branches)
       createdWorktrees = []
       if branch != null && mismatches.length > 0:
         for repo in (mismatches가 속한 매핑된 repo들):
           if hasLocalBranch(repo.copyPath, branch):
             wtDir = join(dataDir.worktrees, `${runId}-${idx}`)
             if addDetachedWorktree(repo.copyPath, wtDir, branch): // -c core.hooksPath=/dev/null worktree add --detach
               createdWorktrees.push({ baseCopy: repo.copyPath, wtDir })
               repo.copyPath = wtDir; repo.usedTempWorktree = true
       mismatches2 = createdWorktrees.length > 0 ? findMismatches(targetEdits, updatedCopyPathOfRepo, relPath) : mismatches
       if createdWorktrees.length > 0 && mismatches2.length == 0 && unmappedEdits.length == 0:
         basis = "temp_worktree"; warnings.push("세션 브랜치의 임시 worktree에서 분석합니다.")
       else:
         cleanup(createdWorktrees) // 원래 copyPath로 복원
         basis = "current_fallback"
         warnings.push("세션의 수정이 이 코드에 없음: " + missingPaths.join(", "))
   catch (err):
     cleanup(createdWorktrees)
     throw err
8. 최종 결정된 각 repo.copyPath에서 git commit, branch, dirty를 읽어 CodeState 완성.
9. outsideAddDirs = unique(repos.map(r => r.copyPath).filter(p => !isInsideOrEqual(p, workspace.root)))
```

### W4. 시작 복구 (`recoverOnStart`, R102)

1. DB에서 `status NOT IN ('completed', 'failed', 'cancelled')`인 `analysis_runs` 행을 조회한다.
2. 각 행의 `pgids_json`에 남은 pid마다 `killProcessGroup(pid)`(가드: `Integer && pid > 1 && pid !== process.pid`) 호출.
3. 해당 행들을 `status = 'failed'`, `failure_code = 'server_restart'`, `pgids_json = '[]'`, `finished_at = now`, `duration_ms = null`로 업데이트한다.
4. `dataDir.worktrees` 아래 남은 폴더마다 git worktree 정리(`git worktree remove --force --force` 또는 폴더 삭제) 후 등록된 레포 기본 사본들에서, 그 폴더 아래를 가리키는데 폴더가 없는 등록 제거(R-1 R349).
5. `dataDir.runs` 비우기 + `ingestInbox` 실행(기존 R13).

## 2. 알고리즘

### 2.1 `runClaude` 줄 읽기 및 실패 분류 (R82, R83)

```
stdout 바이트 스트림에서 0x0a('\n') 기준으로 줄 분할 (chunk 모으기, maxLineBytes = 64MiB):
  - 줄 길이 > maxLineBytes이면 skipping = true로 두고 다음 '\n'까지 버림
  - end 시 skipping == false이고 잔여 버퍼가 비어 있지 않으면 마지막 줄도 처리
  - 완전한 줄마다 parseStreamLine(line):
    - system/init -> checkInit
    - assistant ->
        toolCalls += countToolUses; try { onProgress?.({ toolCalls }) } catch {}
        if msg.error is string -> lastAssistantError = msg.error
        if msg.api_error_status is number -> lastApiStatus = msg.api_error_status
    - api_retry ->
        if msg.error is string -> lastRetryError = msg.error
        if msg.error_status is number -> lastApiStatus = msg.error_status
    - rate_limit_event ->
        if status == "rejected" or overageStatus == "rejected" -> lastRateLimitRejected = true
        else if status == "allowed" -> lastRateLimitRejected = false
    - result -> result = msg

종료 판정 우선순위:
  1. 이미 finished(timeout / cancelled / init-time start_check_failed) -> 그대로
  2. result != null && result.subtype == "success" && result.is_error != true && "structured_output" in result -> ok
  3. 인증 실패 신호(assistant/retry error, result.startup_failure_reason, result.is_error + 401/문구) -> auth_failed
  4. 사용량 한도 신호(assistant/retry error, lastRateLimitRejected + 오류, result.is_error + 429/terminal_reason/문구) -> usage_limit
  5. result != null && !sawInit -> start_check_failed (2-1 R28 유지)
  6. result != null -> schema_mismatch
  7. result == null ->
      - 3번·4번 신호가 있었으면 각각 auth_failed / usage_limit
      - 아니면 process_exit (stderr tail 포함)
```

### 2.2 흐름 그래프 순환 검사 (`validateFlowOutput`, R96)

- 흐름마다 `steps`의 `ref`로 인접 리스트 `from -> to`를 구성해 DFS 3-color(0=미방문, 1=진행중, 2=완료)로 back-edge가 있으면 순환 오류 반환(`schema_mismatch`).

## 3. 상태 전이 (`AnalysisRun`)

| 현재 | 이벤트 | 다음 | 액션 |
|---|---|---|---|
| `queued` | 파이프라인 시작 | `reading_session` | `claude` 경로·버전 확인 |
| `reading_session` | `SessionRead` 완료 | `preparing_code` | `buildFileEdits` 실행 |
| `preparing_code` | `prepareCode` 완료 | `analyzing` | 입력 파일 작성, 흐름 호출 시작 |
| `analyzing` | 흐름 + 모든 묶음 완료 & 합치기 성공 | `completed` | `output_json`·`session_snapshot_json` 저장, 임시 자원 정리 |
| `queued`~`analyzing` | 실패 (`auth_failed`, `usage_limit`, `timeout`, `schema_mismatch`, `incomplete_output`, `process_exit`, `start_check_failed`) | `failed` | `failure_code`, `failure_detail` 저장, `output_json = null`, 임시 자원 정리 |
| `queued`~`analyzing` | 취소 API 또는 서버 `stop` | `cancelled` | `runController.abort()`, 자식 그룹·임시 자원 정리 후 완료 대기 |
| `queued`~`analyzing` | 서버 재시작(`recoverOnStart`) | `failed` (`server_restart`) | 남은 pgid 종료, `worktrees/`·`runs/` 정리 |

## 4. 통합 지점

| 지점 | 방향 | 내용 |
|---|---|---|
| 2-2 세션·레포 | 2-2 → 2-3 | `WorkspaceRegistry`, `SessionIndex`(서버 전역 1개 공유), `scanSession`, `readSession`, `identifyRepoAt`, `FileEdit` |
| 2-1 분석기·복구·서버 | 2-1 ↔ 2-3 | `runClaude`(개선), `recoverOnStart`(비동기 확장), `serve.ts`(`SessionIndex` 공유·`busy`·`stop` 대기·라우트 연결) |
| 2-4 검증기·지도 | 2-3 → 2-4 | `analysis_runs.output_json`, `code_state_json`, `session_snapshot_json`을 검증하고 지도에 합침 |
| 2-6 화면 | 2-3 → 2-6 | `/api/workspaces/:id/analyses`, `/api/analyses/:id`, `/api/analyses/:id/cancel` (2-6이 SSE 진행 알림 추가) |
