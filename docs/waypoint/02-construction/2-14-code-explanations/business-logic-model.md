# Business Logic Model: 2-14 Code Explanations

> [인덱스](index.md), [규칙](business-rules.md), [데이터](domain-entities.md).

## §1. 한 번에 하나만 실행하는 자리 (`jobSlot.ts`)

`AnalysisRunner`의 `active`, `starting`, `startWork`, `stopped`, `locked`를 그대로 옮긴다. 분석과 설명이 같은 `JobSlot`을 받는다.

```ts
class JobSlot {
  locked<T>(workspaceId: number | null, fn: () => Promise<T>): Promise<T | Refused>;  // 지금의 locked
  take(job: ActiveJob): boolean;     // 비어 있고 끄는 중이 아니면 차지한다. 동기
  release(job: ActiveJob): void;
  get active(): ActiveJob | null;
  busyWith(workspaceId: number): boolean;
  shutdown(): Promise<void>;         // 새 시작을 거절하고, 활성 작업이 없을 때까지 멈추고 기다린다
}
```

- `take`는 `starting`일 때도 차지할 수 있다. `locked` 안에서 부르기 때문이다. 자동 작업의 `take`는 `locked` 밖에서 부르지만, 분석이 자리를 비운 바로 그 순간이라 `starting`은 거짓이다.
- `shutdown`은 활성 작업이 바뀔 수 있으므로 되풀이해서 본다. 분석이 끝나는 순간에 서버를 끄면 `stopped`가 먼저 참이 되어 자동 작업의 `take`가 거절된다.
- `runner.cancel`은 `kind`가 `analysis`인 작업만, `explainer.stop`은 `explain`인 작업만 멈춘다(R477).

| 읽는 곳 | 설명을 쓰는 동안 |
|---|---|
| `GET /api/status`의 `activeRun` | `{ runId, workspaceId, sessionId, kind: "explain" }` |
| `GET /health`의 `busy` | 참. 새 버전의 서버가 이 서버를 갈아 치우지 않고, `stop`은 강제로만 끈다 |
| 새 분석, 이어서 하기, 설명 시작 | 409 `analysis_running`, `activeRunId` |
| 분석과 이어서 하기의 예상 | 막지 않는다 |
| 작업 폴더 삭제, 기본 사본 바꾸기 | 그 작업 폴더면 409 `analysis_running` |

## §2. 분석이 끝난 뒤 (R465)

`execute()`의 끝을 이렇게 바꾼다.

```
정리(R91, R92) → 끝난 행 쓰기 → slot.release(분석)
  → completed로 저장했으면 explainer.startAfter(runId)      // 동기: 대상 고르기, 작업 행 쓰기, slot.take
  → emit analysis(terminal) → emit status
```

- `startAfter`는 DB만 읽고 쓴다. 파일 해시, worktree, 호출은 그 뒤의 비동기 부분이 한다.
- `startAfter`의 오류는 잡아서 기록하고, 차지한 자리를 놓는다. 분석의 끝은 바뀌지 않는다.
- 대상이 없으면 작업 행도 만들지 않는다.
- `AnalysisRunner`는 `explainAfter?: (runId: string) => void`만 안다. `serve.ts`가 `explainer.startAfter`를 넘긴다. 넘기지 않은 러너는 지금과 똑같이 끝난다.

## §3. 작업 (`explainer.ts`)

```
start(flowId, expectedCalls)                       // 버튼
  slot.locked: 흐름과 분석을 읽는다 → 대상 고르기 → 파일 견주기 → 묶기
  묶음 0개 → nothing_to_explain / 묶음 > expectedCalls → confirmation_required + 새 예상
  작업 행(running) 쓰기 → slot.take → 비동기로 run()

run(job)
  1. 작업 폴더 확인, claude 찾기, 버전 확인(`checkStart`)                     실패 → failed(start_check_failed)
  2. 읽을 사본 고르기, 데이터 폴더와 겹치는지 확인. 임시 worktree로 분석한 레포는 worktree 만들기          안 됨 → 그 레포의 단계 건너뜀
  3. 파일마다 해시 견주기                                                    다름 → 건너뜀
  4. 묶기. 작업 행에 total_calls와 skipped 쓰기
  5. repos.json, flows.json 쓰기
  6. runBatches(동시 2개): steps-<k>.json 쓰기 → 부르기 → 호출 기록 → 확인 → 저장 → 알림
  7. 정리(R470) → 끝난 행 → 자리 비우기 → 알림
```

- 버튼으로 시작하면 1~4의 견주기를 시작 전에 한 번, `run()`에서 한 번 한다. 그 사이에 바뀐 파일은 건너뛴다. 호출이 늘어나는 일은 없다.
- 서버가 켜질 때 하는 정리(R387)가 끝나기 전이면 worktree를 만들기 전에 기다린다. 분석과 같다.
- 끝난 상태: 사용자가 멈춤 → `stopped`. 서버를 끔 → `stopped`(이유 코드는 비운다). 호출 실패 → `failed`와 코드. 나머지 → `done`. 건너뛴 단계나 답에 없던 단계가 있어도 `done`이다.
- 서버를 다시 켰을 때 바뀌는 행은 `stopped`이고 `failure_code`는 `server_restart`다(R471).

### 저장 한 번 (R467)

```
BEGIN
  단계마다 node_explanations에 넣기 (이미 있으면 그대로 둔다)
  함께 볼 코드의 파일마다 file_states에 넣기 (이미 있으면 그대로 둔다)
  explain_jobs.completed_calls + 1
COMMIT
```

동시에 도는 두 호출이 같은 새 파일을 서로 다른 내용으로 보았으면, 뒤에 저장하는 쪽이 저장 직전에 `file_states`를 다시 읽어 해시가 다른 항목을 뺀다(R460). 읽기와 쓰기가 같은 트랜잭션 안에 있다.

## §4. 고르기, 견주기, 묶기 (`pick.ts`)

```ts
codeSteps(db, runId, flowId: number | null): (CodeStep & { isDone })[]            // R451. explainStore. 레포, 경로, 시작 줄 순서
type StepSource = { root: string } | "same" | Exclude<ExplainSkip, "file_changed">  // 레포마다: 견줄 폴더, 분석한 커밋이 그대로 있음, 읽지 못하는 이유
splitByFile(steps, sourceOf: ReadonlyMap<string, StepSource>): Promise<{ ready: CodeStep[]; skipped: SkippedStep[] }>   // R452
batchesOf(steps, { maxSteps: 6, maxLines: 500 }): CodeStep[][]                // R454. 순수
```

- 파일마다 `readNow`를 한 번만 부르고 한꺼번에 8개까지 읽는다(R126과 같다). 한꺼번에 읽는 함수 `mapLimited`는 `flowRoutes.ts`에서 꺼내 함께 쓴다.
- 줄 수는 `lineEnd - lineStart + 1`이다.
- 예상(R475)은 같은 세 함수를 쓴다. 임시 worktree로 분석한 레포는 worktree를 만드는 대신 `git cat-file -e <커밋>^{commit}`으로 커밋이 있는지만 보고, 파일은 바뀌지 않았다고 본다. 같은 커밋이면 내용이 같다.

## §5. 읽을 사본 (`copies.ts`)

```ts
copiesFor(db, run, { dataDir, env, signal, temp }): Promise<{ repos: ReadableRepo[]; sources: Map<string, StepSource>; addDirs: string[] }>
sourcesNow(db, run, env): Promise<Map<string, StepSource>>       // 예상(R475). 폴더를 만들지 않는다
```

`temp`는 부르는 쪽이 준 배열이고, 임시 사본의 폴더를 만들기 전에 거기에 적는다. 만들다가 실패하거나 멈춰도 부르는 쪽이 지울 수 있다.

1. 작업 폴더에 등록된 레포를 모두 가져와 `chooseCopies`로 사본을 고른다. 분석 뒤에 등록한 레포도 들어간다.
2. 분석이 임시 worktree를 쓴 레포(`usedTempWorktree`)마다 `makeTempCopy(사본, 새 폴더, 커밋, env, signal)`를 부른다. 지금의 함수는 브랜치 이름을 받아 `refs/heads/`를 붙인다. 붙이는 일을 `prepareCode`로 옮기고, 이 함수는 커밋을 가리키는 값을 받는다. `null`이면 `removeTempCopy`로 남은 폴더를 지우고 기본 사본에서 한 번 더 만든다.
3. worktree를 만들지 못한 레포는 `chooseCopies`의 사본을 다른 단계가 찾아 읽는 데만 쓴다. 그 레포의 단계는 건너뛴다.
4. 데이터 폴더 검사는 `prepareCode`의 두 곳(작업 폴더, 임시 worktree가 아닌 사본)을 `assertApartFromData(paths, dataRoot)`로 꺼내 함께 쓴다.

## §6. 지시문 (`prompt.ts`)

`EXPLAINER_VERSION = "2.14.0-v2"`. 지시문은 지금의 것과 같이 영어로 쓴다. 읽기 규칙 네 줄(읽기 전용, 읽을 수 있는 곳, `repo` 칸, 답하는 법)은 `prompts.ts`에서 상수로 꺼내 함께 쓰고, 흐름과 작업 묶음의 지시문은 글자 하나 바뀌지 않는다(스냅숏 테스트).

지시문이 말하는 것:

| 부분 | 내용 |
|---|---|
| 읽는 사람 | 이 레포를 처음 보는 개발자. 문법은 알지만 이 서비스의 말은 모른다. 이 코드에만 있는 말은 풀어 쓴다 |
| 동작 | 결과를 **어떤 방법으로** 만드는지 쓴다. 계산이나 섞기, 고르기가 있으면 작은 값의 예로 보인다. 함수 이름을 문장으로 바꾼 것은 쓰지 않는다 |
| 줄 설명 | 읽는 사람이 멈출 줄에만 쓴다: 지역 변수가 무엇을 담고 어디에 쓰이는지, 조건이 왜 있는지, 계산의 뜻. 문법을 옮긴 글은 쓰지 않는다 |
| 함께 볼 코드 | R458의 세 가지를 찾고, 그 코드가 이 단계에 해 주는 일을 적는다: 무엇을 돌려주는지, 어떤 값을 저장하는지, 결과로 무엇을 하는지. 「여기서 부른다」처럼 화면에서 이미 보이는 말은 적지 않는다. 부르는 함수가 안에서 쓰는 코드는 뺀다 |
| 조건 | 어떤 조건에서만 맞는 말에는 그 조건을 함께 적는다. 적을 자리가 없으면 그 문장을 뺀다 |
| 왜 | 코드, 주석, 쓰는 곳에서 보이는 만큼만 쓴다. 이름만 보고 짐작했으면 「이름으로 보아」로 시작한다. 이 말도 글의 언어를 따른다 |
| 찾지 못한 것 | 무엇을 찾으려 했는지 쓴다. 찾아보지 않은 것은 쓰지 않는다 |
| 코드 이름 | 역따옴표 안에는 코드에 있는 이름을 글자 그대로 쓴다. 값의 예와 지어낸 말은 역따옴표로 감싸지 않는다. 긴 이름은 `…`로 줄일 수 있다 |
| 비우기 | 한두 줄짜리 단계처럼 더 할 말이 없으면 칸을 비운다. 그래도 `id`는 모두 답한다 |
| 같은 말 | 역할과 다음 단계의 이유는 이미 화면에 있다. 되풀이하지 않는다 |

예는 도서관 대출을 지어내 쓴다. `examples/shop`에도 실제 레포에도 없는 분야다.

- 좋은 동작: 「빌린 날에 대출 기간을 더하고, 그 날이 쉬는 날이면 다음 여는 날로 미룬다. 6월 1일에 14일을 빌렸고 15일이 쉬는 날이면 16일이 된다.」
- 나쁜 동작: 「반납일을 계산해서 돌려준다.」
- 좋은 줄 설명: 「`holdCounts`는 책마다 예약한 사람 수다. 아래에서 예약이 있는 책은 연장을 막는 데 쓴다.」
- 나쁜 줄 설명: 「`holdCounts`라는 Map을 만든다.」

## §7. 확인 (`check.ts`)

```ts
checkStep(step, answer, { repos, reader, known }): Promise<ExplainedStep | null>   // null: 단계의 파일이 바뀌었다(R459)
```

순서: 글 다듬기(R463의 공백과 제어 문자) → 함께 볼 코드의 위치(R460) → 함께 볼 코드의 글(길이, R461) → 동작과 줄 설명(줄, 길이, R461) → 찾지 못한 것(길이) → 개수(R463).

- **함께 볼 코드의 글은 자기 이름과 단계의 코드, 다른 함께 볼 코드의 이름을 말할 수 있다.** 그래서 위치를 통과한 항목을 모두 모은 다음 글을 확인한다. 글 때문에 빠진 항목은 되돌아가 다시 확인하지 않는다. 동작과 줄 설명은 마지막에 남은 항목으로만 확인한다.
- 이름의 마지막 조각은 이름 끝에 있는 글자, 숫자, `_`, `$`의 가장 긴 조각이다. 뒤의 괄호는 뗀다(`shuffle()` → `shuffle`). 조각이 없으면 이름 전체를 그 줄에서 찾는다.
- 코드에서 이름을 찾을 때 띄어쓰기는 하나로 줄여 견준다. 여러 줄에 걸친 이름은 찾지 못한 것으로 본다.
- 개수의 한도는 틀린 항목을 뺀 뒤에 본다. 틀린 항목이 자리를 차지해 맞는 항목이 밀려나지 않게 하기 위해서다. 함께 볼 코드의 개수는 동작과 줄 설명을 확인하기 전에 맞춘다. 화면에 없는 코드의 이름을 말하는 글이 남지 않게 하기 위해서다.
- 파일은 호출이 끝난 뒤에 읽고, 한 호출의 확인 안에서는 파일마다 한 번만 읽는다. 8MiB가 넘거나 글이 아닌 파일을 가리킨 항목은 버린다.

## §8. 예상 시간 (`callStore.ts`)

```ts
estimateExplainMs(db, { model, calls, concurrency }): { ms: number | null; fromBatches: boolean }
```

`averageCallMs("explain", model)`이 없으면 `averageCallMs("batch", model)`을 쓰고 `fromBatches`를 참으로 준다. 시간은 `ceil(calls / 2) × 평균`이다. 분석 시작 전의 예상 시간에는 설명을 넣지 않는다. 그때는 단계가 몇 개인지 모른다. 대신 문장으로 알린다(R485).

## §9. 화면이 설명을 읽는 흐름

```
openFlow: 흐름 → (옆에서) 실행, 코드 상태, 세션, 설명
알림 analysis(이 흐름의 runId) 또는 status 또는 스트림이 다시 열림 → 설명만 다시 읽기
```

- 다시 읽는 동안 앞의 설명을 지우지 않는다. 읽지 못하면 앞의 것을 그대로 두고, 처음부터 읽지 못했으면 머리글에 다른 부분과 같은 안내와 「다시 시도」를 둔다(R130).
- 늦게 온 답이 새 답을 덮지 않게 가장 나중에 보낸 요청의 답만 쓴다(`followPart`와 같다).
- `FlowScreen`은 `nodeKey → StepExplanation`을 만들어 `StepPanel`에만 넘긴다. `FlowCanvas`와 `buildFlowModel`은 받지 않는다(R489).

## §10. 테스트

| 파일 | 보는 것 |
|---|---|
| `test/shared/explainSchema.test.ts` | 받아들이기, 틀린 항목만 빼기, 글 다듬기, 글자 수(한글, 이모지) |
| `test/server/explain/pick.test.ts` | 대상, 같은 단계 한 번, 이미 쓴 단계, 묶음의 경계(6개, 500줄, 혼자 넘는 단계), 건너뜀 |
| `test/server/explain/check.test.ts` | R459~R463의 모든 줄: 범위 밖, 빈 줄, 없는 이름, `…`로 줄인 이름, 짝이 틀린 역따옴표, 레포 밖, 심볼릭 링크, 다른 줄, 이름의 조각이 다른 낱말의 일부, 이미 다른 해시로 저장된 파일, 한도를 넘은 글과 개수, 대소문자만 다른 경로와 사본 안의 링크, 여러 낱말로 된 이름과 긴 이름 |
| `test/server/explain/copies.test.ts` | 분석 뒤에 등록한 레포, 임시 worktree 다시 만들기, 없는 커밋, 데이터 폴더와 겹침, 실패한 사본의 뒷정리, 오너의 레포에 아무것도 쓰지 않음 |
| `test/server/explain/explainer.test.ts` | 가짜 `claude`로: 끝까지, 일부 실패, 한 번 더 부르기, 제한 시간, 멈춤과 이어서 하기, 호출 중에 바뀐 파일, 답에 없는 단계, 저장 실패, 끝난 행을 다시 쓰기, 실패·멈춤·서버 다시 시작 앞뒤로 분석과 흐름과 판정이 같음(R464) |
| `test/server/analysis/jobSlot.test.ts` | 분석에서 설명으로 넘어가는 사이에 온 시작 요청은 거절된다, 끄는 중에는 넘어가지 않는다, 취소가 서로를 멈추지 않는다 |
| `test/server/analysis/prompts.test.ts` | 흐름과 작업 묶음의 지시문이 그대로다 |
| `test/server/store/migrations.test.ts` | 버전 8의 DB를 올린 뒤 호출 기록의 수와 값, 모델 채우기, 두 색인 |
| `test/server/lifecycle/recovery.test.ts` | `running`인 작업의 표시와 프로세스 그룹, 다른 프로그램이 쓰는 pid는 끝내지 않음 |
| `test/integration/explainApi.test.ts` | R474~R478의 응답과 오류, 설명이 가리킨 파일만 새로 열림 |
| `test/web/flow/…` | 패널의 순서, 옛 설명 두 줄이 숨음, 고친 코드의 줄 설명, 흐름의 단계를 찾기, 머리글의 상태 표, 시작 확인의 상태, 설명이 와도 모델이 같은 객체임 |
| `test/web/progress/…`, `sessions/…`, `settings/…` | R485~R487의 문장 |

- `test/fixtures/fake-claude`에 설명 호출의 답을 더한다. 기본 답은 「모든 단계를 비움」이다.
- **「알림이 나갈 때 실행이 없다」를 보는 지금의 테스트:** 러너만 만드는 테스트(`analysisBench`)는 `explainAfter`를 넘기지 않으므로 단정을 바꾸지 않는다. 서버를 통째로 띄우는 테스트만 자동 작업이 생긴다. 이 테스트는 「분석이 끝났고, `activeRun`은 `null`이거나 `kind`가 `explain`이다」로 옮기고, 끝난 뒤의 상태를 보는 단정은 설명이 끝난 다음에 본다.
- 데모: `normal`에 설명을 넣고, 새 데모 `explained`는 한도까지 찬 긴 함수, 다른 레포의 코드, 찾지 못한 것, 설명이 없는 단계를 한 흐름에 담는다. 코드는 지어낸 것이다.

## §11. 실제 호출 (`scripts/explain/main.ts`, R491)

```
node scripts/explain.mjs --data <폴더> --flow <id> --max-calls <n>
node scripts/explain.mjs --data <폴더> --flow <id> --recheck          # 모델을 부르지 않는다
```

1. 오너의 DB를 `VACUUM INTO`로 새 데이터 폴더에 복사한다. 원본은 읽기 전용으로 연다. 예제는 데모 `outside`가 가짜 `claude`로 분석한 정산 흐름(단계 7개, 호출 2번)이다. 데모를 켜 둔 채 그 DB를 새 데이터 폴더에 복사하고, 사본에서 설명과 설명 작업의 행을 지운다. 지우지 않으면 가짜 답이 남아 실제 호출은 쓸 단계가 없다고 끝난다. 데모를 끄면 예제 레포도 지워지므로 호출이 끝날 때까지 켜 둔다.
2. 스크립트가 필요한 호출의 수를 보이고 `--max-calls`보다 많으면 끝낸다.
3. 시도 1번으로 돌리고 호출마다 결과와 시간을 적는다. 호출은 부르기 전에 `<데이터 폴더>/explain-raw/`에 파일로 적고, 끝나면 분석기의 답을 확인하기 전의 모양 그대로 더한다. 스크립트가 도중에 죽어도 부른 횟수가 남는다. 이 폴더는 레포 밖에 있고, 스테이지가 끝나면 지운다.
4. 버린 글을 이유별로 센다. 호출이 끝나면 스크립트가 남긴 답을 `--recheck`와 같은 방법으로 다시 확인하면서 이유를 적는다. 맞는 글이 확인 규칙 때문에 버려졌으면 `check.ts`를 고치고 `--recheck`로 다시 저장한다. R461은 실제 답을 본 적이 없는 규칙이라 이 확인이 필요하다. 모델은 값이나 경로, 예약어도 역따옴표로 감싸는 일이 잦다.
5. 그 데이터 폴더로 서버를 다른 포트에 띄워 오너가 읽는다.
6. 지시문을 고치면 `EXPLAINER_VERSION`을 올리고, 사본의 설명 행을 지운 뒤 다시 돌린다. 오너의 DB에는 손대지 않는다.

스테이지 문서에는 호출의 수, 시간, 버린 글의 수, 틀린 설명의 수만 적는다. 실제 글과 코드는 적지 않는다.
