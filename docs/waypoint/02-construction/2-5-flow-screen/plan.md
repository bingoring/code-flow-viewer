# 2-5 Flow Screen Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 2-4가 저장한 흐름 하나를 레인 흐름도, 세션 타임라인, 세부 패널로 보여 주는 화면을 만든다. 검증기의 판정과 이유, 「코드 바뀜」, 비율에 들지 않는 단계를 숨기지 않고 보인다.

**Architecture:** API 응답을 순수 함수(`buildFlowModel` → `layoutFlow`)로 카드와 좌표로 바꾸고, React Flow는 화면 이동과 그리기에만 쓴다. 세부 패널의 코드와 diff는 새 읽기 API 두 개(`session-view`, `code`)가 준다. 주소는 해시(`#/flows/<id>`)다.

**Tech Stack:** Node 24, TypeScript 7(strict, ESM), React 19.3.1, @xyflow/react 13.1.0, Vite 8, Fastify 5, `node:sqlite`, Vitest 5.

**Spec:** [index.md](index.md), [domain-entities.md](domain-entities.md), [business-rules.md](business-rules.md)(R129~R172), [business-logic-model.md](business-logic-model.md), [frontend-components.md](frontend-components.md), [layout-reference.md](layout-reference.md). 모양은 [mockup/](mockup/)의 사진이다.

## Global Constraints

- 사용자에게 보이는 문구는 한국어, 코드 주석과 로그 문자열은 영어다. 문구는 business-rules와 frontend-components에 적힌 글자를 그대로 쓴다.
- 로그에는 세션 원문, 코드 내용, 파일 경로, 해시, 접근 키를 쓰지 않는다(2-1 R23, 2-2 R60, R138).
- `os.homedir()`와 `process.env`는 `src/server/cli/main.ts`만 읽는다(2-1 R1, R43). git을 부르는 함수는 `env`를 인자로 받는다.
- 서버는 사본 밖 파일을 읽지 않는다. 화면이 준 경로는 흐름의 파일 목록과 대조하고 `resolveInCopy`를 거친다(R136).
- CSP는 `default-src 'self'`다. 인라인 스크립트, 인라인 `<style>`, 외부·`data:` 주소를 쓰지 않는다(R170). React의 `style` 속성은 DOM 속성으로 들어가 CSP에 걸리지 않는다(목업에서 확인).
- React Flow 13의 이름을 쓴다: `useReactFlow`, `useViewport`, `getNodeConnections`. v12의 `useStore`, `useStoreApi`, `useHandleConnections`, `colorMode`는 없다. 타입의 기준은 `node_modules/@xyflow/react/dist/index.d.ts`다.
- 화면 코드는 `src/shared`만 함께 쓰고 `src/server`를 가져오지 않는다.
- 자동 테스트는 `makeTestHome()`/`scratch()`, `examples/shop` 임시 git 레포, 가짜 `claude`만 쓴다. 진짜 `~/.claude`나 진짜 `claude`를 부르지 않는다(2-3 R105).
- 테스트 이름은 규칙 번호로 시작한다(예: `it("R140: ...")`). 실제 레포 이름이나 경로를 쓰지 않는다(공개 레포).
- 화면을 만드는 작업(7~11)은 `better-accessibility`, `better-layout`, `better-writing`, `better-typography`, `better-colors`, `better-ui` 가운데 해당하는 스킬을 먼저 읽는다.
- 커밋 메시지는 conventional-commit 한 줄이고 공동작업 트레일러를 넣지 않는다. 작업마다 `sh scripts/check`가 통과한 뒤 커밋한다.

## Review Focus

1. **사본 밖 읽기 금지:** 코드 조각 API가 흐름의 파일 목록에 없는 짝을 거절하고, 심볼릭 링크로 사본을 벗어나지 않으며, git이 네트워크로 나가지 않는가 → 작업 5.
2. **판정을 숨기지 않음:** 카드의 판정이 `computeStepVerdicts`와 같고, 합친 연결선 가운데 하나라도 안 됨이면 안 됨이며, 떨어진 단계와 숨긴 경로의 수가 맞는가 → 작업 2, 8, 9.
3. **내보내는 칸:** 세션 보기 응답에 절대 경로(수정), 원래 입력, 파일 내용, 서브에이전트의 `agentId`와 `description`이 없고, diff의 크기 상한이 지켜지는가 → 작업 4.
4. **자리 유지:** 토글과 펼치기가 주 경로 카드의 가로 자리와 레인 순서를 바꾸지 않는가 → 작업 3.
5. **키보드:** 포커스가 화면 밖에 남거나 사라지지 않는가(R163, R164) → 작업 11, 12.

---

### Task 1: 의존성, 테스트 설정, 공유 타입과 문구

**Files:**
- Modify: `package.json`, `pnpm-lock.yaml`(`pnpm add -E @xyflow/react@13.1.0`), `tsconfig.json`(`"exclude": ["test/web"]`), `vitest.config.ts`(`test/**/*.test.{ts,tsx}`), `src/shared/api.ts`, `src/shared/verdicts.ts`
- Modify: `src/server/verify/verifier.ts`(경고 문구), `src/server/sessions/diff.ts`(`afterRangesOf`, `mergeRanges`를 옮기고 다시 내보냄), `test/server/verify/verifier.test.ts`(바뀐 경고 문구)
- Create: `test/web/tsconfig.json`, `src/shared/labels.ts`, `src/shared/hunks.ts`
- Test: `test/shared/labels.test.ts`, `test/shared/verdicts.test.ts`

**Interfaces:** Produces domain-entities §2.1의 타입(`FlowActivityDetail`, `FlowEdit`, `SessionViewResponse`, `CodeSnippetResponse`), §2.6의 `NODE_KIND_LABELS: Record<NodeKind, string>`, `LINK_KIND_LABELS: Record<LinkKind, string>`, `ACTIVITY_KIND_LABELS: Record<ActivityKind, string>`, `GROUP_LABEL = "묶음"`, `src/shared/hunks.ts`의 `afterRangesOf(hunks: Hunk[]): LineRange[]`와 `mergeRanges`.

- [ ] `test/web/tsconfig.json`을 만든다. `exclude`를 비워야 뿌리 설정의 `exclude`를 물려받지 않고, `css.d.ts`가 있어야 CSS를 불러오는 컴포넌트를 테스트가 가져올 수 있다(계획 중 시험과 계획 리뷰에서 확인).

```json
{
  "extends": "../../tsconfig.json",
  "compilerOptions": { "lib": ["es2024", "dom", "dom.iterable"], "jsx": "react-jsx" },
  "include": [".", "../../src/web/css.d.ts"],
  "exclude": []
}
```

- [ ] `package.json`의 `typecheck`를 `tsc -p tsconfig.json && tsc -p src/web/tsconfig.json && tsc -p test/web/tsconfig.json`으로 바꾼다. 일부러 틀린 타입을 `test/web`의 파일에 넣어 검사가 실패하는지 보고 되돌린다.
- [ ] R154 테스트: 여섯 이유 문구가 business-rules의 글자와 같고, 모든 문구에 「노드」와 「위치자」가 없다. 이름표 세 개가 모든 종류를 담는다.
- [ ] 구현하고 `sh scripts/check` 뒤 커밋한다.

### Task 2: 흐름 모델과 수정 고르기

**Files:**
- Create: `src/web/flow/model.ts`, `src/web/flow/edits.ts`, `test/helpers/flowGraph.ts`(손으로 만든 `FlowGraph`를 짧게 쓰는 도우미)
- Test: `test/web/model.test.ts`, `test/web/edits.test.ts`

**Interfaces:**
- Consumes: `computeStepVerdicts`, `FlowGraph`, `CodeStatusResponse`, Task 1의 타입. `CardScope`는 이 작업에서 `layout.ts`에 타입만 먼저 두거나 `model.ts`에 두고 Task 3이 가져온다.
- Produces: domain-entities §2.3의 타입과 `visitOrder(flow: FlowGraph): number[]`, `buildFlowModel(flow: FlowGraph, codeStatus: CodeStatusResponse | null): FlowModel`, `stepReasons(flow: FlowGraph, model: FlowModel, stepId: number): string[]`, `hasMainEntry(flow): boolean`, `type FlowCause = NonNullable<FlowGraph["debug"]>["causes"][number]`, `editsForStep(args: { step: FlowGraphStep; causes: FlowCause[]; view: SessionViewResponse; matchedSeqs: number[]; codeBasis: CodeBasis | null }): { edit: FlowEdit; causeLines: number[]; main: Hunk[]; rest: Hunk[] }[]`.

- [ ] R139 테스트: 예제 shop 모양의 그래프에서 주 경로 단계는 `main`, 구독 경로 세 단계는 `other`, 진입에서 닿지 않는 단계는 `detached`. 다른 진입 두 개가 함께 쓰는 단계는 한쪽에서 확인됨이면 `confirmed`. 그때 묶음의 `mark`도 하위 단계에서 다시 나온다. 주 경로가 없으면 모두 `main`이고 `otherEntries`와 `detachedSteps`는 0. 닿지 않는 두 단계가 확인된 연결로 이어져 있으면 앞은 `unconfirmed`, 뒤는 `confirmed`다(`computeStepVerdicts`의 값). 연결이 없는 하위 단계에서 나가는 연결의 도착 단계는 `scope: "main"`, `mark: "detached"`다. 비율에 드는 단계 가운데 `confirmed`인 카드와 하위 단계의 수(묶음 제외)가 `ratio.confirmed`와 같다.
- [ ] R140 테스트: 주인 → 묶음 → 다음 단계, 묶음 두 개를 가진 주인(사슬), 하위 단계에서 나가는 연결, 같은 두 카드 사이의 연결 둘(호출과 등록)이 한 선, 하나가 안 됨이면 `confirmed: false`, 연결 없는 사슬 선은 `links: []`이고 `confirmed: false`, 자기 자신으로 가는 연결은 선이 없음.
- [ ] R141 테스트(`visitOrder`): 주 진입에서 너비 우선, 하위 단계가 주인 바로 뒤, 다른 진입과 떨어진 단계가 뒤. `lanes`는 주 경로 카드의 레포가 먼저다. 다른 진입 경로의 카드나 하위 단계만 쓰는 레포가 방문 순서로는 주 경로의 두 레포 사이에 있어도 그 둘 사이에 끼지 않고, 하위 단계만 쓰는 레포는 `lanes`에 없다.
- [ ] R148, R151, R152 테스트: 묶음의 `seen`(모두 봤을 때만, 하위 단계가 없으면 아님), `error`, `stale`(섞이면 `changed`), `numbers`(하위 단계에서 모음). 「추정」 대응은 `numbers`에 없고 타임라인에 `match: "guess"`로 있다. 타임라인 번호가 순번 순서로 1부터다.
- [ ] R150 테스트: 노드 이유, 들어오는 연결 이유(「들어오는 연결: 」이 붙고 같은 문구 한 번), 연결 없음, 묶음, 떨어진 단계(들어오는 연결이 비율에 드는 단계에서 오는 경우와 아닌 경우)의 여섯 경우.
- [ ] R160 테스트(`editsForStep`): 원인 줄이 든 부분이 `main`, 바뀐 줄이 줄 범위와 겹치는 부분이 `main`, 문맥 줄만 겹치는 이웃 함수의 부분은 아님, 나머지는 `rest`, `current_fallback`이면 줄 범위를 쓰지 않음, 다른 파일의 수정은 원인이 가리킬 때만 있음, `hunks: null`이면 `main`과 `rest`가 비고 수정은 남음.
- [ ] 구현하고 커밋한다.

### Task 3: 배치와 화면 이동 계산

**Files:**
- Create: `src/web/flow/layout.ts`, `src/web/flow/camera.ts`
- Test: `test/web/layout.test.ts`, `test/web/camera.test.ts`

**Interfaces:**
- Produces: [layout-reference.md](layout-reference.md)의 모든 export(`markPoint` 포함), `cardHeight(childCount: number, open: boolean): number`, `childBox(card: Box, index: number): { x; y; width; height }`(펼친 묶음에서 하위 단계 줄의 자리), `startViewport(bounds, focusBox: Box | null, size: { width: number; height: number }): Viewport`, `revealViewport(box: { x; y; width; height }, viewport: Viewport, size): Viewport | null`(`Viewport = { x: number; y: number; zoom: number }`).

- [ ] 검사 함수 `problemsOf(layout, cards)`를 테스트 파일에 만든다. 숫자가 아닌 좌표, 빠진 카드, 겹친 카드, `back`이 아닌 선이 출발·도착 말고 다른 카드를 지나가는 경우, **연결이 없는 두 카드가 이어진 가로선과 화살표로 보이는 경우**(한 카드의 오른쪽 끝에서 다른 카드의 왼쪽 끝까지 같은 높이의 선분이 끊기지 않음), 확인 안 된 선의 세로 부분이 다른 선의 세로 부분과 겹치는 경우, **출발과 도착이 모두 다른 두 선이 같은 방향으로 같은 높이나 같은 x를 함께 쓰고 첫 선의 출발과 둘째 선의 도착 사이에 연결이 없는 경우**를 센다. 이 함수가 일부러 망가뜨린 배치를 종류마다 잡아내는지 먼저 시험한다.
- [ ] 계획 리뷰의 재현 입력 다섯 개를 테스트로 둔다. ① 레인 `api, worker`, 카드 `1:api 2:worker 3:worker 4:worker`, 연결 `1>2 2>4 1>3`: 3과 4가 다른 줄이다. ② 카드 `1:api 2:api 3:api 4:worker`, 연결 `1>2 1>3 2>4`와 확인 안 된 `3>4`: 두 선이 꺾이는 x가 다르고 「?」가 `2>4` 선에서 8px 이상 떨어진다. ③ 카드 `1:L1 2:L0 3:L0 4:L0 5:L1 6:L1`, 연결 `1>2 1>3`과 확인 안 된 `3>4 3>5 3>6`: 「?」 세 개의 자리가 모두 다르다. ④ 카드 `4:L0 11:L0 5:L0 6:L0 14:L0 7:L0 8:L1 9:L1 10:L1`, 연결 `4>11 6>14 11>5 11>6 7>8 8>6 9>5`: `9>5`와 `11>6`이 함께 쓰는 부분이 없다. ⑤ `buildFlowModel`을 거친 흐름: 주 경로 `api → worker`에 레포 `auth`의 다른 진입 단계가 있고 `auth`가 하위 단계로도 쓰일 때, 토글을 켜도 `worker` 카드의 `x`가 그대로다.
- [ ] R141~R147 테스트: 예제 shop(접힘, 묶음 펼침, 다른 경로 켬)에서 `problemsOf`가 0이고 주 경로 카드의 `x`가 세 경우 모두 같다. shop 전체 폭이 1,808px이다. 되돌아가는 연결이 있는 흐름에서 `back`이 하나다. 빈 흐름은 빈 배치다. 씨앗을 고정한 무작위 흐름 200개(단계 20~99개, 레인 2~6개, 다른 진입 단계와 떨어진 단계 포함)에서 `problemsOf`가 0이고, 토글을 켜기 전과 켠 뒤, 묶음을 펼치기 전과 펼친 뒤에 주 경로 카드의 `x`가 같다. 무작위 흐름은 `buildFlowModel`을 거쳐 만든다(R139의 범위 규칙과 R141의 레인 순서까지 함께 시험하기 위해서다). 하위 단계의 일부는 주인과 다른 레포에 둔다. 함께 쓰는 부분을 찾는 검사만은 0이 아니라 200개 가운데 5개 이하를 기대한다(남는 위험. 계획 중 시험에서 0~3개).
- [ ] R163 테스트: 전체가 70% 이상으로 들어오는 크기, 안 들어오는 크기(에러 카드가 화면 안, 왼쪽 끝이 24px 이하), 320×265처럼 아주 좁은 크기에서도 `startViewport` 뒤에 `revealViewport`를 적용하면 에러 카드가 왼쪽 24px, 오른쪽 64px 여백 안이다(폭 320, 360, 420, 520, 576, 960, 1440px). `revealViewport`는 안에 있으면 `null`, 네 방향 각각 필요한 만큼만 옮기고, 카드가 화면보다 넓으면 왼쪽을 맞춘다.
- [ ] 참조 구현을 옮기고 커밋한다.

### Task 4: 근거로 댄 줄의 저장과 세션 보기 API

**Files:**
- Create: `src/server/flow/sessionView.ts`
- Modify: `src/server/http/flowRoutes.ts`, `src/server/verify/links.ts`, `src/server/verify/verifier.ts`, `src/server/verify/types.ts`, `src/server/store/migrations.ts`, `src/server/store/mapStore.ts`
- Test: `test/server/flow/sessionView.test.ts`, `test/server/http/flowRoutes.test.ts`, `test/server/verify/links.test.ts`(`claimedEvidence`), `test/server/verify/verifier.test.ts`, `test/server/store/mapStore.test.ts`, `test/shared/flowVerdicts.test.ts`(`claimed` 칸), `test/server/store.test.ts`(스키마 버전 5)

**Interfaces:** Consumes `loadFlowGraph`, `getAnalysisRun`, `mapFileEditToRepo`. Produces `buildSessionView(flow: FlowGraph, snapshot: SessionRead | null, repos: RepoCodeState[]): SessionViewResponse`(순수 함수)와 `GET /api/flows/:flowId/session-view`.

- [ ] R172 테스트: 확인된 연결, 줄이 출발 코드 밖이라 실패한 연결, 다른 파일을 대서 실패한 연결은 `claimed`가 있고, `contain`, 근거가 빈 호출, 사본 밖 경로를 댄 연결은 `null`이다. 저장하고 읽어도 같다. 버전 4의 데이터베이스를 올리면 옛 관찰의 `claimed`가 `null`이다. `verifyLink`의 기존 테스트는 고치지 않고 통과한다. `VerifiedLink`나 `FlowGraphLink`를 손으로 만드는 테스트에는 `claimed` 칸만 더한다. 여기까지 먼저 커밋한다.
- [ ] R134 테스트: 대응된 작업, 증상 작업, 원인 작업만 순번 순서로 나온다. 다른 흐름에만 걸리는 수정은 없다. 원인이 가리키는 수정은 작업이 겹치지 않아도 있다. 사본 밖 파일의 수정은 빠지고 `unmappedEdits`가 1이다. `index`가 스냅숏의 자리 번호다. 스냅숏이 `null`이면 빈 응답이다. `noDiff`의 세 값, 빈 `hunks`. 1,200줄짜리 새 파일은 1,000줄과 `omittedLines: 200`이고, 뒤쪽 부분에 원인 줄이 있으면 그 부분이 먼저 담긴다. 1,200줄짜리 한 부분의 1,100번째 줄이 원인이면 그 줄이 담기고 줄 번호가 맞는다. 500자를 넘는 줄은 잘리고 `cutLines: true`다. `otherActivities`의 수.
- [ ] R135 테스트: 응답을 `JSON.stringify`한 글자에 스냅숏의 `input`에만 있는 표식, `toolUseId`, 서브에이전트의 `agentId`와 `description` 표식, 파일 내용 표식, 수정의 절대 경로가 없다.
- [ ] 경로 테스트: 쿠키 없음 401, 없는 흐름과 숫자가 아닌 id 404 `flow_not_found`.
- [ ] 구현하고 커밋한다.

### Task 5: 코드 조각 API

**Files:**
- Create: `src/server/flow/copies.ts`, `src/server/flow/snippet.ts`
- Modify: `src/server/http/flowRoutes.ts`(사본 고르는 부분을 `chooseCopies`로 옮김), `src/server/git/git.ts`, `src/server/verify/codeReader.ts`(`readBlob`을 export하고 `blobSha1OfBytes(bytes: Buffer): string`을 더함), `src/server/store/analysisStore.ts`(`loadRunCopies`), `src/server/serve.ts`(`flows: { db, log, env: opts.env }`)
- Test: `test/server/flow/snippet.test.ts`, `test/server/git/git.test.ts`(있으면 더하고 없으면 만든다), `test/server/http/flowRoutes.test.ts`(`flows`에 `env`를 더함)

**Interfaces:**
- `loadRunCopies(db, runId: string): { workspaceId: number; repos: RepoCodeState[] } | null`(`workspace_id`와 `code_state_json`만 읽는다. 세션 스냅숏을 파싱하지 않는다)
- `chooseCopies(db, run: { workspaceId: number; repos: RepoCodeState[] }, repoKeys: Iterable<string>): Promise<Map<string, { root: string; isDefault: boolean } | null>>`
- `readGitBlob(cwd: string, sha1: string, opts: { env: NodeJS.ProcessEnv; timeoutMs?: number }): Promise<Buffer | null>`
- `readSnippet(args: { copyRoot: string; baseCopyPath: string | null; file: FileStateRow; from: number; to: number; env: NodeJS.ProcessEnv }): Promise<CodeSnippetResponse>`

- [ ] 먼저 `chooseCopies`만 빼고 기존 코드 상태 테스트가 그대로 통과하는지 확인한 뒤 커밋한다.
- [ ] R138 테스트(`readGitBlob`): 커밋한 내용을 해시로 읽는다, 없는 해시와 커밋하지 않은 내용의 해시는 `null`, 트리나 커밋의 해시는 `null`, 8MiB를 넘으면 `null`, 16진수 40자가 아니면 git을 부르지 않고 `null`. 부분 클론(`git clone --filter=blob:none file://…`)에 없는 해시는 `null`이고, 부른 뒤에도 그 객체가 클론에 없다(`git cat-file -e`를 전송 금지로 불러 확인). 이 테스트는 `GIT_NO_LAZY_FETCH`를 뺀 환경에서도 통과해야 한다.
- [ ] R137 테스트: ① 파일이 그대로면 `analyzed`, ② 커밋한 뒤 파일을 바꾸면 `analyzed`이고 옛 내용, 파일을 지워도 옛 내용, 고른 사본에 없고 `baseCopyPath`에 있으면 그 내용, ③ 커밋하지 않은 내용을 다시 바꾸면 `current`, ④ 파일도 git 내용도 없으면 `missing`, 저장된 해시가 `null`이면 `current`.
- [ ] R136 테스트: 흐름에 없는 경로(사본 안에 실제로 있는 파일)는 404 `file_not_in_flow`, `../` 경로 404, 흐름의 파일이 나중에 사본 밖을 가리키는 심볼릭 링크로 바뀌면 바깥 내용이 응답에 없음, 범위 400줄 초과·0·거꾸로·숫자 아님과 같은 인자가 두 번 온 요청은 400 `invalid_range`, 등록이 지워진 레포는 `repo_missing`.
- [ ] R138 테스트: NUL 바이트 파일과 8MiB 초과 파일은 `too_large_or_binary`, 500자를 넘는 줄은 잘리고 `cutLines: true`, CRLF의 CR 제거, `from`이 끝보다 크면 빈 `lines`.
- [ ] 구현하고 커밋한다.

### Task 6: 예제 실행 도우미와 데모 서버

**Files:**
- Create: `test/helpers/shopRun.ts`(`verifyShop.test.ts`의 `shopFlow`, `runShop`을 옮김), `test/helpers/bigFlow.ts`, `scripts/demo.mjs`, `scripts/demo/main.ts`
- Modify: `test/integration/verifyShop.test.ts`(옮긴 도우미를 씀, 단언은 그대로), `package.json`(`"demo": "node scripts/demo.mjs"`), `tsconfig.json`(`include`에 `scripts/demo`), `.gitignore`(`test/.demo/`)
- Test: `test/integration/flowScreenApi.test.ts`

**Interfaces:**
- `runAnalysis(args: { t: TestHome; workspaceDir: string; sessionId: string; flows: unknown[]; batchActivities: NonNullable<FakeScenario["batchActivities"]>; webDir?: string }): Promise<AnalysisRun>`: 가짜 `claude`를 놓고, 서버를 띄우고, 작업 폴더를 등록하고, 한 번 분석한다. 지금 `runShop`의 뒤쪽 절반이다. `AnalysisRun`은 `{ server, workspaceId, sessionId, runId, analysis, list, graph, flowId, get, call, analyzeAgain, openUrl, stop }`이다. `analyzeAgain(): Promise<{ runId: string; flowId: number }>`는 같은 세션을 `confirm: true`로 다시 분석하고, `openUrl(flowId: number): Promise<string>`는 열기 주소 끝에 `#/flows/<id>`를 붙인다. `/open`은 늘 `/`로 보내지만 브라우저가 해시를 이어받는다(헤드리스 Chrome에서 확인).
- `runShop(opts: { payBoundaryLine?; fix?: boolean; worktree?: boolean; webDir?: string; extend?: (parts: ShopParts) => void }): Promise<ShopRun>`: 예제 레포, 세션, 흐름을 만들어 `runAnalysis`를 부른다. `ShopParts`는 `{ shop: { web; api; worker }; session: SessionBuilder; flow: ReturnType<typeof shopFlow>; batch: NonNullable<FakeScenario["batchActivities"]> }`이고, `extend`는 기본 값을 모두 만든 뒤 세션 파일을 쓰기 전에 이 값들을 고친다. `ShopRun`은 `AnalysisRun`에 `shop`과 `causeBeforeLine`을 더한 것이다. 인자가 없으면 지금과 결과가 같다.
  - `fix: false`는 워커 사본을 고치지 않은 채 두어 `current_fallback`으로 분석하게 한다.
  - `worktree: true`는 워커 레포 안의 `.claude/worktrees/fix`에 브랜치 `fix`의 worktree를 만들어 세션을 거기서 돌린다. 레포 옆에 짧은 이름으로 만들면 그 worktree가 기본 사본으로 뽑혀, 지운 뒤에 `repo_missing`이 된다(계획 리뷰에서 실행해 확인).
  - `extend`로 더하는 작업에는 시각을 꼭 적는다. 적지 않으면 순번이 섞여 「일치」가 「추정」으로 바뀐다.
- 도우미는 vitest의 `expect`를 쓰지 않고 실패하면 `Error`를 던진다(데모에서도 부르기 때문이다). 중간에 실패해도 띄운 서버와 임시 폴더를 정리한다. `webDir`이 없으면 지금처럼 화면 없이 띄운다.
- `runBig(opts: { steps: number; webDir?: string }): Promise<AnalysisRun>`(`bigFlow.ts`): `makeGitRepo`로 함수 이름과 호출 줄이 실제로 있는 레포 세 개를 만들고, 첫 레포를 작업 위치로 하는 `SessionBuilder` 세션(읽기 작업 여섯 개와 수정 하나), 그 작업들의 `batchActivities`, 흐름 하나를 만들어 `runAnalysis`를 부른다.
- `scripts/demo.mjs`는 esbuild 묶음을 `test/.demo/main.mjs`에, 화면 빌드(`buildWeb`)를 `test/.demo/web`에 쓴다. 테스트 도우미가 예제와 가짜 `claude`를 `import.meta.url`에서 두 단계 위와 한 단계 위로 찾으므로, 묶음이 `test/` 바로 아래 폴더에 있어야 한다. `scripts/crosscheck.mjs`처럼 `node_modules/.cache`에 두면 `ENOENT`가 난다(계획 리뷰에서 찾고, 이 자리에서는 되는 것을 시험으로 확인).
- `pnpm demo [normal|gaps|fallback|big]`: 임시 HOME에서 가짜 `claude`로 분석까지 마친 서버를 띄우고, 흐름 화면을 여는 주소를 출력한다. Ctrl+C로 멈추고 임시 폴더를 지운다.

- [ ] `runShop`을 옮기고 기존 통합 테스트가 그대로 통과하는지 확인한 뒤 커밋한다.
- [ ] 데모마다 아래 상태가 흐름, 코드 상태, 세션 보기 API의 응답에 있는지 통합 테스트로 확인한다(화면은 아직 없다). 작업 8~12의 브라우저 확인이 이 상태에 기댄다. 앞의 세 데모는 계획 리뷰에서 실제로 만들어 보았다.
  - `normal`: 모든 단계에 입력·출력 값, 하위 단계에 대응한 작업, 「추정」 작업 하나, 실패한 작업 하나, 단계 없는 작업 하나, 에러 단계가 아닌 단계를 가리키는 원인 하나. 모두 `extend`로 더한다.
  - `gaps`: 결제 쪽 경계 연결이 확인 안 됨(근거 줄이 앞 단계의 코드 밖), 떨어진 단계 하나(`extend`), 분석 뒤에 API 레포에서 바꾼 파일 하나(커밋한 것)와 지운 파일 하나, 세션이 일한 worktree를 분석 뒤에 지워 「기본 사본과 비교함」(`worktree: true`).
  - `fallback`: 세션의 수정이 사본에 없다(`fix: false`). `analyzeAgain`으로 두 번 분석해 앞의 흐름이 `superseded`다. 여는 주소는 앞의 흐름이다(띠와 최신 흐름 링크를 함께 본다).
  - `big`: 단계 100개, 묶음 4개 이상, 레포 3개.
- [ ] R134~R138 통합 테스트: `runShop()`의 흐름에서 세션 보기에 작업 3개와 수정 1개(원인 줄이 든 부분 포함)가 있고, 에러 단계의 코드 조각이 `analyzed`이며 `=== 'approved'` 줄을 담는다.
- [ ] 데모를 실제로 띄워 주소가 열리는지 확인하고 커밋한다. 데모는 출력에 열기 토큰이 든 주소를 적으므로 그 출력을 문서나 커밋에 넣지 않는다.

### Task 7: 화면 주소, 데이터 읽기, 최근 흐름

**Files:**
- Create: `src/web/route.ts`, `src/web/HomePage.tsx`(지금 `App.tsx`의 본문을 옮김), `src/web/RecentFlows.tsx`, `src/web/flow/data.ts`, `src/web/flow/FlowScreen.tsx`(읽기 상태와 제목만)
- Modify: `src/web/App.tsx`, `src/web/api.ts`, `src/web/app.css`(색을 토큰으로)
- Test: `test/web/route.test.ts`, `test/web/data.test.ts`, `test/web/recentFlows.test.tsx`

**Interfaces:**
- `parseRoute(hash: string): Route`
- `getJson<T>(path: string, signal?: AbortSignal): Promise<{ kind: "ok"; value: T } | { kind: "no_session" } | { kind: "not_found" } | { kind: "error" }>`
- `loadRecentFlows(get: typeof getJson): Promise<RecentFlow[] | "error" | "no_session">`(`RecentFlow = { flowId; title; workspaceName; finishedAt; confirmedSteps; countedSteps }`)
- `loadLatestFlows(get: typeof getJson, run: { workspaceId: number; sessionId: string }): Promise<FlowListItem[] | null>`(`latest`인 흐름만. 실패하면 `null`)

- [ ] R129 테스트: `""`, `#/`, `#/flows/12`, `#/flows/0`, `#/flows/abc`, `#/flows/12/x`, `#other`.
- [ ] R130 테스트: 401, 404, 500, 네트워크 실패, 취소된 요청. `code-status` 실패가 흐름 읽기를 실패로 만들지 않는다.
- [ ] R132 테스트: `superseded` 흐름일 때만 최신 흐름을 읽고, 대체된 흐름을 빼며, 실행 정보를 못 읽었거나 요청이 실패하면 `null`이다.
- [ ] R131 테스트: `verified`가 아닌 실행과 `superseded` 흐름을 빼고, 작업 폴더 두 개의 실행이 섞여 최근 순서로 나오며, 실행 12개 가운데 10개만 읽는다. 작업 폴더가 없을 때와 흐름이 없을 때의 문구.
- [ ] 구현하고 데모로 첫 화면 → 흐름 주소 → 뒤로 가기를 확인한 뒤 커밋한다.

### Task 8: 흐름도

**Files:**
- Create: `src/web/flow/FlowCanvas.tsx`, `src/web/flow/useCamera.ts`, `src/web/flow/StepCard.tsx`, `src/web/flow/FlowEdge.tsx`, `src/web/flow/icons.tsx`, `src/web/flow/flow.css`
- Modify: `src/web/flow/FlowScreen.tsx`
- Test: `test/web/stepCard.test.tsx`, `test/web/build.test.ts`(기존 단언이 React Flow가 든 묶음에서도 통과)

**Interfaces:** Consumes Task 2의 `FlowModel`, Task 3의 `layoutFlow`, `markPoint`, `childBox`, `startViewport`, `revealViewport`. Produces frontend-components §2의 `FlowCanvas`, `StepCard`, `WireMark`의 props와 훅 `useCamera`(`src/web/flow/useCamera.ts`).

- [ ] R148, R149, R151, R152, R162, R165 테스트(`renderToStaticMarkup`): 본 단계와 채운 단계의 클래스, 에러 글자, 「? 확인 안 됨」과 「? 떨어진 단계」, 번호 3개와 「+2」, 「코드 바뀜」 칩, 펼친 묶음의 하위 단계 버튼(에러, 본 단계와 채운 단계, 「코드 바뀜」 기호와 버튼 이름의 글), `aria-pressed`, `aria-expanded`, 카드와 「?」의 이름 문장. 이름에 `<`가 있으면 글자로 나온다.
- [ ] `FlowCanvas`를 만든다. 노드와 연결선 배열은 `useMemo`, `StepNode`는 `memo`, `nodeTypes`와 `edgeTypes`는 모듈 상수다. 연결선에는 `domAttributes: { "aria-hidden": true }`를 주고 배열을 확인된 선, 확인 안 된 선 순서로 둔다(R147). 노드에는 `aria-roledescription`을 지우는 `domAttributes`를 준다. 붙은 뒤 `role`을 `group`으로 바꾸고 출처 표시의 글자를 R168에 맞춘다.
- [ ] `useCamera`를 만든다: 처음 위치, 고른 것과 포커스를 받은 것 보이기, 토글 뒤 첫 카드 보이기, `ResizeObserver`, `prefers-reduced-motion`(R163, R167).
- [ ] **실제 마우스 입력으로** 카드, 하위 단계, 「?」를 눌러 선택되는지 확인한다. `element.click()`은 `pointer-events: none`을 지나치므로 쓰지 않고, 브라우저의 좌표 클릭(DevTools의 `Input.dispatchMouseEvent`)을 쓴다. 빈 곳과 카드 위에서 끌면 흐름도가 움직이는지도 본다.
- [ ] 겹친 선의 순서를 실제 화면에서 본다: 카드 `1:L1 2:L0 3:L0 4:L1`, 연결 `1>2 1>3 3>4`와 확인 안 된 `1>4`를 `FlowCanvas`에 넣으면 1과 4 사이에 점선이 보여야 한다. 계획 중에는 같은 좌표를 SVG로 그려서만 확인했다. 배열 순서로 되지 않으면 연결선의 `zIndex`로 정한다.
- [ ] 데모 `normal`과 `gaps`를 1440×900에서 띄워 목업 사진 1, 3의 카드, 레인, 연결선, 「?」와 비교하고(머리글, 타임라인, 패널은 작업 9~11에서 비교한다), 콘솔 메시지가 없는지 확인한 뒤 커밋한다.

### Task 9: 머리글, 범례, 타임라인

**Files:**
- Create: `src/web/flow/FlowHeader.tsx`, `src/web/flow/Legend.tsx`, `src/web/flow/Timeline.tsx`
- Modify: `src/web/flow/FlowScreen.tsx`, `src/web/flow/flow.css`
- Test: `test/web/flowHeader.test.tsx`, `test/web/timeline.test.tsx`

- [ ] R153, R132, R151 테스트: 비율 글자, 토글 두 개와 0일 때 없음, 떨어진 단계가 모두 보일 때는 버튼이 아니라 글, 「분석 경고 N개」와 펼친 글, `current_fallback` 띠, `superseded` 문장과 링크, 「기본 사본과 비교함」, 코드 상태 실패 문장.
- [ ] R152 테스트: 증상 항목, 번호, 「추정」, 「단계 없음」, 「실패」, 디버깅 경로가 없을 때, 작업이 없을 때, 세션 보기가 오기 전(시각 없음), 이어지지 않은 작업 수와 쓰지 않은 폴더의 수정 수.
- [ ] R155: `LegendContent`가 R148·R149·R151·R152의 표시를 모두 담는지 테스트한다.
- [ ] 구현하고 커밋한다.

### Task 10: 세부 패널

**Files:**
- Create: `src/web/flow/DetailPanel.tsx`, `StepPanel.tsx`, `WirePanel.tsx`, `ActivityPanel.tsx`, `CodeBlock.tsx`, `DiffView.tsx`
- Modify: `src/web/flow/flow.css`
- Test: `test/web/stepPanel.test.tsx`, `test/web/wirePanel.test.tsx`, `test/web/codeBlock.test.tsx`, `test/web/diffView.test.tsx`

**Interfaces:** `CodeBlock`은 읽기를 맡는 바깥 컴포넌트와 그리기만 하는 `CodeView(props: { snippet: CodeSnippetResponse; marks; tone })`로 나눈다. 테스트는 `CodeView`를 그린다.

- [ ] R157 테스트: 에러 단계의 절 순서, 없는 절이 빠짐, 묶음의 하위 단계 목록, 떨어진 단계의 문장, 원인이 다른 단계에 있을 때의 버튼, 원인 이름과 작업 번호, 「보내는 값」과 칩 아래의 문장, 「다른 진입 경로」로 나뉜 앞 단계, 「추정」이 붙은 작업 버튼, 코드 상태.
- [ ] R158 테스트: 확인 안 된 연결이 먼저, `evidence`가 있을 때, `claimed`만 있을 때(같은 흐름의 파일과 아닌 파일), 둘 다 없는 포함 연결과 호출 연결의 문장, 앞·다음 단계 버튼.
- [ ] R159 테스트: 서브에이전트 종류, 세션 보기가 없을 때의 문장.
- [ ] R160 테스트: 원인이 붙은 지운 줄, 줄을 더하기만 한 수정에서 원인이 붙은 문맥 줄, 80줄을 넘는 부분의 「N줄 더 보기」, 빠진 줄 수, 빈 diff의 문장, 접힌 「같은 파일의 다른 수정 N곳」, `noDiff` 세 문구, `shellMentionAfterLastEdit` 문구. 원인의 글: 확인된 수정 전 줄, `edit_not_found`와 `path_outside_copy`인 `unresolved`, 줄이 파일 밖이라 확인 안 된 상태 모양, 단계의 줄 범위 밖이나 다른 파일에 있는 상태 모양(강조 없이 글만).
- [ ] R161 테스트: `analyzed`의 강조, 코드가 바뀐 `analyzed`의 문장, `current`의 문장과 강조 없음, `unavailable` 네 문구, 잘린 줄 문구, `file_not_in_flow`의 문구, 요청하지 않는 세 이유, `<`가 글자로 나옴.
- [ ] 구현하고 커밋한다.

### Task 11: 조립

**Files:**
- Modify: `src/web/flow/FlowScreen.tsx`, `src/web/flow/FlowCanvas.tsx`, `src/web/flow/flow.css`
- Create: `src/web/flow/screenState.ts`
- Test: `test/web/screenState.test.ts`

**Interfaces:** `screenReducer(state: ScreenState, action: ScreenAction, model: FlowModel): ScreenState`(순수 함수, business-logic-model §3의 표).

- [ ] R139 테스트: 에러 단계나 원인이 붙은 단계가 다른 진입 경로나 떨어진 단계에 있으면 그 토글이 처음부터 켜져 있다.
- [ ] R156 테스트: 접힌 묶음의 하위 단계를 고르면 펼쳐짐, 숨긴 경로의 단계를 고르면 토글이 켜짐, 토글을 꺼서 고른 카드가 숨으면 선택이 지워짐, 단계 없는 작업은 작업 선택, Esc는 선택을 지움.
- [ ] R164: 닫을 때 포커스를 줄 키를 순수 함수 `focusKeyOnClose(opener: string | null, selection: Selection): string[]`로 정하고(앞에서부터 있는 것을 쓴다), 흐름도나 타임라인에서 연 경우, 패널 안에서 옮긴 경우, 하위 단계인 경우를 테스트한다. 「세션이 한 일로 건너뛰기」 버튼은 해시를 바꾸지 않고 타임라인 제목에 포커스를 준다. 키는 `card:<id>`, `child:<id>`, `wire:<id>`, `activity:<seq>`, `symptom`이다.
- [ ] R166: 컨테이너 질의로 960px에서 패널 자리를 바꾼다. 안쪽 격자는 `minmax(0, 1fr)`이다.
- [ ] 데모에서 키보드만으로 에러 단계 열기 → 앞 단계 → 연결 → 닫기를 해 보고 커밋한다.

### Task 12: 브라우저 확인, 리뷰, 측정, 문서 반영

**Files:**
- Modify: `docs/waypoint/domain-model.md`(편차 2, 5, 7: §5.6의 이유 문구), `docs/waypoint/architecture.md`(편차 1과 4: §4.4의 6, §8의 배치, §10의 버전 표), `README.md`(데모 명령이 개발 문서에 있다면 그 자리), 스테이지 문서의 「확인 결과」
- 고칠 것이 나오면 해당 화면 파일과 테스트

- [ ] 데모 `normal`, `gaps`, `fallback`을 1440×900, 960×800, 520×820, 320×700에서 라이트와 다크로 열어 R163~R167을 확인한다. 320px에서 가로 스크롤이 없고 에러 카드가 확대 버튼에 가리지 않는지, 200% 확대에서 잘리는 것이 없는지 본다.
- [ ] 키보드로 끝까지 가며 매번 포커스한 요소가 흐름도 안에 있는지 잰다. 빠르게 여러 번 누르는 경우도 본다(R163).
- [ ] 접근성 트리에서 이름과 역할을 읽어 영어 이름이 없는지 확인한다(R165).
- [ ] 색 대비를 토큰 쌍으로 계산한다(R167).
- [ ] 반응 시간: 임시 프로필의 헤드리스 Chrome에서 데모 `big`을 열고, 카드 10개 선택과 모든 묶음 펼치기를 두 번의 `requestAnimationFrame` 뒤까지 잰다. 앱에 든 브라우저는 프레임이 늦어 쓰지 않는다. 가장 큰 값이 100ms 아래여야 한다(R169).
- [ ] 콘솔에 메시지가 없고 네트워크 요청이 모두 자기 서버인지 확인한다(R133, R170).
- [ ] `better-interface`로 화면 전체를 리뷰한다. HIGH는 모두 고치고 나머지는 처리와 이유를 스테이지 문서에 적는다.
- [ ] 설계 문서를 고치고 `sh scripts/check`, `git log --merges origin/main..HEAD`(비어 있음)를 확인한 뒤 커밋한다.
