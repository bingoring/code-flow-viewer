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
3. 응답(`reply.raw`)의 `close`에서 스트림을 끝내고 허브에서 뺀다(클라이언트가 떠났거나 응답이 끝남). `stream`의 `close`와 `error`도 같은 정리를 부른다(두 번 불려도 한 번만 정리).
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
  regDone = registry.shutdown()                   // R225: refuses and aborts git now; settles later
  step analysis   -> analysisRunner.shutdown()    // R103: the start-time refresh is already aborted
  step workspaces -> await regDone                // scans and refreshes have ended
  step events     -> hub.close()                  // ends every stream: in-flight drops at once
  step server     -> app.close(); wait while inFlight > 0 (max 3 s); closeAllConnections()   // R11
  step db         -> db.close()
```

계획 중 확인 1에서 스트림 둘을 연 채 이 순서로 멈추면 처리 중 요청이 12ms에 0이 되고 `app.close()`가 13ms에 끝났다. 스트림을 끝내지 않으면 `app.close()`가 끝나지 않았다.

### W4. 화면의 연결 관리 (R183~R185)

```
start and "visible": if state is off: openSource()
openSource(): es = new EventSource("/api/events"); state = connecting(errors 0)
es.onopen: state = live; every subscribed screen re-reads (R185: also the first open)
es.onerror(readyState):
  CLOSED (2)            -> es.close(); state = checking; checkStatus()
  CONNECTING (0), live  -> state = connecting(errors 1)        // the browser retries after retry: 3000
  CONNECTING (0), connecting(n) -> if n + 1 >= 2: es.close(); state = checking; checkStatus()
                                   else state = connecting(n + 1)
checkStatus(): GET /api/status
   401     -> state = no_session (App shows NO_SESSION_TEXT everywhere; terminal)
   network -> state = offline; after 10 s checkStatus()
   other   -> state = stopped(attempt n); after RETRY_DELAYS_MS[min(n, 2)] openSource()   // any answer but 401 (R184)
"hidden": if state is not no_session: es.close(); clear timers; state = off
"retry_now" (button 「다시 연결」): clear timers; openSource()
es.addEventListener(kind) -> parse data -> call handlers of that kind
```

전이는 `nextLiveState`(순수 함수)가 정하고, `LiveConnection`이 `EventSource`, 타이머, 문서의 보임 상태를 다룬다. 이 셋은 생성자로 넣으므로 가짜로 바꿔 DOM 없이 시험한다. 서버가 꺼졌을 때 브라우저가 `CONNECTING`에 머물든 `CLOSED`가 되든 상태 읽기에 닿는다(오류 두 번 또는 바로).

### W5. 세션 목록 읽기 (R186~R194)

1. `GET /api/workspaces` → 0개면 R189의 첫 상태.
2. 작업 폴더마다 `GET …/sessions`와 `GET …/analyses`를 함께 읽는다(`Promise.allSettled`). 실패한 작업 폴더는 `failed`에 모은다.
3. `mergeSessions`가 세션마다 작업 폴더와 그 세션의 실행(시작이 늦은 것부터)을 붙이고 시작 시각 순서로 정렬한다. (2026-12-23 계약 확장: 마지막 활동 시각 순서, [규칙 §1.3](business-rules.md#13-세션-목록))
4. 화면은 `filterSessions` → 앞에서 `PAGE_SIZE × pages`개만 골라 `dayGroupsOf`로 날짜별로 묶어 그린다.
5. 모든 다시 읽기는 화면의 `ReloadQueue` 하나를 지난다. `analysis` 알림은 `{all: false, analysesOf: {ws}}`를 요청해 그 작업 폴더의 `…/analyses`만 다시 읽고 그 작업 폴더의 세션에 붙인 실행을 바꾼다. `workspace` 알림과 `open`은 `{all: true}`를 요청한다(작업 폴더 목록, 세션, 분석을 모두 다시 읽고, 없어진 작업 폴더의 세션을 뺀다). 읽는 중에 온 요청은 합쳐 두었다가(`all`이 하나라도 있으면 `all`, 아니면 작업 폴더 집합의 합) 끝난 뒤 한 번 읽는다. 읽기가 겹치지 않으므로 바깥 사본 새로 고침 때문에 늦게 끝나는 전체 읽기(최대 3초)가 그 뒤에 온 분석 결과를 덮지 않는다.

### W6. 분석 시작 (R195~R200)

```
click 분석/다시 분석 (session s):
  open StartConfirm(s) (close any other)
  if runningRun(items) or status.activeRun: show blocked (R196); stop   // re-judged on every status event
  GET /api/workspaces/{ws}/sessions/{sid}/estimate
    ok  -> show estimate (R197)
    404 -> "세션 파일을 찾을 수 없습니다." or "작업 폴더가 지워졌습니다." + 세션 목록 다시 읽기
    err -> "예상을 계산하지 못했습니다." + 예상 다시 계산
click 분석 시작:
  POST /api/workspaces/{ws}/analyses {sessionId, confirm: estimate.requiresConfirmation, expectedCalls: estimate.estimatedCalls}
    202 -> location.hash = "#/analyses/" + id
    409 analysis_running -> re-read analyses; show blocked
    409 confirmation_required -> show the new estimate (also when the session grew past expectedCalls)
    404 / 503 / other -> alert text in the panel (R198)
```

서버 쪽 예상(R199)은 `AnalysisRunner.estimate`가 `doStart`의 3~4단계와 같은 함수(`findSessionAndScan`으로 뗌)를 잠금 없이 불러 계산한다. 예상끼리는 약속 사슬로 한 번에 하나씩 돈다. `start`도 같은 함수를 쓰고, 계산한 `estimatedCalls`가 요청의 `expectedCalls`보다 많으면 2-3의 `confirmation_required`로 거절한다(R198).

### W7. 진행 화면 (R202~R209)

1. 실행 상세를 읽고, 그 작업 폴더의 세션 목록에서 제목을 찾는다(실패는 제목 없이 계속).
2. `analysis` 알림의 `runId`가 이 실행이면 상세를 다시 읽는다. 상태가 바뀌었으면 상태 글을 바꾼다(호출 수만 바뀌면 그대로).
3. 상태가 `completed`가 되면 `GET /api/analyses/:id/flows`를 읽는다.
4. 진행 중이면 30초마다 지난 시간을 다시 계산한다.
5. 취소: 확인 → `POST …/cancel` → 200, 409 `analysis_not_running`, 404, 401이면 다시 읽음 → 포커스를 상태 글로. 그 밖은 「분석을 취소하지 못했습니다. 다시 누르세요.」(R209).

### W8. 작업 폴더 지우기 (R210, R211, R218)

```
DELETE /api/workspaces/:id {expectedAnalyses} (server, no await from the checks to COMMIT):
  body fails Zod strict -> 400 invalid_body
  if registry stopped -> 503 server_stopping
  ws = getWorkspace(id); if none -> 404
  if runner.busyWith(id) -> 409 analysis_running (+activeRunId)
  if registry.scanning(id) -> 409 scan_running
  counts = SELECT COUNT(*) FROM analysis_runs WHERE workspace_id = id; COUNT(*) FROM flows WHERE workspace_id = id
  if counts.analyses != expectedAnalyses -> 409 analyses_changed (+counts)
  BEGIN; DELETE FROM workspaces WHERE id = ?; writeWorkspacesFile()   // file first, then COMMIT (R47 order)
     file write fails -> ROLLBACK; 500 workspaces_file_write_failed
  COMMIT (fails -> ROLLBACK; rewrite the file from the DB; 500 internal_error)
  lastRefresh.delete(id); notify workspace {id}; 200 {deleted: counts}
```

`busyWith`와 `scanning`은 동기 함수이고, 확인부터 커밋까지 `await`가 없으므로 그 사이에 실행이나 찾기가 시작될 수 없다. 이미 돌던 새로 고침(`refreshOutsideCopies`)과 찾기 저장은 R211에 따라 같은 작업 폴더(id와 `registered_at`)가 없으면 쓰지 않는다. 화면은 확인을 펼칠 때 개수를 새로 읽고, 그사이 분석이 늘었으면 서버가 409로 막는다(결정 3).

### W9. 기본 사본 바꾸기 (R212, R216)

```
POST /api/workspaces/:id/default-copy {repoKey, path}:
  stopped -> 503; no ws -> 404; busyWith(id) -> 409 analysis_running; scanning(id) -> 409 scan_running
  repo = listRepos(id).find(key == repoKey) ?? 404 repo_not_found
  if path != null:
    if path not in repo.copies.map(c => c.path) -> 400 copy_not_found
    UPDATE repos SET default_copy_path = path, default_copy_by = 'owner'
  else:
    UPDATE repos SET default_copy_path = chooseDefaultCopy(repo.key, repo.copies, {root: ws.root}), default_copy_by = 'auto'   // 2-2 R55, unchanged
  notify workspace {id}; 200 {repos: listRepos(id)}
```

다음 찾기는 2-2 그대로 오너가 고른 사본이 아직 있으면 지킨다(`ownerDefaults`).

### W10. 레포 찾기의 멈춤과 시간 상한 (R225, R226)

```
scanWorkspace(root, env, {signal, budgetMs = 60_000}):
  deadline = now + budgetMs
  git(cwd, args) = runGit(cwd, args, {env, signal, timeoutMs: min(10_000, deadline - now)})
  repoKeyAt(dir, env, {signal, timeoutMs: min(10_000, deadline - now)})   // its "aborted" -> throw AbortError
  before each candidate dir and each worktree entry:
    if signal.aborted -> throw AbortError
    if now >= deadline -> timedOut = true; truncated = true; stop the loop
  a git result with reason "aborted" -> throw AbortError
registry.runScan(id, root, {firstScan}):
  registeredAt = getWorkspace(id).registeredAt
  outcome = await scanFn(root, env, {signal: this.abort.signal, ownerDefaults})
  if outcome.timedOut and not firstScan -> throw ScanTimeout (route: 503 scan_timeout)
  if getWorkspace(id)?.registeredAt != registeredAt -> return null         // R211: deleted, or a new workspace got the id
  BEGIN; replaceRepos; upsertOutsideCopies(with repo keys, R223); COMMIT
registry.shutdown():
  stopped = true; abort.abort()                                              // synchronous: before the analysis stop (R182)
  return Promise.allSettled([...running.values(), ...refreshing])
```

새로 고침(`refreshOutsideCopies`)도 같은 `signal`을 쓰고, 지금 집합에 없던 `refreshing` 집합에 자기 약속을 넣는다.

### W11. 시작 때 복구의 서브모듈 worktree (R224)

```
for each leftover dir wt in worktrees/:
  gitdir = read "gitdir: ..." from wt/.git
  common = dirname(dirname(gitdir))
  if basename(common) == ".git": owner = dirname(common)              // 2-3 as before
  else:
    commonReal = realpath(common) or skip
    owner = first registered copy c (default or not) with realpath(git -C c rev-parse --path-format=absolute --git-common-dir) == commonReal
  if owner: removeTempWorktree(owner, wt)  // --force --force: also a locked entry
  else if basename(common) != ".git": log "recovery left the worktree registration of an unregistered repo"
  rmSync(wt)
then remove the registrations below worktrees/ whose folder is gone, in every registered default copy (R-1 R349)
```

계획 중 확인 4: 서브모듈 레포가 등록돼 있으면 폴더가 지워진 등록은 시작할 때의 정리(R-1 R349)가 지우지만, 잠긴 등록(`git worktree add` 도중 멈춤)은 남는다. 등록된 사본으로 이중 force를 부르면 지워진다. 서브모듈 갈래에서는 `.git` 파일의 경로를 git에 직접 넘기지 않고 등록된 사본과 맞춰 본 것만 쓴다.

## 2. 알고리즘

### 2.1 칸의 분석 상태 `rowStateOf` (R192)

```
run = item.runs[0] (latest startedAt); if none -> none
status in {queued, reading_session, preparing_code, analyzing, verifying} -> running
status == failed -> failed; status == cancelled -> cancelled
completed: if !verified -> unverified; else if flowCount > 0 -> flows; else -> no_flows

latestVerifiedFlows(item):
  v = first run in item.runs (newest first) with status == completed and verified
  return v and v.flowCount > 0 ? {run: v, count: v.flowCount} : null
```

2-4의 `saveVerifiedRun`은 검증을 마친 저장에서만, 흐름 수와 상관없이 앞 `latest` 흐름을 대체한다(`mapStore.ts`의 1단계). 그래서 「지금 `latest`인 흐름」은 가장 늦은 검증 완료 실행의 흐름이고, 그 뒤의 실패, 취소, 진행 중 실행은 그 흐름을 바꾸지 않는다.

### 2.2 시작 폴더 이름 `startFolderLabel` (R190, R215)

```
if path == root -> name
if path is inside root -> name + "/" + relative(root, path)   // with "/" separators
else -> basename(path) + "(작업 폴더 밖 사본)"
```

기본 사본 선택의 항목(R215)은 괄호가 겹치지 않도록 따로 만든다.

```
branch = copy.branch ?? "브랜치 없음"
if copy.path is inside root (or == root) -> startFolderLabel(copy.path) + "(" + branch + ")"
else -> basename(copy.path) + "(" + branch + ")"   // no "(작업 폴더 밖 사본)" here
```

### 2.2.1 날짜 묶음 `dayGroupsOf` (R190)

```
day(item) = local date of item.session.startedAt in opts.timeZone (browser time zone when absent)
groups = consecutive runs of visible items with the same day (visible is already sorted newest first, R186)
label = Intl "12월 17일 목요일"; add the year when day's year != now's year
total = count of filtered items with that day
```

> 2026-12-23 계약 확장: `startedAt` 대신 마지막 활동 시각(`endedAt`, 없으면 `startedAt`)을 쓴다([규칙 §1.3](business-rules.md#13-세션-목록)).

### 2.3 찾기 `filterSessions` (R187)

```
q = query.normalize("NFC").trim().toLocaleLowerCase("ko-KR")
keep item if (workspaceId == null or item.workspace.id == workspaceId)
          and (q == "" or (title + "\n" + firstPrompt).normalize("NFC").toLocaleLowerCase("ko-KR").includes(q))
```

> 2026-12-23 계약 확장: `q`가 0~9, a~f, 「-」만으로 된 8자 이상이면 세션 id와도 비교한다([규칙 §1.3](business-rules.md#13-세션-목록)).

### 2.4 단계 `stepsOf`, `stoppedStepOf` (R205, R206)

```
order = [read, prepare, analyze, verify]
current = {queued: none, reading_session: read, preparing_code: prepare, analyzing: analyze, verifying: verify}
running: steps before current -> done, current -> current, after -> waiting (queued: all waiting)
completed: all done
failed/cancelled: s = stoppedStepOf(run); if s == null: no step list (R205)
                  before s -> done, s -> stopped, after -> waiting
stoppedStepOf: {queued: read, reading_session: read, preparing_code: prepare, analyzing: analyze, verifying: verify}[run.stoppedPhase] ?? null
```

`stoppedPhase`는 실패·취소를 쓰는 UPDATE가 같은 문장에서 직전 `status`를 옮겨 적은 값이다(R222). 시작 확인 실패(`start_check_failed`)는 `queued`에서, 합치기 실패(`MergeError` → `schema_mismatch`)는 `analyzing`에서 난다.

## 3. 상태 전이

### 3.1 연결 상태 (R183, R184)

| 지금 | 입력 | 다음 | 하는 일 |
|---|---|---|---|
| off | visible | connecting(0) | 연결 열기 |
| connecting, live | open | live | 화면들이 다시 읽음(첫 연결 포함) |
| live | error(0) | connecting(1) | 브라우저가 다시 연결 |
| connecting(0) | error(0) | connecting(1) | 브라우저가 다시 연결 |
| connecting(1 이상) | error(0) | checking | 연결 닫기, 상태 읽기 |
| connecting, live | error(2) | checking | 연결 닫기, 상태 읽기 |
| checking, offline | status_checked(unauthorized) | no_session | 타이머 멈춤 |
| checking, offline | status_checked(network) | offline | 10초 뒤 상태 읽기 |
| checking, offline | status_checked(ok) | stopped(n+1) | 5·10·30초 뒤 연결 열기 |
| stopped | 기다림 끝 | connecting(0) | 연결 열기 |
| stopped, offline | retry_now | connecting(0) | 타이머 멈춤, 연결 열기 |
| no_session | (모든 입력) | no_session | 없음(끝 상태) |
| no_session 말고 모두 | hidden | off | 연결 닫기, 타이머 멈춤 |

머리 글: connecting·checking은 「다시 연결하는 중」(첫 연결 중에는 글 없음), live는 「실시간 갱신 중」, stopped는 「실시간 갱신이 멈췄습니다.」, offline은 R183의 서버 없음 글, off는 글 없음이다. stopped와 offline의 글은 머리 막대가 아니라 막대 아래 띠에 「다시 연결」 버튼과 함께 두고, 30rem 이하에서는 live와 connecting·checking의 글을 화면 밖으로 옮긴다(R183).

### 3.2 시작 확인 (R195~R198)

`closed → loading_estimate → ready | blocked | estimate_failed → sending → (navigate) | blocked | ready(new estimate) | send_failed`. `blocked`는 `status` 알림마다 다시 판정해 진행 중인 실행이 없으면 `loading_estimate`로 간다. `settings` 알림은 `ready`에서 예상을 다시 읽되, 읽는 동안 앞 내용을 그대로 둔다. 제목 `h4`는 모든 상태에서 같다(R195, R228). Escape와 「취소」는 어느 상태에서든 `closed`이고 포커스를 누른 버튼으로 돌린다. `sending` 중에는 Escape를 받지 않는다.

### 3.3 실행 상태와 화면 (2-3 그대로)

`queued → reading_session → preparing_code → analyzing → verifying → completed`, 어디서든 `failed`나 `cancelled`. 진행 화면의 상태 글은 이 전이마다 한 번 바뀐다(R203).

## 4. 통합 지점

| 지점 | 바뀌는 것 |
|---|---|
| `serve.ts` | 허브 만들기, 실행기·작업 폴더 목록·점검기에 `notify` 넘기기, 설정 읽기 함수, 멈춤 단계 두 개(R182) |
| `buildApp` | `events`, `settings` 경로 등록, `status()`에 `activeRun` |
| `AnalysisRunner` | `notify`, `settings`, `busyWith`, `estimate`(한 번에 하나), `activeRun()`, `ActiveRun.workspaceId`·`sessionId`, `findSessionAndScan` 떼기, `expectedCalls` 확인 |
| `WorkspaceRegistry` | `remove`, `setDefaultCopy`, `scanning`, `shutdown`, `signal`, 시간 상한, R211 확인, `repo_key` 쓰기, `notify` |
| `ProbeRunner` | 시작과 끝에 `notify(status)` |
| `scan.ts`, `git.ts`, `repoKey.ts` | `signal`, 예산, `ScanOutcome`, `repoKeyAt`의 `signal`과 `aborted` |
| `analysisStore.ts` | 끝 상태 UPDATE 세 곳의 `stopped_phase`, 상세의 `stoppedPhase` |
| `prepareCode.ts` | 바깥 사본 입력에 `repoKey`(R223) |
| `recovery.ts` | 서브모듈 주인 찾기(R224) |
| `src/web` | 새 화면 셋, 공통 머리, 연결 관리(`LiveConnection`), 읽기 줄(`ReloadQueue`), 2-5의 `HomePage`·`RecentFlows` 지우기, 흐름 화면의 「세션 목록」 링크, `ErrorBoundary`의 `key` |
| `scripts/demo` | 데모가 새 첫 화면(세션 목록)에서 흐름까지 갈 수 있는지 확인하고 필요하면 고침(2-5 R171) |
