# 2-6 Session List and Settings Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 세션 목록, 분석 진행 화면, 설정 화면을 만들고 서버의 변경 알림(SSE)으로 화면을 살아 있게 한다. 화면만으로 작업 폴더 등록 → 세션 분석 → 진행 지켜보기 → 흐름 열기까지 갈 수 있게 한다. 앞 스테이지가 넘긴 서버 일(지우기, 기본 사본, 찾기의 멈춤과 시간 상한, 서브모듈 복구, 지워진 바깥 사본)을 함께 마친다.

**Architecture:** 서버는 알림만 보내고(`EventHub`, id만 담음) 화면이 해당 API를 다시 읽는다. 탭마다 `EventSource` 하나를 앱 전체가 함께 쓰고, 숨긴 탭은 닫는다. 화면 상태는 순수 함수(`rowStateOf`, `stepsOf`, `nextLiveState`)로 정하고 React는 그리기만 한다. 주소는 해시(`#/`, `#/analyses/<id>`, `#/settings`, `#/flows/<id>`)다.

**Tech Stack:** Node 24, TypeScript 7(strict, ESM), React 19.3.1, Vite 8, Fastify 5.12.8, Zod 4, `node:sqlite`, Vitest 5. 새 패키지는 없다.

**Spec:** [index.md](index.md), [domain-entities.md](domain-entities.md), [business-rules.md](business-rules.md)(R173~R232), [business-logic-model.md](business-logic-model.md), [frontend-components.md](frontend-components.md). 모양은 [mockup/](mockup/)의 사진과 `mockup/screens.css`다.

## Global Constraints

- 사용자에게 보이는 문구는 한국어, 코드 주석과 로그 문자열은 영어다. 문구는 business-rules에 적힌 글자를 그대로 쓴다. 숫자와 단위는 R177을 따르고, 문장을 조각으로 잇지 않는다(값이 들어간 한 문장을 함수 하나가 만든다).
- 로그에는 세션 원문, 파일 경로, 모델 이름 말고는 사용자 값, 접근 키, 열기 토큰을 쓰지 않는다(2-1 R23). 알림 데이터에는 id만 넣는다(R178).
- `os.homedir()`와 `process.env`는 `src/server/cli/main.ts`만 읽는다. git을 부르는 함수는 `env`와 `signal`을 인자로 받는다.
- CSP는 `default-src 'self'`다. 인라인 스크립트, 인라인 `<style>`, 외부 주소를 쓰지 않는다(R231). `EventSource`도 같은 출처의 상대 주소(`/api/events`)만 쓴다.
- 화면 코드는 `src/shared`만 함께 쓰고 `src/server`를 가져오지 않는다. 브라우저 저장소(`localStorage` 등)를 쓰지 않는다(R176).
- 자동 테스트는 `makeTestHome()`/`scratch()`, `examples/shop` 임시 git 레포, 가짜 `claude`, 가짜 `git`(늦게 답하는 셸 스크립트)만 쓴다. 실제 `~/.claude`나 실제 `claude`를 부르지 않고 임시 폴더를 남기지 않는다(2-3 R105).
- 테스트 이름은 규칙 번호로 시작한다(예: `it("R210: ...")`). 실제 레포 이름이나 경로, 세션 id를 쓰지 않는다(공개 레포).
- 화면을 만드는 작업(8~11)은 `better-accessibility`, `better-layout`, `better-writing`을 먼저 읽고, 스타일을 쓸 때 `better-typography`, `better-colors`, `better-ui`를 읽는다.
- 커밋 메시지는 conventional-commit 한 줄이고 공동작업 트레일러를 넣지 않는다. 작업마다 `sh scripts/check`가 통과한 뒤 커밋하고 push한다.
- 앞 스테이지의 테스트를 지우거나 약하게 바꾸지 않는다. 계약이 바뀐 곳(R131 삭제, 2-3의 모델 기본값, 2-2의 다시 찾기 시간 상한)만 테스트를 새 규칙에 맞추고 커밋 메시지에 규칙 번호를 적는다.

## Review Focus

1. **지우기의 경합과 범위:** 확인부터 커밋까지 `await`가 없는가, 진행 중이거나 시작 중인 실행, 돌고 있는 찾기가 있으면 거절하는가, 지운 뒤 그 작업 폴더의 행이 어느 표에도 남지 않고 `session_index`와 세션 파일은 남는가, 늦게 끝난 찾기·새로 고침이 지운 작업 폴더를 되살리지 않는가 → 작업 3, 7.
2. **멈춤:** 열린 스트림이 있어도 서버가 R11의 3초 안에 끝나는가, 돌고 있는 찾기의 git이 끊기고 끊긴 찾기가 아무것도 저장하지 않는가 → 작업 2, 3, 6.
3. **알림과 다시 읽기:** 끝 상태 알림이 끝 행을 쓴 뒤에 나가는가, 모으기가 마지막 알림을 잃지 않는가, 다시 연결한 뒤 화면이 놓친 변화를 다시 읽는가, 늦은 응답이 새 응답을 덮지 않는가 → 작업 6, 8.
4. **연결 수:** 탭 하나에 연결이 하나인가, 숨긴 탭이 연결을 놓는가, 401에서 다시 붙으려 하지 않는가 → 작업 8.
5. **시작 확인:** 예상을 보이지 않고 시작하는 길이 없는가(결정 1), 보내는 중 두 번 눌러도 실행이 하나인가, 409 뒤 화면이 맞는 상태로 가는가 → 작업 9.
6. **기본 사본:** 사본이 아닌 경로를 거절하는가, 자동으로 되돌리면 R55와 같은 사본을 고르는가 → 작업 3.

---

### Task 1: 공유 타입, 문구, 마이그레이션 6

**Files:**
- Modify: `src/shared/api.ts`, `src/shared/labels.ts`, `src/server/store/migrations.ts`, `src/server/store/workspaceStore.ts`, `src/server/store/analysisStore.ts`
- Create: `src/server/store/settingsStore.ts`
- Test: `test/server/store.test.ts`(마이그레이션), `test/server/store/settingsStore.test.ts`, `test/server/store/analysisStore.test.ts`, `test/shared/labels.test.ts`

**Interfaces:**
- Produces: domain-entities §2.1의 타입(`ServerEvent`, `SERVER_EVENT_KINDS`, `SettingsResponse`, `UpdateSettingsRequest`, `AnalysisEstimateResponse`, `DeleteWorkspaceResponse`, `SetDefaultCopyRequest`), 확장한 `StatusResponse`, `AnalysisRunSummary`, `WorkspaceListItem`, §2.9의 이름표.
- `settingsStore.ts`: `getModelSetting(db): string | null`, `setModelSetting(db, model: string | null): void`.
- `workspaceStore.ts`: `workspaceCounts(db): Map<number, { analyses: number; flows: number }>`.
- `analysisStore.ts`: 실행 요약을 읽는 모든 SELECT에 `(SELECT COUNT(*) FROM flows f WHERE f.run_id = analysis_runs.id) AS flow_count`를 더하고 `flowCount`로 내보낸다.

- [ ] R222 테스트: 마이그레이션 5까지 적용한 DB에 바깥 사본 행을 넣고 6을 적용하면 그 행의 `repo_key`가 NULL이고 `settings` 표가 생긴다. 빈 DB에 전부 적용하면 `currentSchemaVersion`이 6이다.
- [ ] R213 테스트: 설정이 없으면 `null`, 저장하면 그 값, `null`을 저장하면 행이 지워진다.
- [ ] R227 테스트: 흐름 셋을 저장한 실행의 `flowCount`는 3, 진행 중인 실행은 0, 작업 폴더 둘의 분석 수와 흐름 수가 따로 센다.
- [ ] R204 테스트: `FAILURE_TEXT`가 `FailureCodeSchema`의 모든 코드를 담고, `cancelled` 말고는 `next`가 있으며, 글자가 business-rules와 같다. `SKIP_REASON_TEXT`가 세 이유를 담는다.
- [ ] 구현하고 `sh scripts/check` 뒤 커밋한다.

### Task 2: git `signal`과 레포 찾기의 시간 상한

**Files:**
- Modify: `src/server/git/git.ts`, `src/server/repos/scan.ts`
- Test: `test/server/git/git.test.ts`, `test/server/repos/scan.test.ts`

**Interfaces:**
- Produces: domain-entities §2.2의 `runGit`/`runGitWrite`(`signal`, `reason: "aborted"`), §2.1의 `ScanOutcome`, `scanWorkspace(root, env, opts & { signal?; budgetMs?; now?: () => number })`, `pickDefaultCopy`. `SCAN_BUDGET_MS = 60_000`.
- `scanWorkspace`의 반환이 `ScanOutcome`으로 바뀌므로 `registry.ts`의 부르는 곳을 함께 고친다(`outcome.result`). 동작은 작업 3에서 바꾼다.

- [ ] R225 테스트(git): 1초 자는 가짜 `git`을 부르고 50ms 뒤 끊으면 `{ok:false, reason:"aborted"}`가 200ms 안에 오고 자식 프로세스가 남지 않는다. 이미 끊긴 `signal`이면 프로세스를 띄우지 않는다.
- [ ] R226 테스트(찾기): 가짜 시계(`now`)로 예산을 다 쓰게 하면 남은 후보를 보지 않고 `truncated: true`, `timedOut: true`다. git 호출의 `timeoutMs`가 남은 시간보다 크지 않다. 예산 안에서 끝나면 `timedOut: false`이고 결과가 지금과 같다(앞 테스트 그대로 통과).
- [ ] R225 테스트(찾기): 찾는 중에 `signal`을 끊으면 `AbortError`를 던진다.
- [ ] R212 테스트(`pickDefaultCopy`): 2-2 R55의 기존 테스트 표를 그대로 이 함수에 대어 같은 사본을 고른다.
- [ ] 구현하고 `sh scripts/check` 뒤 커밋한다.

### Task 3: 작업 폴더 목록의 지우기, 기본 사본, 멈춤, 바깥 사본 키

**Files:**
- Modify: `src/server/workspaces/registry.ts`, `src/server/store/workspaceStore.ts`
- Test: `test/server/workspaces/registry.test.ts`

**Interfaces:**
- Consumes: 작업 2의 `ScanOutcome`, `pickDefaultCopy`, `signal`.
- Produces: domain-entities §2.4의 `remove`, `setDefaultCopy`, `scanning`, `shutdown`, 생성자 의존성 `notify?: (e: ServerEvent) => void`. `upsertOutsideCopies(db, workspaceId, items: { path: string; repoKey: string }[], at)`(키를 받도록 바뀜), `listOutsideCopies`가 `repoKey: string | null`을 함께 돌려줌, `deleteWorkspace(db, id)`, `setRepoDefaultCopy(db, workspaceId, repoKey, path, by)`.
- `ScanTimeoutError`(다시 찾기의 시간 초과), `RegistryStoppedError`(멈춘 뒤의 요청).

- [ ] R210 테스트: 바쁨 함수가 참이면 409 `analysis_running`, 그 작업 폴더의 찾기가 돌고 있으면 409 `scan_running`, 멈춘 뒤면 503. 성공하면 `{analyses, flows}` 개수가 맞고, DB의 모든 표(`sqlite_schema`에서 `workspace_id` 칸이 있는 표와 `run_id`로 이어진 표를 모음)에 그 작업 폴더의 행이 남지 않으며, `session_index`의 행은 남고, `workspaces` 파일에서 빠진다. 파일 쓰기가 실패하면 행이 그대로다.
- [ ] R211 테스트: 찾기를 늦게 끝나게 하고 그사이 지우면 찾기가 `null`을 돌려주고 레포 행이 생기지 않는다. 바깥 사본 새로 고침도 같다.
- [ ] R212 테스트: 사본 경로로 바꾸면 `owner`, 다음 찾기에서도 지켜진다. 사본이 아닌 경로는 `copy_not_found`, 없는 레포는 `repo_not_found`. `null`이면 `auto`이고 `pickDefaultCopy`와 같은 사본이다. 실행기가 바쁘면 409.
- [ ] R223 테스트: 작업 폴더 밖 worktree를 만든 뒤 찾기와 새로 고침이 그 경로에 레포 키를 쓴다. 이미 있던 NULL 행도 키를 얻는다.
- [ ] R225 테스트: 찾기가 도는 중에 `shutdown()`을 부르면 git이 끊기고, 아무것도 저장하지 않으며, `shutdown()`이 그 찾기가 끝난 뒤에 끝난다. 그 뒤 등록·찾기·지우기·기본 사본은 `RegistryStoppedError`다.
- [ ] R226 테스트: 등록의 첫 찾기가 시간을 넘으면 찾은 만큼 저장하고 `truncated: true`다. 다시 찾기가 시간을 넘으면 `ScanTimeoutError`이고 앞의 레포와 `owner` 기본 사본이 그대로다.
- [ ] R181 테스트: 등록, 찾기 저장, 지우기, 기본 사본 바꾸기가 각각 `workspace` 알림을 한 번 낸다. 실패한 요청은 내지 않는다.
- [ ] 구현하고 `sh scripts/check` 뒤 커밋한다.

### Task 4: 실행기의 작업 폴더 표시, 예상, 설정 모델, 지워진 바깥 사본 잇기

**Files:**
- Modify: `src/server/analysis/runner.ts`, `src/server/analysis/prepareCode.ts`
- Test: `test/server/analysis/runner.test.ts`, `test/server/analysis/prepareCode.test.ts`

**Interfaces:**
- Consumes: 작업 1의 `getModelSetting`, 작업 3의 `listOutsideCopies`(키 포함).
- Produces: domain-entities §2.4의 `busyWith`, `estimate`, `ActiveRun.workspaceId`, 의존성 `settings`와 `notify`. `findSessionAndScan(workspaceId, sessionId)`(start와 estimate가 함께 씀). `PrepareInput.outsideCopies: { path: string; repoKey: string | null }[]`.

- [ ] R201 테스트: `start`가 잠금을 잡은 동안(가짜 `scanSession`을 멈춰 둠) `busyWith(그 작업 폴더)`가 참, 다른 작업 폴더는 거짓. 실행이 도는 동안도 참, 끝나면 거짓.
- [ ] R199 테스트: `estimate`가 2-3 `start`의 409 `confirmation_required`와 같은 `estimate`를 돌려주고, DB에 행을 만들지 않으며, 다른 실행이 돌고 있어도 답한다. 없는 세션은 `session_not_found`.
- [ ] R200 테스트: 요청에 `model`이 없고 설정이 `sonnet`이면 실행 행과 가짜 `claude`의 인자에 `--model sonnet`이 있다. 요청의 `model`이 설정보다 앞선다. 둘 다 없으면 `--model`이 없다(2-3 테스트 그대로).
- [ ] R181 테스트: 가짜 `claude`의 `batchDelayMs`로 늘린 실행에서 알림이 시작, 단계마다, 진행마다 나고, 마지막 알림은 `terminal: true`이며 그때 DB의 상태가 이미 끝 상태다. 취소와 실패도 같다.
- [ ] R223 테스트: 바깥 사본 폴더를 지우고 `git worktree prune`까지 한 뒤 분석하면, `repo_key`가 있는 행은 그 레포로 이어져 `temp_worktree`나 `session_copy`가 되고 `current_fallback`이 되지 않는다. `repo_key`가 NULL이면 지금처럼 `current_fallback`이다(2-3 판정 14 테스트를 키 없는 경우로 남김).
- [ ] 구현하고 `sh scripts/check` 뒤 커밋한다.

### Task 5: 시작 복구의 서브모듈 worktree

**Files:**
- Modify: `src/server/lifecycle/recovery.ts`
- Test: `test/server/recovery.test.ts`

**Interfaces:**
- Consumes: 등록된 레포의 기본 사본 목록(지금 ③에서 쓰는 것과 같음), `removeTempWorktree`.

- [ ] R224 테스트: 임시 폴더에 바깥 레포와 서브모듈을 만들고(`git -c protocol.file.allow=always submodule add`), 서브모듈 체크아웃을 등록된 레포로 둔다. 서브모듈에서 데이터 폴더의 `worktrees/<id>`로 worktree를 만들고 `git worktree lock` 한 뒤 복구를 돌리면, 폴더가 지워지고 `git -C <서브모듈> worktree list`에 그 항목이 없다. 서브모듈 레포가 등록돼 있지 않으면 폴더만 지우고 로그를 남긴다. `.git` 파일의 gitdir이 데이터 폴더 밖 다른 레포를 가리키게 바꿔 놓아도 그 레포를 건드리지 않는다.
- [ ] 2-3의 일반 레포 복구 테스트가 그대로 통과한다.
- [ ] 구현하고 `sh scripts/check` 뒤 커밋한다.

### Task 6: 알림 허브와 `GET /api/events`, 멈춤 순서

**Files:**
- Create: `src/server/http/events.ts`
- Modify: `src/server/http/app.ts`(경로 등록, `AppDeps.events`), `src/server/serve.ts`(허브 만들기, `notify` 잇기, 멈춤 단계), `src/server/analyzer/probe.ts`(`notify`)
- Test: `test/server/http/events.test.ts`, `test/server/http/app.test.ts`(멈춤)

**Interfaces:**
- Produces: domain-entities §2.3의 `EventHub`, `createEventHub`, `EVENT_STREAM_LIMIT`, `HEARTBEAT_MS`, `ANALYSIS_COALESCE_MS`.

- [ ] R178 테스트(`buildApp`, 실제 HTTP): 쿠키 없이 401. 쿠키가 있으면 200, `text/event-stream`, R21의 헤더와 `Cache-Control: no-store`, 첫 조각이 `retry: 3000`이다. `publish`한 알림이 `event:`/`data:` 한 덩어리로 바로 온다.
- [ ] R179 테스트: 가짜 타이머로 25초를 넘기면 주석 줄이 온다. 클라이언트가 끊으면 `size`가 0으로 돌아간다.
- [ ] R180 테스트: 16개를 연 뒤 17번째는 503 `too_many_streams`, `close()` 뒤에는 503 `server_stopping`이다.
- [ ] R181 테스트(허브만): 같은 실행의 알림 다섯 개를 100ms 간격으로 내면 처음 것이 바로, 나머지는 500ms마다 하나씩 마지막 값으로 온다. `terminal`이면 모아 둔 것을 버리고 바로 온다. 다른 실행의 알림은 서로 모으지 않는다. `status`와 `workspace`는 늘 바로다.
- [ ] R182 테스트(`startServer`): 스트림 둘을 연 채 멈추면 `stop()`이 1초 안에 끝나고 두 클라이언트가 스트림의 끝을 받는다. 단계 순서가 probe → analysis → workspaces → events → http → db다.
- [ ] R181 테스트(점검): 점검의 시작과 끝에 `status`가 난다.
- [ ] 구현하고 `sh scripts/check` 뒤 커밋한다.

### Task 7: 새 HTTP 경로와 계약 확장

**Files:**
- Modify: `src/server/http/workspaceRoutes.ts`, `src/server/http/analysisRoutes.ts`, `src/server/http/app.ts`(`status()`에 `activeRunId`)
- Create: `src/server/http/settingsRoutes.ts`
- Test: `test/server/http/workspaceRoutes.test.ts`, `test/server/http/analysisRoutes.test.ts`, `test/server/http/settingsRoutes.test.ts`, `test/server/http/app.test.ts`

**Interfaces:**
- Consumes: 작업 3과 4의 메서드, 작업 1의 저장소 함수.
- Produces: R199, R210, R212, R213의 경로와 응답, R227의 칸.

- [ ] R210 테스트: `DELETE`의 200, 400 `invalid_id`, 404, 409 두 가지(`activeRunId` 포함), 503. Origin이 다르면 R20대로 거절한다.
- [ ] R212 테스트: Zod `strict`(모르는 칸은 400 `invalid_body`), 길이 한도, 오류 코드 다섯 가지, 성공 응답이 `WorkspaceReposResponse`다.
- [ ] R213 테스트: `GET`/`POST /api/settings`, `MODEL` 정규식에 맞지 않는 값(`opus[1m]` 포함)은 400, 저장하면 `settings` 알림이 난다.
- [ ] R199 테스트: 예상 경로의 200, 404 두 가지, 400. 실행 행이 생기지 않는다.
- [ ] R226 테스트: 다시 찾기의 시간 초과가 503 `scan_timeout`이다.
- [ ] R227 테스트: `GET /api/status`의 `activeRunId`가 실행 중에는 그 id, 아니면 `null`. 작업 폴더 목록과 분석 목록에 개수 칸이 있다.
- [ ] 구현하고 `sh scripts/check` 뒤 커밋한다.

### Task 8: 화면 기반(주소, 공통 머리, 연결, 다시 읽기, 스타일), 옛 첫 화면 지우기

**Files:**
- Modify: `src/web/route.ts`, `src/web/App.tsx`, `src/web/main.tsx`, `src/web/format.ts`, `src/web/ErrorBoundary.tsx`(`home` 판정), `src/web/flow/data.ts`(최근 흐름 읽기 삭제), `src/web/flow/FlowHeader.tsx`(「세션 목록」 링크가 `#/`)
- Create: `src/web/serverEvents.ts`, `src/web/useReload.ts`, `src/web/AppHeader.tsx`, `src/web/screens.css`
- Delete: `src/web/HomePage.tsx`, `src/web/RecentFlows.tsx`, `test/web/recentFlows.test.tsx`, `test/web/data.test.ts`의 R131 묶음
- Test: `test/web/route.test.ts`, `test/web/serverEvents.test.ts`, `test/web/useReload.test.ts`, `test/web/appHeader.test.tsx`, `test/web/format.test.ts`

**Interfaces:**
- Produces: domain-entities §2.5의 `Route`, §2.6의 `LiveState`, `nextLiveState`, `RETRY_DELAYS_MS`, `LiveProvider`, `useLiveState`, `useServerEvent`, `useReopen`, `retryNow`. `useReload(load: (signal: AbortSignal) => Promise<T>): { state; reload() }`. `formatDateTime(iso)`, `formatDuration(ms)`, `formatElapsed(ms)`.

- [ ] R173 테스트: 주소 표(`""`, `#/`, `#/settings`, `#/analyses/<대문자 UUID>` → 소문자, `#/analyses/abc` → unknown, `#/flows/3`, `#/x` → unknown).
- [ ] R183, R184 테스트(`nextLiveState`): business-logic-model §3.1의 표의 모든 줄. 첫 `open`은 `reopened: false`, 다시 연결과 다시 보임 뒤의 `open`은 `true`. 다시 연결 기다림이 5, 10, 30, 30초.
- [ ] R183 테스트(바깥 층): 가짜 `EventSource`와 가짜 `document.visibilityState`로, 처음 보일 때 하나 열고, 숨기면 닫고, 두 화면이 구독해도 연결은 하나다. `CLOSED` 오류 뒤 상태 읽기가 401이면 다시 열지 않는다.
- [ ] R185 테스트(`useReload`): 읽는 중에 두 번 더 부르면 끝난 뒤 한 번만 더 읽는다. 앞 요청이 늦게 끝나도 새 요청의 결과가 남는다.
- [ ] R177 테스트: 시각, 걸린 시간, 지난 시간의 모양.
- [ ] R174 테스트(정적 그리기): 머리에 「세션」「설정」 링크와 지금 화면의 `aria-current`, 상태별 글과 「다시 연결」 버튼.
- [ ] `screens.css`를 `mockup/screens.css`에서 옮기고 `main.tsx`에서 `app.css` 다음에 불러온다. 2-5 흐름 화면이 그대로인지 데모 `normal`로 한 번 본다.
- [ ] 구현하고 `sh scripts/check` 뒤 커밋한다.

### Task 9: 세션 목록과 시작 확인

**Files:**
- Create: `src/web/sessions/model.ts`, `SessionListScreen.tsx`, `SessionRow.tsx`, `SessionFlows.tsx`, `StartConfirm.tsx`, `src/web/progress/model.ts`(이 작업에서는 `PHASE_SHORT`만)
- Test: `test/web/sessions.model.test.ts`, `test/web/sessionList.test.tsx`, `test/web/startConfirm.test.tsx`

**Interfaces:**
- Consumes: 작업 1의 타입과 이름표, 작업 8의 훅.
- Produces: domain-entities §2.7의 함수와 타입, 시작 확인의 상태 기계(`startConfirmReducer`).

- [ ] R186 테스트(`mergeSessions`): 작업 폴더 둘을 합쳐 시작 시각 순, 같은 시각은 id 순. 실행은 세션마다 붙고 최신이 앞이다. `skippedFiles`가 더해진다.
- [ ] R187 테스트(`filterSessions`): 작업 폴더 거르기, 대소문자 무시, NFC(조합형과 완성형 「분석」이 같음), 앞뒤 공백.
- [ ] R190 테스트(`startFolderLabel`): 루트, 루트 아래, 밖 사본.
- [ ] R192 테스트(`rowStateOf`): 일곱 상태 각각, 실행이 여럿이면 최신 실행이 정한다.
- [ ] R188, R189, R191, R193, R194 테스트(정적 그리기): 개수 글과 건너뛴 파일, 빈 상태 세 가지, 읽기 문제 경고, 펼친 흐름 목록과 대체된 흐름의 `details`, 진행 중 띠.
- [ ] R195~R198 테스트(상태 기계와 그리기): 다른 실행이 있으면 `blocked`이고 예상을 읽지 않는다. 예상 성공·404·실패, 기준 초과 경고와 버튼 글, 다시 분석 문장. 보내는 중 두 번째 누름은 무시. 202·409 두 가지·404·503의 다음 상태.
- [ ] R228 확인: 펼친 확인의 제목에 포커스, Escape와 「취소」가 누른 버튼으로 돌려줌(가짜 DOM 없이 상태와 `ref` 호출로 본다).
- [ ] 구현하고 `sh scripts/check` 뒤 커밋한다.

### Task 10: 진행 화면

**Files:**
- Create: `src/web/progress/ProgressScreen.tsx`, `ProgressSteps.tsx`
- Modify: `src/web/progress/model.ts`(`stepsOf`, `stoppedStepOf`, `STATUS_TEXT`)
- Test: `test/web/progress.model.test.ts`, `test/web/progressScreen.test.tsx`

**Interfaces:**
- Consumes: 작업 9의 `StartConfirm`, 작업 1의 `FAILURE_TEXT`.

- [ ] R205 테스트(`stepsOf`, `stoppedStepOf`): 상태 여섯 가지마다 단계 상태. 실패를 네 단계 각각에서 일으킨 실행(가짜 상세)이 맞는 단계에서 멈춘다.
- [ ] R206 테스트: 사본 종류 세 가지의 설명, 진행 중 호출 수와 `progress`, 멈춘 단계의 호출 수.
- [ ] R203 테스트: 상태 글이 상태별 글자와 같고, 호출 수만 바뀐 상세를 다시 받아도 글이 그대로다.
- [ ] R204, R207 테스트(정적 그리기): 실패 코드 아홉 가지의 띠와 점검 링크, `failureDetail`의 `details`, 지금 코드 경고와 서버 경고 목록.
- [ ] R202, R208, R209 테스트: 404와 실패 화면, 사실 줄, 취소 확인의 문구와 버튼, 완료 뒤 흐름 링크와 「세션 목록으로」.
- [ ] R230 확인: 지난 시간이 라이브 영역 밖에 있고 30초 간격이다.
- [ ] 구현하고 `sh scripts/check` 뒤 커밋한다.

### Task 11: 설정 화면

**Files:**
- Create: `src/web/settings/SettingsScreen.tsx`, `RegisterForm.tsx`, `WorkspaceCard.tsx`, `DeleteConfirm.tsx`, `ModelSetting.tsx`, `ProbeSection.tsx`, `ServerSection.tsx`
- Modify: `src/web/format.ts`(`describeProbe`를 R220에 맞춤)
- Test: `test/web/settings.test.tsx`, `test/web/format.test.ts`

- [ ] R214 테스트: 보낼 때 검사 두 가지, 서버 오류 여섯 가지의 글, `aria-invalid`와 `aria-describedby`, 보내는 중 글, 성공 글.
- [ ] R215~R217 테스트: 카드의 메타 줄(찾은 적 없음 포함), 레포 목록, 사본이 하나면 선택이 없음, 선택의 항목 글, 바꾼 뒤와 실패 뒤의 글, 찾기 메모(건너뛴 폴더, 잘림, `scan_timeout`).
- [ ] R218 테스트: 분석이 있으면 개수 본문과 이름 입력, 이름이 다르면 오류 글, 분석이 없으면 짧은 본문, 진행 중이면 막힌 글과 진행 보기 링크.
- [ ] R219 테스트: 프리셋을 고르면 바로 저장, 직접 입력의 검사, 저장된 값이 프리셋이 아니면 직접 입력에 채워짐.
- [ ] R220 테스트: 점검 중 버튼이 `aria-disabled`이고 `disabled`가 아님, 결과 자리가 처음부터 있음, 409 뒤 상태 다시 읽기, 화면 결과와 `lastProbe` 가운데 늦은 것.
- [ ] R221 테스트: 서버 정보 줄과 「지금 분석」의 링크.
- [ ] 구현하고 `sh scripts/check` 뒤 커밋한다.

### Task 12: 데모 장면, 브라우저 확인, `better-*` 리뷰, 설계 문서와 앞 스테이지 링크

**Files:**
- Modify: `scripts/demo/main.ts`(`sessions` 장면), `test/helpers/shopRun.ts`(필요하면 상태별 실행을 만드는 도우미)
- Modify: `docs/waypoint/prd.md`(편차 6: §7.2), `docs/waypoint/architecture.md`(§8에 SSE의 실제 모양 한 줄), 앞 스테이지 문서 2-1, 2-2, 2-3, 2-5에 「2-6 계약 확장」 한 줄 링크(편차 2~5), 스테이지 문서의 「확인 결과」
- 고칠 것이 나오면 해당 화면 파일과 테스트

- [ ] `pnpm demo sessions`를 만든다: 임시 HOME에 작업 폴더 둘(같은 예제 레포의 두 사본이 아니라 서로 다른 루트), 세션 여러 개, 실행의 모든 상태(진행 중은 `batchDelayMs`로 몇 분 늘림, 실패 `auth_failed`, 취소, 검증 전, 흐름 0개, 흐름 있음과 대체된 흐름), 읽기 문제가 있는 세션 하나. 열기 주소는 터미널에만 나온다.
- [ ] 1280, 768, 375, 320px에서 라이트와 다크로 세 화면을 본다. 320px과 200% 확대에서 가로 스크롤이 없는지 잰다(R229). 진행 중 실행이 알림만으로 완료로 바뀌는지, 탭을 숨겼다 보이면 다시 읽는지, 서버를 멈추면 머리 글이 「서버에 연결할 수 없습니다」로 바뀌는지 본다.
- [ ] 키보드로 세 화면을 끝까지 가며 포커스 이동(R228)을 본다. 접근성 트리에서 이름과 역할, 라이브 영역을 읽는다.
- [ ] 네트워크 요청이 모두 자기 서버이고 연결이 탭마다 하나인지, 콘솔 메시지가 없는지 본다(R176, R183).
- [ ] `better-interface`로 세 화면을 리뷰한다. HIGH는 모두 고치고 나머지는 처리와 이유를 스테이지 문서에 적는다.
- [ ] 설계 문서와 앞 스테이지 링크를 고치고, `sh scripts/check`, `git log --merges origin/main..HEAD`(비어 있음)를 확인한 뒤 커밋한다.
