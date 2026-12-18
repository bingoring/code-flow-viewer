# 2-6 Session List and Settings Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 세션 목록, 분석 진행 화면, 설정 화면을 만들고 서버의 변경 알림(SSE)으로 화면을 살아 있게 한다. 화면만으로 작업 폴더 등록 → 세션 분석 → 진행 지켜보기 → 흐름 열기까지 갈 수 있게 한다. 앞 스테이지가 넘긴 서버 일(지우기, 기본 사본, 찾기의 멈춤과 시간 상한, 서브모듈 복구, 지워진 바깥 사본)을 함께 마친다.

**Architecture:** 서버는 알림만 보내고(`EventHub`, id만 담음) 화면이 해당 API를 다시 읽는다. 탭마다 `EventSource` 하나를 앱 전체가 함께 쓰고, 숨긴 탭은 닫는다. 화면 상태는 순수 함수(`rowStateOf`, `stepsOf`, `nextLiveState`, `reloadPlanOf`)와 React 밖의 작은 클래스(`LiveConnection`, `ReloadQueue`)로 정하고 React는 그리기만 한다. 테스트 환경에 DOM이 없으므로(`vitest`만 있고 jsdom이 없음) 시험할 동작은 모두 React 밖에 둔다. 주소는 해시(`#/`, `#/analyses/<id>`, `#/settings`, `#/flows/<id>`)다.

**Tech Stack:** Node 24, TypeScript 7(strict, ESM), React 19.3.1, Vite 8, Fastify 5.12.8, Zod 4, `node:sqlite`, Vitest 5. 새 패키지는 없다.

**Spec:** [index.md](index.md), [domain-entities.md](domain-entities.md), [business-rules.md](business-rules.md)(R173~R234), [business-logic-model.md](business-logic-model.md), [frontend-components.md](frontend-components.md). 모양은 [mockup/](mockup/)의 사진과 `mockup/screens.css`다.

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
- 앞 스테이지의 테스트를 지우거나 약하게 바꾸지 않는다. 아래 목록의 테스트만 새 규칙에 맞춰 고치고, 커밋 메시지에 규칙 번호를 적는다. 목록에 없는 앞 테스트가 깨지면 구현을 고친다.

| 작업 | 고칠 앞 테스트 | 이유 |
|---|---|---|
| 1 | `test/server/store.test.ts`의 `toBe(5)` 단언 세 곳과 롤백 테스트의 `version: 6` | 마이그레이션 6(R222): 기대값을 6으로, 롤백 시험의 깨진 마이그레이션을 `version: 7`로 |
| 1 | `test/server/store.test.ts`(59행 부근)와 `test/server/store/mapStore.test.ts`(144, 173행 부근)의 `INSERT INTO outside_copies VALUES (…)` | 열이 하나 늘어 위치 기반 INSERT가 깨진다. 열 이름을 적는 INSERT로 바꾼다(값은 그대로) |
| 1 | `test/web/data.test.ts`의 실행·작업 폴더 픽스처(364~366행 부근), `test/web/flowHeader.test.tsx`의 실행 상세 픽스처(16행 부근) | 필수 칸(`flowCount`, `stoppedPhase`, 개수 둘)의 값만 더한다 |
| 1 | `test/server/http/workspaceRoutes.test.ts`의 작업 폴더 목록 `toEqual`(63행 부근) | 기대값에 `analysisCount: 0, flowCount: 0`을 더한다 |
| 2 | `test/server/repos/scan.test.ts`에서 `scanWorkspace`의 반환을 쓰는 곳 | 반환이 `ScanOutcome`이 된다(R226). `.result`를 거쳐 읽고 단언은 그대로 둔다 |
| 2 | `test/server/workspaces/registry.test.ts`의 찾기 결과를 흉내 내는 가짜(`scanFn`, 206행 부근) | 작업 2에서 `registry.ts`가 `outcome.result`를 읽으므로 가짜가 `ScanOutcome`을 돌려주게 한다 |
| 7 | `status`를 넘기는 서버 테스트 다섯 곳(`test/server/http/app.test.ts`, `app.hardening.test.ts`, `workspaceRoutes.test.ts`, `analysisRoutes.test.ts`, `flowRoutes.test.ts`) | `activeRun` 칸이 필수가 된다(R227). `activeRun: null`을 더한다 |
| 8 | `test/web/recentFlows.test.tsx`, `test/web/data.test.ts`의 R131 묶음 | R175로 지운다 |
| 8 | `test/web/errorBoundary.test.tsx`, `test/web/views.test.tsx`의 「첫 화면」 글 | R174로 글이 「세션 목록」이 된다 |
| 8 | `test/web/format.test.ts`의 2-1 자리표시 화면 문구 | R220으로 점검 문구가 바뀐다(작업 11에서 마저 고침) |
- 필수 칸이 늘어 타입 검사만 깨지는 픽스처는 표에 없더라도 그 칸의 값만 더한다(단언은 그대로 둔다).
- 타입의 필수 칸은 그 값을 만드는 코드와 같은 작업에서 더한다. 그래야 작업마다 `sh scripts/check`가 통과한다.

## Review Focus

1. **지우기의 경합과 범위:** 확인부터 커밋까지 `await`가 없는가, 진행 중이거나 시작 중인 실행, 돌고 있는 찾기가 있으면 거절하는가, 지운 뒤 그 작업 폴더의 행이 어느 표에도 남지 않고 `session_index`와 세션 파일은 남는가, 늦게 끝난 찾기·새로 고침이 지운 작업 폴더를 되살리지 않는가 → 작업 3, 7.
2. **멈춤:** 열린 스트림이 있어도 서버가 R11의 3초 안에 끝나는가, 돌고 있는 찾기의 git이 끊기고 끊긴 찾기가 아무것도 저장하지 않는가 → 작업 2, 3, 6.
3. **알림과 다시 읽기:** 끝 상태 알림이 끝 행을 쓴 뒤에 나가는가, 모으기가 마지막 알림을 잃지 않는가, 다시 연결한 뒤 화면이 놓친 변화를 다시 읽는가, 늦은 응답이 새 응답을 덮지 않는가 → 작업 6, 8.
4. **연결 수:** 탭 하나에 연결이 하나인가, 숨긴 탭이 연결을 놓는가, 401에서 다시 붙으려 하지 않는가 → 작업 8.
5. **시작 확인:** 예상을 보이지 않고 시작하는 길이 없는가(결정 1), 보내는 중 두 번 눌러도 실행이 하나인가, 409 뒤 화면이 맞는 상태로 가는가 → 작업 9.
6. **기본 사본:** 사본이 아닌 경로를 거절하는가, 자동으로 되돌리면 R55와 같은 사본을 고르는가 → 작업 3.
7. **지금 흐름과 멈춘 단계:** 다시 분석이 실패해도 앞 흐름을 열 수 있는가(R192), 멈춘 단계를 추정하지 않고 기록한 값으로 보이는가(R205, R222) → 작업 1, 4, 9, 10.

---

### Task 1: 공유 타입, 문구, 마이그레이션 6

**Files:**
- Modify: `src/shared/api.ts`, `src/shared/labels.ts`, `src/server/store/migrations.ts`, `src/server/store/workspaceStore.ts`, `src/server/store/analysisStore.ts`, `src/server/workspaces/registry.ts`(`list()`에 개수 둘), `src/server/http/analysisRoutes.ts`(`toSummary`와 `toDetail`이 새 칸을 옮김)
- Create: `src/server/store/settingsStore.ts`
- Test: `test/server/store.test.ts`(마이그레이션), `test/server/store/settingsStore.test.ts`, `test/server/store/analysisStore.test.ts`, `test/server/store/mapStore.test.ts`(INSERT만), `test/shared/labels.test.ts`

**Interfaces:**
- Produces: domain-entities §2.1의 새 타입(`ServerEvent`, `SERVER_EVENT_KINDS`, `SettingsResponse`, `UpdateSettingsRequest`, `AnalysisEstimateResponse`, `DeleteWorkspaceRequest`, `DeleteWorkspaceResponse`, `SetDefaultCopyRequest`), 확장한 `AnalysisRunSummary.flowCount`, `AnalysisRunDetail.stoppedPhase`, `WorkspaceListItem`의 개수 둘, §2.9의 이름표. `StatusResponse.activeRun`은 작업 7에서, `StartAnalysisRequest.expectedCalls`는 작업 4에서 더한다.
- `analysisStore.ts`: `failAnalysisRun`, `cancelAnalysisRun`, `markUnfinishedRunsRestarted`의 UPDATE에 `stopped_phase = status`를 같은 문장으로 더하고, 상세에 `stoppedPhase`를 내보낸다.
- `settingsStore.ts`: `getModelSetting(db): string | null`, `setModelSetting(db, model: string | null): void`.
- `workspaceStore.ts`: `workspaceCounts(db): Map<number, { analyses: number; flows: number }>`.
- `analysisStore.ts`: 실행 요약을 읽는 모든 SELECT에 `(SELECT COUNT(*) FROM flows f WHERE f.run_id = analysis_runs.id) AS flow_count`를 더하고 `flowCount`로 내보낸다.

- [ ] R222 테스트: 마이그레이션 5까지 적용한 DB에 바깥 사본 행과 실패한 실행 행을 넣고 6을 적용하면 `repo_key`와 `stopped_phase`가 NULL이고 `settings` 표가 생긴다. 빈 DB에 전부 적용하면 `currentSchemaVersion`이 6이다.
- [ ] R222 테스트(`stopped_phase`): `analyzing`인 행을 `failAnalysisRun`으로, `preparing_code`인 행을 `cancelAnalysisRun`으로, `reading_session`인 행을 `markUnfinishedRunsRestarted`로 끝내면 `stoppedPhase`가 각각 직전 상태다(SET의 오른쪽이 바꾸기 전 행으로 계산됨을 고정).
- [ ] R213 테스트: 설정이 없으면 `null`, 저장하면 그 값, `null`을 저장하면 행이 지워진다.
- [ ] R227 테스트: 흐름 셋을 저장한 실행의 `flowCount`는 3, 진행 중인 실행은 0, 작업 폴더 둘의 분석 수와 흐름 수가 따로 센다.
- [ ] R204 테스트: `FAILURE_TEXT`가 `FailureCodeSchema`의 모든 코드를 담고, `cancelled` 말고는 `next`가 있으며, 글자가 business-rules와 같다. `SKIP_REASON_TEXT`가 세 이유를 담는다.
- [ ] 구현하고 `sh scripts/check` 뒤 커밋한다.

### Task 2: git `signal`과 레포 찾기의 시간 상한

**Files:**
- Modify: `src/server/git/git.ts`, `src/server/repos/scan.ts`, `src/server/repos/repoKey.ts`, `src/server/workspaces/registry.ts`(부르는 곳만)
- Test: `test/server/git/git.test.ts`, `test/server/repos/scan.test.ts`, `test/server/repos/repoKey.test.ts`, `test/server/workspaces/registry.test.ts`(가짜 `scanFn`만)

**Interfaces:**
- Produces: domain-entities §2.2의 `runGit`/`runGitWrite`(`signal`, `reason: "aborted"`), `repoKeyAt`/`identifyRepoAt`(`signal`, `timeoutMs`, `aborted`), §2.1의 `ScanOutcome`, `scanWorkspace(root, env, opts & { signal?; budgetMs?; now?: () => number })`. `SCAN_BUDGET_MS = 60_000`. 기본 사본 고르기는 이미 export된 `chooseDefaultCopy`를 그대로 쓴다(새 함수를 만들지 않음).
- 늦게 답하는 가짜 `git`은 `exec sleep …`으로 셸을 `sleep`으로 바꾼다(그래야 `execFile`이 끊을 때 손자 프로세스가 남지 않는다).
- `scanWorkspace`의 반환이 `ScanOutcome`으로 바뀌므로 `registry.ts`의 부르는 곳을 함께 고친다(`outcome.result`). 동작은 작업 3에서 바꾼다.

- [ ] R225 테스트(git): 1초 자는 가짜 `git`을 부르고 50ms 뒤 끊으면 `{ok:false, reason:"aborted"}`가 200ms 안에 오고 자식 프로세스가 남지 않는다. 이미 끊긴 `signal`이면 프로세스를 띄우지 않는다.
- [ ] R226 테스트(찾기): 가짜 시계(`now`)로 예산을 다 쓰게 하면 남은 후보를 보지 않고 `truncated: true`, `timedOut: true`다. git 호출의 `timeoutMs`가 남은 시간보다 크지 않다. 예산 안에서 끝나면 `timedOut: false`이고 결과가 지금과 같다(앞 테스트 그대로 통과).
- [ ] R225 테스트(찾기): 찾는 중에 `signal`을 끊으면 `AbortError`를 던진다. `repoKeyAt`을 부르는 도중에 끊어도 `skipped: git_failed`로 넣지 않고 `AbortError`다.
- [ ] R226 테스트(`repoKeyAt`): 넘긴 `timeoutMs`가 git 호출에 쓰인다. 넘기지 않으면 지금과 같다(2-2·2-3 테스트 그대로).
- [ ] 구현하고 `sh scripts/check` 뒤 커밋한다.

### Task 3: 작업 폴더 목록의 지우기, 기본 사본, 멈춤, 바깥 사본 키

**Files:**
- Modify: `src/server/workspaces/registry.ts`, `src/server/store/workspaceStore.ts`
- Test: `test/server/workspaces/registry.test.ts`

**Interfaces:**
- Consumes: 작업 2의 `ScanOutcome`, `signal`, 2-2의 `chooseDefaultCopy`.
- Produces: domain-entities §2.4의 `remove`, `setDefaultCopy`, `scanning`, `shutdown`, 생성자 의존성 `notify?: (e: ServerEvent) => void`. `upsertOutsideCopies(db, workspaceId, items: { path: string; repoKey: string }[], at)`(키를 받도록 바뀜), `listOutsideCopies`가 `repoKey: string | null`을 함께 돌려줌, `deleteWorkspace(db, id)`, `setRepoDefaultCopy(db, workspaceId, repoKey, path, by)`.
- `ScanTimeoutError`(다시 찾기의 시간 초과), `RegistryStoppedError`(멈춘 뒤의 요청).

- [ ] R210 테스트: 바쁨 함수가 참이면 409 `analysis_running`, 그 작업 폴더의 찾기가 돌고 있으면 409 `scan_running`, 멈춘 뒤면 503, `expectedAnalyses`가 실제 분석 수와 다르면 409 `analyses_changed`(개수 포함)이고 아무것도 지우지 않는다. 성공하면 `{analyses, flows}` 개수가 맞고, DB의 모든 표(`sqlite_schema`에서 `workspace_id` 칸이 있는 표와 `run_id`로 이어진 표를 모음)에 그 작업 폴더의 행이 남지 않으며, `session_index`의 행은 남고, `workspaces` 파일에서 빠진다. 파일 쓰기가 실패하면 행이 그대로다.
- [ ] R211 테스트: 찾기를 늦게 끝나게 하고 그사이 지우면 찾기가 `null`을 돌려주고 레포 행이 생기지 않는다. 지운 뒤 같은 id로 새 작업 폴더가 등록돼도(가장 큰 id를 지우고 바로 등록) 옛 찾기와 옛 새로 고침이 새 작업 폴더에 쓰지 않는다.
- [ ] R212 테스트: 사본 경로로 바꾸면 `owner`, 다음 찾기에서도 지켜진다. 사본이 아닌 경로는 `copy_not_found`, 없는 레포는 `repo_not_found`. `null`이면 `auto`이고 `chooseDefaultCopy`와 같은 사본이다. 실행기가 바쁘면 409.
- [ ] R223 테스트: 작업 폴더 밖 worktree를 만든 뒤 찾기와 새로 고침이 그 경로에 레포 키를 쓴다. 이미 있던 NULL 행도 키를 얻는다.
- [ ] R225 테스트: 찾기가 도는 중에 `shutdown()`을 부르면 부른 즉시(약속을 기다리기 전에) 새 요청이 거절되고 git이 끊기며, 아무것도 저장하지 않고, 약속은 그 찾기가 끝난 뒤에 끝난다. 그 뒤 등록·찾기·지우기·기본 사본은 `RegistryStoppedError`다.
- [ ] R226 테스트: 등록의 첫 찾기가 시간을 넘으면 찾은 만큼 저장하고 `truncated: true`다. 다시 찾기가 시간을 넘으면 `ScanTimeoutError`이고 앞의 레포와 `owner` 기본 사본이 그대로다.
- [ ] R181 테스트: 등록, 찾기 저장, 지우기, 기본 사본 바꾸기가 각각 `workspace` 알림을 한 번 낸다. 실패한 요청은 내지 않는다.
- [ ] 구현하고 `sh scripts/check` 뒤 커밋한다.

### Task 4: 실행기의 작업 폴더 표시, 예상, 설정 모델, 지워진 바깥 사본 잇기

**Files:**
- Modify: `src/server/analysis/runner.ts`, `src/server/analysis/prepareCode.ts`, `src/shared/api.ts`(`StartAnalysisRequest.expectedCalls`), `src/server/http/analysisRoutes.ts`(요청 스키마에 선택 칸)
- Test: `test/server/analysis/runner.test.ts`, `test/server/analysis/prepareCode.test.ts`, `test/server/http/analysisRoutes.test.ts`

**Interfaces:**
- Consumes: 작업 1의 `getModelSetting`, 작업 3의 `listOutsideCopies`(키 포함).
- Produces: domain-entities §2.4의 `busyWith`, `estimate`(한 번에 하나), `activeRun()`, `ActiveRun.workspaceId`·`sessionId`, 의존성 `settings`와 `notify`. `findSessionAndScan(workspaceId, sessionId)`(start와 estimate가 함께 씀). `PrepareInput.outsideCopies: { path: string; repoKey: string | null }[]`.

- [ ] R201 테스트: `start`가 잠금을 잡은 동안(가짜 `scanSession`을 멈춰 둠) `busyWith(그 작업 폴더)`가 참, 다른 작업 폴더는 거짓. 실행이 도는 동안도 참, 끝나면 거짓.
- [ ] R199 테스트: `estimate`가 2-3 `start`의 409 `confirmation_required`와 같은 `estimate`를 돌려주고, DB에 행을 만들지 않으며, 다른 실행이 돌고 있어도 답한다. 없는 세션은 `session_not_found`. 두 번 겹쳐 부르면 두 번째 `scanSession`은 첫 번째가 끝난 뒤 시작한다.
- [ ] R198 테스트(서버): `expectedCalls`가 새 예상보다 작으면(세션 파일에 작업을 더한 뒤 시작) 409 `confirmation_required`와 새 `estimate`이고 실행 행이 생기지 않는다. 같거나 크면 시작한다. 없으면 2-3 그대로다.
- [ ] R200 테스트: 요청에 `model`이 없고 설정이 `sonnet`이면 실행 행과 가짜 `claude`의 인자에 `--model sonnet`이 있다. 요청의 `model`이 설정보다 앞선다. 둘 다 없으면 `--model`이 없다(2-3 테스트 그대로).
- [ ] R181 테스트: 가짜 `claude`의 `batchDelayMs`로 늘린 실행에서 알림이 시작, 단계마다, 진행마다 나고, 마지막 알림은 `terminal: true`이며 그때 DB의 상태가 이미 끝 상태다. 취소와 실패도 같다.
- [ ] R205 테스트(실행기와 함께): 가짜 `claude`로 시작 확인 실패(`queued`), 세션 읽기 중 취소, 호출 중 실패, 합치기 실패(`analyzing`)를 일으키면 상세의 `stoppedPhase`가 그 상태다.
- [ ] R223 테스트: 바깥 사본 폴더를 지우고 `git worktree prune`까지 한 뒤 분석하면, `repo_key`가 있는 행은 그 레포로 이어져 `temp_worktree`나 `session_copy`가 되고 `current_fallback`이 되지 않는다. `repo_key`가 NULL이면 지금처럼 `current_fallback`이다(2-3 판정 14 테스트를 키 없는 경우로 남김).
- [ ] 구현하고 `sh scripts/check` 뒤 커밋한다.

### Task 5: 시작 복구의 서브모듈 worktree

**Files:**
- Modify: `src/server/lifecycle/recovery.ts`
- Test: `test/server/recovery.test.ts`

**Interfaces:**
- Consumes: 등록된 레포의 모든 사본 목록(기본 사본과 다른 사본), `removeTempWorktree`.

- [ ] R224 테스트: 임시 폴더에 바깥 레포와 서브모듈을 만들고(`git -c protocol.file.allow=always submodule add`), 서브모듈 체크아웃을 등록된 레포로 둔다. 서브모듈에서 데이터 폴더의 `worktrees/<id>`로 worktree를 만들고 `git worktree lock` 한 뒤 복구를 돌리면, 폴더가 지워지고 `git -C <서브모듈> worktree list`에 그 항목이 없다. 서브모듈 레포가 등록돼 있지 않으면 폴더만 지우고 로그를 남긴다. 서브모듈의 기본 사본이 아닌 등록된 사본에서 만든 worktree도 정리된다. `.git` 파일의 gitdir이 등록되지 않은 다른 레포의 서브모듈 모양 경로(공통 git dir 이름이 `.git`이 아님)를 가리키게 바꿔 놓아도 그 레포를 건드리지 않는다. 공통 git dir 이름이 `.git`인 갈래는 2-3 그대로라서 이 테스트에서 다루지 않는다.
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
- [ ] R182 테스트(`startServer`): 스트림 둘을 연 채 멈추면 `stop()`이 1초 안에 끝나고 두 클라이언트가 스트림의 끝을 받는다. 단계 순서가 probe → analysis → workspaces → events → http → db이고, 작업 폴더 목록의 거절과 중단 신호는 analysis 단계보다 먼저 일어난다(실행기의 시작 중 새로 고침이 바로 끊김). 시작 중에 멈추면 시작 요청이 503 `server_stopping`이고 실행 행이 생기지 않으며, 500이나 처리되지 않은 거절이 없다.
- [ ] R181 테스트(점검): 점검의 시작과 끝에 `status`가 난다.
- [ ] 구현하고 `sh scripts/check` 뒤 커밋한다.

### Task 7: 새 HTTP 경로와 계약 확장

**Files:**
- Modify: `src/shared/api.ts`(`StatusResponse.activeRun`), `src/server/http/workspaceRoutes.ts`, `src/server/http/analysisRoutes.ts`, `src/server/http/app.ts`, `src/server/serve.ts`(`status()`에 `activeRun`)
- Create: `src/server/http/settingsRoutes.ts`
- Test: `test/server/http/workspaceRoutes.test.ts`, `test/server/http/analysisRoutes.test.ts`, `test/server/http/settingsRoutes.test.ts`, `test/server/http/app.test.ts`

**Interfaces:**
- Consumes: 작업 3과 4의 메서드, 작업 1의 저장소 함수.
- Produces: R199, R210, R212, R213의 경로와 응답, R227의 `activeRun`. 고칠 앞 테스트는 전역 제약의 표를 따른다.

- [ ] 먼저 확인: Fastify 5.12.8이 `DELETE`의 JSON 본문을 읽는지, `Content-Type`만 있고 본문이 빈 요청이 어떤 오류 모양이 되는지 `buildApp` 테스트로 본다. `invalid_body`로 맞출 수 없으면 `?expectedAnalyses=`(쿼리 값, 민감하지 않음)로 바꾸고 R210과 편차 2를 고친다.

- [ ] R210 테스트: `DELETE`의 200, 400 `invalid_id`, 400 `invalid_body`(본문 없음, 음수, 모르는 칸), 404, 409 세 가지(`analysis_running`은 `activeRunId` 포함, `analyses_changed`는 개수 포함), 503. Origin이 다르면 R20대로 거절한다.
- [ ] R212 테스트: Zod `strict`(모르는 칸은 400 `invalid_body`), 길이 한도, 오류 코드 다섯 가지, 성공 응답이 `WorkspaceReposResponse`다.
- [ ] R213 테스트: `GET`/`POST /api/settings`, `MODEL` 정규식에 맞지 않는 값(`opus[1m]` 포함)은 400, 저장하면 `settings` 알림이 난다.
- [ ] R199 테스트: 예상 경로의 200, 404 두 가지, 400. 실행 행이 생기지 않는다.
- [ ] R226 테스트: 다시 찾기의 시간 초과가 503 `scan_timeout`이다.
- [ ] R227 테스트: `GET /api/status`의 `activeRun`이 실행 중에는 `{runId, workspaceId, sessionId}`, 아니면 `null`. 작업 폴더 목록과 분석 목록에 개수 칸이 있고, 실행 상세에 `stoppedPhase`가 있다.
- [ ] 구현하고 `sh scripts/check` 뒤 커밋한다.

### Task 8: 화면 기반(주소, 공통 머리, 연결, 다시 읽기, 스타일), 옛 첫 화면 지우기

**Files:**
- Modify: `src/web/route.ts`, `src/web/App.tsx`(`ErrorBoundary`의 `key`, 「첫 화면」 글), `src/web/main.tsx`, `src/web/format.ts`, `src/web/ErrorBoundary.tsx`(`home` 판정, 「첫 화면」 글), `src/web/flow/data.ts`(최근 흐름 읽기 삭제), `src/web/flow/FlowScreen.tsx`(머리 맨 위에 「세션 목록」 링크, 「첫 화면」 글)
- Modify: `src/web/app.css`(토큰 교체와 공통 모양, R234), `src/web/flow/icons.tsx`(`branch`, `dot` 아이콘 더함)
- Create: `src/web/serverEvents.ts`(`nextLiveState`, `LiveConnection`, 훅), `src/web/reload.ts`(`ReloadQueue`, `reloadPlanOf`), `src/web/AppHeader.tsx`, `src/web/Mark.tsx`(상태 표시, R233), `src/web/MetaRow.tsx`(메타 줄 방식, R190), `src/web/screens.css`
- Delete: `src/web/HomePage.tsx`, `src/web/RecentFlows.tsx`, `test/web/recentFlows.test.tsx`, `test/web/data.test.ts`의 R131 묶음
- Test: `test/web/route.test.ts`, `test/web/serverEvents.test.ts`, `test/web/reload.test.ts`, `test/web/appHeader.test.tsx`, `test/web/mark.test.tsx`, `test/web/format.test.ts`, `test/web/errorBoundary.test.tsx`, `test/web/views.test.tsx`

**Interfaces:**
- Produces: domain-entities §2.5의 `Route`, `routeKey`, §2.6의 `LiveState`, `nextLiveState`, `RETRY_DELAYS_MS`, `LiveConnection`, `LiveProvider`, `useLiveState`, `useServerEvent`, `useReread`, `retryNow`, §2.6.1의 `ReloadQueue`, `reloadPlanOf`. `formatDateTime(iso)`, `formatDuration(ms)`, `formatElapsed(ms)`.

- [ ] R173 테스트: 주소 표(`""`, `#/`, `#/settings`, `#/analyses/<대문자 UUID>` → 소문자, `#/analyses/abc` → unknown, `#/flows/3`, `#/x` → unknown).
- [ ] R183, R184 테스트(`nextLiveState`): business-logic-model §3.1의 표의 모든 줄. 모든 `open`이 `reread: true`다. `open` 없이 `error(0)`이 두 번이면 상태 읽기로 간다. `no_session`은 `hidden`·`visible`·`retry_now`에도 그대로다. 다시 연결 기다림이 5, 10, 30, 30초.
- [ ] R183, R184 테스트(`LiveConnection`): 가짜 `EventSource`·보임 상태·타이머·상태 읽기를 넣어, 처음 보일 때 하나 열고, 숨기면 닫고, 구독이 둘이어도 연결은 하나다. `error(0)`이 두 번 이어지고 상태 읽기가 네트워크 실패면 `offline`이 되고 10초 뒤 다시 읽는다. 401이면 다시 열지 않는다. 숨긴 채 시작해 나중에 보이면 첫 `open`에서 다시 읽기를 알린다.
- [ ] R183 테스트(정적 그리기, `AppHeader`): `live`와 `connecting`은 막대 안의 글이고 띠가 없다. `stopped`와 `offline`은 막대 아래 띠에 글과 「다시 연결」 버튼이 있다. `off`는 글이 없다. 서버 없음 글의 명령이 `span.keep` 안에 있다.
- [ ] R185 테스트(`ReloadQueue`): 읽는 중에 두 번 더 요청하면 끝난 뒤 한 번만 더 읽고, 범위는 두 요청의 합이다. 전체 읽기가 도는 중에 분석만 읽기를 요청하면 전체 읽기가 끝난 뒤에 돌므로 결과가 뒤집히지 않는다.
- [ ] R185 테스트(`reloadPlanOf`): 화면 셋 × 알림 넷의 표(설정은 `status`에 작업 폴더 목록을 포함, 진행 화면은 다른 실행의 `analysis`에 `null`).
- [ ] R173, R174 테스트: `routeKey`가 실행 id마다 다르다. 흐름 화면을 그리면 맨 위에 「세션 목록」 링크(`#/`)가 있다. 주소에 맞는 화면 없음과 `ErrorBoundary`의 링크 글이 「세션 목록」이다.
- [ ] R177 테스트: 시각, 걸린 시간, 지난 시간의 모양.
- [ ] R174 테스트(정적 그리기): 머리에 「세션」「설정」 링크와 지금 화면의 `aria-current`, 상태별 글과 「다시 연결」 버튼.
- [ ] R233 테스트(정적 그리기): `Mark`의 일곱 종류가 각각 정해진 클래스와 아이콘을 내고 늘 `aria-hidden`이다.
- [ ] R234: `app.css`의 색 토큰을 `mockup/tokens.css`(design.md §3)의 값으로 바꾸고 글꼴, 크기, 간격, 모서리 변수와 공통 모양(머리, 버튼, 입력, 표시)을 `mockup/app.css`에서 옮긴다. `--space`는 남긴다. `mockup/palette.mjs`를 다시 돌려 대비 검사가 모두 통과하는지 확인한다.
- [ ] `screens.css`를 `mockup/screens.css`에서 옮기고 `main.tsx`에서 `app.css` 다음에 불러온다. 흐름 화면이 새 색에서도 읽히는지(카드 테두리, 선택, 에러 카드, 확인 안 됨 표시, 추가·삭제 줄) 데모 `normal`로 라이트와 다크에서 보고, `test/web/flowCss.test.ts`가 그대로 통과하는지 확인한다.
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
- [ ] R190 테스트(`dayGroupsOf`, 시간대를 인자로 고정): 순서를 지키며 날짜로 묶고, 자정 앞뒤 세션이 다른 묶음이 된다. 올해 날짜는 연도 없이, 다른 해는 연도를 붙인다. 「세션 {n}개」는 거른 목록의 그 날짜 수라서 더 보기로 늘어나도 그대로다.
- [ ] R190 테스트(정적 그리기): 날짜 머리 `h2`, 세션 제목 `h3`, 메타 줄에 「·」가 없고 항목 사이에 화면 밖 「, 」와 브랜치 앞 화면 밖 「브랜치 」가 있음(`MetaRow`), 첫 지시 앞의 「>」가 `aria-hidden`이고 화면 밖 글 「첫 지시: 」가 있음. 진행 화면 설명, 단계 설명, 띠, 점검 결과, 사본 선택 항목에도 「·」가 없음(R192, R194, R202, R206, R215, R220).
- [ ] R192 테스트(`rowStateOf`, `latestVerifiedFlows`): 일곱 상태 각각, 실행이 여럿이면 최신 실행이 정한다. (검증 3개 → 실패)이면 칸은 `failed`이고 `latestVerifiedFlows`가 3개다. (검증 3개 → 검증 0개 → 실패)이면 `null`이다. (검증 3개 → 진행 중)과 (검증 3개 → 취소)도 3개다.
- [ ] R188, R189, R191, R193, R194 테스트(정적 그리기): 개수 글과 건너뛴 파일, 빈 상태 세 가지(작업 폴더 하나를 고른 경우 포함), 읽기 문제 경고, 펼친 흐름 목록과 대체된 흐름의 `details`, 앞 분석의 흐름이 있는 실패 칸의 「흐름 보기」. 진행 중 띠의 라이브 영역은 실행이 없어도 있고, 호출 수는 그 밖에 있다.
- [ ] R195~R198 테스트(`startConfirmReducer`와 그리기): 다른 실행이 있으면 `blocked`이고 예상을 읽지 않으며, `status` 알림 뒤 실행이 없으면 예상을 읽는다. 예상 성공·404 두 가지·실패, 기준 초과 경고와 버튼 글, 대체 문장(앞 흐름이 있을 때만). 모든 상태에서 제목 `h4`가 같다. 보내는 요청에 `expectedCalls`가 있다. 보내는 중 두 번째 누름은 무시. 202·409 두 가지·404 두 가지·503의 다음 상태.
- [ ] R228 테스트(`isComposingKey`, 순수 함수): `isComposing`이 참이거나 `keyCode`가 229면 참이다. 확인의 Escape 처리가 이 함수로 조합 중의 키를 무시한다.
- [ ] R228 확인: 포커스 이동은 DOM이 없어 자동 테스트로 보지 않고, 상태 기계가 「열림」과 「닫힘(돌려줄 버튼)」을 내는지만 본다. 실제 포커스는 작업 12의 브라우저 확인에서 본다.
- [ ] 구현하고 `sh scripts/check` 뒤 커밋한다.

### Task 10: 진행 화면

**Files:**
- Create: `src/web/progress/ProgressScreen.tsx`, `ProgressSteps.tsx`
- Modify: `src/web/progress/model.ts`(`stepsOf`, `stoppedStepOf`, `STATUS_TEXT`)
- Test: `test/web/progress.model.test.ts`, `test/web/progressScreen.test.tsx`

**Interfaces:**
- Consumes: 작업 9의 `StartConfirm`, 작업 1의 `FAILURE_TEXT`.

- [ ] R205 테스트(`stepsOf`, `stoppedStepOf`): 상태 여섯 가지마다 단계 상태. `stoppedPhase` 다섯 값이 각각 맞는 단계에서 멈추고(`queued`는 「세션 읽기」), `null`이면 단계 목록 대신 안내 글이다.
- [ ] R206 테스트: 사본 종류 세 가지의 설명, 진행 중 호출 수와 `progress`, 멈춘 단계의 호출 수.
- [ ] R203 테스트: 상태 글이 상태별 글자와 같고, 호출 수만 바뀐 상세를 다시 받아도 글이 그대로다.
- [ ] R204, R207 테스트(정적 그리기): 실패 코드 아홉 가지의 띠와 점검 링크, `failureDetail`의 `details`, 지금 코드 경고와 서버 경고 목록.
- [ ] R202, R208, R209 테스트: 404와 실패 화면, 사실 줄(`server_restart`처럼 `durationMs`가 없으면 「걸린 시간」 줄 없음), 취소 확인의 문구와 버튼, 완료 뒤 흐름 링크와 「세션 목록으로」. `temp_worktree` 설명이 `targetBranch`를 쓴다.
- [ ] R230 확인: 지난 시간이 라이브 영역 밖에 있고 30초 간격이다.
- [ ] 구현하고 `sh scripts/check` 뒤 커밋한다.

### Task 11: 설정 화면

**Files:**
- Create: `src/web/settings/SettingsScreen.tsx`, `RegisterForm.tsx`, `WorkspaceCard.tsx`, `DeleteConfirm.tsx`, `ModelSetting.tsx`, `ProbeSection.tsx`, `ServerSection.tsx`
- Modify: `src/web/format.ts`(`describeProbe`를 R220에 맞춤. 한 줄 문자열 대신 머리 글과 메타 항목 `{ text, meta: string[] }`을 돌려주고, `ProbeSection`이 `MetaRow`로 그린다)
- Test: `test/web/settings.test.tsx`, `test/web/format.test.ts`

- [ ] R214 테스트: 보낼 때 검사 두 가지, 서버 오류 여섯 가지의 글, `aria-invalid`와 `aria-describedby`, 보내는 중 글, 성공 글.
- [ ] R215~R217 테스트: 카드의 메타 줄(찾은 적 없음 포함, 「·」 없음), 레포 표(화면 밖 제목, 열 제목 셋, 선택의 `label` 「{레포 이름}의 기본 사본」), 사본이 하나면 선택이 없음, 선택의 항목 글, 바꾼 뒤와 실패 뒤의 글, 찾기 메모(건너뛴 폴더, 잘림, `scan_timeout`).
- [ ] R218 테스트: 분석이 있으면 개수 본문과 이름 입력, 이름이 다르면 오류 글, 분석이 없으면 짧은 본문, 진행 중이면(`activeRun.workspaceId`) 막힌 글과 진행 보기 링크. 보내는 요청에 `expectedAnalyses`가 있고, 409 `analyses_changed`면 새 개수와 안내 글로 다시 그린다.
- [ ] R219 테스트: 프리셋을 고르면 바로 저장, 직접 입력의 검사, 저장된 값이 프리셋이 아니면 직접 입력에 채워짐.
- [ ] R220 테스트: 점검 중 버튼이 `aria-disabled`이고 `disabled`가 아님, 결과 자리가 처음부터 있음, 409 뒤 상태 다시 읽기, 화면 결과와 `lastProbe` 가운데 늦은 것. `describeProbe`의 성공 결과는 「점검을 통과했습니다.」와 메타 항목 세 개(「Claude Code {v}」, 「{시각}에 점검」, 「{초}초 걸림」)이고 「·」가 없다.
- [ ] R221 테스트: 서버 정보 줄과 「지금 분석」의 링크.
- [ ] R185 테스트(설정): `status` 알림이 작업 폴더 목록(개수)을 다시 읽게 한다(`reloadPlanOf` 표에 포함).
- [ ] 구현하고 `sh scripts/check` 뒤 커밋한다.

### Task 12: 데모 장면, 브라우저 확인, `better-*` 리뷰, 설계 문서와 앞 스테이지 링크

**Files:**
- Modify: `scripts/demo/main.ts`(`sessions` 장면), `test/helpers/shopRun.ts`(필요하면 상태별 실행을 만드는 도우미)
- Modify: `docs/waypoint/prd.md`(편차 6: §7.2), `docs/waypoint/architecture.md`(§8에 SSE의 실제 모양 한 줄), 앞 스테이지 문서 2-1, 2-2, 2-3, 2-5에 「2-6 계약 확장」 한 줄 링크(편차 2~5), 스테이지 문서의 「확인 결과」
- 고칠 것이 나오면 해당 화면 파일과 테스트

- [ ] `pnpm demo sessions`를 만든다: 임시 HOME에 작업 폴더 둘(같은 예제 레포의 두 사본이 아니라 서로 다른 루트), 세션 여러 개, 실행의 모든 상태(진행 중은 `batchDelayMs`로 몇 분 늘림, 실패 `auth_failed`, 취소, 검증 전, 흐름 0개, 흐름 있음과 대체된 흐름), 읽기 문제가 있는 세션 하나. 열기 주소는 터미널에만 나온다.
- [ ] 1280, 1100, 960, 768, 375, 320px에서 라이트와 다크로 세 화면을 본다. 1100px에서는 세션 칸이 다섯 열이고 제목 열이 좁지 않은지, 960px에서는 네 열이고 버튼이 상태 아래에 오는지, 1280px에서는 시작 확인이 누른 버튼 아래에 열리는지, 320px에서는 머리가 한 줄이고 단어 중간에서 끊기지 않는지, 서버를 멈춘 뒤의 띠가 머리 아래에 붙는지 본다(R183, R229). 320px과 200% 확대에서 가로 스크롤이 없는지 잰다(R229). 진행 중 실행이 알림만으로 완료로 바뀌는지, 탭을 숨겼다 보이면 다시 읽는지, 서버를 멈추면 머리 글이 서버 없음 글로 바뀌는지 본다. 서버를 멈췄을 때 `EventSource`의 `readyState`가 어느 쪽이었는지 스테이지 문서에 적는다(R184, 직접 시험하지 않은 것).
- [ ] 키보드로 세 화면을 끝까지 가며 포커스 이동(R228)을 본다. 접근성 트리에서 이름과 역할, 라이브 영역, 제목 단계(R228)를 읽는다. 강제 색상을 흉내 내어 상태 표시, 머리의 연결 점, 띠의 테두리가 남는지 본다(R183, R233).
- [ ] 구현한 세 화면과 흐름 화면을 목업(`mockup/`)과 같은 폭·테마로 찍어 나란히 보고, 다른 곳을 스테이지 문서에 적는다.
- [ ] 네트워크 요청이 모두 자기 서버이고 연결이 탭마다 하나인지, 콘솔 메시지가 없는지 본다(R176, R183).
- [ ] `better-interface`로 세 화면을 리뷰한다. HIGH는 모두 고치고 나머지는 처리와 이유를 스테이지 문서에 적는다.
- [ ] 설계 문서와 앞 스테이지 링크를 고치고, `sh scripts/check`, `git log --merges origin/main..HEAD`(비어 있음)를 확인한 뒤 커밋한다.
