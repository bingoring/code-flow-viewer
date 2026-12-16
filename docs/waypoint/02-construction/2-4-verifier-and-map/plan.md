# 2-4 Verifier and Map Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 2-3이 저장한 분석기 출력을 검증기가 실행의 코드 상태에 대어 판정하고(노드 위치, 연결, 진입 경로 근거, 작업 대응, 원인 줄), 판정한 흐름을 작업 폴더의 서비스 지도에 한 트랜잭션으로 합친다. 화면이 쓸 흐름 읽기 API, 코드 상태 API, 단계 판정 공유 함수를 만든다.

**Architecture:** 판정은 `src/server/verify/`의 순수에 가까운 모듈(입력: 흐름 출력, 세션 스냅숏, `CodeReader`)이다. 실행기는 `pipeline` 끝에서 `verifying`으로 바꾸고 검증한 뒤, 정리 후 마지막 쓰기에서 `saveVerifiedRun`(마이그레이션 4 표)을 `completed` 쓰기와 한 트랜잭션으로 부른다. 위치자 해석과 단계 판정 계산은 `src/shared/`에 두어 화면(2-5)과 함께 쓴다.

**Tech Stack:** Node 24, TypeScript 7(strict, ESM), Fastify 5, Zod 4, `node:sqlite`, `node:crypto`, Vitest, esbuild.

**Spec:** [index.md](index.md), [domain-entities.md](domain-entities.md), [business-rules.md](business-rules.md)(R106~R127), [business-logic-model.md](business-logic-model.md). 개념의 원본은 [domain-model](../../domain-model.md) §4~§12다.

## Global Constraints

- 사용자에게 보이는 문구는 한국어, 코드 주석과 로그 문자열은 영어다. 로그에는 세션 원문, 코드 내용, 접근 키를 쓰지 않는다(2-1 R23, 2-2 R60).
- `os.homedir()`와 `process.env`는 `src/server/cli/main.ts`만 읽는다(2-1 R1, R43).
- 검증기는 실행 코드 상태의 사본 밖 파일을 읽지 않는다(R108, R110). git 프로세스를 띄우지 않고 내용 해시를 서버에서 계산한다(R111, architecture §7).
- 판정 칸은 검증기만 쓴다(domain-model §11의 1). 분석기 출력의 판정성 값은 받지 않는다.
- 자동 테스트는 `makeTestHome()`/`scratch()`, `examples/shop` 임시 git 레포(`materializeShop`), 가짜 `claude`만 쓴다. 진짜 `~/.claude`나 진짜 `claude`를 부르지 않는다(2-3 R105).
- 테스트 이름은 규칙 번호로 시작한다(예: `it("R115: ...")`). 테스트 데이터에 실제 레포 이름이나 경로를 쓰지 않는다(공개 레포).
- 커밋 메시지는 conventional-commit 한 줄이고 공동작업 트레일러를 넣지 않는다. 작업마다 `sh scripts/check`가 통과한 뒤 커밋한다.

## Review Focus

1. **판정 규칙의 글자 그대로:** R113~R118이 domain-model §5.3·§5.5·§6.2·§7.3·§7.5와 어긋나지 않는가(특히 등록 문장 끝, 시작점의 등록 문장 제외, `.use(` 줄 자리, 받는 쪽 확인) → 작업 5~7.
2. **사본 밖 읽기 금지:** 모든 경로가 R108을 거친 뒤에만 읽히는가(심볼릭 링크, 없는 하위 폴더) → 작업 2, 4.
3. **원자성:** 실패·취소된 실행이 지도에 아무것도 남기지 않고, 대체됨 표시와 `completed` 쓰기가 한 트랜잭션인가 → 작업 3, 8.
4. **판정이 번지지 않음:** 단계 판정이 앞 단계 판정을 따지지 않고, 주 경로 범위로만 계산되는가 → 작업 9.

---

### Task 1: 위치자 해석기와 노드 키, 프롬프트 강화

**Files:**
- Create: `src/shared/locator.ts`, `src/shared/verdicts.ts`
- Modify: `src/server/analysis/prompts.ts`
- Test: `test/shared/locator.test.ts`, `test/server/analysis/prompts.test.ts`

**Interfaces:** Produces `parseLocator`, `nodeKey`, `lastName`, `registrationStrings`, `REASON_CODES`, `REASON_LABELS`, `Verdict` (domain-entities §2.1, §2.2).

- [ ] R107 테스트: 종류마다 맞는 예(§5.1 표의 예 전부)와 틀린 예(접두어 없음, `#` 없음, 소문자 메서드는 받음, 공백 섞인 이름, 절대 경로 파일 자리, `..` 파일 자리)를 쓰고 실패를 확인한다.
- [ ] `parseLocator`를 R107대로 구현한다. 이름 없는 핸들러를 대신하는 보내기 위치자(`send:action:x@src/routes/orders.ts#POST /orders/:id/pay`)를 받는다.
- [ ] R113 등록 문자열 테스트: `POST /orders/:id/pay` → `["post", "/pay"]`, `GET /orders/:id` → `["get", "/orders"]`, `GET /users/[id]/posts` → `["get", "/posts"]`, `GET /:id` → `["get"]`, 액션·소켓·예약은 이름 하나.
- [ ] R106 테스트: `buildFlowPrompt` 결과에 §5.1 예 9개, 연결 근거 수 규칙, `linkKey` 필수, 테스트 코드 제외, 서버 액션 규칙이 들어 있고 `ANALYZER_VERSION === "2.4.0-v1"`이다.
- [ ] 프롬프트를 고치고 `sh scripts/check` 뒤 커밋한다.

### Task 2: 흐름 출력의 경로·순번·`sessionTaskIndex` 검사

**Files:**
- Create: `src/server/verify/sanitize.ts`, `src/server/verify/types.ts`
- Test: `test/server/verify/sanitize.test.ts`

**Interfaces:** Produces `sanitizeFlows(flows, ctx: { seqs: Set<number>; instructionIndexes: Set<number>; copyRoots: Map<repoKey, realCopyPath> }): Promise<{ flows; pathIssues: Set<string /* "repoKey\0path" */>; warnings: string[] }>` and `resolveInCopy(copyRoot, relPath): Promise<string | null>` (null = R108 위반).

- [ ] R108 테스트: 절대 경로, `a/../b`, 사본 안 심볼릭 링크가 사본 밖을 가리킴, 없는 하위 폴더를 거친 심볼릭 링크 탈출, 정상 상대 경로. 스택 파일은 목록에서 빠지고 다른 경로는 `pathIssues`에 들어간다.
- [ ] R109 테스트: 없는 `basisActivitySeq`는 지워지고 그 진입은 표시된다, 없는 `activitySeqs` 원소는 지워진다, 경고 개수, `sessionTaskIndex`가 지시 순번에 없으면 `null`.
- [ ] 2-2의 `realPathWithMissingTail`/`realPathOrSelf`를 써서 구현하고 커밋한다.

### Task 3: 마이그레이션 4와 지도 저장소

**Files:**
- Modify: `src/server/store/migrations.ts`, `src/server/store/analysisStore.ts`(`verified` 칸, `toSummary`)
- Create: `src/server/store/mapStore.ts`
- Test: `test/server/store/mapStore.test.ts`, `test/server/store.test.ts`(표 목록 단언 갱신)

**Interfaces:** Produces `saveVerifiedRun(db, args: { runId; workspaceId; sessionId; verified: VerifiedRun; complete: CompletePatch }): void`(트랜잭션 안에서 `completeAnalysisRun` 칸까지 쓴다), `listFlowsByRun`, `listFlowsBySession`, `loadFlowGraph(db, flowId): FlowGraph | null`, `loadFlowFiles(db, flowId)`.

- [ ] 마이그레이션 4를 domain-entities §2.4대로 쓴다. 기존 DB(마이그레이션 3까지)에서 올라가는 테스트와 빈 DB 테스트를 쓴다.
- [ ] R119 테스트: 저장 중 예외(예: 일부러 깬 행)면 지도·흐름·`analysis_runs`가 모두 그대로다.
- [ ] R120 테스트: 두 실행이 같은 노드 키를 쓰면 노드 하나, 관찰 둘, `name`은 뒤 실행 값.
- [ ] R121 테스트: 같은 세션의 두 번째 실행 뒤 첫 흐름이 `superseded`, 다른 세션 흐름은 그대로.
- [ ] R123 테스트: 2-3 방식으로 저장된 `completed` 행은 `verified: false`.
- [ ] `loadFlowGraph`가 묶음(`owner_step_id`, `group_step_id`)과 원인 줄 세 모양을 되살린다. 커밋한다.

### Task 4: 코드 읽기와 blob 해시

**Files:**
- Create: `src/server/verify/codeReader.ts`
- Test: `test/server/verify/codeReader.test.ts`

**Interfaces:** Produces `class CodeReader { constructor(copyRoots: Map<string, string>); read(repoKey, relPath): Promise<ReadFile> ; fileStates(): FileStateRow[] }`, `type ReadFile = { ok: true; lines: string[]; sha1: string } | { ok: false; reason: "file_missing" | "file_unreadable" | "path_outside_copy" | "repo_missing" }`, `blobSha1(bytes: Buffer): string`.

- [ ] R111 테스트: 임시 git 레포에서 `git hash-object`와 `blobSha1`이 같다(빈 파일, CRLF 파일, UTF-8 다국어, 마지막 개행 없음).
- [ ] R110 테스트: 8 MiB 초과와 NUL 바이트는 `file_unreadable`, 없는 파일은 `file_missing`이고 `fileStates`에 `blobSha1: null`, 같은 파일을 두 번 읽어도 디스크 읽기는 한 번.
- [ ] R112 테스트: CRLF 줄 끝, 끝 개행, 빈 파일의 줄 수.
- [ ] 구현하고 커밋한다.

### Task 5: 노드 위치 판정

**Files:**
- Create: `src/server/verify/nodes.ts`
- Test: `test/server/verify/nodes.test.ts`

**Interfaces:** Produces `verifyNode(node: { repoKey; kind; locator; path; lineStart; lineEnd }, reader: CodeReader, pathIssues): Promise<{ verdict: Verdict; registrationEnd: number | null }>` and `findRegistrationEnd(lines, lineStart, lineEnd): number`.

- [ ] R113 테스트를 `examples/shop` 파일로 쓴다: `POST /orders/:id/pay` 등록 문장(한 줄), 워커 액션 표 항목, `requireUser` 첫 줄, `OrderService.pay`, 보내기 노드(액션, http), `PaymentGateway.charge@http:…`, DB 조회(테이블 이름 있음/없음), 파일 기반 라우팅 화면 `screen:/checkout` ↔ `src/pages/checkout.tsx`, 컴포넌트 화면, 여러 줄 등록 문장(5줄 상한), 실패 코드 다섯 가지.
- [ ] 구현하고 커밋한다.

### Task 6: 연결 판정

**Files:**
- Create: `src/server/verify/links.ts`
- Test: `test/server/verify/links.test.ts`

**Interfaces:** Consumes Task 5의 노드 판정·`registrationEnd`. Produces `verifyLink(link, from: VerifiedNode, to: VerifiedNode, reader): Promise<{ verdict; evidence; claimedLine }>`, `findNearLine(lines, claimed, needles): number | null`.

- [ ] R114 테스트: 거리 0·1·2, 거리 3은 실패, 같은 거리면 앞 줄.
- [ ] R115 테스트(`examples/shop`): 호출(정상, 출발 확인 안 됨, 다른 파일, 시작점 등록 문장 안 근거는 범위 밖), 필터 등록(등록 문장, `router.use(` 앞 줄, 경로 인자 일치/불일치, 다른 라우터 변수, 다른 파일), 핸들러 등록, 포함(정상, 심볼 자리 다름, 범위 밖), 경계(액션·http 보내는 쪽과 받는 쪽, `linkKey` 없음, 받는 쪽 실패), 근거 없음과 근거 둘 이상.
- [ ] domain-model §12의 4(`requireAdmin` 세 경우)를 단위 테스트로도 둔다. 구현하고 커밋한다.

### Task 7: 진입 경로, 작업 대응, 원인 줄

**Files:**
- Create: `src/server/verify/entries.ts`, `src/server/verify/activities.ts`, `src/server/verify/causes.ts`
- Test: `test/server/verify/entries.test.ts`, `activities.test.ts`, `causes.test.ts`

- [ ] R116 테스트: 네 근거 각각 인정/탈락, 고유 집합(공통 단계를 가리키는 근거는 탈락), 우선순위로 주 경로 고르기, 같은 순위 둘이면 주 경로 없음, 근거 순번이 지워진 진입은 탈락.
- [ ] R117 테스트: 셸 `sed -n` 입력에 파일 이름이 있음 → `match`, 줄 범위가 안 겹침 → `guess`, 다른 파일 → `guess`, 묶음 단계 → `guess`, 흐름 밖 → NULL, 대상 `mentioned`.
- [ ] R118 테스트: 상태 모양 정상·줄 범위 밖·경로 위반, 수정 전 모양을 `hunks`로 찾음(같은 파일의 여러 수정 가운데 마지막), `hunks`가 null이면 `edit_not_found`.
- [ ] 구현하고 커밋한다.

### Task 8: 검증기 조립과 실행기 `verifying` 단계

**Files:**
- Create: `src/server/verify/verifier.ts`
- Modify: `src/server/analysis/runner.ts`, `src/shared/api.ts`(`verifying`, `verified`), `src/server/lifecycle/recovery.ts`(필요하면), `src/server/http/analysisRoutes.ts`(`verified`)
- Test: `test/server/verify/verifier.test.ts`, `test/server/analysis/runner.test.ts`, `test/server/recovery.test.ts`

**Interfaces:** Produces `verifyRun(args): Promise<VerifiedRun>`(W2). `Outcome`의 `completed`에 `verified: VerifiedRun`을 더한다.

- [ ] R119 테스트(검증기): 같은 노드 키가 두 단계에 다른 위치로 나오면 관찰 하나와 경고 하나.
- [ ] R122 테스트(실행기, 가짜 `claude`): 상태가 `verifying`을 거쳐 `completed`가 되고 지도 표에 행이 생긴다. `verifying` 중 취소하면 `cancelled`이고 지도 표가 비어 있다. 임시 worktree 코드로 판정한 뒤 worktree가 지워진다.
- [ ] R119 테스트(실행기): 저장이 실패하면 `failed`(`process_exit`)이고 지도 표가 비어 있다.
- [ ] R122 테스트(복구): `verifying`으로 남은 행이 `failed`(`server_restart`)가 된다.
- [ ] 구현하고 커밋한다.

### Task 9: 단계 판정 공유 함수와 읽기 API

**Files:**
- Create: `src/shared/flowVerdicts.ts`, `src/server/http/flowRoutes.ts`
- Modify: `src/server/http/app.ts`, `src/shared/api.ts`
- Test: `test/shared/flowVerdicts.test.ts`, `test/server/http/flowRoutes.test.ts`

- [ ] R126 테스트: domain-model §12의 3(결제 쪽 경계 실패 시 `action:paymentRequested`만 확인 안 됨, 뒤 단계는 자기 판정), 주 경로 없음(모든 진입에서 계산), `entryStepId`로 다른 경로 펼치기, 묶음은 비율에 안 셈, 하위 단계는 셈.
- [ ] R124 테스트: 흐름 목록 두 가지, 흐름 그래프(묶음, 원인 줄, 작업, `sessionSeen`), 404 두 가지, `verified: false` 실행은 빈 목록, 쿠키 없는 요청 거부.
- [ ] R125 테스트: 같은 사본 그대로 → `same`, 파일 고침 → `changed`, 파일 지움 → `missing`, 임시 worktree 실행 → 기본 사본과 비교하고 `comparedWithDefault: true`, 레포 등록 해제 → `repo_missing`.
- [ ] 구현하고 커밋한다.

### Task 10: 예제 레포 시나리오, 문서 확정, 실측

**Files:**
- Create: `test/integration/verifyShop.test.ts`, `test/fixtures/fake-claude` 응답 파일(§12 시나리오)
- Modify: `docs/waypoint/domain-model.md` §5.3·§5.5·§5.6, `docs/waypoint/02-construction/2-4-verifier-and-map/index.md`

- [ ] R127 통합 테스트: `examples/shop`을 임시 레포로 만들고 세션 빌더로 §12의 세션(에러 조회, `sed -n` 읽기, `parseGatewayResponse` 수정)을 만든다. 가짜 `claude`가 §12의 흐름(주 경로와 구독 경로, 필터 묶음 `requireUser`·`rateLimit`·`requireAdmin`, 디버깅 경로)을 내게 한다. 분석 → 검증 → 지도 → 흐름 API → 코드 상태 API를 돌리고 §12의 1~6을 단언한다.
- [ ] domain-model §5.3·§5.5에서 「초안」을 떼고 R113~R115의 확정 내용(허용 범위 ±2줄, 등록 문장 끝, 정적 조각 규칙)을 반영한다. §5.6에 이유 코드 4개를 더한다(계획 승인 뒤).
- [ ] 실측(오너/실행 환경): 2-3 실측 3의 작은 세션을 다시 분석해 위치자 형식이 맞는 노드 수, 노드·연결 확인 수, 확인 비율을 집계만 스테이지 문서에 적는다.
- [ ] `sh scripts/check` 뒤 커밋한다.
