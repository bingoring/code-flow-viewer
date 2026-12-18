---
artifact: business-logic-model
build-spec: 2-6-session-list
status: DRAFT
updated: 2026-12-18
---

# Business Logic Model: 2-6 Session List and Settings

> 인덱스: [index.md](index.md). 규칙은 [business-rules.md](business-rules.md), 타입은 [domain-entities.md](domain-entities.md).

## 1. 워크플로

### W1. 알림 스트림 열기 (R178~R180)

1. 인증 훅(R19)과 Host 검사(R14)를 지난 `GET /api/events`가 `hub.open()`을 부른다. 거절이면 503 `{error}`로 답한다.
2. `PassThrough`를 만들고 `retry: 3000\n\n`을 쓴 뒤 `reply.header("content-type", "text/event-stream; charset=utf-8")`와 `reply.send(stream)`로 보낸다. 2-1의 onSend 훅이 R21 헤더를 붙인다(계획 중 확인 1).
3. `request.raw`의 `close`에서 스트림을 끝내고 허브에서 뺀다. `stream`의 `close`도 같은 정리를 부른다(두 번 불려도 한 번만 정리).
4. 25초 타이머가 `: \n\n`을 쓴다. `write`가 예외를 던지거나 스트림이 이미 끝났으면 정리한다.

### W2. 알림 내기와 모으기 (R181)

```
publish(e, {terminal}):
  if hub closed: return
  if e.kind != "analysis": send(e); return
  st = state[e.data.runId] ??= {lastSentAt: -inf, pending: null, timer: null}
  if terminal:
    clear st.timer; send(e); delete state[runId]; return
  if now - st.lastSentAt >= 500 and st.timer == null:
    send(e); st.lastSentAt = now; return
  st.pending = e
  if st.timer == null:
    st.timer = setTimer(500 - (now - st.lastSentAt) clamped to [0, 500], () => {
      st.timer = null; if st.pending: send(st.pending); st.lastSentAt = now; st.pending = null
    })
send(e): for each stream: write("event: " + e.kind + "\ndata: " + JSON.stringify(e.data) + "\n\n")
```

실행기는 `notify`를 DB 쓰기 바로 뒤에 부른다. 끝 알림은 `execute`의 `finally`에서 끝 행을 쓰고 정리를 마친 뒤 `terminal: true`로 낸다. 그래서 화면이 끝 알림을 받고 읽으면 늘 끝 행을 본다.

### W3. 서버 멈춤 (R182, R225)

```
stop(reason):
  step probe      -> probe.shutdown()
  step analysis   -> analysisRunner.shutdown()    // R103
  step workspaces -> registry.shutdown()          // R225: abort git, await scans and refreshes
  step events     -> hub.close()                  // ends every stream: in-flight drops at once
  step server     -> app.close(); wait while inFlight > 0 (max 3 s); closeAllConnections()   // R11
  step db         -> db.close()
```

계획 중 확인 1에서 스트림 둘을 연 채 이 순서로 멈추면 처리 중 요청이 12ms에 0이 되고 `app.close()`가 13ms에 끝났다. 스트림을 끝내지 않으면 `app.close()`가 끝나지 않았다.

### W4. 화면의 연결 관리 (R183~R185)

```
on module start and on "visible": if state.kind in {off}: openSource()
openSource(): es = new EventSource("/api/events"); state = connecting
es.onopen: state = live; if not first open: reopened -> every subscribed screen re-reads
es.onerror: if es.readyState == CONNECTING: state = connecting (browser retries after retry: 3000)
            else (CLOSED): checkStatus()
checkStatus(): GET /api/status
   401     -> state = no_session (App shows NO_SESSION_TEXT everywhere)
   network -> state = offline; after 10 s checkStatus()
   200     -> state = stopped(attempt n); after RETRY_DELAYS_MS[min(n, 2)] openSource()
"hidden": es.close(); clear timers; state = off
"retry_now" (button 「다시 연결」): clear timers; openSource()
es.addEventListener(kind) -> parse data -> call handlers of that kind
```

전이는 `nextLiveState`(순수 함수)가 정하고, `serverEvents.ts`의 작은 바깥 층이 `EventSource`, 타이머, `document.visibilityState`를 다룬다.

### W5. 세션 목록 읽기 (R186~R194)

1. `GET /api/workspaces` → 0개면 R189의 첫 상태.
2. 작업 폴더마다 `GET …/sessions`와 `GET …/analyses`를 함께 읽는다(`Promise.allSettled`). 실패한 작업 폴더는 `failed`에 모은다.
3. `mergeSessions`가 세션마다 작업 폴더와 그 세션의 실행(시작이 늦은 것부터)을 붙이고 시작 시각 순서로 정렬한다.
4. 화면은 `filterSessions` → 앞에서 `PAGE_SIZE × pages`개만 그린다.
5. `analysis` 알림: 그 작업 폴더의 `…/analyses`만 다시 읽어 그 작업 폴더의 세션에 붙인 실행을 바꾼다. `workspace` 알림: 작업 폴더 목록을 다시 읽고, 그 작업 폴더가 있으면 세션과 분석을 다시 읽고, 없으면 그 작업 폴더의 세션을 뺀다.

### W6. 분석 시작 (R195~R200)

```
click 분석/다시 분석 (session s):
  open StartConfirm(s) (close any other)
  if runningRun(items) or status.activeRunId: show blocked (R196); stop
  GET /api/workspaces/{ws}/sessions/{sid}/estimate
    ok  -> show estimate (R197)
    404 -> "세션 파일을 찾을 수 없습니다. 세션 목록을 다시 읽으세요."
    err -> "예상을 계산하지 못했습니다." + 예상 다시 계산
click 분석 시작:
  POST /api/workspaces/{ws}/analyses {sessionId, confirm: estimate.requiresConfirmation}
    202 -> location.hash = "#/analyses/" + id
    409 analysis_running -> re-read analyses; show blocked
    409 confirmation_required -> show the new estimate
    404 / 503 / other -> alert text in the panel (R198)
```

서버 쪽 예상(R199)은 `AnalysisRunner.estimate`가 `doStart`의 3~4단계와 같은 함수(`findSessionAndScan`으로 뗌)를 잠금 없이 불러 계산한다. `start`도 같은 함수를 쓴다.

### W7. 진행 화면 (R202~R209)

1. 실행 상세를 읽고, 그 작업 폴더의 세션 목록에서 제목을 찾는다(실패는 제목 없이 계속).
2. `analysis` 알림의 `runId`가 이 실행이면 상세를 다시 읽는다. 상태가 바뀌었으면 상태 글을 바꾼다(호출 수만 바뀌면 그대로).
3. 상태가 `completed`가 되면 `GET /api/analyses/:id/flows`를 읽는다.
4. 진행 중이면 30초마다 지난 시간을 다시 계산한다.
5. 취소: 확인 → `POST …/cancel` → 200/409면 다시 읽음 → 포커스를 상태 글로.

### W8. 작업 폴더 지우기 (R210, R211, R218)

```
DELETE /api/workspaces/:id (server, no await from the checks to COMMIT):
  if registry stopped -> 503 server_stopping
  ws = getWorkspace(id); if none -> 404
  if runner.busyWith(id) -> 409 analysis_running (+activeRunId)
  if registry.scanning(id) -> 409 scan_running
  counts = SELECT COUNT(*) FROM analysis_runs WHERE workspace_id = id; COUNT(*) FROM flows WHERE workspace_id = id
  BEGIN; DELETE FROM workspaces WHERE id = ?; writeWorkspacesFile()   // file first, then COMMIT (R47 order)
     file write fails -> ROLLBACK; 500 workspaces_file_write_failed
  COMMIT (fails -> ROLLBACK; rewrite the file from the DB; 500 internal_error)
  lastRefresh.delete(id); notify workspace {id}; 200 {deleted: counts}
```

`busyWith`와 `scanning`은 동기 함수이고, 확인부터 커밋까지 `await`가 없으므로 그 사이에 실행이나 찾기가 시작될 수 없다. 이미 돌던 새로 고침(`refreshOutsideCopies`)과 찾기 저장은 R211에 따라 작업 폴더가 없으면 쓰지 않는다.

### W9. 기본 사본 바꾸기 (R212, R216)

```
POST /api/workspaces/:id/default-copy {repoKey, path}:
  stopped -> 503; no ws -> 404; busyWith(id) -> 409 analysis_running; scanning(id) -> 409 scan_running
  repo = listRepos(id).find(key == repoKey) ?? 404 repo_not_found
  if path != null:
    if path not in repo.copies.map(c => c.path) -> 400 copy_not_found
    UPDATE repos SET default_copy_path = path, default_copy_by = 'owner'
  else:
    UPDATE repos SET default_copy_path = pickDefaultCopy(repo.key, repo.displayName, ws.root, repo.copies), default_copy_by = 'auto'
  notify workspace {id}; 200 {repos: listRepos(id)}
```

다음 찾기는 2-2 그대로 오너가 고른 사본이 아직 있으면 지킨다(`ownerDefaults`).

### W10. 레포 찾기의 멈춤과 시간 상한 (R225, R226)

```
scanWorkspace(root, env, {signal, budgetMs = 60_000}):
  deadline = now + budgetMs
  git(cwd, args) = runGit(cwd, args, {env, signal, timeoutMs: min(10_000, deadline - now)})
  before each candidate dir and each worktree entry:
    if signal.aborted -> throw AbortError
    if now >= deadline -> timedOut = true; truncated = true; stop the loop
  a git result with reason "aborted" -> throw AbortError
registry.runScan(id, root, {firstScan}):
  outcome = await scanFn(root, env, {signal: this.abort.signal, ownerDefaults})
  if outcome.timedOut and not firstScan -> throw ScanTimeout (route: 503 scan_timeout)
  if not getWorkspace(id) -> return null                                    // R211
  BEGIN; replaceRepos; upsertOutsideCopies(with repo keys, R223); COMMIT
registry.shutdown():
  stopped = true; abort.abort(); await Promise.allSettled([...running.values(), ...refreshing])
```

새로 고침(`refreshOutsideCopies`)도 같은 `signal`을 쓰고, 지금 집합에 없던 `refreshing` 집합에 자기 약속을 넣는다.

### W11. 시작 때 복구의 서브모듈 worktree (R224)

```
for each leftover dir wt in worktrees/:
  gitdir = read "gitdir: ..." from wt/.git
  common = dirname(dirname(gitdir))
  if basename(common) == ".git": owner = dirname(common)              // as before
  else:
    commonReal = realpath(common) or skip
    owner = first registered default copy c with realpath(git -C c rev-parse --path-format=absolute --git-common-dir) == commonReal
  if owner: removeTempWorktree(owner, wt)  // --force --force: also a locked entry
  else if basename(common) != ".git": log "recovery left the worktree registration of an unregistered repo"
  rmSync(wt)
then prune every registered default copy (as before)
```

계획 중 확인 2: 서브모듈 레포가 등록돼 있으면 폴더가 지워진 등록은 기존의 prune이 정리하지만, 잠긴 등록(`git worktree add` 도중 멈춤)은 남는다. 등록된 사본으로 이중 force를 부르면 지워진다.

## 2. 알고리즘

### 2.1 칸의 분석 상태 `rowStateOf` (R192)

```
run = item.runs[0] (latest startedAt); if none -> none
status in {queued, reading_session, preparing_code, analyzing, verifying} -> running
status == failed -> failed; status == cancelled -> cancelled
completed: if !verified -> unverified; else if flowCount > 0 -> flows; else -> no_flows
```

### 2.2 시작 폴더 이름 `startFolderLabel` (R190, R215)

```
if path == root -> name
if path is inside root -> name + "/" + relative(root, path)   // with "/" separators
else -> basename(path) + "(작업 폴더 밖 사본)"
```

### 2.3 찾기 `filterSessions` (R187)

```
q = query.normalize("NFC").trim().toLocaleLowerCase("ko-KR")
keep item if (workspaceId == null or item.workspace.id == workspaceId)
          and (q == "" or (title + "\n" + firstPrompt).normalize("NFC").toLocaleLowerCase("ko-KR").includes(q))
```

### 2.4 단계 `stepsOf`, `stoppedStepOf` (R205, R206)

```
order = [read, prepare, analyze, verify]
current = {queued: none, reading_session: read, preparing_code: prepare, analyzing: analyze, verifying: verify}
running: steps before current -> done, current -> current, after -> waiting (queued: all waiting)
completed: all done
failed/cancelled: s = stoppedStepOf(run); before s -> done, s -> stopped, after -> waiting
stoppedStepOf: codeState == null ? (claudeVersion == null ? read : prepare)
             : completedCalls < totalCalls ? analyze : verify
```

## 3. 상태 전이

### 3.1 연결 상태 (R183, R184)

| 지금 | 입력 | 다음 | 하는 일 |
|---|---|---|---|
| off | visible | connecting | 연결 열기 |
| connecting | open | live | 첫 연결이 아니면 화면들이 다시 읽음 |
| live | error(0) | connecting | 브라우저가 다시 연결 |
| live, connecting | error(2) | (그대로) | 상태 읽기 |
| (아무 상태) | status_checked(unauthorized) | no_session | 연결 닫기 |
| (아무 상태) | status_checked(network) | offline | 10초 뒤 상태 읽기 |
| (아무 상태) | status_checked(ok) | stopped(n+1) | 5·10·30초 뒤 연결 열기 |
| stopped, offline | retry_now | connecting | 연결 열기 |
| (아무 상태) | hidden | off | 연결 닫기, 타이머 멈춤 |

### 3.2 시작 확인 (R195~R198)

`closed → loading_estimate → ready | blocked | estimate_failed → sending → (navigate) | blocked | ready(new estimate) | send_failed`. Escape와 「취소」는 어느 상태에서든 `closed`이고 포커스를 누른 버튼으로 돌린다. `sending` 중에는 Escape를 받지 않는다.

### 3.3 실행 상태와 화면 (2-3 그대로)

`queued → reading_session → preparing_code → analyzing → verifying → completed`, 어디서든 `failed`나 `cancelled`. 진행 화면의 상태 글은 이 전이마다 한 번 바뀐다(R203).

## 4. 통합 지점

| 지점 | 바뀌는 것 |
|---|---|
| `serve.ts` | 허브 만들기, 실행기·작업 폴더 목록·점검기에 `notify` 넘기기, 설정 읽기 함수, 멈춤 단계 두 개(R182) |
| `buildApp` | `events`, `settings` 경로 등록, `status()`에 `activeRunId` |
| `AnalysisRunner` | `notify`, `settings`, `busyWith`, `estimate`, `ActiveRun.workspaceId`, `findSessionAndScan` 떼기 |
| `WorkspaceRegistry` | `remove`, `setDefaultCopy`, `scanning`, `shutdown`, `signal`, 시간 상한, R211 확인, `repo_key` 쓰기, `notify` |
| `ProbeRunner` | 시작과 끝에 `notify(status)` |
| `scan.ts`, `git.ts` | `signal`, 예산, `pickDefaultCopy` 떼기, `ScanOutcome` |
| `prepareCode.ts` | 바깥 사본 입력에 `repoKey`(R223) |
| `recovery.ts` | 서브모듈 주인 찾기(R224) |
| `src/web` | 새 화면 셋, 공통 머리, 연결 관리, 2-5의 `HomePage`·`RecentFlows` 지우기 |
| `scripts/demo` | 데모가 새 첫 화면(세션 목록)에서 흐름까지 갈 수 있는지 확인하고 필요하면 고침(2-5 R171) |
