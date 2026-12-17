---
artifact: business-logic-model
build-spec: 2-4-verifier-and-map
status: IMPLEMENTED
updated: 2026-12-16
---

# Business Logic Model: 2-4 Verifier and Map

> 타입은 [domain-entities.md](domain-entities.md), 규칙은 [business-rules.md](business-rules.md)에 있다.

## 1. 주요 워크플로

### W1. 실행기의 검증 단계 (`AnalysisRunner.pipeline` 끝, R124)

1. (2-3) 흐름 호출, 작업 묶음 호출, `mergeAnalysisResults`까지 끝난다.
2. `signal.aborted`면 취소한다.
3. 상태를 `verifying`으로 바꾼다(`updateAnalysisPhase`).
4. `deps.beforeVerify?.()`를 부른다(테스트 훅, 운영에서는 없음).
5. `verifyRun({ output, session, repos, signal })`가 `VerifiedRun`을 만든다. `verifyRun`은 먼저 `sanitizeFlows`(R108~R110)로 경로·순번·중복·모양을 정리하고(경로 문제는 표시만 하고 지우지 않는다, 판정 단계에서 `path_outside_copy`), 그 결과(`pathIssues`, `rejectedEntries`, 경고)와 자기가 만든 `CodeReader`로 W2를 진행한다. 판정 사이마다 `signal.aborted`를 본다. 노드와 연결을 하나 판정할 때마다 이벤트 루프에 한 번 양보해서(`setImmediate`) 판정 중에도 취소 요청이 들어올 수 있게 한다. 찾기용 줄(모듈을 가져오는 줄을 가린 것)은 파일마다 한 번만 만든다.
6. `pipeline`은 `{ kind: "completed", sessionSnapshot, output, verified }`를 돌려준다. 임시 worktree는 아직 남아 있다.
7. `execute`가 정리(프로세스 그룹, 임시 worktree, 실행 폴더)를 한다. 취소가 먼저 왔으면 `cancelled`를 쓰고 끝낸다(2-3 동작).
8. 마지막 쓰기에서 `saveVerifiedRun`을 부른다. 이 함수가 한 트랜잭션 안에서 지도·흐름 표와 `completed` 칸(2-3 `completeAnalysisRun`과 같은 칸, `verified = 1`, 경고 덧붙임)을 모두 쓴다(R122, R123). 테스트는 `deps.saveVerifiedRun`을 바꿔 실패를 일으킨다.
9. 저장이 실패하면 트랜잭션을 되돌리고 2-3의 마지막 쓰기 재시도대로 `failed(process_exit)`를 쓴다.

### W2. 검증 (`verifyRun`)

1. **노드:** 모든 흐름의 노드 단계에서 노드 키를 만들고(R107), 키마다 처음 나온 단계로 `verifyNode`(R115, R116)를 한 번 부른다. 같은 키의 다른 위치는 경고에 더한다(R122).
2. **연결:** 흐름 연결마다 (출발 키, 도착 키, 종류)로 묶어 처음 나온 것으로 `verifyLink`(R117, R118)를 한 번 부른다. 노드 판정 결과와 `registrationEnd`를 입력으로 쓴다.
3. **작업:** `verifyActivities`(R120)로 대상 확인과 대응 판정을 한다.
4. **진입 경로:** 흐름마다 `verifyEntries`(R119)로 근거 판정과 역할을 정한다. `session_activity`는 3의 결과를 쓴다.
5. **원인 줄:** 흐름마다 `verifyCauses`(R121).
6. **파일 상태:** `CodeReader`가 읽은 모든 파일(경로 검사를 통과한 것)을 `fileStates`로 내놓는다(R112).

### W3. 지도 저장 (`saveVerifiedRun`, 한 트랜잭션)

1. 같은 작업 폴더·세션의 `latest` 흐름을 `superseded`로 바꾼다(R123).
2. 노드를 키로 찾아 넣거나 바꾸고(R123), 관찰을 넣는다.
3. 연결을 찾아 넣고, 관찰을 넣는다.
4. 흐름마다 `flows`, `flow_steps`(먼저 모두 넣은 뒤 `owner_step_id`·`group_step_id`를 ref로 채운다), `flow_links`, `flow_entries`, `debug_paths`, `debug_causes`, `activity_mappings`를 넣는다.
5. `run_activities`, `file_states`를 넣는다.
6. `analysis_runs`를 `completed`, `verified = 1`로 바꾸고 출력·스냅숏·시간을 쓰고, 검사·검증 경고를 `warnings_json`에 덧붙인다.

### W4. 흐름 읽기 (`GET /api/flows/:flowId`, R125)

1. `flows`와 실행 행을 읽는다. 없으면 404.
2. `flow_steps`와 그 노드·관찰(`run_id` = 흐름의 실행), `flow_links`와 그 지도 연결·관찰, `flow_entries`, `debug_*`, `activity_mappings` + `run_activities`를 읽는다. 질의는 흐름 id나 실행 id로 걸러 상수 번이다.
3. `sessionSeen`은 그 단계에 `match` 대응이 있으면 참이다(§6.3).
4. `computeStepVerdicts(flow)`를 같이 담아 보낸다.

### W5. 코드 상태 (`GET /api/flows/:flowId/code-status`, R126)

1. 흐름이 쓴 파일 집합을 모은다: 단계 노드 파일, 연결 근거 파일, 상태 모양 원인 줄 파일.
2. 그 파일들의 `file_states` 행을 읽는다.
3. 레포마다 비교할 사본을 정한다: 실행 코드 상태의 `copyPath`가 임시 worktree가 아니고 아직 있으면 그 사본, 아니면 등록된 레포의 기본 사본(`comparedWithDefault = true`).
4. 파일마다 `resolveInCopy`를 거쳐 지금 내용의 blob 해시를 스트림으로 계산해 비교한다.

## 2. 알고리즘

### 2.1 등록 문장 찾기 (R115)

```text
end = lineStart
for i in lineStart .. min(lineEnd, lineStart + 4):
  end = i
  if line[i] contains "=>" or "function" or rtrim(line[i]) ends with "{" or ");": break
  if line[i + 1] starts with the same "<variable>." as line[lineStart]: break
registration = lines[lineStart .. end]; registrationEnd = end
```

한 줄짜리 `router.post('/:id/pay', requireUser, rateLimit, async (req, res) => {`는 그 줄 하나가 등록 문장이다. `router.post<{ id: string }>(`처럼 중간에 `{`가 있어도 줄 끝이 아니면 문장이 이어진다. 워커 액션 표의 `paymentRequested: handlePaymentRequested,`처럼 범위가 한 줄이면 그 줄이 등록 문장이다.

### 2.2 허용 범위 찾기 (R117)

```text
candidates = [claimed, claimed-1, claimed+1, claimed-2, claimed+2] ∩ [1, lineCount]
placed = candidates.filter(placeCondition)          // 연결 종류 표의 자리 조건
if placed is empty: return { fail: placeFailCode }
for j in placed:
  text = (j inside registration and kind is filter-register) ? registration text : line[j]
  if every needle matches text (R113): return { line: j }
return { fail: "string_missing" }
```

### 2.3 진입 경로에서만 도달하는 단계 (R119)

진입 단계마다 흐름 연결을 정방향으로 너비 우선 탐색해 도달 집합을 구한다. 진입 경로 e의 고유 집합은 `reach(e) − ⋃ reach(e′) (e′ ≠ e)`다. 하위 단계는 주인 단계에서 오는 등록 연결로 도달한다(R110이 다른 연결을 지운다).

### 2.4 단계 판정 (R127)

```text
scopeOf(entries) = BFS from entries over flow links
  + 범위 안 주인의 묶음 단계와 그 묶음의 하위 단계 전부(연결이 없어도)
mainScope = main ? scopeOf([main]) : all steps
verdictIn(scope, entrySet):
  for step in scope (node steps):
    v[step] = entrySet has step ? node verdict
            : node verdict && exists link (from in scope) -> step with link verdict confirmed
  for group step whose owner in scope:
    kids = children of group in scope
    v[group] = kids nonempty && all v[kid]
result = verdictIn(mainScope, main ? {main} : all entries); scope = main ? "main" : "all"
if entryStepId given:
  other = verdictIn(scopeOf([entryStepId]), {entryStepId})
  for step in other: if step in mainScope: other[step] = result[step]
  result = other; scope = "entry"
counted = steps in scope except group steps; confirmed = counted with v = true
```

## 3. 상태 전이 (`AnalysisRun`)

```text
queued → reading_session → preparing_code → analyzing → verifying → completed
                                                     ↘          ↘
                                        failed / cancelled (어느 진행 상태에서든)
```

- `verifying`에서 취소: `cancelled`, 지도에 아무것도 없음.
- `verifying`에서 서버가 죽음: 다음 시작 때 `failed`(`server_restart`). `UNFINISHED` 조건이 이미 `verifying`을 포함하므로 복구 코드는 바뀌지 않는다.

## 4. 통합 지점

| 지점 | 2-4가 쓰는 것 | 2-4가 바꾸는 것 |
|---|---|---|
| 2-3 `runner.ts` | `pipeline`의 합친 출력(`MergedAnalysisOutput`), `PreparedCode.repoCopies`(`RepoCopy[]`), 정리 순서, 마지막 쓰기 재시도 | `verifying` 단계, 테스트 훅(`beforeVerify`, `saveVerifiedRun`), 마지막 쓰기에서 저장 |
| 2-3 `analysisStore.ts` | `completeAnalysisRun` 칸, `SUMMARY_COLUMNS`, `listAnalysisRunSummaries` | `verified` 칸 |
| 2-3 `analysisRoutes.ts` | `toSummary` | `verified` 칸 |
| 2-3 `inputs.ts` | 파일 수정 → (레포 키, 레포 상대 경로) 계산 | 원인 줄 판정이 같은 함수를 쓰도록 꺼낸다 |
| 2-3 `prompts.ts` | 흐름 프롬프트 | R106 문장, `ANALYZER_VERSION` |
| 2-2 `realPathWithMissingTail`, `realPathOrSelf` | 경로 검사(R108) | 없음 |
| 2-1 HTTP 보안 | 쿠키·Host 검사 | 새 라우트 등록 |
| 2-5 화면 | | `FlowGraph`, `computeStepVerdicts`, `CodeStatusResponse`를 넘긴다 |
