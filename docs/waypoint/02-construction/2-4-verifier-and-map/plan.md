# 2-4 Verifier and Map Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 2-3이 저장한 분석기 출력을 검증기가 실행의 코드 상태에 대어 판정하고(노드 위치, 연결, 진입 경로 근거, 작업 대응, 원인 줄), 판정한 흐름을 작업 폴더의 서비스 지도에 한 트랜잭션으로 합친다. 화면이 쓸 흐름 읽기 API, 코드 상태 API, 단계 판정 공유 함수를 만든다.

**Architecture:** 판정은 `src/server/verify/`의 모듈(입력: 흐름 출력, 세션 스냅숏, `CodeReader`)이다. 실행기는 `pipeline` 끝에서 `verifying`으로 바꾸고 검증한 뒤, 정리 후 마지막 쓰기에서 `saveVerifiedRun`(마이그레이션 4 표)을 부른다. 이 함수는 `completed` 쓰기까지 한 트랜잭션으로 한다. 위치자 해석, 찾기, 단계 판정 계산은 `src/shared/`에 두어 화면(2-5)과 함께 쓴다.

**Tech Stack:** Node 24, TypeScript 7(strict, ESM), Fastify 5, Zod 4, `node:sqlite`, `node:crypto`, Vitest, esbuild.

**Spec:** [index.md](index.md), [domain-entities.md](domain-entities.md), [business-rules.md](business-rules.md)(R106~R128), [business-logic-model.md](business-logic-model.md). 개념의 원본은 [domain-model](../../domain-model.md) §4~§12다. 규칙과 domain-model이 어긋나면 business-rules가 우선한다(§7 편차 로그에 적은 확정 내용).

## Global Constraints

- 사용자에게 보이는 문구는 한국어, 코드 주석과 로그 문자열은 영어다. 로그에는 세션 원문, 코드 내용, 접근 키를 쓰지 않는다(2-1 R23, 2-2 R60).
- `os.homedir()`와 `process.env`는 `src/server/cli/main.ts`만 읽는다(2-1 R1, R43).
- 검증기와 코드 상태 API는 사본 밖 파일을 읽지 않는다(R108, R111, R126). git 프로세스를 띄우지 않고 내용 해시를 서버에서 계산한다(R112, architecture §7).
- 판정 칸은 검증기만 쓴다(domain-model §11의 1). 분석기 출력의 판정성 값은 받지 않는다.
- 자동 테스트는 `makeTestHome()`/`scratch()`, `examples/shop` 임시 git 레포(`materializeShop`), 가짜 `claude`만 쓴다. 진짜 `~/.claude`나 진짜 `claude`를 부르지 않는다(2-3 R105).
- 테스트 이름은 규칙 번호로 시작한다(예: `it("R118: ...")`). 테스트 데이터에 실제 레포 이름이나 경로를 쓰지 않는다(공개 레포).
- 커밋 메시지는 conventional-commit 한 줄이고 공동작업 트레일러를 넣지 않는다. 작업마다 `sh scripts/check`가 통과한 뒤 커밋한다.

## Review Focus

1. **판정 규칙의 글자 그대로:** R113~R121이 business-rules 표(특히 R118 연결 종류 표의 노드 종류 조건, 자리 조건, 찾는 것)와 어긋나지 않는가 → 작업 5~7.
2. **사본 밖 읽기 금지:** 모든 경로가 `resolveInCopy`를 거친 뒤에만 읽히는가(심볼릭 링크, 없는 하위 폴더, 코드 상태 API) → 작업 3, 4, 10.
3. **원자성:** 실패·취소된 실행이 지도에 아무것도 남기지 않고, 대체됨 표시와 `completed` 쓰기가 한 트랜잭션인가 → 작업 8, 9.
4. **판정이 번지지 않음:** 단계 판정이 앞 단계 판정을 따지지 않고, 주 경로 범위로만 계산되는가 → 작업 2.

---

### Task 1: 공유 타입, 위치자, 찾기, 프롬프트 강화

**Files:**
- Create: `src/shared/verdicts.ts`, `src/shared/locator.ts`, `src/server/verify/types.ts`
- Modify: `src/shared/api.ts`(`verifying`, `FlowListItem`, `FlowGraph*`, `CodeStatus*`, `StepVerdicts` 타입만. `AnalysisRunSummary.verified`는 작업 9에서 더한다), `src/server/analysis/prompts.ts`
- Test: `test/shared/locator.test.ts`, `test/shared/verdicts.test.ts`, 기존 프롬프트 테스트

**Interfaces:** Produces domain-entities §2.1(`REASON_CODES` 15개, `REASON_LABELS`, `Verdict`), §2.2(`parseLocator`, `normalizeLocator`, `nodeKey`, `lastName`, `Needle`, `registrationStrings`, `containsNeedle`), §2.3(`VerifiedRun`과 하위 타입), §2.5·§2.6의 타입. 함수 본문이 없는 타입은 이 작업에서 모두 정의해 뒤 작업이 바로 쓴다.

- [ ] R107 테스트: 종류마다 맞는 예(domain-model §5.1 표의 예 전부, 소문자 메서드, `send:http:GET /users/@me@src/a.ts#f`처럼 연결 고리에 `@`가 있는 예, 보내기 심볼 자리의 `POST /orders/:id/pay`)와 틀린 예(접두어 없음, `#` 없음, 공백 섞인 화면 이름, 절대 경로 파일 자리, `..` 파일 자리, 대상이 `db:`/`http:`가 아님). `normalizeLocator("endpoint", " post  /x ")`는 `"POST /x"`이고 노드 키가 같다.
- [ ] R114 테스트: `POST /orders/:id/pay` → `post`(method), `/pay`(path). `DELETE /orders/:id` → `delete`만. `GET /health` → `get`, `/health`. `GET /users/[id]/posts` → `get`, `/posts`. 액션·소켓·예약은 이름 하나. `/orders/:id/items/details` → `/items/details`. `side: "send"`이고 GET이면 메서드가 빠지고, `GET /orders/:id`의 보내는 쪽은 `/orders`, `GET /:id`의 보내는 쪽은 빈 목록이다.
- [ ] R113 테스트(`containsNeedle`): 이름 `pay`는 `payment`, `repay`에 맞지 않고 `.pay(`에 맞는다. 메서드 `get`은 `/budget`, `target`에 맞지 않고 `router.get(`, `GET`에 맞는다. 경로 `/pay`는 `/payment`, `/pay-later`에 맞지 않고 `'/:id/pay'`에 맞는다.
- [ ] R106 테스트: `buildFlowPrompt` 결과에 §5.1 예 9개, 연결 근거 수, `linkKey` 필수와 연결 고리 일치, 테스트 코드 제외, 서버 액션 규칙, 이름 있는 핸들러 규칙, 위치자 파일 = `path` 문장이 있고 `ANALYZER_VERSION === "2.4.0-v1"`이다.
- [ ] 구현하고 `sh scripts/check` 뒤 커밋한다.

### Task 2: 단계 판정 공유 함수

**Files:**
- Create: `src/shared/flowVerdicts.ts`
- Test: `test/shared/flowVerdicts.test.ts`

**Interfaces:** Consumes Task 1의 `FlowGraph`, `StepVerdicts`. Produces `computeStepVerdicts(flow, entryStepId?)`(business-logic-model §2.4).

- [ ] R127 테스트(손으로 만든 `FlowGraph`): domain-model §12의 3(결제 쪽 경계 실패 시 `action:paymentRequested`만 확인 안 됨, 뒤 단계는 자기 판정), 주 경로 없음(모든 진입에서 계산, `scope: "all"`), `entryStepId`로 다른 경로를 펼치면 주 경로와 공유하는 단계는 주 경로 판정, 묶음 하위 단계가 모두 확인됨이면 묶음 확인됨, 하위 단계가 없는 묶음은 확인 안 됨, 묶음은 비율에 안 세고 하위 단계는 센다, 범위 밖에서 들어오는 확인된 연결은 세지 않는다.
- [ ] 구현하고 커밋한다.

### Task 3: 흐름 출력 검사

**Files:**
- Create: `src/server/verify/sanitize.ts`
- Test: `test/server/verify/sanitize.test.ts`

**Interfaces:** Produces `resolveInCopy(copyRoot: string, relPath: string): Promise<string | null>`(null = R108 위반, 앞 `./` 지움)과 `sanitizeFlows(flows, activities, ctx: { seqs: Set<number>; instructionIndexes: Set<number>; copyRoots: Map<string, string> }): Promise<{ flows; activities; pathIssues: Set<string /* "repoKey\0path" */>; rejectedEntries: Set<string /* "flowIndex\0stepRef" */>; warnings: string[] }>`.

- [ ] R108 테스트: 절대 경로, `a/../b`, `./src/a.ts`(통과하고 `src/a.ts`로 바뀜), 사본 안 심볼릭 링크가 사본 밖을 가리킴, 없는 하위 폴더를 거친 심볼릭 링크 탈출, 위치자 파일 자리 위반. 스택 파일은 목록에서 빠지고 다른 경로는 `pathIssues`에 들어간다.
- [ ] R109 테스트: 없는 `basisActivitySeq`는 지워지고 그 진입이 `rejectedEntries`에 들어간다, 없는 `activitySeqs` 원소는 지워진다, 경고 개수, `sessionTaskIndex`가 지시 순번에 없으면 `null`.
- [ ] R110 테스트: 같은 (from, to, kind) 연결 두 개 → 하나, 한 작업의 같은 흐름 대응 두 개(단계 없음, 단계 있음) → 단계 있는 것 하나, 하위 단계로 들어오는 주인 밖 연결과 하위 단계끼리 연결은 지워짐, 들어오는 연결이 있는 진입 단계의 진입 경로는 지워짐, 진입 경로가 모두 지워지면 근거 `none` 진입 경로가 생김, 지운 개수가 경고에 남음.
- [ ] 2-2의 `realPathWithMissingTail`/`realPathOrSelf`를 써서 구현하고 커밋한다.

### Task 4: 코드 읽기와 blob 해시

**Files:**
- Create: `src/server/verify/codeReader.ts`
- Test: `test/server/verify/codeReader.test.ts`

**Interfaces:** Consumes Task 3의 `resolveInCopy`. Produces `class CodeReader { constructor(copyRoots: Map<string, string>); read(repoKey: string, relPath: string): Promise<ReadFile>; fileStates(): FileStateRow[] }`, `type ReadFile = { ok: true; lines: string[] } | { ok: false; reason: "file_missing" | "file_unreadable" | "path_outside_copy" | "repo_missing" }`, `blobSha1File(absPath: string): Promise<string>`(스트림), `splitLines(text: string): string[]`.

- [ ] R112 테스트: 임시 git 레포(격리한 `GIT_CONFIG_GLOBAL`/`GIT_CONFIG_NOSYSTEM`)에서 `git hash-object --no-filters`와 `blobSha1File`이 같다(빈 파일, CRLF 파일, UTF-8 다국어, 마지막 개행 없음, 9 MiB 파일).
- [ ] R111 테스트: 9 MiB 파일과 NUL 바이트 파일은 `file_unreadable`이고 `fileStates`의 `state`가 `ok`(해시 있음), 권한 없는 파일은 `unreadable`(해시 없음), 없는 파일은 `file_missing`이고 `state: "missing"`, 사본 밖 경로는 `path_outside_copy`이고 `fileStates`에 없음, 같은 파일을 두 번 읽어도 디스크 읽기는 한 번(읽기 횟수를 세는 주입 지점).
- [ ] R113 테스트(`splitLines`): CRLF 줄 끝, 끝 개행, 빈 파일의 줄 수.
- [ ] 구현하고 커밋한다.

### Task 5: 예제 레포 보강과 노드 위치 판정

**Files:**
- Create: `examples/shop/example-api/src/routes/reports.ts`, `examples/shop/example-api/src/reports/repo.ts`
- Modify: `examples/shop/README.md`, `test/examples/shop.test.ts`(새 파일 단언 추가, 기존 단언 유지)
- Create: `src/server/verify/nodes.ts`
- Test: `test/server/verify/nodes.test.ts`

**Interfaces:** Consumes Task 1, 4. Produces `findRegistrationEnd(lines, lineStart, lineEnd): number`(business-logic-model §2.1), `verifyNode(step, reader, pathIssues): Promise<{ verdict: Verdict; registrationEnd: number | null }>`.

- [ ] 예제 보강: `reports.ts`에 두 번째 라우터 변수(`reportsRouter`와 `const r = reportsRouter`), 경로 인자가 있는 `r.use('/daily', requireAdmin)`, 여러 줄 등록 문장(`r.get(` / `'/daily/:day',` / `async (req, res) => {` 세 줄), 제네릭 인자가 있는 여러 줄 등록(`r.post<{ id: string }>(` / `'/:id/export',` / `async (req, res) => {` 세 줄), 다른 라우터 변수의 `.use` 줄(`reportsRouter.use(requireUser)` 뒤의 `r.get(`), `app.ts`에 `app.use('/reports', reportsRouter)` 마운트를 둔다. `reports/repo.ts`에 `class ReportRepo { find() { ... db.query('SELECT * FROM daily_reports') } }`를 둔다. 기존 §12 노드·연결의 줄 번호를 바꾸지 않는다. 다른 레포·스테이지 테스트가 예제 파일 목록에 기대는지 `grep -rln materializeShop test`로 확인하고 필요하면 함께 고친다.
- [ ] R115 테스트: 한 줄 등록 문장, 여러 줄 등록 문장(3줄), 제네릭 인자 등록(3줄 모양에서 첫 줄 `r.post<{ id: string }>(`에서 끝나지 않음), 5줄 상한, 범위가 한 줄인 워커 액션 표 항목, 시작점이 아닌 노드는 `null`.
- [ ] R116 테스트(`examples/shop`): `POST /orders/:id/pay`, `DELETE /orders/:id`, `action:paymentRequested`(액션 표 줄), `requireUser` 첫 줄, `OrderService.pay`, 보내기 노드(액션; http `POST /orders/:id/pay`는 `checkout.tsx`의 `fetch` 줄), `PaymentGateway.charge@http:…`, `ReportRepo.find@db:daily_reports`(같은 줄이 아니어도 됨)와 `@db:orders`(실패), 라우트 화면 `screen:/checkout` ↔ `src/pages/checkout.tsx`(파일 기반 라우팅, 조각 비교), `screen:/checkout/extra`는 실패, 컴포넌트 화면 `screen:CheckoutPage`, 위치자 파일과 `node.path`가 다름 → `locator_invalid`, 나머지 실패 코드(`path_outside_copy`, `file_missing`, `file_unreadable`, `line_out_of_range`, `not_in_registration`, `symbol_missing`).
- [ ] 구현하고 커밋한다.

### Task 6: 연결 판정

**Files:**
- Create: `src/server/verify/links.ts`
- Test: `test/server/verify/links.test.ts`

**Interfaces:** Consumes Task 5의 노드 판정과 `registrationEnd`. Produces `findNearLine(lines, claimed, placeOk: (j) => boolean, textAt: (j) => string, needles: Needle[]): { line: number } | { fail: "place" | "string" }`(business-logic-model §2.2), `verifyLink(link, from: VerifiedNode, to: VerifiedNode, reader): Promise<{ verdict: Verdict; evidence: { repoKey; path; line } | null; claimedLine: number | null }>`.

- [ ] R117 테스트: 거리 0·1·2 통과, 거리 3 실패, 같은 거리면 앞 줄, 자리 조건을 지키는 후보가 없으면 자리 실패 코드, 있는데 문자열이 없으면 `string_missing`.
- [ ] R118 테스트(`examples/shop`, R118 연결 종류 표의 행마다): 호출(→함수 정상, →보내기는 심볼 이름 `submitPayment`로 `checkout.tsx`의 버튼 줄이 통과, 출발 확인 안 됨, 다른 파일, `POST /orders/:id/pay` → `OrderService.cancel`에 claimed 10을 주면 후보 11·12에 `cancel`이 없어 `string_missing`, claimed 16이면 후보가 모두 범위 밖이라 `evidence_outside_from`), 필터 등록(등록 문장 문장 단위, `router.use(requireAdmin)` 앞 줄, `r.use('/daily', requireAdmin)`과 `GET /reports/daily/:day`의 등록 문장 경로 `/daily/:day` 일치, `/:id/export`와 불일치, `reportsRouter.use(` 다른 라우터 변수, 다른 파일의 같은 줄 번호), 핸들러 등록(`action:paymentRequested` → `handlePaymentRequested` 정상, 이름 없음), 포함(정상, 다른 파일, 심볼 자리 다름, 범위 밖), 경계(액션·http 정상, `linkKey` 없음 `no_evidence`, `linkKey`와 보내기 위치자 연결 고리 다름 `not_in_registration`, `linkKey` 종류와 도착 종류가 맞지 않음 `link_kind_mismatch`, 대소문자만 다른 `http:post /x`는 같은 값, 도착이 확인 안 됨이거나 받는 쪽 등록 문장에 없음 `not_in_registration`, `GET /:id` 보내는 쪽은 `string_missing`), R118 판정 순서(근거 없고 출발도 확인 안 된 호출은 `no_evidence`), `link_kind_mismatch`(포함인데 도착이 보내기 아님 등 표의 노드 종류 조건마다 하나), 근거 없음과 근거 둘 이상, 보내는 쪽 GET 예외.
- [ ] domain-model §12의 4(`requireAdmin` 세 경우: 등록 문장 `string_missing`, 다른 파일의 `.use(` `registration_misplaced`, 같은 파일 다른 라우트 줄 `registration_misplaced`)를 단위 테스트로 둔다.
- [ ] 구현하고 커밋한다.

### Task 7: 진입 경로, 작업 대응, 원인 줄

**Files:**
- Create: `src/server/verify/entries.ts`, `src/server/verify/activities.ts`, `src/server/verify/causes.ts`
- Modify: `src/server/analysis/inputs.ts`(파일 수정 → (레포 키, 레포 상대 경로) 계산을 `mapFileEditToRepo`로 꺼내 export, 동작 그대로)
- Test: `test/server/verify/entries.test.ts`, `activities.test.ts`, `causes.test.ts`

**Interfaces:**
- `verifyActivities(activities, flows, nodesByKey, repos): VerifiedActivity[]`(R120)
- `verifyEntries(flow, linksByIdx, nodesByKey, activities, symptom, rejectedEntries): VerifiedFlow["entries"]`(R119)
- `verifyCauses(flow, session: SessionRead, repos: RepoCodeState[], reader): Promise<VerifiedFlow["debug"]>`(R121)
- `mapFileEditToRepo(editPath, repos): { repoKey: string; repoPath: string } | null`(2-3 `inputs.ts`의 가장 긴 뿌리 규칙)

- [ ] R119 테스트: 네 근거 각각 인정과 탈락, 같은 단계를 가리키는 진입 경로 둘은 작업 3에서 하나로 줄어 탈락하지 않음, 고유 집합(공통 단계를 가리키는 근거는 탈락), 쿼리 문자열이 붙은 요청 경로, 우선순위로 주 경로 고르기, 같은 순위 둘이면 주 경로 없음, `rejectedEntries`의 진입은 탈락.
- [ ] R120 테스트: 셸 `sed -n` 입력에 파일 이름이 있음 → `match`, 줄 범위가 안 겹침 → `guess`, 다른 파일 → `guess`, 대상이 `./src/a.ts`나 사본 절대 경로여도 `match`, 묶음 단계 → `guess`, 흐름 밖 → NULL, 대상 `mentioned`.
- [ ] R121 테스트: 상태 모양 정상·줄 범위 밖·경로 위반, 수정 전 모양을 `hunks`로 찾음(파일마다 하나인 `FileEdit`, 임시 worktree 실행이면 `baseCopyPath` 아래의 수정을 찾음), `hunks`가 null이거나 그 줄이 hunk에 없으면 `unresolved`와 `edit_not_found`.
- [ ] 구현하고 커밋한다.

### Task 8: 마이그레이션 4와 지도 저장소

**Files:**
- Modify: `src/server/store/migrations.ts`, `src/server/store/analysisStore.ts`(`verified` 칸 읽기)
- Create: `src/server/store/mapStore.ts`
- Test: `test/server/store/mapStore.test.ts`, `test/server/store.test.ts`(표 목록 단언 갱신)

**Interfaces:** Consumes Task 1의 `VerifiedRun`, `FlowGraph`, Task 2의 `computeStepVerdicts`. Produces:
- `type CompletePatch = { sessionSnapshot: SessionRead; output: unknown; finishedAt: string; durationMs: number }`(2-3 `completeAnalysisRun`의 세 번째 인자와 같은 모양, 그 타입을 이름 붙여 export하고 두 함수가 함께 쓴다)
- `saveVerifiedRun(db, args: { runId: string; workspaceId: number; sessionId: string; verified: VerifiedRun; complete: CompletePatch }): void`(한 트랜잭션, W3)
- `listFlowsByRun(db, runId): FlowListItem[]`, `listFlowsBySession(db, workspaceId, sessionId): FlowListItem[]`, `loadFlowGraph(db, flowId): FlowGraph | null`, `loadFlowFiles(db, flowId): { runId: string; files: FileStateRow[] } | null`

- [ ] 마이그레이션 4를 domain-entities §2.4대로 쓴다. 마이그레이션 3까지인 DB에서 올라가는 테스트와 빈 DB 테스트, 작업 폴더를 지우면 지도·흐름 행이 함께 지워지는 테스트를 쓴다.
- [ ] R122 테스트: 저장 중 예외(일부러 깬 행)면 지도·흐름·`analysis_runs`가 모두 그대로다. 경고가 `warnings_json`에 덧붙는다. 같은 노드 키의 다른 위치는 관찰 하나다.
- [ ] R123 테스트: 두 실행이 같은 노드 키를 쓰면 노드 하나, 관찰 둘, `name`은 뒤 실행 값. 같은 세션의 두 번째 실행 뒤 첫 흐름이 `superseded`, 다른 세션 흐름은 그대로.
- [ ] R124 테스트: 2-3 방식으로 저장된 `completed` 행은 `verified: false`.
- [ ] `loadFlowGraph`가 묶음(`owner_step_id`, `group_step_id`), 원인 줄 세 모양, `sessionSeen`을 되살린다. `listFlows*`의 `confirmedSteps`/`countedSteps`는 `computeStepVerdicts`로 계산한다. 커밋한다.

### Task 9: 검증기 조립과 실행기 `verifying` 단계

**Files:**
- Create: `src/server/verify/verifier.ts`
- Modify: `src/server/analysis/runner.ts`, `src/shared/api.ts`(`AnalysisRunSummary.verified`), `src/server/store/analysisStore.ts`(`SUMMARY_COLUMNS`, `listAnalysisRunSummaries`), `src/server/http/analysisRoutes.ts`(`toSummary`)
- Test: `test/server/verify/verifier.test.ts`, `test/server/analysis/runner.test.ts`, `test/server/recovery.test.ts`, `test/server/http/analysisRoutes.test.ts`

**Interfaces:** Produces `verifyRun(args: { output: MergedAnalysisOutput; session: SessionRead; repos: RepoCodeState[]; signal: AbortSignal }): Promise<VerifiedRun>`(W1 5단계: 안에서 `sanitizeFlows`를 부르고 `CodeReader`를 만든다. 사본 뿌리는 `repos`의 `copyPath`에서 만든다). `Outcome`의 `completed`에 `verified: VerifiedRun`을 더한다. 실행기 deps에 `beforeVerify?: () => Promise<void>`와 `saveVerifiedRun?: typeof saveVerifiedRun`(기본은 Task 8 함수)을 더한다.

- [ ] R122 테스트(검증기): 같은 노드 키가 두 단계에 다른 위치로 나오면 노드 하나와 경고 하나, 같은 연결 키는 판정 한 번.
- [ ] R124 테스트(실행기, 가짜 `claude`): 상태가 `verifying`을 거쳐 `completed`가 되고 지도 표에 행이 생기며 `verified: true`. `beforeVerify`에서 취소하면 `cancelled`이고 지도 표가 비어 있다. 임시 worktree 코드로 판정한 뒤 worktree가 지워진다.
- [ ] R122 테스트(실행기): `saveVerifiedRun`이 예외를 던지면 `failed`(`process_exit`)이고 지도 표가 비어 있다.
- [ ] R124 테스트(복구): `verifying`으로 남은 행이 `failed`(`server_restart`)가 된다. 요약·상세 API가 `verified`를 내보낸다.
- [ ] 구현하고 커밋한다.

### Task 10: 흐름 읽기 API와 코드 상태 API

**Files:**
- Create: `src/server/http/flowRoutes.ts`
- Modify: `src/server/http/app.ts`
- Test: `test/server/http/flowRoutes.test.ts`

**Interfaces:** Consumes Task 8의 질의, Task 3의 `resolveInCopy`, Task 4의 `blobSha1File`, 2-2 레포 등록 정보.

- [ ] R125 테스트: 흐름 목록 두 가지(실행별, 세션별 최신 먼저), 흐름 그래프(묶음, 원인 줄, 작업, `sessionSeen`, `verdicts`), 404 두 가지, `verified: false` 실행은 빈 목록, 쿠키 없는 요청 거부.
- [ ] R126 테스트: 같은 사본 그대로 → `same`, 파일 고침 → `changed`, 파일 지움 → `missing`, 파일을 사본 밖을 가리키는 심볼릭 링크로 바꿈 → `missing`, 저장 상태 `unreadable` → `unknown`, 임시 worktree 실행 → 기본 사본과 비교하고 `comparedWithDefault: true`, 레포 등록 해제 → `repo_missing`.
- [ ] 구현하고 커밋한다.

### Task 11: 예제 레포 시나리오, 문서 확정, 실측

**Files:**
- Create: `test/integration/verifyShop.test.ts`
- Modify: `docs/waypoint/domain-model.md` §5.3·§5.5·§5.6·§5.7·§12, `docs/waypoint/02-construction/2-4-verifier-and-map/index.md`

- [ ] R128 통합 테스트: `materializeShop`으로 임시 레포를 만들고, 워커 사본의 `gateway-response.ts`에 세션의 수정(`parseGatewayResponse` 고침)을 실제로 적용한 뒤(커밋하지 않음, 코드 준비가 `session_copy`가 되게), 세션 빌더로 §12의 세션(에러 조회, `sed -n` 읽기, 그 수정의 `Edit`)을 만든다. 가짜 `claude` 시나리오 JSON(`fakeClaude.ts`의 `flows`, `batchActivities`)에 레포 키를 실행 때 채워 §12의 흐름을 낸다: 주 경로 `screen:/checkout` → (호출) 보내기 → (경계) `POST /orders/:id/pay` → … → `action:paymentRequested` → (핸들러 등록) `handlePaymentRequested` → (호출) `PaymentGateway.charge`, 구독 경로, 필터 묶음 `requireUser`·`rateLimit`·`requireAdmin`, 디버깅 경로. 분석 → 검증 → 지도 → 흐름 API → 코드 상태 API를 돌리고 §12의 1~6을 단언한다. `requireAdmin`은 한 경우(등록 문장 `string_missing`)만 내고 번지지 않음을 확인한다(세 경우는 작업 6).
- [ ] domain-model §5.3·§5.5에서 「초안」을 떼고 R113~R118의 확정 내용(식별자 경계 찾기, 허용 범위 ±2줄, 등록 문장 끝, 정적 조각 규칙, 보내는 쪽 GET, 호출의 찾을 이름)을 반영한다. §5.6에 이유 코드 5개, §5.7에 business-rules §2의 남는 위험, §12에 핸들러 함수 단계를 더한다(계획 승인 뒤).
- [ ] 실측(오너/실행 환경): 2-3 실측 3의 작은 세션을 다시 분석해 위치자 형식이 맞는 노드 수, 노드·연결 확인 수, 확인 비율을 집계만 스테이지 문서에 적는다.
- [ ] `sh scripts/check` 뒤 커밋한다.
