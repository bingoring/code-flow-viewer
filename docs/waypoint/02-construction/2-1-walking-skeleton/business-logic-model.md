---
artifact: business-logic-model
build-spec: 2-1-walking-skeleton
status: DRAFT
updated: 2026-12-10
---

# Business Logic Model: 2-1 Walking Skeleton

> 무엇이 어떤 순서로 도는지다. 규칙은 [business-rules.md](business-rules.md)의 번호로 가리키고, 데이터 모양은 [domain-entities.md](domain-entities.md)에 있다.

## 1. 주요 워크플로

### W1. 열기 명령 (`/code-flow-viewer:open` → `cfv open`)

1. **트리거:** 오너가 세션에서 열기 스킬을 부른다. 스킬의 셸 실행 줄이 런처를 부른다(R39).
2. **단계:**
   1. 런처(sh)가 Node 24 이상을 찾고 `server.mjs open`을 실행한다(R37).
   2. `main.ts`가 `os.homedir()`로 데이터 폴더를 정하고 `ensureDataDir`로 만든다(R1, R2).
   3. 시작 잠금을 잡는다(R5).
   4. `server.json`을 읽고 서버를 확인한다(R6). §2의 「열기 판단」대로 쓸 서버를 정한다(R7).
   5. 새로 띄워야 하면 `spawnDetachedServer`로 띄우고 `waitForReady`로 기다린다(R4, R10).
   6. 잠금을 푼다.
   7. 서버에 열기 토큰을 받아(`POST /cli/open-token`) 주소를 출력한다(R38).
3. **결과:** 서버 하나가 돌고, 스킬 출력에 화면 주소가 남는다. 오너가 주소를 열면 W4로 이어진다.
4. **적용 규칙:** R1, R2, R4~R7, R10, R37~R39.

### W2. 서버 시작 (`server.mjs serve`)

1. **트리거:** W1의 떼어 띄우기, 또는 개발할 때 직접 실행.
2. **단계:**
   1. 데이터 폴더를 만들고 루트 권한을 맞춘다(R2).
   2. `cfv.db`를 열고(WAL, `foreign_keys=ON`, `busy_timeout=5000`) 마이그레이션을 적용한다.
   3. 시작 복구를 한다(R13): `runs/` 비우기, inbox 읽기.
   4. 화면 파일을 메모리에 읽는다(R33).
   5. 접근 키와 `instanceId`를 만들고, Fastify 앱을 만든다.
   6. 127.0.0.1의 47310번, 안 되면 0번으로 연다(R8).
   7. `server.json`을 원자적으로 쓴다(R9).
   8. 5초마다 inbox를 읽는 타이머를 건다(R35).
   9. SIGTERM, SIGINT에 멈춤(W3의 4번)을 건다.
3. **결과:** 응답하는 서버와 `server.json`. 로그에 `listening on 127.0.0.1:<port> version <버전>` 한 줄.
4. **적용 규칙:** R2, R8, R9, R13, R33, R35.

### W3. 멈춤 명령 (`/code-flow-viewer:stop` → `cfv stop [--force]`)

1. **트리거:** 오너가 멈춤 스킬을 부르거나, 출력된 `--force` 명령을 실행한다.
2. **단계:**
   1. `server.json`을 읽고 서버를 확인한다(R6). 없으면 「서버가 꺼져 있습니다.」
   2. `busy`가 참이고 `--force`가 없으면 안내를 출력하고 끝 코드 3(R38).
   3. `POST /cli/stop`을 보낸다.
   4. 서버는 응답한 뒤 멈춘다(R11): 먼저 점검 호출을 취소해 프로세스 그룹을 끝내고(R31), 요청 받기를 멈추고, 처리 중인 요청이 끝나기를 최대 3초 기다린 뒤 남은 연결을 닫고, 타이머를 멈추고, DB를 닫고, 자기 `server.json`을 지우고 끝난다.
   5. 런처는 서버 확인이 실패하고 서버 pid가 끝날 때까지 최대 10초 기다린 뒤 「서버를 멈췄습니다.」. 10초가 지나면 `code-flow-viewer 오류: 서버가 10초 안에 멈추지 않았습니다.`, 끝 코드 1
3. **적용 규칙:** R6, R11, R31, R38.

### W4. 처음 화면 열기

1. 브라우저가 `GET /open?token=…`을 보낸다. Host 검사(R14) 뒤 토큰을 쓰고 쿠키를 붙여 `/`로 보낸다(R17, R18).
2. 브라우저가 `GET /`를 쿠키와 함께 보낸다. 쿠키 검사(R19) 뒤 `index.html`을 낸다(R34).
3. 화면이 `GET /api/status`를 부르고 상태를 그린다(§6).

### W5. 분석기 점검

1. **트리거:** 화면의 「분석기 점검」 버튼. 화면이 `POST /api/analyzer/probe`를 보낸다(브라우저가 `Origin`을 붙인다).
2. **단계:**
   1. Host, 쿠키, `Origin` 검사(R14, R19, R20).
   2. 점검이 돌고 있으면 409(R32).
   3. `findClaude`, `claudeVersion`으로 실행 파일과 버전을 확인한다(R24, R25). 실패하면 그 결과를 바로 돌려준다.
   4. `runs/probe-<uuid>/`를 만들고 `runClaude`를 부른다(R26~R31).
   5. 폴더를 지우고 결과를 `lastProbe`에 두고 응답한다.
3. **결과:** `ProbeResult`. 점검이 도는 동안 `/cli/health`의 `busy`가 참이다.

### W6. inbox 읽기

1. **트리거:** 서버 시작(W2의 3번)과 5초 타이머.
2. **단계:** §2의 「inbox 읽기」.
3. **결과:** `session_start_events`의 행, 지운 파일, `rejected/`로 옮긴 파일.

### W7. SessionStart 훅

1. **트리거:** 새 세션 시작(매처 `startup`, `async: true`).
2. **단계:** 표준 입력을 다 읽는다 → 데이터 폴더와 `workspaces`가 있는지 본다 → 세션 폴더와 일치하는 W를 찾는다 → 레포마다 `head`와 `branch`를 읽는다 → 임시 파일에 JSON을 쓰고 `mv`한다(R36).
3. **결과:** inbox 파일 하나, 또는 아무것도 없음. 표준 출력은 비어 있다.

## 2. 알고리즘

### 열기 판단 (R6, R7)

```
withStartLock(startLock):
  info = readServerInfo(serverJson)
  h = info ? health(info) : null          # R6: 1초, 키 헤더, app·instanceId 확인
  notice = null
  if h and h.version == myVersion:
    target = info
  elif h and h.busy:
    target = info
    notice = "옛 버전 서버(" + h.version + ")가 분석 중이라 그대로 씁니다."
  else:
    if h: requestStop(info); waitUntil(health(info) == null and !alive(info.pid), 10s) or fail("옛 서버가 멈추지 않습니다.")
    child = spawnDetachedServer(serverScript, dataDir, allowlistedEnv(process.env))
    target = waitForReady(dataDir, child.pid, 10s) or (kill child; fail(로그 경로))
url = requestOpenToken(target)
print "code-flow-viewer 화면: " + url
if notice: print notice
```

- 잠금 안에서 서버를 정하고, 토큰 요청은 잠금 밖에서 한다.

### 시작 잠금 (R5)

```
deadline = now + 15s
me = random hex
missingBefore = false
loop:
  tmp = startLock + "." + pid + "." + random hex
  mkdir(tmp); write tmp/owner "<pid> <now ms> <me>"   // 쓰기가 실패하면 tmp를 지우고 던진다
  try rename(tmp, startLock) → return release   // 빈 startLock 폴더는 rename이 덮어쓴다
  catch (EEXIST, ENOTEMPTY):
    rm -rf tmp
    seen = read startLock/owner                  // missing(ENOENT) | bad(읽기 실패, 필드 세 개가 아님) | {pid, ms, token}
    if seen == missing and !missingBefore:       // 막 풀리는 중일 수 있다
      missingBefore = true; continue             // 기다리지 않고 다시 잡아 본다
    if seen == missing:                          // 개수로는 낡음을 판정하지 않는다(R5)
      st = lstat(startLock)                      // 없으면(ENOENT) 막 풀린 것이다
      stale = st 있음 and now - st.mtime > 30s     // owner 없는 오래된 폴더 = 망가진 잠금
    else:
      missingBefore = false
      stale = seen == bad or !alive(seen.pid) or now - seen.ms > 30s
      if stale and read startLock/owner != seen: stale = false   // 판정한 뒤 다시 읽어, 그새 주인이 풀고 끝나 바뀐 잠금은 건드리지 않고 기다린다
    if stale:
      moved = startLock + ".stale." + pid + "." + random hex
      try rename(startLock, moved) catch ENOENT: continue   // 다른 쪽이 먼저 치웠다
      if moved가 판정한 그 잠금이다(owner가 같다. missing이면 lstat의 inode가 같다): rm -rf moved
      else: try rename(moved, startLock); continue          // 그사이 새로 잡힌 잠금이었다
      continue
    if now > deadline: throw StartLockTimeoutError
    sleep 100ms
release (finally 안, 오류는 모두 무시하고 fn의 결과나 오류를 그대로 돌려준다):
  if read startLock/owner의 난수 == me:
    rel = startLock + ".release." + pid + "." + random hex
    rename(startLock, rel); rm -rf rel          // 빈 startLock이 남는 틈을 만들지 않는다
```

### 분석기 호출 (R26~R31)

```
if call.signal?.aborted: return cancelled("시작 전에 취소됨") (프로세스를 띄우지 않는다)
try child = spawn(claudePath, buildClaudeArgs(call), { cwd, env: allowlistedEnv(env), detached: true, stdio: pipe })
catch e: return process_exit("실행 오류(<code>)")             // 동기로 던지는 경우(예: cwd가 파일이면 ENOTDIR)
child.on("error", e → finish("process_exit", "실행 오류(<code>)"))        // ENOENT, EACCES
child.stdin.on("error", e → finish("process_exit", "표준 입력 쓰기 오류(<code>)"))  // EPIPE
state = { sawInit: false, result: null, toolCalls: 0, stderrTail: "" (마지막 4KB) }
timer = setTimeout(timeoutMs → finish("timeout", "시간 초과(<ms>ms)"))
call.signal?.addEventListener("abort", → finish("cancelled", "취소됨"), { once: true })
if child.pid: try call.onSpawn?.(child.pid) catch: finish("process_exit"); return   // 타이머와 리스너를 건 뒤에 부른다
child.stdin.end(call.prompt)
for each stdout line:
  msg = parseStreamLine(line); if msg == null: continue
  if msg is system/init and not state.sawInit:
    state.sawInit = true
    c = checkInit(msg); if !c.ok: finish("start_check_failed", c.detail)
  elif msg is assistant: state.toolCalls += count tool_use blocks; onProgress
  elif msg is result: state.result = msg
on child close(code, signal):
  if finished: return
  if state.result and !state.sawInit: finish("start_check_failed", "시작 메시지(system/init)를 받지 못했습니다.")
  elif state.result:
    ok = result.subtype == "success" and result.is_error != true and "structured_output" in result
    ok ? success : finish("schema_mismatch", subtype + result 앞 200자)
  else finish("process_exit", "끝 코드 <n>" 또는 "신호 <SIG>" + " " + stderrTail)   // 합쳐 500자 이하가 되게 stderrTail의 앞을 자른다
finish(failure) = 처음 한 번만: 타이머와 abort 리스너 해제, pid가 있고 그룹이 살아 있으면 killGroup(R31), outcome 확정
// killGroup의 SIGKILL 타이머는 unref하지 않는다. 서버가 멈출 때도 3초 뒤의 SIGKILL이 나가야 한다(R11, R31)
// 설명 가운데 스펙이 정하지 않은 부분은 짧은 한국어로 쓴다(시작 전에 취소됨, 취소됨, 시간 초과, 끝 코드, 신호 등)
```

`ProbeRunner.run()`은 첫 `await` 전에 `running`을 참으로 바꾸고 AbortController를 만든다. `cancel()`은 그 컨트롤러를 중단한다. `claudeVersion`을 기다린 뒤에도 중단되었는지 먼저 보고, 중단되었으면 `runClaude`를 부르지 않고 `cancelled`를 기록한다.

### inbox 읽기 (R35)

```
for name in sort(readdir(inbox)) where name ends with ".json":
  text = read(inbox/name)
  parsed = try JSON.parse → SessionStartEventFileSchema.safeParse
  if !parsed.ok: rename → inbox/rejected/name; log "inbox rejected <name>"; continue
  insertSessionStartEvent(db, { sessionId: hookInput.session_id, workspace, cwd, occurredAt: at, receivedAt: now, repos })
  unlink(inbox/name)
```

## 3. 상태 전이

### 점검 호출 (`ProbeRunner`)

| 현재 | 이벤트 | 다음 | 액션 | 가드 |
|---|---|---|---|---|
| 쉼 | 점검 요청 | 도는 중 | 실행 파일 확인, `runClaude` | R32 |
| 도는 중 | 점검 요청 | 도는 중 | 409 | R32 |
| 도는 중 | 결과 | 쉼 | `lastProbe` 갱신, 폴더 지우기 | |
| 도는 중 | 서버 멈춤 | 끝 | 취소, 그룹 끝내기 | R11, R31 |

### 열기 토큰

| 현재 | 이벤트 | 다음 |
|---|---|---|
| 없음 | `POST /cli/open-token` | 살아 있음 |
| 살아 있음 | `/open`에서 씀 | 없음(쿠키 발급) |
| 살아 있음 | 10분 지남, 또는 21번째 토큰 발급 | 없음 |

## 4. 시퀀스

```
오너 ─ /code-flow-viewer:open ─▶ Claude Code(스킬 셸 실행) ─▶ bin/cfv(sh) ─▶ node server.mjs open
  open ─ start.lock 잡기(R5)
  open ─ GET /cli/health (x-cfv-key) ─▶ 옛 서버(있으면)
  open ─ spawn detached: node server.mjs serve (env 허용 목록, stdout/stderr → logs/server.log)
        serve ─ DB·마이그레이션 ─ 복구 ─ 화면 파일 ─ listen ─ server.json
  open ─ server.json의 pid 확인, GET /cli/health
  open ─ start.lock 풀기
  open ─ POST /cli/open-token ─▶ serve ─ { url }
  open ─ stdout "code-flow-viewer 화면: <url>" ─▶ 스킬 내용 ─▶ Claude가 오너에게 주소를 보인다
오너 ─ 주소 열기 ─▶ GET /open?token ─▶ 303 + Set-Cookie ─▶ GET / ─▶ GET /api/status
오너 ─ 「분석기 점검」 ─▶ POST /api/analyzer/probe ─▶ serve ─ spawn claude -p … (detached) ─▶ ProbeResult
```

## 5. 통합 지점

| 대상 | 호출 시점 | 요지 | 실패 처리 |
|---|---|---|---|
| `claude` CLI | 점검 호출(W5) | 인자는 R26, 표준 입력은 프롬프트, 표준 출력은 stream-json | R28~R31의 실패 이유. 다시 시도하지 않는다 |
| `claude --version` | 점검 호출마다 | 출력 첫 줄 | R25 |
| git CLI | 훅(W7) | `rev-parse HEAD`, `symbolic-ref --short -q HEAD` | 그 레포를 뺀다 |
| 파일 시스템 | 전부 | 데이터 폴더 | R2, R13, R35 |
| Claude Code 플러그인 로더 | 세션 시작, 스킬 호출 | `CLAUDE_PLUGIN_ROOT`는 레포의 `plugin/`을 가리킨다(로컬 경로 마켓플레이스) | 오너 단계에서 확인 |

## 6. 자리표시 화면 (frontend-components 대신)

2-6의 설정 화면이 이 화면을 대체한다. 화면 작업은 interfaces.dev 스킬(`better-layout`, `better-writing`)을 따른다.

- **구성:** 제목 「code-flow-viewer」, 부제 「서버 상태」. 그 아래 정의 목록(`<dl>`): 버전, 시작 시각, 데이터 폴더, 저장소 마이그레이션 번호, 세션 시작 기록 수. 그 아래 「분석기 점검」 버튼과 결과 영역(결과, Claude Code 경로와 버전, 걸린 시간, 도구 호출 수, 실패 설명).
- **상태:**

| 상태 | 조건 | 보이는 것 |
|---|---|---|
| 불러오는 중 | `GET /api/status` 응답 전 | 「서버 상태를 불러오는 중입니다.」 |
| 불러옴 | 200 | 위 구성. 점검 중이면 버튼을 끄고 「분석기를 점검하는 중입니다.」 |
| 세션 없음 | 401 | 「화면을 열려면 열기 명령(/code-flow-viewer:open)을 실행하세요.」 |
| 오류 | 그 밖 | 「서버에 연결하지 못했습니다. 열기 명령을 다시 실행하세요.」 |

- **점검 결과 문구:** `ok`는 「성공: 분석기가 오너의 로그인으로 실행되었습니다.」, 실패는 「실패(<이유 코드>): <설명>」.
- **점검 요청이 실패했을 때:** 409는 「이미 분석기를 점검하는 중입니다.」, 401은 화면 전체를 「세션 없음」 상태로 바꾼다. 그 밖의 응답이나 연결 오류는 「분석기 점검을 요청하지 못했습니다. 잠시 뒤 다시 누르세요.」
- **제약:** 외부 자원(글꼴, CDN)을 쓰지 않는다. 인라인 스크립트를 쓰지 않는다(Vite의 `build.modulePreload.polyfill`을 끈다). 시각은 브라우저의 지역 시간으로 보인다.
