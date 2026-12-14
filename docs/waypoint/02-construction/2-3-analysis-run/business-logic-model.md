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

1. 작업 폴더 조회(없으면 404 `workspace_not_found`), 본문 Zod 검사(`{ sessionId, model?, confirm? }`).
2. 이미 다른 분석 실행이 돌고 있으면 409 `analysis_running` (`activeRunId` 포함). (시작 중 겹침은 동기 가드로 막는다, R99.)
3. 2-2의 `refreshOutsideCopies` + `candidateProjectDirs` + `SessionIndex.refresh`를 거쳐 `sessionId`에 해당하는 요약·파일을 찾는다. 같은 `sessionId`가 여럿이면 R86 규칙으로 1개를 고른다. 없으면 404 `session_not_found`.
4. **시작 전 예상(R99):** 찾은 요약의 작업 수를 알 수 없거나 대략 계산이 필요하면 `readSession`으로 `activities.length`를 세거나(또는 세션 크기/요약 기반 사전 읽기 후) `estimatedBatches = Math.ceil(activities.length / batchSize)`, `estimatedCalls = 1 + estimatedBatches`를 계산한다. `estimatedCalls > confirmThreshold`이고 `!confirm`이면 `409 confirmation_required` + `{ estimate }` 반환.
5. `analysis_runs`에 새 행(`id = randomUUID()`, `status = "queued"`)을 넣고 비동기 파이프라인(W2)을 띄운 뒤 즉시 `202 { analysis }`를 반환한다. (실제 `readSession`과 분석은 백그라운드 작업으로 진행하며 `GET /api/analyses/:id`로 폴링한다.)

### W2. 분석 실행 파이프라인 (`AnalysisRunner.execute`)

1. **초기화:** `AbortController` 생성, `claude` 경로(`findClaude`)와 버전(`claudeVersion`, `>= 2.1.248`) 확인(R24, R25). 실패 시 `status = "failed"`, `failure_code = "start_check_failed"`로 끝낸다.
2. **세션 읽기 (`status = "reading_session"`):** `readSession(home, sessionFile)` 호출 → `SessionRead` 확보(이미 W1에서 읽었으면 재사용 가능).
3. **코드 준비 (`status = "preparing_code"`, W3):** 사본 표(`repoCopies`), `CodeState`, `addDirs`, 경고 목록, 생성된 임시 worktree 목록을 얻는다.
4. **입력 파일 쓰기 (`runs/<runId>/`, R92~R93):** `repos.json`, `instructions.json`, `activities-summary.jsonl`, `activities-full.jsonl`, `file-edits.json` 작성.
5. **흐름 호출 (`status = "analyzing"`, R96):**
   - `runClaude` 1회 호출(`cwd = workspace.root`, `addDirs = [runDir, ...outsideCopyPaths]`, `jsonSchema = FLOW_CALL_JSON_SCHEMA`, `maxOutputTokens = 64000`, `onSpawn`으로 `pgids_json` 갱신).
   - 실패 시 즉시 실패 처리. 성공 시 Zod 4 검증·자르기(`parseAndClampFlowOutput`) + `validateFlowOutput`(R96). 실패하면 `failure_code = "schema_mismatch"`.
6. **작업 묶음 호출 (`status = "analyzing"`, R97):**
   - `flows-summary.json` 작성. `activities`를 `batchSize`(100) 단위로 잘라 `batch-<k>.json` 작성.
   - `concurrency`(2) 한도 내에서 묶음 호출을 병렬 실행. 진행 중 `completed_calls`, `tool_calls`를 DB에 갱신.
   - 각 묶음 응답을 Zod 검증·자르기 + `validateBatchOutput`(R97). 어긋난 묶음은 **그 묶음만 1회 재시도**. 재시도도 어긋나면 `incomplete_output`으로 전체 실행 실패(남은 동시 호출 중단).
7. **합치기·보완 및 완료 (`status = "completed"`, R98):**
   - `mergeAnalysisOutput`으로 `flows`와 `activities` 결합, 셸 수정(`kind === "edit"`) 파일을 `sessionRead.fileEdits`에 보충.
   - `analysis_runs`에 `session_snapshot_json`, `output_json`, `status = "completed"`, `finished_at`, `duration_ms` 저장.
8. **정리 (`finally`, R91~R92):**
   - 생성한 모든 임시 worktree 제거(`git worktree remove --force` + `prune`) 및 `runs/<runId>/` 폴더 삭제. `pgids_json = "[]"`.

### W3. 코드 준비 (`prepareCode`, R87~R91)

```
1. workspace의 repos/repo_copies/outside_copies를 읽는다.
2. 세션이 고친 FileEdit 경로들과 session.summary.cwds마다 identifyRepoAt(path)으로 (repoKey, topLevel)을 확인한다.
3. 등록된 각 repo에 대해:
   - 세션의 수정 파일이나 cwds가 그 repo의 사본을 가리키면 그 사본을 선택 (여러 개면 수정 파일이 가장 많은/마지막 사본)
   - 아니면 repo.defaultCopyPath 선택
4. 작업 폴더 root 밖인 사본 경로를 outsideAddDirs에 모은다.
5. targetEdits = fileEdits.filter(e => e.after.state === "known" && !e.shellMentionAfterLastEdit)
6. mismatches = findMismatches(targetEdits, selectedCopyPathOfRepo)
7. if mismatches.length == 0:
     basis = "session_copy"
8. else:
     missingRepos = mismatches가 속한 repo들
     branch = lastNonEmpty(summary.branches)
     createdWorktrees = []
     if branch != null:
       for repo in missingRepos:
         if hasLocalBranch(repo.copyPath, branch):
           wtDir = join(dataDir.worktrees, `${runId}-${idx}`)
           if addDetachedWorktree(repo.copyPath, wtDir, branch):
             createdWorktrees.push({ repoCopy: repo.copyPath, wtDir })
             repo.copyPath = wtDir; repo.usedTempWorktree = true
     if createdWorktrees.length > 0:
       mismatches2 = findMismatches(targetEdits, updatedCopyPathOfRepo)
       if mismatches2.length == 0:
         basis = "temp_worktree"; warnings.push("세션 브랜치의 임시 worktree에서 분석합니다.")
       else:
         cleanup(createdWorktrees) // 원래 사본으로 되돌림
         basis = "current_fallback"; warnings.push("세션의 수정이 이 코드에 없음: ...")
     else:
       basis = "current_fallback"; warnings.push("세션의 수정이 이 코드에 없음: ...")
9. 각 repo의 최종 copyPath에서 git commit, branch, dirty를 읽어 CodeState 완성.
```

### W4. 시작 복구 (`recoverOnStart`, R102)

1. DB에서 `status NOT IN ('completed', 'failed', 'cancelled')`인 `analysis_runs` 행을 조회한다.
2. 각 행에 기록된 `pgids_json`의 pid마다 살아 있으면 `killGroup(pid)`(SIGTERM → 3초 뒤 SIGKILL)를 보낸다.
3. 해당 행들의 `status = 'failed'`, `failure_code = 'server_restart'`, `pgids_json = '[]'`, `finished_at = now`로 업데이트한다.
4. `dataDir.worktrees` 아래 남은 폴더마다 git worktree 정보를 확인해 가능하면 `git worktree remove --force` + `prune`, 아니면 폴더 삭제를 수행한다(기존 등록 레포들의 `defaultCopyPath`에도 `git worktree prune` 실행).
5. `dataDir.runs` 비우기 + `ingestInbox` 실행(기존 R13).

## 2. 알고리즘

### 2.1 `runClaude` 줄 읽기 및 실패 분류 (R82, R83)

```
stdout 바이트 스트림에서 0x0a('\n') 기준으로 줄 분할 (chunk 모으기, maxLineBytes = 64MiB):
  - 줄 길이 > maxLineBytes이면 skipping = true로 두고 다음 '\n'까지 버림 (줄 잃지 않고 메모리 보호)
  - 완전한 줄마다 parseStreamLine(line)
  - system/init -> checkInit
  - assistant ->
      countToolUses -> toolCalls += n; try { onProgress?.({ toolCalls }) } catch {}
      if msg.error is string -> lastAssistantError = msg.error
      if msg.api_error_status is number -> lastApiStatus = msg.api_error_status
  - api_retry ->
      if msg.error is string -> lastRetryError = msg.error
  - rate_limit_event ->
      if rate_limit_info.status == "rejected" or overageStatus == "rejected" -> sawRateLimitRejected = true
  - result -> result = msg

종료 판정 우선순위:
  1. 이미 finished(timeout / cancelled / start_check_failed) -> 그대로
  2. result != null && !sawInit -> start_check_failed
  3. result != null && result.subtype == "success" && result.is_error != true && "structured_output" in result -> ok
  4. 인증 실패 신호 확인 (classifyAuthError(result, lastAssistantError, lastRetryError, lastApiStatus)) -> auth_failed
  5. 사용량 한도 신호 확인 (classifyUsageLimit(result, lastAssistantError, lastRetryError, lastApiStatus, sawRateLimitRejected)) -> usage_limit
  6. result != null -> schema_mismatch
  7. result == null ->
      - 4번·5번 신호가 있었으면 각각 auth_failed / usage_limit
      - 아니면 process_exit (stderr tail 포함)
```

### 2.2 흐름 그래프 순환 검사 (`validateFlowOutput`, R96)

- 흐름마다 `steps`의 `ref`로 인접 리스트 `from -> to`를 구성해 DFS 3-color(0=미방문, 1=진행중, 2=완료)로 back-edge가 있으면 순환 오류 반환(`schema_mismatch`).

## 3. 상태 전이 (`AnalysisRun`)

| 현재 | 이벤트 | 다음 | 액션 |
|---|---|---|---|
| `queued` | 파이프라인 시작 | `reading_session` | `claude` 경로·버전 확인 |
| `reading_session` | `readSession` 완료 | `preparing_code` | `session_snapshot_json` 준비 |
| `preparing_code` | `prepareCode` 완료 | `analyzing` | 입력 파일 작성, 흐름 호출 시작 |
| `analyzing` | 흐름 + 모든 묶음 완료 & 합치기 성공 | `completed` | `output_json`·`session_snapshot_json` 저장, 임시 자원 정리 |
| `queued`~`analyzing` | 실패 (`auth_failed`, `usage_limit`, `timeout`, `schema_mismatch`, `incomplete_output`, `process_exit`, `start_check_failed`) | `failed` | `failure_code`, `failure_detail` 저장, `output_json = null`, 임시 자원 정리 |
| `queued`~`analyzing` | 취소 API 또는 서버 `stop` | `cancelled` | `AbortController.abort()`, 자식 그룹·임시 자원 정리 |
| `queued`~`analyzing` | 서버 재시작(`recoverOnStart`) | `failed` (`server_restart`) | 남은 pgid 종료, `worktrees/`·`runs/` 정리 |

## 4. 통합 지점

| 지점 | 방향 | 내용 |
|---|---|---|
| 2-2 세션·레포 | 2-2 → 2-3 | `WorkspaceRegistry`, `SessionIndex`, `readSession`, `identifyRepoAt`, `FileEdit` |
| 2-1 분석기·복구·서버 | 2-1 ↔ 2-3 | `runClaude`(개선), `recoverOnStart`(확장), `serve.ts`(`busy`/`stop`/라우트 연결) |
| 2-4 검증기·지도 | 2-3 → 2-4 | `analysis_runs.output_json`, `code_state_json`, `session_snapshot_json`을 검증하고 지도에 합침 |
| 2-6 화면 | 2-3 → 2-6 | `/api/workspaces/:id/analyses`, `/api/analyses/:id`, `/api/analyses/:id/cancel` (2-6이 SSE 진행 알림 추가) |
