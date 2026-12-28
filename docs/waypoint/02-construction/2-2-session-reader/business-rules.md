---
artifact: business-rules
build-spec: 2-2-session-reader
status: DRAFT
updated: 2026-12-10
---

# Business Rules: 2-2 Session Reader

> 항상 지켜야 하는 규칙과 어겼을 때의 동작이다. 데이터 모양은 [domain-entities.md](domain-entities.md), 실행 순서는 [business-logic-model.md](business-logic-model.md)에 있다. 규칙 번호는 2-1의 R1~R40에 이어 R41부터 쓰고, [plan.md](plan.md)의 테스트 이름에 쓴다. 2-1의 규칙은 「2-1 R36」처럼 적는다.
>
> 사용자에게 보이는 문구는 한국어로 쓰고, 코드 주석과 로그 문자열은 영어로 쓴다(2-1과 같다).

## 1. 규칙 표

### 1.1 2-1에서 미룬 항목

| ID | 규칙 | 적용 대상 | 위반 시 동작 | 근거 |
|---|---|---|---|---|
| R41 | 런처의 오류 문구: `CliError`는 그 메시지, `StartLockTimeoutError`는 2-1 R5의 문구다. 시작 잠금 모듈이 자기 파일 작업(잠금 폴더의 부모 만들기, 임시 잠금 폴더 만들기, `owner` 쓰기, `rename`, 지우기)에서 난 오류 가운데 2-1 R5가 처리하는 것(경합의 EEXIST·ENOTEMPTY, 사라진 파일의 ENOENT) 밖의 것은 `StartLockIoError`(원래 오류를 `cause`로 담는다)로 바꿔 던지고, 이것은 「데이터 폴더를 만들지 못했습니다(<코드>).」로 보인다. 그 밖의 오류는 「예상하지 못한 오류가 났습니다(<코드>).」다. `<코드>`는 2-1의 `errorCode`다 | `describeError`, `withStartLock` | 해당 없음 | 2-1 리뷰 행 19 |
| R42 | inbox에서 처리하지 못한 파일(읽기 실패, JSON 아님, 스키마 불일치로 `rejected/`로 옮기지도 못한 경우)의 로그는 서버 프로세스가 도는 동안 파일 이름마다 한 번만 남긴다. 그 파일이 inbox에서 사라지면 그 이름을 잊는다 | `ingestInbox` | 해당 없음 | 2-1 리뷰 행 20 |
| R43 | `startServer`는 환경 변수를 옵션(`env`)으로 받고 `process.env`를 직접 읽지 않는다. `process.env`를 읽는 곳은 진입점(`src/server/cli/main.ts`)뿐이다 | `startServer` | 해당 없음(구조 규칙) | 2-1 리뷰 행 16 |

### 1.2 작업 폴더

| ID | 규칙 | 적용 대상 | 위반 시 동작 | 근거 |
|---|---|---|---|---|
| R44 | 등록 요청 본문은 `{ "path": <문자열> }`이다. 경로는 `/`로 시작하고, 1~4096자이고, 제어 문자(U+0000~U+001F, U+007F)가 없어야 한다. 실제 경로는 OS의 `realpath(3)`를 쓰는 `fs.promises.realpath`로 구한다(JS로 구현한 `fs.realpathSync`는 대소문자만 다른 경로를 보정하지 않는다). 그 결과가 폴더여야 하고, `/`가 아니어야 하고, 제어 문자가 없어야 한다 | `POST /api/workspaces` | 형식이 틀리면 400 `invalid_path`, 없으면 404 `path_not_found`, 폴더가 아니면 400 `not_a_directory`, `/`이면 400 `invalid_path` | domain-model §3. 제어 문자는 줄 단위인 `workspaces` 파일(R47)을 깨뜨린다 |
| R45 | 작업 폴더의 `root`는 R44의 실제 경로이고 끝에 `/`가 없다. 새 `root`가 기존 `root`와 같거나, 그 안에 있거나, 그것을 품으면 등록하지 않는다. 「안에 있다」는 `a === b` 또는 `a.startsWith(b + "/")`로 판단한다(경로 조각 단위). 겹침 검사, 행 넣기, 파일 쓰기(R47), `COMMIT`은 `await` 없는 한 동기 구간에서 한다. 그래서 겹치는 두 등록이 동시에 와도 하나만 통과한다 | 등록 | 409 `workspace_overlap`, 본문에 겹친 작업 폴더의 `conflictId` | AI 판단: 세션 하나가 두 작업 폴더에 동시에 속하지 않게 한다 |
| R46 | 이름은 `root`의 마지막 이름을 40자(코드 포인트)에서 자른 것이다 | 등록 | 해당 없음 | domain-model §3 |
| R47 | `workspaces` 파일은 `workspaces` 표의 사본이다. 원본은 표다. 등록이 표에 들어간 뒤 같은 트랜잭션 안에서 표의 `root`를 모두 정렬해 한 줄에 하나씩(줄마다 `\n`) `workspaces.<pid>.<난수>.tmp`에 0600으로 쓰고 `rename`한다. `rename`이 실패하면 임시 파일을 지운다. 서버가 시작할 때도 표에서 다시 쓴다 | `writeWorkspacesFile` | 등록 중 쓰기가 실패하면 트랜잭션을 되돌리고 500 `workspaces_file_write_failed`. `COMMIT`이 실패하면 `ROLLBACK`하고(이미 되돌려져 `ROLLBACK`이 실패하면 무시한다) 표에서 파일을 다시 쓰고(실패하면 로그) 500 `internal_error`. 시작할 때 실패하면 로그 한 줄을 남기고 계속한다 | architecture §3.1 |
| R48 | 훅(2-1 R36)은 세션 폴더(`CLAUDE_PROJECT_DIR` 또는 `PWD`)를 이 파일의 줄과 글자 그대로 비교한다. 파일에는 실제 경로를 쓰므로, 심볼릭 링크를 거친 경로에서 시작한 세션은 훅이 작업 폴더 안으로 보지 않는다. 파일에는 작업 폴더 밖의 사본(R63)도 쓰지 않으므로, 밖 사본에서 시작한 세션도 훅이 보지 않는다 | 훅 | 해당 없음(남는 위험. 훅의 기록은 v2의 세션 시작 커밋에만 쓴다) | 2-1 R36 |

> R-1 계약 확장: 데이터 폴더와 겹치는 폴더는 400 `data_folder`로 거절한다. macOS에서 이름이 둘인 폴더는 짧은 이름으로 저장한다(R44). [R-1 규칙](../../0R-review/R-1-independent-review/business-rules.md) R370

### 1.3 레포 식별과 사본

| ID | 규칙 | 적용 대상 | 위반 시 동작 | 근거 |
|---|---|---|---|---|
| R49 | git은 `execFile("git", ["--no-optional-locks", "-C", <폴더>, ...인자])`로 부른다. 셸을 쓰지 않는다. 환경 변수는 2-1 R4의 허용 목록에 `GIT_OPTIONAL_LOCKS=0`, `GIT_TERMINAL_PROMPT=0`, `LC_ALL=C`를 더한 것이다. 호출마다 시간 제한은 10초, 출력 상한은 1MiB다. 2-2는 읽기 명령(`rev-parse`, `config --get`, `rev-list`, `symbolic-ref`, `worktree list`)만 부른다 | `runGit` | 0이 아닌 끝 코드, 시간 초과, 출력 초과, 실행 실패는 예외 없이 `{ ok: false, reason, code }`로 돌려준다. `code`는 끝 코드이고 끝 코드가 없으면 null이다 | architecture §7 |
| R50 | 원격 키는 `remote.origin.url`을 정규화한 것이다. URL 모양(`<scheme>://`)이면 scheme이 `http`, `https`, `ssh`, `git`, `git+ssh`일 때만 원격으로 보고, 사용자 정보와 포트를 떼고 호스트를 소문자로 바꾼다(`new URL()`은 `http`, `https` 밖의 scheme에서 호스트를 소문자로 바꾸지 않으므로 직접 바꾼다). scp 모양(`[user@]host:path`)이면 호스트를 소문자로 바꾸고 경로는 그대로 둔다. 경로는 앞뒤의 `/`, 끝의 `.git`, 겹친 `/`를 정리한다. 키는 `<호스트>/<경로>`다. `config --get`이 끝 코드 1이면(값 없음) 원격이 없다. 로컬 경로, `file://`, 위 scheme 밖의 주소, 경로가 빈 주소도 「원격 없음」으로 본다(표 §2.1) | `remoteKey`, `repoKeyAt` | `config --get`이 끝 코드 1 밖의 이유로 실패하면 `skipped`에 `git_failed` | domain-model §3 |
| R51 | 원격이 없는 레포의 키는 `git rev-list --max-parents=0 HEAD`가 내는 루트 커밋 가운데 사전순으로 가장 앞선 것으로 만든 `root:<40자리 해시>`다. 커밋이 있는지는 먼저 `git rev-parse --verify --quiet HEAD`로 본다 | `repoKeyAt` | `rev-parse`가 끝 코드 1이면(커밋 없음) `skipped`에 `no_commits`, 그 밖의 실패나 `rev-list`의 실패·시간 초과는 `git_failed` | domain-model §3 |
| R52 | 레포 찾기는 작업 폴더에서 시작해 깊이 4까지(작업 폴더가 깊이 0) 폴더를 너비 우선으로 걷는다. 폴더 목록은 `fs.promises.readdir`로 읽는다(서버를 멈추지 않게 한다). 이름이 `.`으로 시작하는 폴더, `node_modules`, 심볼릭 링크는 들어가지 않는다. `.git`(폴더나 파일)이 있는 폴더를 레포 후보로 보고, 그 안으로는 더 들어가지 않는다(서브모듈은 따로 찾지 않는다). 걷는 폴더는 2만 개까지다. 읽을 수 없는 폴더는 건너뛴다 | `scanWorkspace` | 2만 개를 넘으면 거기서 멈추고 `truncated: true` | domain-model §3 「몇 단계까지 찾을지는 구현에서 정한다」, AI 판단 |
| R53 | 레포 후보는 `git rev-parse --show-toplevel`을 실제 경로로 바꾼 값이 그 폴더와 같아야 한다. 사본은 레포 후보와, 레포 후보마다 부른 `git worktree list --porcelain`이 내는 worktree 가운데 폴더가 실제로 있는 것이다(`bare`와 `prunable` 항목은 뺀다). worktree 항목은 그 폴더의 `--git-common-dir`을 실제 경로로 바꾼 값이 레포 후보의 것과 같을 때만 사본이다. 다르면 사본에 넣지 않으므로, 그 폴더는 레포 찾기에서 따로 레포 후보가 된다(지운 worktree 자리에 다른 레포를 만들면 git이 그 항목을 그대로 낸다. 구현 중 고침, 2026-12-11). 작업 폴더 밖의 worktree도 사본이다. 사본은 실제 경로로 중복을 없앤다. 종류는 `git rev-parse --path-format=absolute --git-dir --git-common-dir`의 두 값이 같으면 `checkout`, 다르면 `worktree`다(`.git`이 파일인 것만으로는 정하지 않는다). 브랜치는 `git symbolic-ref --quiet --short HEAD`이고, 실패하면 null이다. 임의의 경로에서 레포 키를 찾는 `identifyRepoAt(path)`도 같은 규칙(`--show-toplevel` → R50, R51)을 쓴다 | `scanWorkspace`, `identifyRepoAt` | 최상위가 다르면 `skipped`에 `not_toplevel`, git 호출이 실패하면 `git_failed` | domain-model §3, prd §5 |
| R54 | 같은 작업 폴더에서 키가 같은 사본을 한 레포로 묶는다. 표시 이름은 원격 키의 마지막 조각이고, 루트 키면 기본 사본 폴더의 이름이다. 40자에서 자른다 | `scanWorkspace` | 해당 없음 | domain-model §3 |
| R55 | 기본 사본: 오너가 고른 사본(`defaultCopyBy: owner`)이 이번 찾기에도 있으면 그것이다. 없으면 작업 폴더 안의 사본 가운데에서 고르고, 밖 사본(R53)은 안에 사본이 없을 때만 고른다(구현 중 고침, 2026-12-11). 그 안에서 원격 키의 레포는 폴더 이름이 레포 이름(원격 키의 마지막 조각)과 같은 사본이고, 여럿이면 경로가 가장 짧은 것, 그다음 사전순이다. 그런 사본이 없거나 루트 키면 경로가 가장 짧은 사본, 그다음 사전순이다 | `chooseDefaultCopy` | 오너가 고른 사본이 없어졌으면 `auto`로 돌아간다 | prd §5, domain-model §3 |
| R56 | 레포 찾기는 등록할 때와 `POST /api/workspaces/:id/scan`을 받았을 때만 돈다. 같은 작업 폴더의 찾기가 돌고 있으면 새 요청은 그 결과를 함께 기다린다. 결과는 한 트랜잭션으로 그 작업 폴더의 레포와 사본을 바꾸고, 찾은 밖 사본을 `outside_copies`에 더한다(지우지 않는다). 세션 목록을 만들 때는 레포 찾기를 다시 돌리지 않고, 그 작업 폴더의 레포마다 기본 사본에서 `git worktree list --porcelain`만 불러 새 밖 사본을 `outside_copies`에 더한다(git이 실패하거나 시간이 다 된 레포는 이번에는 건너뛴다. 호출마다 2초와 남은 예산 가운데 짧은 쪽을 시간 제한으로 두어 합쳐 3초까지 쓰고, 같은 작업 폴더는 10초 안에 다시 부르지 않는다). 새 밖 사본은 R53과 같이 그 폴더의 `--show-toplevel`이 그 폴더이고 `--git-common-dir`이 기본 사본의 것과 같을 때만 더한다(호출 시간 제한과 이 확인은 구현 중 고침, 2026-12-11). 등록 뒤에 만든 worktree의 세션도 다음 목록에 나오게 하려는 것이다 | `WorkspaceRegistry.scan`, `WorkspaceRegistry.refreshOutsideCopies` | 해당 없음 | AI 판단 |

> R-1 계약 확장: 레포 자신의 git 설정이 이름을 댄 명령은 실행하지 않는다(R49). 분석의 임시 worktree는 사본이 아니다(R53, R56). 확인하지 못한 폴더는 저장된 사본과 고른 기본 사본을 지키고, 읽지 못한 폴더는 건너뛴 폴더나, 목록에 남겼지만 읽지 못한 폴더로 알린다(R52, R53, R55). 겹친 새로 고침은 하나로 돈다(R56). [R-1 규칙](../../0R-review/R-1-independent-review/business-rules.md) R368, R377~R379, R420

### 1.4 세션 파일과 세션 목록

| ID | 규칙 | 적용 대상 | 위반 시 동작 | 근거 |
|---|---|---|---|---|
| R57 | 세션 기록 폴더는 `<HOME>/.claude/projects`다. 폴더 이름은 거꾸로 풀지 않는다(세션을 시작한 폴더 경로의 영문자·숫자 밖의 글자를 모두 `-`로 바꾼 이름이라 원래 경로로 돌아가지 않는다). 작업 폴더 W의 후보 폴더는 이름이 `enc(P)`와 같거나 `enc(P) + "-"`로 시작하는 폴더(P는 R63의 경로 주인 목록에서 W의 것인 경로 각각: W의 `root`와 W가 가진 밖 사본), 그리고 이름이 200자를 넘는 폴더다(긴 이름이 줄어들었을 수 있다). 세션 파일은 후보 폴더 바로 아래의 `<UUID>.jsonl`이고, 서브에이전트 파일은 `<세션 id>/subagents/` 아래의 `agent-<id>.jsonl`이고, 메타 파일은 같은 폴더의 `agent-<id>.meta.json`이다. 하위 폴더도 3단계까지 읽는다(워크플로가 띄운 에이전트는 `subagents/workflows/<실행 id>/`에 있다). 심볼릭 링크는 따라가지 않고, 메타 파일과 `journal` 파일은 에이전트 기록으로 보지 않는다. 같은 id가 여러 폴더에 있으면 더 얕은 것을, 깊이가 같으면 상대 경로가 사전순으로 앞선 것 하나만 쓴다. 세션 하나에서 서브에이전트 파일은 1만 개까지만 읽는다(하위 폴더와 상한은 구현 중 고침, 2026-12-11) | `candidateProjectDirs`, `sessionFilesIn` | 세션 기록 폴더가 없으면 빈 목록 | architecture §5, 계획 중 확인 |
| R58 | 줄 읽기: 바이트 위치에서 시작해 `\n`으로 나눈다. 한 줄의 바이트는 조각 배열로 모았다가 줄이 끝날 때 한 번만 이어 붙여 UTF-8로 바꾼다. 끝의 `\n` 없는 조각(쓰는 중인 줄)은 읽지 않고, 다음 위치를 그 조각 앞에 둔다. 64MiB를 넘는 줄은 다음 `\n`까지 버리고 `oversizedLines`로 센다. JSON으로 읽지 못하거나 객체가 아닌 줄은 `badLines`로 센다 | `readJsonLines` | 세고 건너뛴다 | architecture §5 |
| R59 | 레코드 분류: 읽는 종류는 `user`, `assistant`, `attachment`, `system`, `file-history-snapshot`, `file-history-delta`, `custom-title`, `summary`다. 아는 종류라 읽지 않는 것은 `api-request`, `api-request-blob`, `api-request-shape`, `atis-latch`, `cost-state`, `isolation-latch`, `denial-counts`, `session-owner`, `mode`, `tools-used`, `pr-link`, `queue-operation`, `last-prompt`, `relocated`, `agent-name`이다. 그 밖은 모르는 레코드로, 종류 이름마다 센다. 종류 이름이 `^[A-Za-z0-9][A-Za-z0-9_/-]{0,39}$`에 맞지 않거나, 서로 다른 이름이 50개를 넘으면 `(other)`로 센다. `type`이 문자열이 아닌 줄도 `(other)`다 | `classifyRecord` | 세고 건너뛴다 | architecture §5, 계획 중 실험 6 |
| R60 | 읽기 모듈은 domain-entities에 적은 칸만 꺼낸다. 읽지 않는 종류(특히 `session-owner`의 계정·조직 id, `api-request`의 계정 정보)의 내용은 저장하지도 로그에 쓰지도 않는다. 앱 저장소에 남기는 세션 기록의 내용은 목록용 요약(`session_index.state_json`의 제목 40자, 첫 지시 80자, 폴더·브랜치·버전 목록)뿐이다. 이 값은 목록 화면에 필요하고, 데이터 폴더의 0600 DB에만 있다. 서버 로그에는 세션 기록의 내용을 쓰지 않고 개수만 쓴다 | 세션 읽기 전체 | 해당 없음(테스트로 지킨다) | 공개 레포 규칙, prd §10 |
| R61 | 세션 요약: `startedAt`과 `endedAt`은 `timestamp`를 읽을 수 있는 레코드 가운데 처음과 마지막이다. `cwds`, `branches`(`gitBranch`), `cliVersions`(`version`)는 처음 본 순서로 모으고 각각 20, 20, 10개까지다. 제목은 마지막 `custom-title`의 `customTitle`, 없으면 마지막 `summary` 레코드의 `summary`, 없으면 첫 사용자 지시의 미리보기를 40자에서 자른 것이다. 셋 다 없으면 「(제목 없음)」이다. `firstPrompt`는 첫 사용자 지시의 미리보기를 80자에서 자른 것이다. 서브에이전트 파일은 요약에 넣지 않고 `hasSubagents`만 본다 | `SummaryState`, `summarize` | 해당 없음 | domain-model §7.1 |
| R62 | 세션 색인: 목록을 만들 때 후보 파일마다 `fs.promises.stat`으로 크기와 수정 시각(`Math.trunc(st.mtimeMs)`, 밀리초 정수. 색인 표가 STRICT라 소수를 넣으면 오류가 난다)을 본다. 둘 다 색인과 같으면 다시 읽지 않는다. 크기가 색인의 `offset` 이상이고, 파일의 앞 `min(4096, offset)`바이트의 SHA-256이 색인의 값과 같으면 `offset`부터 이어 읽어 상태를 이어 간다. 그 밖에는 처음부터 다시 읽는다. 색인에 저장하는 해시는 읽기를 마친 뒤의 `offset`으로 같은 규칙에 따라 계산한다. 색인에 있지만 파일이 없어진 행은 지운다(지울 행은 코드에서 폴더 경로가 같은지로 고르고 SQL `LIKE`를 쓰지 않는다). 새로 고침은 한 번에 하나만 돌고, 다음 요청은 앞 새로 고침이 끝난 뒤에 돈다. 행 쓰기는 파일 100개마다 `await` 없는 트랜잭션 한 번으로 묶는다. 새로 고침 하나가 예외로 끝나도 다음 새로 고침은 돈다. 지울 행은 「폴더 목록에서 보지 못한 파일」의 행이다(`stat`이 실패한 파일의 행은 남긴다). 폴더 목록을 읽지 못한 폴더는 행을 지우지 않는다. 행에는 요약 형식 버전(`summary_version`)을 두고, 버전이 다르거나 `state_json`을 읽지 못하면 처음부터 다시 읽는다 | `SessionIndex.refresh` | 읽다가 난 파일 오류는 그 파일만 건너뛰고 `skippedFiles`로 센다. 색인 표 쓰기 오류는 `refresh` 밖으로 나간다(그 요청은 500) | architecture §5, AI 판단 |
| R63 | 세션의 시작 폴더는 `cwds[0]`이다. 경로 주인 목록(`owners`)은 등록 작업 폴더마다 `root`와 밖 사본이다. 밖 사본은 `outside_copies`에 남은 경로(레포 찾기나 세션 목록 때 한 번이라도 본, 작업 폴더 밖의 사본. worktree를 지워도 남는다, R56) 가운데 어느 등록 작업 폴더의 `root` 안에도 없는 것이다. 같은 밖 사본이 여러 작업 폴더에 남아 있으면 id가 가장 작은 작업 폴더의 것으로 한다. 밖 사본은 그 작업 폴더의 목록을 만들 때만 더하므로, 두 작업 폴더가 같은 레포를 가진 드문 경우에는 id가 작은 작업 폴더가 나중에 그 사본을 보는 순간 그 사본의 세션이 그쪽 목록으로 옮겨 간다. 지운 worktree의 경로를 나중에 다른 폴더가 쓰면 그 폴더에서 시작한 세션도 그 작업 폴더의 것으로 본다(남는 위험). 세션은 시작 폴더를 품는(같거나 그 안에 있는) 주인 경로 가운데 가장 긴 경로의 작업 폴더 하나에만 속한다(같은 길이면 id가 작은 쪽). 비교는 기록된 경로 그대로 한다. 세션 파일은 기록된 경로 이름의 폴더에 있으므로, 경로를 실제 경로로 바꿔 맞춰도 그 파일은 후보 폴더(R57)에 없기 때문이다. `cwds`가 빈 세션은 주인이 없다. 세션 파일은 시작 폴더의 프로젝트 폴더에 있고, 세션이 worktree로 들어가면 Claude Code가 그 worktree의 프로젝트 폴더로 옮긴다(`relocated` 레코드, 계획 중 실험 8). 그래서 작업 폴더와 그 밖 사본 밖에서 시작한 세션은 나중에 안으로 들어와도 목록에 나오지 않는다(남는 위험). `startedAt`이 null인 세션(읽을 레코드가 없음)은 목록에 넣지 않는다. 목록은 `endedAt`이 늦은 순서, 같으면 id 순서다 | `ownerOf`, `listSessions` | 해당 없음 | domain-model §7.1. AI 판단: 세션 하나가 작업 폴더 하나에만 속하게 한다(R45와 같은 이유). 거친 폴더 가운데 하나라도 안에 있으면 속하게 하면, 이름 앞부분이 같은 두 작업 폴더에 한 세션이 함께 속한다 |
| R64 | 세션 목록 응답은 `{ sessions, skippedFiles }`이다. `skippedFiles`는 R62에서 건너뛴 파일 수다 | `GET /api/workspaces/:id/sessions` | 해당 없음 | |

> R-1 계약 확장: 심볼릭 링크를 따라가지 않는다(R57). 색인은 읽은 부분의 끝 4096바이트도 확인한다(R62). [R-1 규칙](../../0R-review/R-1-independent-review/business-rules.md) R380, R381

### 1.5 세션 하나 읽기

| ID | 규칙 | 적용 대상 | 위반 시 동작 | 근거 |
|---|---|---|---|---|
| R65 | 사용자 지시는 본 세션 파일에서 다음 둘이다. ① `user` 레코드 가운데 `isSidechain`이 참이 아니고, 내용에 `tool_result` 블록이 없고, `isMeta`와 `isCompactSummary`가 참이 아니고, 글(문자열 내용이나 `text` 블록을 이은 것)이 비어 있지 않거나 `image` 블록이 있는 것. ② `attachment` 레코드 가운데 `attachment.type`이 `queued_command`이고 `commandMode`가 `prompt`이고 `isMeta`가 참이 아니고 `prompt`가 비어 있지 않은 것. 두 경우 모두 글이 `<task-notification>`, `<bash-input>`, `<bash-stdout>`, `<bash-stderr>`, `<local-command-stdout>`, `<local-command-stderr>`, `<local-command-caveat>`, `<system-reminder>`로 시작하면 지시가 아니다. ①의 레코드가 Claude Code가 끼워 넣은 표식 답이어도 지시가 아니다. 표식 답은 내용이 표식 글로 시작하는 문자열이거나, 블록이 하나 이상이고 모든 블록이 표식 글로 시작하는 `text` 블록이나 `is_error`가 참인 `tool_result` 블록인 것이다. 표식 글은 Agent SDK 0.3.337이 같은 판단에 쓰는 11개(`[Request interrupted by user]`, `[Request interrupted by user for tool use]`, `[This turn ended before it finished.]` 등, 목록은 `records.ts`)다(표식 답은 구현 중 고침, 2026-12-11). 순번은 파일 순서로 1부터 매긴다. 시각은 그 레코드의 `timestamp`이고, 없으면 파일에서 그 앞의 마지막 `timestamp`, 그것도 없으면 null이다. 미리보기는 글의 공백을 한 칸으로 줄여 80자에서 자른 것이다. 글이 `<command-name>`이나 `<command-message>`로 시작하고 `<command-name>…</command-name>` 쌍이 있으면 슬래시 명령이고, 미리보기는 `<command-name>`의 값에, `<command-args>…</command-args>` 쌍이 있고 그 값이 비어 있지 않으면 공백과 그 값을 붙인 것이다(값은 앞뒤 공백을 지우고, 미리보기는 일반 글처럼 80자에서 자른다). 쌍이 완전하지 않으면 일반 글처럼 미리보기를 만든다. 글이 없고 이미지만 있으면 「(이미지)」다 (2-3 계약 확장, 2-3 구현 중 판정 16) 글이 완전한 `<system-reminder>…</system-reminder>` 블록으로 시작하면 앞쪽 블록을 떼고 남은 글에 위 검사를 적용한다. 남은 글이 비었거나 블록이 닫히지 않았으면 지시가 아니다 | `instructionOf` | 해당 없음 | domain-model §6.1, §9, 계획 중 실험 5 |
| R66 | 작업은 본 세션 파일과 서브에이전트 파일의 `assistant` 레코드에 든 `tool_use` 블록 하나다. 같은 `id`가 다시 나오면 처음 것만 쓴다. 순번은 시각 순서로 매기고, 시각이 같으면 본 세션 파일이 먼저, 그다음 서브에이전트 id 순서, 같은 파일 안에서는 줄 순서와 블록 순서다. 결과는 같은 파일의 `tool_result` 블록(`tool_use_id`가 같은 것)으로 정한다: `is_error`가 참이면 `error`, 아니면 `ok`, 없으면 `missing`. `inputPreview`는 입력의 JSON을 200자(코드 포인트)에서 자른 것이다. `instructionIndex`는 시각이 작업의 시각 이하인 마지막 사용자 지시의 순번이고(시각이 null인 지시는 모든 작업보다 앞으로 본다), 없으면 0이다 | `collectActivities` | 시각을 읽지 못한 작업은 앞 작업의 시각을 쓴다(파일의 첫 작업이면 세션의 `startedAt`) | domain-model §7.2 |
| R67 | 서브에이전트 정보는 `agent-<id>.meta.json`의 `agentType`과 `description`(문자열일 때만, 각각 40자, 80자에서 자른다)이다. 파일이 없거나 읽지 못하면 null이다. 서브에이전트 파일의 사용자 레코드는 지시가 아니다 | `readSubagentMeta` | 해당 없음 | 계획 중 확인 |

> R-1 계약 확장: 슬래시 명령은 글 길이에 비례하는 시간에 읽는다(R65). 서브에이전트 정보를 읽을 때 링크를 따라가지 않는다(R67). [R-1 규칙](../../0R-review/R-1-independent-review/business-rules.md) R374, R381

### 1.6 파일 수정 (architecture §4.4의 답)

| ID | 규칙 | 적용 대상 | 위반 시 동작 | 근거 |
|---|---|---|---|---|
| R68 | 수정 작업은 결과가 `ok`나 `missing`인 `Write`(`file_path`, `content`), `Edit`(`file_path`, `old_string`, `new_string`, `replace_all`), `MultiEdit`(`file_path`, `edits[]`)다. 결과가 `error`인 작업은 건너뛴다. `file_path`가 상대 경로면 그 레코드의 `cwd`로 푼다. 파일을 가리는 키는 부모 폴더가 지금 있으면 그 실제 경로(R44)에 파일 이름을 붙인 것이고, 없으면 풀어 쓴 경로다. 본 세션 결과의 `toolUseResult.originalFile`(문자열)은 그 작업 직전의 전체 내용으로 쓴다. 세션 하나를 읽는 동안 남겨 두는 `originalFile`은 합쳐 64MiB까지이고, 넘는 것은 버리고 `droppedOriginalFiles`로 센다 | `collectEditOps` | 해당 없음 | domain-model §7.4, 계획 중 실험 7 |
| R69 | 백업은 `file-history-snapshot`의 `trackedFileBackups`와 `file-history-delta`의 `backup`에서 모은다. 파일 경로는 `realParentDir`과 키의 마지막 이름을 이어 만들고(`realParentDir`이 없으면 키를 그 앞의 마지막 `cwd`로 푼다), R68과 같은 방법으로 키를 만든다. `backupFileName`은 `^[A-Za-z0-9_-]{1,128}@v[0-9]{1,9}$`에 맞아야 하고, 내용은 `<HOME>/.claude/file-history/<세션 id>/<backupFileName>`이다. `backupFileName`이 null이면 「그때 파일이 없었다」(`text: null`)다. 같은 파일·버전이 여러 번 나오면 마지막 것을 쓴다. 백업 파일은 일반 파일이고 16MiB 이하일 때만 읽고, 세션 하나에서 읽는 백업은 합쳐 64MiB까지다(R68의 `originalFile` 예산과 따로 센다. 상한은 구현 중 고침, 2026-12-11) | `collectBackups` | 이름이 틀렸거나, 백업 파일을 읽지 못하거나, 일반 파일이 아니거나, 크기 상한이나 합계 상한을 넘으면 그 버전은 없는 것으로 보고 `unusableBackups`로 센다 | 계획 중 실험 2. 이름 검사는 경로 조작을 막는다 |
| R70 | 수정 전 내용(`before`): 그 파일의 v1 백업이 있고, 결과가 있는 수정 작업 가운데 `doneAt`(R71)이 v1의 백업 시각과 같거나 이른 것이 없으면 v1이다(결과가 `missing`인 작업은 언제 적용되었는지 모르므로 이 판단에 넣지 않는다)(v1보다 앞선 수정, 특히 체크포인트에 남지 않는 서브에이전트의 수정이 있으면 v1은 세션 이전의 내용이 아니다). 아니면 첫 수정 작업의 `originalFile`이다. 그것도 없고 첫 수정 작업이 새 파일을 만든 `Write`면 `text: null`이다. 새로 만들었는지는 본 세션이면 `toolUseResult.type === "create"`, 서브에이전트면 `tool_result` 글이 `File created successfully`로 시작하는지로 본다. 그 밖에는 `unknown`(`no_base`)이다 | `beforeContent` | 해당 없음 | domain-model §7.4 |
| R71 | 수정 뒤 내용(`after`, architecture §4.4의 「세션의 마지막 수정 뒤 내용」): 수정 작업을 `doneAt` 순서로 하나씩 재생한다. `doneAt`은 결과 레코드의 시각이고, 결과에 시각이 없거나 결과가 `missing`이면 작업의 시각이다. `doneAt`이 같으면 `Activity.seq` 순서다. 시작 내용은 `before`다. 작업마다 ① 백업 시각이 기준점 창 [창의 시작, 이 작업의 `doneAt`) 안에 있는 백업(버전 무관)이 있으면 그 가운데 가장 늦은 것으로 내용을 바꾸고, ② 이 작업에 `originalFile`이 있으면 그것으로 바꾼 뒤, ③ 작업을 적용한다. 창의 시작은 직전 작업의 `doneAt`이고(첫 작업은 -∞), 직전 작업의 결과가 `missing`이거나 결과에 시각이 없으면 이 작업의 시각이다(그 사이의 백업은 직전 작업이 적용되기 전의 내용일 수 있다. 시각이 없는 결과는 구현 중 고침, 2026-12-11). `Write`는 내용을 `content`로 바꾼다. `Edit`은 내용에 `old_string`이 있어야 하고, `replace_all`이면 모두, 아니면 첫 번째 것을 `new_string`으로 바꾼다. `MultiEdit`은 `edits`를 차례로 `Edit`처럼 적용한다. 내용을 모르는 채로 `Edit`이나 `MultiEdit`이 오면 모름과 그 이유를 그대로 둔다. `old_string`이 빈 글인 수정은 파일을 새로 만든 것이므로, 내용이 「파일 없음」이거나 빈 글이면 내용은 `new_string`이고 그 밖에는 `unknown`(`old_string_missing`)이다(구현 중 고침, 2026-12-11). 내용이 「파일 없음」(`text: null`)인데 `Edit`이 오면 `unknown`(`no_base`), `old_string`이 없으면 `unknown`(`old_string_missing`), 결과가 `missing`이면 `unknown`(`no_result`)이다. `unknown`이 된 뒤에도 재생을 이어 간다(뒤의 백업, `originalFile`, `Write`로 다시 알게 된다) | `afterContent` | 해당 없음 | architecture §4.4, 계획 중 실험 3, 4, 8 |
| R72 | `shellMentionAfterLastEdit`: 마지막 수정 작업의 `doneAt`(R71)보다 늦은 `Bash` 작업(본 세션, 서브에이전트) 가운데 입력의 `command`에 그 파일의 이름(마지막 조각)이 든 것이 있으면 참이다. 2-2는 이 값을 계산만 하고 쓰지 않는다. 2-3이 사본 판단(architecture §4.4 2번)에서 쓸지 정한다 | `afterContent` | 해당 없음 | 계획 중 실험 3, 4(불일치의 대부분이 셸 명령과 겹친다) |
| R73 | 출처(`source`): `after`가 `unknown`이면 `none`이다. 그렇지 않으면 `before`를 백업에서 얻었으면 `checkpoint`, 그 밖이면 `edit_input`이다 | `buildFileEdits` | 해당 없음 | domain-model §7.4 |
| R74 | diff: `before`와 `after`를 모두 알면 `diff` 패키지의 `structuredPatch`로 앞뒤 3줄을 붙인 hunk를 만든다. `text: null`은 빈 문자열로 본다. 시간 제한은 파일마다 2000ms이고 세션 하나에 합쳐 5000ms다. 파일 사이에서는 이벤트 루프에 한 번 양보한다(`setImmediate`). 제한을 넘기거나 합계를 다 쓴 뒤의 파일은 `hunks: null`, `diffTimedOut: true`다. `before`와 `after`의 길이(UTF-16 단위)를 합쳐 800만을 넘으면 diff를 계산하지 않고 같은 값을 둔다(줄 나누기와 hunk 만들기는 시간 제한 밖에서 돌기 때문이다. 구현 중 고침, 2026-12-11) | `diffContents`, `buildFileEdits` | 해당 없음 | domain-model §7.4 「앞뒤 몇 줄을 남길지는 구현에서 정한다」. diff는 동기 계산이라 서버를 오래 멈추지 않게 한다 |
| R75 | 수정 뒤 줄 범위(`afterRanges`): hunk가 있으면 hunk마다 이어진 `+` 줄을 수정 뒤 줄 번호의 범위로 만들고, `+` 없이 `-`만 있는 자리는 그 자리 바로 뒤 줄 하나로 만든다. 그 줄 번호는 1과 수정 뒤 줄 수 사이로 자르고, 수정 뒤 내용이 비어 있으면 범위를 만들지 않는다. 겹치거나 맞닿은 범위는 합친다. hunk가 없고 `after`를 알면, 마지막 `Write` 뒤의 `Edit`마다 `new_string`이 `after`에 정확히 한 번 나오면 그 줄 범위를 쓰고, 마지막 작업이 `Write`면 파일 전체다. `after`를 모르면 null이다 | `afterRangesOf` | 해당 없음 | domain-model §7.4 |
| R76 | 파일 수정 목록은 결과가 `ok`나 `missing`인 수정 작업(R68)이 하나라도 있는 파일만 담고, 경로 순서로 정렬한다. 셸 명령으로만 고친 파일은 2-2가 알 수 없으므로 담지 않는다(분석기가 주장한 수정 대상을 2-3이 출처 `none`으로 더한다) | `buildFileEdits` | 해당 없음 | domain-model §7.4 |

> R-1 계약 확장: 백업을 읽을 때 링크를 따라가지 않는다(R69). 재생은 결과에 적힌 실제 수정을 쓰고, 줄 끝을 LF로 맞춘다(R71). [R-1 규칙](../../0R-review/R-1-independent-review/business-rules.md) R375, R376, R381

### 1.7 API

| ID | 규칙 | 적용 대상 | 위반 시 동작 | 근거 |
|---|---|---|---|---|
| R77 | 경로는 `GET /api/workspaces`, `POST /api/workspaces`, `POST /api/workspaces/:id/scan`, `GET /api/workspaces/:id/repos`, `GET /api/workspaces/:id/sessions`다. 모두 2-1 R19(쿠키), R20(POST의 Origin), R21(헤더)을 거친다. `:id`는 1 이상의 정수여야 하고 그 작업 폴더가 있어야 한다. 요청 본문은 Zod로 검사한다. 작업 폴더를 지우거나 기본 사본을 바꾸는 경로는 2-6에서 만든다 | `workspaceRoutes` | 형식이 틀린 `:id`는 400 `invalid_id`, 없는 작업 폴더는 404 `workspace_not_found`, 틀린 본문은 400 `invalid_body` | prd §6.4, architecture §8 |
| R78 | 예상하지 못한 오류는 500 `internal_error`이고, 로그에는 경로와 오류 코드만 남긴다(2-1 R23) | 라우트 | 해당 없음 | 2-1 R23 |

### 1.8 예제 레포와 테스트

| ID | 규칙 | 적용 대상 | 위반 시 동작 | 근거 |
|---|---|---|---|---|
| R79 | `examples/shop/`에는 `example-web`(화면), `example-api`(백엔드), `example-worker`(워커)가 있고 domain-model §12의 노드와 연결을 모두 담는다: 결제 화면과 `submitPayment`의 `POST /orders/:id/pay` 호출, 결제 라우트의 등록 문장 `router.post('/:id/pay', requireUser, rateLimit, async (req, res) => {`, 같은 파일의 `router.delete('/:id', requireAdmin, …)`, 관리자 라우트 파일의 `router.use(requireAdmin)`, `OrderService.pay`와 `SubscriptionService.renew`가 함께 보내는 `paymentRequested` 액션, 두 레포가 같은 모양으로 가진 큐 메시지 타입, 워커의 액션 표 항목 `paymentRequested: …`, `PaymentGateway.charge`, 고치기 전 버그가 있는 `parseGatewayResponse` | `examples/shop` | 해당 없음 | prd §11, domain-model §12 |
| R80 | 테스트는 예제 레포를 테스트마다 임시 폴더의 git 레포로 만든다(원격 없음). 커밋의 작성자·날짜는 고정하고(`Example <example@example.com>`, `2026-01-01T00:00:00Z`), 훅을 끄고(`core.hooksPath=/dev/null`), 서명을 끈다. 세션 읽기 테스트는 2-1 R40의 테스트 HOME 안에 직접 만든 세션 기록과 백업만 쓰고, 진짜 `~/.claude`를 읽지 않는다. 세션을 읽는 모듈은 HOME을 인자로 받는다(2-1 R1) | 테스트 | 해당 없음 | architecture §12, 2-1 R40 |
| R81 | 대조 검사 스크립트(`pnpm crosscheck`)는 개발 의존성인 SDK로 같은 세션을 읽어 이 스테이지의 읽기 결과와 비교한다(business-logic-model W6). 결과는 표준 출력에 개수와 다른 점의 종류만 쓰고, 메시지 내용은 쓰지 않는다. 다른 점이 있으면 끝 코드 1이다. `scripts/check`에는 넣지 않는다(실제 세션이 필요하다) | `scripts/crosscheck` | 해당 없음 | architecture §5 |

## 2. 표

### 2.1 원격 키 정규화 (R50)

| 원격 주소 | 키 |
|---|---|
| `git@github.com:acme/example-api.git` | `github.com/acme/example-api` |
| `https://github.com/acme/example-api` | `github.com/acme/example-api` |
| `https://user:token@GitHub.com/acme/example-api.git/` | `github.com/acme/example-api` |
| `ssh://git@github.com:22/acme/example-api.git` | `github.com/acme/example-api` |
| `ssh://git@GitHub.com/acme/example-api.git`, `git@GitHub.com:acme/example-api.git` | `github.com/acme/example-api` |
| `git://example.org/team//repo.git` | `example.org/team/repo` |
| `/srv/git/repo.git`, `file:///srv/git/repo.git`, `../repo`, `https://github.com/` | 원격 없음(R51) |

사용자 정보(`user:token@`)는 키에 남기지 않는다. 그래서 원격 주소에 토큰을 넣은 레포도 키와 로그에 토큰이 나오지 않는다.

### 2.2 오류 코드 (HTTP)

| 코드 | 상태 | 규칙 |
|---|---|---|
| `invalid_path` | 400 | R44 |
| `path_not_found` | 404 | R44 |
| `not_a_directory` | 400 | R44 |
| `workspace_overlap` | 409 | R45 |
| `workspaces_file_write_failed` | 500 | R47 |
| `invalid_id`, `invalid_body` | 400 | R77 |
| `workspace_not_found` | 404 | R77 |
| `internal_error` | 500 | R78 |

## 3. 엣지케이스

| 경우 | 처리 | 규칙 |
|---|---|---|
| 쓰는 중인 세션 파일(마지막 줄이 끝나지 않음) | 그 줄 앞까지만 읽고, 다음 목록 때 이어 읽는다 | R58, R62 |
| 세션 파일이 줄었거나 앞부분이 바뀜 | 처음부터 다시 읽는다 | R62 |
| 한 줄이 수백 MB | 64MiB를 넘으면 버리고 센다 | R58 |
| 새 레코드 종류 | 종류 이름별로 세고, 목록과 읽기 결과에 개수를 낸다 | R59 |
| `/rewind`로 버린 대화 갈래 | 파일 순서대로 모두 읽는다. 버린 갈래의 도구 호출도 실제로 실행되었으므로 작업에 넣는다(남는 위험: 코드 되돌리기로 되돌린 파일 수정도 수정으로 보인다) | R66, R71 |
| 서브에이전트가 기존 파일을 `Edit`만 함 | `before`와 `after`가 `unknown`(`no_base`), 출처 `none` | R70, R71, R73 |
| 수정 뒤 셸 명령이 같은 파일을 다시 고침 | `after`는 도구 입력 기준이라 실제와 다를 수 있다. `shellMentionAfterLastEdit`가 참이 된다 | R71, R72 |
| worktree를 지운 뒤의 백업(`backupFileName: null`) | 그 버전은 「파일 없음」이지만, 재생의 기준점은 두 작업의 결과 시각 사이에 있는 백업만 쓰므로 마지막 작업 뒤의 백업은 `after`에 쓰지 않는다 | R69, R71 |
| 서브에이전트가 먼저 고친 파일을 본 세션이 다시 고침 | v1 백업에 서브에이전트의 수정이 이미 들어 있으므로 v1을 `before`로 쓰지 않고, 재생 중 그 시각의 기준점으로만 쓴다 | R70, R71 |
| 경로에 개행이 든 폴더 | 등록을 거부한다(`workspaces` 파일의 줄이 쪼개지지 않게) | R44 |
| 대소문자만 다른 경로로 다시 등록 | 실제 경로가 같으므로 겹침으로 409 | R44, R45 |
| 백업 이름이 이상한 기록(`../` 등) | 그 백업을 쓰지 않고 센다 | R69 |
| Claude Code가 작업 폴더 밖에 만든 세션용 worktree에서 시작한 세션 | 그 worktree가 작업 폴더 레포의 사본이면 작업 폴더의 세션이다. 그 worktree를 지운 뒤에도 `outside_copies`에 남으므로 목록에 나온다 | R53, R56, R57, R63 |
| 작업 폴더 밖에서 시작해 안으로 들어온 세션 | 목록에 나오지 않는다(남는 위험) | R57, R63 |
| 이름 앞부분이 같은 두 작업 폴더(`/x/b`, `/x/b-c`)에서, `/x/b-c`에서 시작해 `/x/b`로 옮겨 간 세션 | `/x/b-c`의 세션으로만 나온다(시작 폴더의 주인) | R63 |
| 등록한 뒤에 작업 폴더 밖에 만든 worktree에서 시작한 세션 | 그 worktree가 작업 폴더 레포의 worktree이면 그 뒤의 세션 목록 때 밖 사본으로 더해져 목록에 나온다(같은 작업 폴더의 갱신은 10초 간격이므로 길게는 10초 늦게 나온다). worktree를 지운 뒤에도 나온다 | R56, R63 |
| 세션 목록을 한 번도 만들지 않은 사이에 만들고 지운 worktree에서 시작한 세션 | 목록에 나오지 않는다(남는 위험) | R56, R63 |
| 심볼릭 링크를 거친 경로나 대소문자가 다른 경로에서 시작한 세션 | Claude Code가 그 경로 그대로 기록하면 세션 파일이 후보 폴더 밖에 있어 목록에 나오지 않는다(남는 위험) | R57, R63 |
| `cwd`가 있는 레코드가 하나도 없는 세션 | 주인이 없어 목록에 나오지 않는다 | R63 |
| 작업 폴더 W1의 레포가 다른 작업 폴더 W2 안에 worktree를 가진 경우 | 그 worktree는 W1의 밖 사본이 아니다. 거기서 시작한 세션은 W2의 세션이다 | R63 |
| 두 작업 폴더가 같은 레포를 가지고, 그 레포의 worktree가 두 작업 폴더 밖에 있는 경우 | 그 worktree는 id가 작은 작업 폴더의 밖 사본이다 | R63 |
| 원격 주소에 토큰이 든 레포 | 키에서 사용자 정보를 뗀다 | R50 |
| 커밋이 없는 레포 | 지도에 넣지 않고 `skipped`에 적는다 | R51 |
| 작업 폴더가 기존 작업 폴더 안에 있음 | 409 | R45 |
| `CLAUDE_CONFIG_DIR`로 세션 기록 폴더를 옮긴 환경 | 읽지 못한다(남는 위험. 2-1 R4의 허용 목록에 이 변수가 없다) | R57 |
