---
artifact: business-rules
build-spec: 2-1-walking-skeleton
status: DRAFT
updated: 2026-12-10
---

# Business Rules: 2-1 Walking Skeleton

> 항상 지켜야 하는 규칙과 어겼을 때의 동작이다. 데이터 모양은 [domain-entities.md](domain-entities.md), 실행 순서는 [business-logic-model.md](business-logic-model.md)에 있다. 규칙 번호는 [plan.md](plan.md)의 테스트 이름에 쓴다.
>
> 사용자에게 보이는 문구(런처 출력, 화면)는 한국어로 쓰고, 코드 주석과 로그 문자열은 영어로 쓴다.

## 1. 규칙 표

### 1.1 데이터 폴더와 환경 변수

| ID | 규칙 | 적용 대상 | 위반 시 동작 | 근거 |
|---|---|---|---|---|
| R1 | 데이터 폴더는 `<HOME>/.code-flow-viewer`다. 프로세스의 진입점(`src/server/cli/main.ts`)만 `os.homedir()`를 읽고, 다른 모듈은 `home`이나 `DataDir`를 인자로 받는다. 데이터 폴더를 바꾸는 환경 변수는 두지 않는다 | 모든 모듈 | 해당 없음(구조 규칙). 테스트는 HOME을 임시 폴더로 바꿔 돌린다(R40) | architecture §3.1 |
| R2 | 폴더는 0700, `server.json`, `cfv.db`, `workspaces`는 0600으로 만든다. 데이터 폴더 루트의 권한이 0700이 아니면 서버가 시작할 때 0700으로 고친다 | `ensureDataDir`, `writeServerInfo`, `openDatabase` | 고친다 | architecture §3.1 |
| R3 | 플러그인 스크립트(런처의 sh, 훅)는 데이터 폴더에서 `server.json`(읽기), `inbox/`(쓰기), `workspaces`(읽기)만 다룬다. `cfv.db`는 서버만 연다 | `plugin/**` | 해당 없음(구조 규칙) | architecture §3.1 |
| R4 | 떼어 띄우는 서버의 환경 변수는 허용 목록 일곱 개(`HOME`, `USER`, `LOGNAME`, `PATH`, `LANG`, `TMPDIR`, `SHELL`) 가운데 있는 것만이다. 서버는 분석기를 부를 때 자기 환경 변수에 같은 허용 목록을 한 번 더 건다. 개발 모드로 서버를 직접 띄운 경우에도 분석기는 걸러 낸 환경 변수만 받는다 | `spawnDetachedServer`, `runClaude` | 해당 없음(목록 밖 변수는 넘기지 않는다) | architecture §3.2 |

### 1.2 서버 수명

| ID | 규칙 | 적용 대상 | 위반 시 동작 | 근거 |
|---|---|---|---|---|
| R5 | 열기 명령은 잠금을 원자적으로 잡는다: 임시 폴더 `start.lock.<pid>.<난수>`에 `owner` 파일(`<pid> <epoch ms> <난수>`)을 쓴 뒤 `rename`으로 `start.lock`이 되게 한다. `start.lock`이 이미 있으면 rename이 실패하므로 임시 폴더를 지우고 기존 잠금을 판정한다. `owner`의 프로세스가 살아 있지 않거나 잠금이 30초보다 오래되었으면 낡은 잠금이다. `owner`가 없으면(ENOENT) 잠금이 막 풀리는 중일 수 있으므로, 처음 한 번은 기다리지 않고 바로 다시 잡아 보고, 그 뒤로는 다른 경우처럼 100ms마다 다시 시도한다. `owner`가 없다는 것만으로는 낡은 잠금으로 보지 않는다. 살아 있는 열기끼리 잠금을 잡고 푸는 사이에도 `owner`는 잠깐씩 없어 보이기 때문이다. `start.lock` 폴더가 있는데 `owner`가 없고 폴더의 수정 시각이 30초보다 오래되었을 때만 낡은 잠금이다(잠금은 늘 `owner`를 쓴 뒤에 생기므로, 이런 폴더는 망가진 잠금이다. 망가진 폴더는 30초 동안 열기를 막을 수 있다). `owner`를 읽지 못하거나(ENOENT가 아닌 오류) 형식(필드 세 개)이 틀리면 낡은 잠금이다. 빈 잠금 폴더는 rename이 그대로 덮어쓰므로 따로 판정하지 않는다. `owner`가 있는 잠금(형식이 틀린 것 포함)을 낡다고 판정하면 `owner`를 다시 읽어 판정한 것과 같을 때만 치우고, 다르면 낡지 않은 잠금처럼 기다렸다 다시 시도한다(그사이 주인이 잠금을 풀고 끝나서, 같은 이름에 다른 열기의 새 잠금이 생겼을 수 있다). 낡은 잠금은 `start.lock.stale.<pid>.<난수>`로 rename한 뒤 그 안의 `owner`가 판정할 때 읽은 것과 같은지 확인하고 지운다. 다르면(그사이 다른 열기가 새 잠금을 잡았으면) 원래 이름으로 되돌린다. 그 밖에는 100ms마다 다시 시도해 15초까지 기다린다. 풀 때는 `owner`의 난수가 자기 것일 때만 `start.lock.release.<pid>.<난수>`로 rename한 뒤 지운다. 푸는 중의 오류는 무시하고 `fn`의 결과나 오류를 덮지 않는다. 실제로 낡은 잠금(주인이 풀지 못하고 죽었거나 30초보다 오래되었거나 망가진 잠금)을 치우는 동안 열기 세 개가 짧은 틈에 겹치면 두 쪽이 함께 잠금을 쥘 수 있다(스케줄러가 프로세스를 멈추면 이 틈은 수 밀리초까지 늘어날 수 있다)(rename 방식의 한계로 남는 위험) | `withStartLock` | 15초가 지나면 `StartLockTimeoutError`. 런처는 「다른 열기 명령이 서버를 띄우는 중입니다. 잠시 뒤 다시 실행하세요.」를 출력하고 끝 코드 1 | architecture §3.2 |
| R6 | 서버 확인은 `server.json`의 포트로 `GET http://127.0.0.1:<port>/cli/health`에 헤더 `x-cfv-key: <key>`를 담아 보내고, 1초 안에 응답이 와야 한다. 상태 200이고 `app`이 `code-flow-viewer`이며 `instanceId`가 `server.json`과 같을 때만 「응답하는 서버」다 | `health` | 그 밖(연결 거부, 시간 초과, 401, 다른 프로그램의 응답)은 모두 「서버 없음」 | architecture §3.2 1번 |
| R7 | 열기 명령의 판단: 응답하는 서버의 `version`이 자기와 같으면 그 서버를 쓴다. 다르고 `busy`가 거짓이면 `/cli/stop`으로 멈추고, 서버 확인이 실패하고 `server.json`의 pid가 끝날 때까지(최대 10초) 기다린 뒤 새로 띄운다. 옛 서버가 자기 `server.json`을 지우기 전에 새 서버가 그 파일을 쓰면 옛 서버가 새 파일을 지울 수 있기 때문이다. 다르고 `busy`가 참이면 옛 서버를 쓰고 「옛 버전 서버(<버전>)가 분석 중이라 그대로 씁니다.」를 덧붙인다. 서버가 없으면 새로 띄운다. `/cli/stop` 요청이 실패하면(그사이 옛 서버가 끝났을 수 있다) 이미 멈춘 것으로 보고 같은 10초 대기로 넘어간다 | `openCommand` | 옛 서버가 10초 안에 멈추지 않으면 오류 「옛 서버가 멈추지 않습니다.」, 끝 코드 1 | architecture §3.2 2~4번 |
| R8 | 서버는 127.0.0.1의 47310번 포트를 먼저 잡고, 쓰이고 있으면(`EADDRINUSE`) 운영체제가 고르는 빈 포트(0번)로 연다. 다른 주소에는 열지 않는다 | `serve` | 47310이 아닌 다른 오류면 서버가 끝 코드 1로 끝나고 로그에 남긴다 | architecture §3.2 4번, §8 |
| R9 | 서버는 포트를 잡은 뒤에 `server.json`을 쓴다. `server.json.<pid>.tmp`에 0600으로 쓰고 `rename`한다. 접근 키는 서버가 뜰 때마다 `crypto.randomBytes(32)`의 base64url로 새로 만든다 | `writeServerInfo` | 해당 없음 | architecture §3.2 4번, §8 |
| R10 | 열기 명령은 새 서버를 띄운 뒤 최대 10초 동안 100ms마다 `server.json`을 읽어, `pid`가 띄운 자식과 같고 서버 확인(R6)이 통과하면 준비된 것으로 본다 | `waitForReady` | 10초가 지나면 자식 프로세스에 SIGTERM을 보내고 「서버가 시작하지 않았습니다. 로그: <serverLog 경로>」를 출력, 끝 코드 1 | architecture §3.2 |
| R11 | 서버의 멈춤(SIGTERM, SIGINT, `/cli/stop`): 먼저 돌고 있는 분석기 호출을 취소하고(R31), 그다음 새 요청을 받지 않고, 처리기에 들어간 요청이 끝나기를 최대 3초 기다린 뒤 남은 연결을 모두 닫는다. 요청을 보내다 만 연결과 유휴 keep-alive 연결은 기다리지 않는다(처리기에 들어간 요청 수를 세어 판단하고, Fastify의 `forceCloseConnections`는 기본값으로 둔다. 취소가 먼저여야 점검 응답 `cancelled`가 3초 안에 나간다). 이어서 주기 작업을 멈추고, DB를 닫고, `server.json`의 `instanceId`가 자기와 같을 때만 그 파일을 지운 뒤 끝 코드 0으로 끝난다. `/cli/stop`은 응답을 먼저 보낸 뒤 멈춘다. 멈춤이 시작된 뒤 들어온 점검 요청은 분석기를 띄우지 않고 `cancelled`를 돌려준다. 점검의 `claude --version` 확인도 취소되면 바로 끝낸다(프로세스가 10초 동안 남아 런처의 10초 대기와 겹치지 않게 한다) | `serve`의 `stop` | 해당 없음 | architecture §3.2 |
| R12 | 버전은 `<package.json의 version>+<빌드 id>`다. 빌드 id는 빌드한 UTC 시각 `YYYYMMDDHHmmss`이고, 빌드할 때 esbuild의 `define`으로 `__CFV_BUILD_ID__`에 넣는다. 빌드하지 않고 돌 때(Vitest)는 `dev`다 | `appVersion` | 해당 없음 | 스테이지 문서 「계획 중에 확인한 것」 3 |
| R13 | 시작할 때의 복구(2-1 범위): `runs/` 안을 비우고, inbox를 읽어 넣는다(R35). 분석 실행 표, 남은 분석기 프로세스 그룹, `worktrees/` 정리는 2-3에서 더한다 | `recoverOnStart` | 지우지 못한 항목은 로그에 남기고 계속한다 | architecture §3.2 |

> R-1 계약 확장: 데이터 폴더 하나에는 서버가 하나만 돌고, 서버가 `server.lock`을 쥐고 있으면 응답하지 않아도 켜져 있는 것으로 본다(R5~R7, R10). 열기 명령은 자기보다 새 버전의 서버를 바꾸지 않는다(R7). 강제가 아닌 멈춤은 서버가 다시 판단해 거절할 수 있다(R7). 출력에 쓰지 못해도 서버는 끝나지 않는다(R11). 남은 임시 worktree의 정리는 요청을 받는 것을 막지 않는다(R13). 포트는 켤 때마다 무작위로 고르고 47310을 먼저 쓰지 않는다(R8). 명령과 서버가 확인 요청을 보내는 코드는 `serverHealth.ts`에 있다(R6). 서버는 `server.json`이 없어지면 다시 쓰고(R9), `server.lock`이 치워지면 스스로 멈추고(R5), 멈추는 동안 `/cli/*`에 503으로 답한다(R6). [R-1 규칙](../../0R-review/R-1-independent-review/business-rules.md) R382~R384, R386, R387, R395~R397

### 1.3 HTTP 보안

| ID | 규칙 | 적용 대상 | 위반 시 동작 | 근거 |
|---|---|---|---|---|
| R14 | 모든 요청의 Host 헤더는 정확히 `127.0.0.1:<port>`이거나 `localhost:<port>`여야 한다. `<port>`는 서버가 실제로 잡은 포트다. 라우팅 전에 Fastify가 직접 내는 응답(잘못된 URL의 400 등)도 이 검사와 R21의 헤더를 거친다. 요청 대상은 `/`로 시작해야 한다(absolute-form은 400 `{"error":"bad_url"}`). 서버가 멈추는 중에도 요청은 훅을 거친다(Fastify의 `return503OnClosing`을 끈다). Node의 HTTP 파서가 거절하는 요청(잘못된 요청 줄, 잘못된 헤더, 너무 큰 헤더)은 Host를 믿을 수 없으므로 Host 검사 없이 R21의 헤더를 붙인 고정 본문 `{"error":"bad_request"}`(400, 너무 큰 헤더는 431)으로 답하고 로그 한 줄을 남긴다 | 모든 라우트 | 403, 본문 `{"error":"host_not_allowed"}`. 잘못된 URL은 Host가 맞으면 400 `{"error":"bad_url"}` | architecture §8 |
| R15 | CLI 경로는 `GET /cli/health`, `POST /cli/open-token`, `POST /cli/stop` 세 개뿐이다. 헤더 `x-cfv-key`가 접근 키와 같아야 하고, 비교는 `crypto.timingSafeEqual`로 한다. CLI 경로는 쿠키를 보지 않는다. `Origin` 헤더가 붙은 CLI 요청은 거부한다. 경로 분류(CLI, `/open`, 그 밖)는 원문 경로와 Fastify가 일치시킨 라우트를 함께 보고, 둘 중 하나라도 CLI이면 CLI로 다룬다(`/%63li/stop` 같은 인코딩 경로가 쿠키만으로 통과하지 못하게 한다). 같은 분류를 `no-store`, 401 본문 형식, 로그에도 쓴다 | `/cli/*` | 키가 없거나 다르면 401 `{"error":"bad_key"}`, `Origin`이 있으면 403 `{"error":"origin_not_allowed"}` | architecture §8 「CLI 경로」 |
| R16 | 화면 세션 쿠키는 `cfv_session=<WebSession>; HttpOnly; SameSite=Strict; Path=/`이고 `Max-Age`와 `Secure`는 두지 않는다. 쿠키 헤더는 `;`로 나눠 직접 읽는다 | `/open`, 쿠키 검사 | 해당 없음 | architecture §8 |
| R17 | 열기 토큰은 `crypto.randomBytes(32)`의 base64url이고, 10분 동안 한 번만 쓸 수 있다. 살아 있는 토큰이 20개를 넘으면 가장 오래된 것을 버린다. `/open`은 GET만 받는다(링크를 미리 확인하는 HEAD 요청이 토큰을 쓰지 않게 한다. HEAD는 404) | `OpenTokens` | 쓴 토큰, 만료된 토큰, 모르는 토큰은 모두 무효 | architecture §8 |
| R18 | `GET /open?token=<토큰>`: 토큰이 유효하면 그 토큰을 없애고 화면 세션을 만들어 쿠키를 붙인 뒤 `303 Location: /`로 보낸다. 쿠키가 없어도 받는다 | `/open` | 무효면 401과 HTML 「열기 링크가 만료되었거나 이미 쓰였습니다. 열기 명령(/code-flow-viewer:open)을 다시 실행하세요.」 | architecture §8 |
| R19 | CLI 경로와 `/open`을 뺀 모든 요청은 유효한 `cfv_session` 쿠키가 있어야 한다 | `/`, `/assets/*`, `/api/*` | `/api/*`는 401 `{"error":"no_session"}`, 그 밖은 401과 HTML 「화면을 열려면 열기 명령(/code-flow-viewer:open)을 실행하세요.」 | architecture §8 |
| R20 | CLI 경로가 아닌 요청 가운데 메서드가 GET, HEAD가 아닌 요청은 `Origin`이 정확히 `http://127.0.0.1:<port>`이거나 `http://localhost:<port>`여야 한다 | `POST /api/*` | `Origin`이 없거나 다르면 403 `{"error":"origin_not_allowed"}` | architecture §8 |
| R21 | 모든 응답(오류와 404 포함)에 `Content-Security-Policy: default-src 'self'`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`를 붙인다. `/cli/*`, `/open`, `/api/*`의 응답에는 `Cache-Control: no-store`도 붙인다 | `onSend` 훅 | 해당 없음 | architecture §8 |
| R22 | CORS 헤더를 내지 않고, OPTIONS 요청을 처리하는 라우트를 두지 않는다 | 앱 | OPTIONS는 다른 요청과 같은 검사(R14, R19, R20)를 거쳐 거절되고, 검사를 모두 통과하면 404다. 어느 경우에도 CORS 헤더는 없다 | architecture §8 |
| R23 | 로그에는 접근 키, 열기 토큰, 쿠키 값을 남기지 않는다. 요청 로그는 한 줄에 메서드, 쿼리를 뺀 경로, 상태 코드, 걸린 ms만 쓴다. Fastify의 기본 로거는 끈다 | 서버 로그 | 해당 없음(테스트로 지킨다) | architecture §8의 취지 |

> R-1 계약 확장: 같은 이름의 쿠키가 여러 개면 하나라도 맞으면 된다(R16, R19). `/open`은 `303`으로 보내지 않고 페이지 열쇠를 실은 화면을 바로 돌려주며 `/api/*`는 그 열쇠도 확인한다(R18, R19). CSP에 세 지시를 더하고 `X-Frame-Options: DENY`를 붙인다(R21). 로그의 크기에 한도가 있다(R23). [R-1 규칙](../../0R-review/R-1-independent-review/business-rules.md) R372, R373, R412

### 1.4 분석기

| ID | 규칙 | 적용 대상 | 위반 시 동작 | 근거 |
|---|---|---|---|---|
| R24 | `claude` 실행 파일은 이 순서로 찾고, 처음 실행 가능한 것을 쓴다: `PATH`의 각 폴더, `<HOME>/.local/bin/claude`, `/opt/homebrew/bin/claude`, `/usr/local/bin/claude` | `findClaude` | 찾지 못하면 `start_check_failed`, 설명 「claude 실행 파일을 찾지 못했습니다.」 | architecture §2, §4.1 |
| R25 | `claude --version`의 출력 앞부분 `x.y.z`가 2.1.248 이상이어야 한다 | `claudeVersion`, 점검 호출 | 낮거나 읽지 못하면 `start_check_failed`, 설명 「Claude Code 2.1.248 이상이 필요합니다(지금: <버전>).」 | architecture §2 |
| R26 | 분석기 인자는 이 순서다: `-p --restricted --safe-mode --strict-mcp-config --tools Read,Grep,Glob --no-session-persistence --output-format stream-json --verbose --json-schema <JSON 문자열>`, 그 뒤에 `addDirs`마다 `--add-dir <폴더>`, `model`이 있으면 `--model <값>`, `maxTurns`가 있으면 `--max-turns <값>`. `--bare`는 쓰지 않는다. 프롬프트는 표준 입력으로 넘기고 닫는다 | `buildClaudeArgs` | 해당 없음(테스트로 지킨다) | architecture §4.1 |
| R27 | 분석기는 `detached: true`(자기 프로세스 그룹)로 띄우고, 표준 입출력은 모두 파이프로 연결한다 | `runClaude` | 해당 없음 | architecture §4.1 |
| R28 | 시작 점검: 첫 `system/init` 메시지의 `tools`를 집합으로 비교해 정확히 `{Read, Grep, Glob, StructuredOutput}`이어야 하고, `mcp_servers`는 빈 배열이어야 한다. 플러그인 목록과 스킬 목록은 보지 않는다 | `checkInit` | 다르면 프로세스 그룹을 끝내고(R31) `start_check_failed`. 설명에는 남는 도구와 빠진 도구의 이름, MCP 서버 수만 적는다. `system/init` 없이 `result`가 오면 시작 점검을 하지 못한 것이므로 `start_check_failed`(설명: 「시작 메시지(system/init)를 받지 못했습니다.」) | architecture §4.1 |
| R29 | 표준 출력은 줄마다 JSON으로 읽는다. JSON이 아닌 줄과 모르는 `type`(예: `rate_limit_event`)은 건너뛴다. `assistant` 메시지의 `content`에 있는 `tool_use` 블록 수를 더해 `toolCalls`로 센다. 표준 오류는 마지막 4KB만 남기고, 표준 오류가 있다는 것만으로 실패로 보지 않는다 | `parseStreamLine`, `runClaude` | 해당 없음 | 계획 중 실험(stream-json에 `rate_limit_event` 등이 섞인다) |
| R30 | 결과 판정: `type: "result"`이고 `subtype: "success"`이며 `is_error`가 참이 아니고 `structured_output`이 있으면 성공이다. `result` 메시지는 있지만 이 조건에 맞지 않으면 `schema_mismatch`(설명: `subtype`과 `result` 글의 앞 200자). `result` 메시지 없이 프로세스가 끝나면 `process_exit`(설명: 끝 코드나 신호, 표준 오류의 마지막 500자). 시간 초과와 취소가 먼저다: 시간이 지나면 `timeout`, `signal`이 중단되면 `cancelled`이고, 둘 다 프로세스 그룹을 끝낸다. 호출할 때 `signal`이 이미 중단되어 있으면 프로세스를 띄우지 않고 `cancelled`다. 프로세스를 띄우지 못하거나(spawn의 `error`, 예: ENOENT) 표준 입력에 쓰다 오류가 나면(EPIPE) `process_exit`(설명: 오류 코드)이고, 이 오류로 서버가 죽지 않는다 | `runClaude` | 해당 없음 | architecture §4.5 |
| R31 | 프로세스 그룹을 끝낼 때는 `process.kill(-pid, "SIGTERM")`을 보내고, 3초 뒤에도 살아 있으면 `SIGKILL`을 보낸다 | `runClaude` | 해당 없음 | architecture §4.1 |
| R32 | 점검 호출은 한 번에 하나다. cwd는 `runs/probe-<uuid>/`(만들고, 끝나면 지운다), 프롬프트는 「Reply via StructuredOutput with ok=true. Do not use any other tool.」, 스키마는 `{"type":"object","properties":{"ok":{"type":"boolean"}},"required":["ok"]}`, `maxTurns`는 3, 시간 제한은 120초다. 결과는 메모리의 `lastProbe`에만 둔다 | `ProbeRunner` | 돌고 있을 때 또 부르면 409 `{"error":"probe_running"}` | prd §6.4(설정의 서버 상태), 스테이지 문서 확인 1 |

> R-1 계약 확장: 결과를 받은 뒤 5초 안에 프로세스가 끝나지 않으면 받은 결과로 판정한다. 그 뒤의 시간 초과도 결과를 버리지 않는다. [R-1 규칙](../../0R-review/R-1-independent-review/business-rules.md) R350

### 1.5 화면 파일

| ID | 규칙 | 적용 대상 | 위반 시 동작 | 근거 |
|---|---|---|---|---|
| R33 | 서버는 시작할 때 `<server.mjs가 있는 폴더>/web` 아래 파일을 모두 메모리에 읽어 둔다. 서버가 도는 동안 다시 빌드해도 돌고 있는 서버는 자기가 읽은 화면 파일을 계속 낸다 | `loadWebAssets` | 폴더가 없으면 빈 묶음으로 시작하고, `/`는 503과 HTML 「화면 파일이 없습니다. 레포에서 pnpm build를 실행하세요.」 | 스테이지 문서 「계획 중에 확인한 것」 3 |
| R34 | `/`는 `index.html`을 낸다. 확장자별 Content-Type: `.html` `text/html; charset=utf-8`, `.js` `text/javascript; charset=utf-8`, `.css` `text/css; charset=utf-8`, `.svg` `image/svg+xml`, `.json` `application/json`, `.png` `image/png`, `.ico` `image/x-icon`, `.woff2` `font/woff2`, 그 밖 `application/octet-stream`. 묶음에 없는 경로는 404다(2-1에는 화면 안 경로 이동이 없다). 화면 파일은 일반 파일만 읽고 심볼릭 링크는 건너뛴다. 처리되지 않은 오류와 등록되지 않은 경로는 고정 본문을 낸다(요청 URL이나 오류 메시지를 되돌려주지 않는다) | 화면 라우트 | 404, HTML 「찾을 수 없습니다.」(화면 경로) 또는 `{"error":"not_found"}`. 처리되지 않은 오류는 500 `{"error":"internal"}`이고, 로그에는 오류 이름과 메시지만 남긴다. 4xx 상태를 가진 오류(잘못된 JSON, 415, 413 등)는 그 상태와 `{"error":"bad_request"}` | |

### 1.6 inbox와 훅

| ID | 규칙 | 적용 대상 | 위반 시 동작 | 근거 |
|---|---|---|---|---|
| R35 | inbox 읽기: `inbox/`에서 이름이 `.json`으로 끝나는 파일만 이름 순서대로 읽는다. 스키마에 맞으면 `session_start_events`에 `INSERT OR IGNORE`하고 파일을 지운다(같은 세션이면 처음 행이 남는다). 서버가 시작할 때와 그 뒤 5초마다 돈다. 파일 하나를 처리하다 난 오류는 그 파일에서 끝낸다(로그 한 줄, 다음 파일로 넘어간다). 옮기거나 지우려는 파일이 이미 없으면(ENOENT, 두 서버가 잠깐 겹친 경우) 오류로 보지 않는다 | `ingestInbox` | JSON이 아니거나 스키마에 맞지 않으면 `inbox/rejected/`로 옮기고 로그 한 줄 | architecture §3.2, §9 |
| R36 | SessionStart 훅(`session-start.sh`): 어떤 경우에도 끝 코드 0으로 끝나고, 표준 출력에 아무것도 쓰지 않는다(SessionStart 훅의 표준 출력은 세션 문맥에 붙기 때문이다). 표준 오류도 버린다. 세션 폴더는 `CLAUDE_PROJECT_DIR`, 없으면 `PWD`다. `workspaces`의 줄 W마다 세션 폴더가 W이거나 `W/`로 시작하면 일치하고, 처음 일치한 W를 쓴다. 레포는 W 자신(`W/.git`이 있으면)과 W 바로 아래의 숨기지 않은 폴더 가운데 `.git`이 있는 것이다. `head`는 `git -C <레포> rev-parse HEAD`, `branch`는 `git -C <레포> symbolic-ref --short -q HEAD`(없으면 빈 문자열)이고, git은 `GIT_OPTIONAL_LOCKS=0`으로 부른다. `head`를 읽지 못한 레포는 뺀다. JSON 문자열에는 `\`와 `"`를 이스케이프하고, 제어 문자가 든 경로의 레포는 뺀다. `inbox/.session-start-<초>-<pid>.tmp`에 쓴 뒤 `session-start-<초>-<pid>.json`으로 `mv`한다. 데이터 폴더는 `$HOME/.code-flow-viewer`다. 훅은 sh와 git만 쓴다(jq를 쓰지 않는다). `hookInput`에는 표준 입력을 그대로 넣는다. 표준 입력이 비었거나 앞뒤 공백을 뗀 내용이 `{`로 시작해 `}`로 끝나지 않으면 아무것도 쓰지 않고, 그 밖의 잘못된 입력은 서버가 R35대로 `rejected/`로 옮긴다. `workspaces` 줄은 끝의 `\r`과 끝의 `/`를 뗀 뒤 비교한다. git은 레포마다 `GIT_DIR`과 `GIT_WORK_TREE`를 지우고 `GIT_CEILING_DIRECTORIES`를 레포의 부모 폴더로 준 채 부른다(`.git`이 망가진 하위 폴더가 감싸는 레포의 값을 받지 않게 한다). 받아들인 남는 위험: (1) 모양만 `{…}`로 맞춘 조작된 입력은 중복 키로 `workspace`, `cwd`, `hookInput`을 덮어쓴 채 스키마를 통과할 수 있다. 표준 입력은 Claude Code가 쓰고, 그것을 조작할 수 있는 쪽은 inbox에 바로 쓸 수도 있다. (2) 레포의 부모 경로에 `:`가 있으면 `GIT_CEILING_DIRECTORIES`가 효과가 없어 고치기 전 동작(감싸는 레포의 값)으로 돌아간다 | 훅 | 데이터 폴더, `workspaces`, 일치하는 W가 없으면 아무것도 쓰지 않는다 | architecture §9 |

### 1.7 런처와 스킬

| ID | 규칙 | 적용 대상 | 위반 시 동작 | 근거 |
|---|---|---|---|---|
| R37 | 런처 `plugin/bin/cfv`(sh)는 메이저 24 이상인 `node`를 이 순서로 찾는다: `PATH`의 `node`, `$HOME/.nvm/versions/node/*/bin/node` 가운데 버전이 가장 높은 것, `/opt/homebrew/bin/node`, `/usr/local/bin/node`. 찾으면 `exec <node> <플러그인 루트>/dist/server.mjs "$@"` | 런처 | 못 찾으면 「Node.js 24 이상이 필요합니다. https://nodejs.org 에서 설치하거나 Homebrew로 설치하세요(brew install node@24).」, `dist/server.mjs`가 없으면 「빌드 산출물이 없습니다. 레포에서 pnpm install && pnpm build를 실행하세요.」, 둘 다 끝 코드 1 | architecture §3.2, §9 |
| R38 | 열기 명령의 출력은 첫 줄이 `code-flow-viewer 화면: <주소>`이고, 안내가 있으면 그 아래 줄에 쓴다. 멈춤 명령은 서버가 없으면 「서버가 꺼져 있습니다.」(끝 코드 0), `busy`가 참이고 `--force`가 없으면 「분석이 진행 중입니다. 그래도 멈추려면 다음 명령을 실행하세요: "<런처 절대 경로>" stop --force」(끝 코드 3), 멈추면 「서버를 멈췄습니다.」(끝 코드 0)를 출력한다. 오류는 `code-flow-viewer 오류: <설명>`이고 끝 코드 1이다. <설명>은 한국어다: 데이터 폴더를 만들지 못하면 「데이터 폴더를 만들지 못했습니다(<오류 코드>).」, 서버에 연결하지 못하면 「서버에 연결하지 못했습니다.」, 열기 링크 요청이 실패하면 「서버에 열기 링크를 요청하지 못했습니다(상태 <코드>).」, 멈춤 요청이 실패하면 「서버에 멈춤을 요청하지 못했습니다(상태 <코드>).」, 서버 프로세스를 띄우지 못하면 「서버를 띄우지 못했습니다(<오류 코드>).」 | `openCommand`, `stopCommand` | | architecture §9 |
| R39 | 열기·멈춤 스킬의 frontmatter에는 `disable-model-invocation: true`와 `allowed-tools: Bash(${CLAUDE_PLUGIN_ROOT}/bin/cfv:*)`를 둔다. 셸 실행 줄은 줄 맨 앞에서 `` !`"${CLAUDE_PLUGIN_ROOT}/bin/cfv" open` ``(멈춤은 `stop`)으로 쓴다 | 스킬 | | 스테이지 문서 「계획 중에 확인한 것」 4 |

> R-1 계약 확장: 서버가 켜져 있는데 응답하지 않으면 그렇게 알리고 끝 코드 1로 끝난다. 스킬 안의 명령은 `|| true`로 끝난다. [R-1 규칙](../../0R-review/R-1-independent-review/business-rules.md) R382, R384, R385

### 1.8 테스트

| ID | 규칙 | 적용 대상 | 위반 시 동작 | 근거 |
|---|---|---|---|---|
| R40 | 하위 프로세스를 띄우는 테스트(서버, 런처, 훅, 분석기)는 `test/helpers/testHome.ts`의 `makeTestHome()`이 만든 환경만 쓴다: HOME은 `os.tmpdir()` 아래 새 폴더, PATH는 `<가짜 claude 폴더>:<HOME>/node-bin:/usr/bin:/bin`이다. `node-bin/node`는 테스트를 돌리는 Node(`process.execPath`)로 가는 심볼릭 링크다. nvm처럼 Node가 진짜 HOME 아래 있어도 진짜 HOME의 폴더는 PATH에 들어가지 않는다. 서버나 분석기를 띄우는 통합 테스트는 가짜 `claude`를 늘 먼저 설치해, `claude` 찾기가 PATH 밖의 대체 경로(R24)까지 가지 않게 한다. 대체 경로를 시험하는 단위 테스트는 대체 경로 목록을 빈 목록으로 넘긴다. 테스트 픽스처의 stream-json은 손으로 쓰고, 실제 세션에서 받은 출력을 넣지 않는다 | `test/**` | `makeTestHome()`은 HOME이 임시 폴더 아래가 아니거나, PATH의 어느 폴더가 진짜 HOME 아래에 있거나, 가짜 폴더 밖의 PATH 폴더에 `claude`가 있으면 예외를 던진다 | 공개 레포 규칙, 독립 점검 대비 |

## 2. 검증 규칙

| 입력 | 규칙 | 경계·형식 | 실패 |
|---|---|---|---|
| `server.json` | `ServerInfoSchema` | domain-entities | `null`로 읽는다 |
| inbox 파일 | `SessionStartEventFileSchema` | domain-entities | `rejected/`로 옮긴다(R35) |
| `x-cfv-key` | 길이가 같고 바이트가 같다 | 43자 | 401(R15) |
| 열기 토큰 | 유효 목록에 있고 만료 전 | 43자 | 401(R18) |
| `claude --version` | `^(\d+)\.(\d+)\.(\d+)` | 2.1.248 이상 | `start_check_failed`(R25) |
| `system/init` | 도구 집합, MCP 서버 수 | R28 | `start_check_failed` |

## 3. 권한과 접근 규칙

| 액션 | 허용 조건 | 거부 시 동작 |
|---|---|---|
| 서버 상태 확인, 열기 토큰 발급, 서버 멈춤 | Host(R14) + 접근 키(R15) + `Origin` 없음 | 403 또는 401 |
| 화면 세션 만들기 | Host + 유효한 열기 토큰(R18) | 401 HTML |
| 화면 파일과 `GET /api/status` | Host + 쿠키(R19) | 401 |
| 분석기 점검(`POST /api/analyzer/probe`) | Host + 쿠키 + `Origin`(R20) | 401 또는 403 |

## 4. 불변식

- INV1: 서버가 응답하는 동안 `server.json`의 `port`, `key`, `instanceId`는 그 서버의 값이다(R9, R11).
- INV2: 한 데이터 폴더에는 응답하는 서버가 많아야 하나다(R5~R7).
- INV3: 서버와 분석기 프로세스의 환경 변수는 허용 목록 안에 있다(R4).
- INV4: 로그 파일에는 접근 키, 열기 토큰, 쿠키 값이 없다(R23).
- INV5: 분석기는 도구 `Read`, `Grep`, `Glob`, `StructuredOutput`과 MCP 서버 0개로만 돈다. 아니면 그 호출은 결과 없이 끝난다(R28).
- INV6: 훅은 세션을 막거나 세션 문맥에 글을 더하지 않는다(R36).
- INV7: 테스트는 진짜 HOME의 데이터 폴더와 진짜 `claude`를 건드리지 않는다(R40).

## 5. 엣지케이스와 기대 동작

| 케이스 | 조건 | 기대 동작 |
|---|---|---|
| Mac을 다시 시작한 뒤 열기 | `server.json`이 남아 있고 그 포트에 다른 프로그램이 응답하거나 아무것도 없다 | 서버 없음으로 보고 새로 띄운다(R6, R7) |
| 두 세션이 동시에 열기 | 열기 명령 두 개가 거의 같은 때 | 서버는 하나만 뜨고 둘 다 같은 주소(같은 `instanceId`)를 받는다(R5) |
| 열기 명령이 중간에 죽음 | `start.lock`이 남았다 | 30초가 지나거나 `owner` 프로세스가 없으면 다음 열기가 잠금을 넘겨받는다(R5) |
| 다시 빌드한 뒤 열기 | 서버 버전이 다르다 | 점검 호출이 돌고 있지 않으면 바꾸고, 돌고 있으면 옛 서버를 쓰며 안내한다(R7) |
| 47310번 포트를 다른 프로그램이 씀 | | 빈 포트로 연다(R8) |
| 열기 링크를 두 번 누름 | 이미 쓴 토큰 | 두 번째는 401 안내. 첫 번째로 받은 쿠키가 있으면 `/`는 그대로 열린다(R18) |
| 다른 로컬 포트의 페이지가 점검을 요청 | 쿠키는 붙지만 `Origin`이 다르다 | 403(R20) |
| DNS 리바인딩 | Host가 다른 이름 | 403(R14) |
| `claude`가 없거나 낮은 버전 | | 점검 결과가 `start_check_failed`이고 설명에 이유가 있다(R24, R25) |
| `claude`가 경고를 표준 오류에 씀 | 결과는 정상 | 성공(R29) |
| 점검 중 서버 멈춤 | `--force` 또는 SIGTERM | 분석기 프로세스 그룹을 끝내고 멈춘다(R11, R31) |
| 훅: 작업 폴더에 git이 아닌 폴더, 빈 레포, 공백이 든 경로가 섞임 | | 끝 코드 0, 유효한 JSON 파일 하나. 빈 레포는 `repos`에서 빠진다(R36) |
| 훅: 데이터 폴더가 없음(서버를 한 번도 띄우지 않음) | | 아무것도 쓰지 않는다(R36) |
| inbox에 반쯤 쓴 파일 | `.tmp` 파일 | 읽지 않는다(R35) |
| 화면 파일 없이 서버를 띄움 | 빌드 전 개발 | 서버는 돌고 `/`는 503 안내(R33) |
