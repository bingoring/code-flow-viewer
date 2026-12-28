---
artifact: business-logic-model
build-spec: 2-2-session-reader
status: DRAFT
updated: 2026-12-10
---

# Business Logic Model: 2-2 Session Reader

> 실행 순서와 알고리즘이다. 데이터 모양은 [domain-entities.md](domain-entities.md), 규칙은 [business-rules.md](business-rules.md)에 있다.

## 1. 주요 워크플로

### W1. 작업 폴더 등록 (`POST /api/workspaces`)

1. 본문을 Zod로 검사하고(R77) 경로를 R44대로 검사해 실제 경로 `root`를 얻는다.
2. 여기서부터 4번 전까지는 `await` 없는 한 동기 구간이다(R45). 기존 작업 폴더와 겹치는지 보고, 겹치면 409.
3. 트랜잭션 안에서 `workspaces`에 행을 넣고, `workspaces` 파일을 다시 쓰고(R47), `COMMIT`한다. 파일 쓰기가 실패하면 트랜잭션을 되돌리고 500.
4. 트랜잭션을 마친 뒤 레포 찾기(W2)를 돌린다. 찾기는 git 실패를 예외 없이 `skipped`로 처리한다. 찾기 결과를 저장하다 예외가 나면 등록은 남기고 500 `internal_error`를 돌려준다. 오너는 `POST /api/workspaces/:id/scan`으로 다시 찾을 수 있다.
5. 201 `{ workspace, scan }`.

### W2. 레포 찾기 (`scanWorkspace`, `WorkspaceRegistry.scan`)

1. 같은 작업 폴더의 찾기가 돌고 있으면 그 Promise를 함께 기다린다(R56).
2. 작업 폴더에서 너비 우선으로 폴더를 걷는다(R52, `fs.promises.readdir`). `.git`이 있는 폴더를 레포 후보로 모은다.
3. 후보마다 `rev-parse --show-toplevel`로 최상위를 확인하고(R53), 레포 키(R50, R51), 종류(`--git-dir`와 `--git-common-dir` 비교), 브랜치를 얻는다. 후보마다 `worktree list --porcelain`으로 연결된 worktree를 사본에 더하고, 더한 worktree도 종류와 브랜치를 얻는다.
4. 사본을 실제 경로로 중복 없이 모으고 키로 묶는다(R54). 레포마다 기본 사본을 고른다(R55). 이때 저장된 `defaultCopyBy: owner` 값을 먼저 읽어 둔다.
5. 한 트랜잭션으로 그 작업 폴더의 `repo_copies`, `repos`를 지우고 새로 넣고, `workspaces.scanned_at`을 고친다. 같은 트랜잭션에서 찾은 밖 사본을 `outside_copies`에 넣거나 `last_seen_at`을 고친다(지우지 않는다, R56).
6. `ScanResult`를 돌려준다.

git 호출 수는 레포 후보마다 5~7번이다(`rev-parse` 두세 번, `config --get`, `rev-list` 또는 생략, `symbolic-ref`, `worktree list`). 후보끼리는 차례로 부른다(오너의 세션과 git 부하를 겹치지 않게 한다).

### W3. 세션 목록 (`GET /api/workspaces/:id/sessions`)

1. 작업 폴더를 읽는다(없으면 404).
2. 이 작업 폴더의 레포마다 기본 사본에서 `git worktree list --porcelain`을 불러 새 밖 사본을 `outside_copies`에 더한다(R56, `refreshOutsideCopies`). 그다음 등록부에서 경로 주인 목록(`owners`, R63)을 만들고, 그 가운데 이 작업 폴더의 경로(`root`와 밖 사본)를 고른다.
3. `<HOME>/.claude/projects`에서 작업 폴더와 그 사본들의 후보 폴더를 고르고(R57), 그 안의 세션 파일을 모은다.
4. 파일마다 색인을 새로 고친다(R62, 아래 §2.2). 다른 새로 고침이 돌고 있으면 그것이 끝난 뒤에 한다.
5. 색인의 요약 가운데 시작 폴더(`cwds[0]`)의 주인이 이 작업 폴더인 것만 고르고(R63) 정렬해 돌려준다(R64).

### W4. 세션 하나 읽기 (`readSession(home, sessionFile)`)

2-2에서는 HTTP 경로를 두지 않고, 2-3이 분석을 시작할 때 서버 안에서 부른다. 테스트와 대조 검사 스크립트도 이 함수를 부른다.

1. 본 세션 파일을 처음부터 줄 단위로 읽는다(R58). 레코드마다 분류하고(R59) 요약 상태를 이어 가고(R61), 사용자 지시(R65), `tool_use` 블록, `tool_result` 블록, 백업 레코드(R69)를 모은다.
2. `<세션 id>/subagents/agent-*.jsonl`을 id 순서로 같은 방식으로 읽는다. 사용자 지시와 백업은 모으지 않는다. 서브에이전트 정보를 읽는다(R67).
3. 작업을 만든다(R66): 모든 `tool_use`를 순서대로 놓고 결과를 붙이고 지시 순번을 붙인다.
4. 파일 수정을 만든다(W5).
5. `SessionRead`를 돌려준다.

메모리에 남기는 것은 작업의 입력과 결과 표시, 지시, 백업 목록(내용은 필요할 때 읽는다)이다. 도구 결과의 글(`tool_result`의 내용)은 `Write`의 생성 판정(R70)에 쓰는 앞 40자만 남긴다. 수정 도구 결과의 `originalFile`은 합쳐 64MiB까지만 남긴다(R68). 작업의 입력(`Write`의 내용 포함)은 2-3이 쓰므로 그대로 남는다. 줄 하나의 상한(64MiB, R58)이 레코드 하나의 크기를 제한한다.

### W5. 파일 수정 만들기 (`buildFileEdits`)

1. 결과가 `ok`나 `missing`인 `Write`, `Edit`, `MultiEdit` 작업을 파일 경로별로 모은다(R68).
2. 파일마다 백업 버전 목록을 시각 순서로 둔다(R69).
3. `before`(R70), `after`(R71, 아래 §2.3), `shellMentionAfterLastEdit`(R72)를 계산한다.
4. 둘 다 알면 diff(R74)와 수정 뒤 줄 범위(R75)를 만든다. diff는 파일마다 2초, 세션 하나에 합쳐 5초까지이고, 파일 사이에서 `setImmediate`로 한 번 양보한다. 출처를 정한다(R73).

### W6. 대조 검사 (`pnpm crosscheck`)

`scripts/crosscheck.mjs`는 esbuild로 `scripts/crosscheck/main.ts`를 레포 안의 `node_modules/.cache/cfv-crosscheck/main.mjs`에 묶어 실행한다(서버 코드를 TypeScript 그대로 가져다 쓰기 위해서다). SDK는 묶지 않고(`external`), 묶음 파일이 레포의 `node_modules` 아래에 있으므로 SDK를 레포의 `node_modules`에서 찾는다.

- 인자: `--workspace <폴더>`(필수), `--limit <N>`(선택, 기본 20). 세션 기록이 수 GB여도 실행 시간은 고른 N개의 크기에 비례한다.
- 할 일:
  1. 임시 폴더를 데이터 폴더로 하는 등록부(임시 DB)에 `--workspace` 하나를 등록하고(W1, W2), 그 등록부의 경로 주인 목록과 후보 폴더(R57)로 실제 HOME의 세션 파일을 고른다. 파일의 수정 시각(mtime)이 늦은 순서로 `--limit`개만 `continueSummary`로 요약하고(색인은 쓰지 않는다), 주인(R63)이 이 작업 폴더인 세션만 비교한다. 그래서 비교하는 세션은 N개보다 적을 수 있다. 다른 작업 폴더가 등록되어 있지 않으므로, 앱과 달리 오너의 다른 작업 폴더 안에 있는 사본도 밖 사본으로 본다. 등록부는 앱의 `cfv.db`가 아니라 임시 폴더의 DB를 쓴다(오너의 앱 저장소를 건드리지 않는다).
  2. 세션마다 `readSession`을 부르고, SDK로 같은 세션을 읽는다: `getSessionInfo(id, { dir })`, `getSessionMessages(id, { dir })`, `listSubagents(id, { dir })`, `getSubagentMessages(id, agentId, { dir })`. `dir`은 세션의 첫 `cwd`다. 같은 이름의 세션 파일(`<id>.jsonl`)이 `<HOME>/.claude/projects` 아래 두 폴더 이상에 있으면 SDK가 어느 파일을 읽을지 알 수 없으므로, SDK와 비교하지 않고 「같은 id가 여러 폴더에 있음」으로 센다. 그 밖의 세션에서 `getSessionInfo`가 아무것도 돌려주지 않으면 네 함수를 `dir` 없이 다시 부른다. 프로젝트 폴더 이름이 `cwd`에서 만든 이름과 다를 수 있고, `dir`이 없으면 SDK가 모든 프로젝트 폴더에서 찾기 때문이다(구현 중 고침, 2026-12-11).
  3. 비교:
     - SDK 메시지의 `uuid`가 모두 우리가 읽은 본 세션 `user`·`assistant` 레코드의 `uuid` 가운데 있고 같은 순서인가(우리 쪽이 버린 갈래와 압축 이전 레코드까지 더 갖는 것은 정상이다). 다음 셋은 SDK와 우리가 다르게 읽는다고 이미 확인한 차이라서, 「알려진 차이」로 종류별로 세고 다름으로 세지 않는다. 판단은 그 파일의 레코드 모양으로만 하고, SDK의 순서 계산을 흉내 내지 않는다(구현 중 고침, 2026-12-11).
       - 대기열 메시지: 같은 파일에 있는 `queued_command` 첨부 레코드의 `attachment.source_uuid`(비어 있지 않은 문자열이 아니면 그 레코드의 `uuid`)와 같은 SDK 메시지. SDK는 이 첨부를 사용자 메시지로 바꿔 돌려주고, 우리는 R65 ②에 맞는 것만 지시로 센다. 비교하기 전에 SDK 목록에서 뺀다.
       - 압축 보존 재배치: SDK 목록에서 이웃한 두 메시지의 순서가 우리 파일 순서와 거꾸로인데, 둘 가운데 하나가 그 파일의 압축 경계(`compact_boundary`)가 보존한 메시지인 것. 보존한 메시지는 `compactMetadata.preservedMessages.uuids`, 그리고 파일 순서로 `preservedSegment.headUuid`부터 `tailUuid`까지의 레코드다. SDK는 보존한 메시지를 압축 경계 뒤에 다시 잇는다.
       - 병렬 도구 호출 순서: 순서가 거꾸로인 이웃한 두 메시지가 모두 도구 호출 레코드(`tool_use` 블록이 있는 `assistant` 레코드나 `tool_result` 블록이 있는 `user` 레코드)인 것. SDK가 이 순서를 왜 바꾸는지는 확인하지 못했다(로컬에서 본 19건이 모두 도구 호출 레코드 쌍이었고, 그 가운데에는 자기 부모 레코드보다 앞에 놓인 것도 있었다). 우리는 파일에 쓰인 순서를 쓴다.
       - 대기열 메시지를 뺀 SDK 메시지 가운데 우리 목록에 없는 것이 있거나, 위 둘로 설명되지 않는 거꾸로 된 순서가 있으면 다르다고 센다.
     - `listSubagents`의 id 집합과 우리가 찾은 서브에이전트 파일의 id 집합이 같은가.
     - 서브에이전트마다 SDK 메시지를 그 서브에이전트 파일의 레코드와 본 세션과 같은 방법(알려진 차이 포함)으로 비교한다.
     - `customTitle`이 있으면 우리 제목과 같은가. `createdAt`이 우리 `startedAt`과 1초 안인가. 1초 밖이어도, 최상위 `timestamp`를 가진 첫 레코드보다 앞에 있는 `file-history-snapshot` 레코드의 `snapshot.timestamp`와 1초 안이면 알려진 차이 「앞선 백업 기록의 시각」으로 센다. SDK는 파일 앞부분에서 처음 나오는 `timestamp` 글을 시작 시각으로 쓰기 때문이다(구현 중 고침, 2026-12-11).
     - SDK가 세션을 찾았는가. `getSessionInfo`가 아무것도 돌려주지 않거나, 우리 쪽 본 세션 `user`·`assistant` 레코드가 있는데 SDK 메시지가 0개면 「찾지 못함」으로 센다(구현 중 고침, 2026-12-11).
  4. 출력: 세션 수, 지시·작업·파일 수정 수의 합, 파일 수정 가운데 `after`를 아는 수와 모르는 수(이유별), 모르는 레코드 종류별 개수, 위 비교마다 다른 세션 수, SDK와 비교하지 않은 세션 수(같은 id가 여러 폴더에 있음), `dir` 없이 다시 찾은 세션 수, 알려진 차이의 종류별 개수. 세션 id는 앞 8자만 쓰고, 메시지 내용과 경로는 쓰지 않는다.
- 끝 코드: 비교가 하나라도 다르면 1, 아니면 0.

## 2. 알고리즘

### 2.1 후보 폴더 (R57)

```ts
const enc = (p: string) => p.replace(/[^A-Za-z0-9]/g, "-");
// prefixes = owners 가운데 이 작업 폴더의 경로(root와 밖 사본)
function isCandidate(dirName: string, prefixes: string[]): boolean {
  if (dirName.length > 200) return true;
  return prefixes.some((p) => dirName === enc(p) || dirName.startsWith(enc(p) + "-"));
}
```

`enc`는 Claude Code의 규칙을 흉내 내는 필요조건일 뿐이다. 후보 폴더의 세션이 정말 작업 폴더의 것인지는 시작 폴더(`cwds[0]`)의 주인으로 정한다(R63).

```ts
// owners: 등록 작업 폴더마다 root, 그리고 outside_copies 가운데 어느 root 안에도 없는 경로(밖 사본). 같은 경로는 id가 작은 작업 폴더의 것만 둔다
function ownerOf(path: string, owners: { path: string; workspaceId: number }[]): number | null {
  const hits = owners.filter((o) => isInsideOrEqual(path, o.path));
  hits.sort((a, b) => b.path.length - a.path.length || a.workspaceId - b.workspaceId);
  return hits[0]?.workspaceId ?? null;
}
// 세션의 주인 = cwds.length ? ownerOf(cwds[0], owners) : null   (기록된 경로 그대로 비교한다, R63)
```

### 2.2 색인 새로 고치기 (R62)

```
listed = {}                                         // 폴더마다 readdir로 본 세션 파일. readdir가 실패한 폴더는 listed에 넣지 않는다
for file in sessionFiles(listed):
  st = stat(file)                                   // 실패하면 skippedFiles++, 행은 그대로 둔다
  row = index.get(file)                             // state_json을 읽지 못하거나 summary_version이 다르면 row = null
  if row && row.size == st.size && row.mtime_ms == trunc(st.mtimeMs): use row.state; continue
  if row && st.size >= row.offset && sha256(read(file, 0, min(4096, row.offset))) == row.prefix_sha256:
       state, offset = continueSummary(file, row.offset, row.state)
  else state, offset = continueSummary(file, 0, emptyState())
  prefix = sha256(read(file, 0, min(4096, offset)))
  pending.push(row(file, st.size, trunc(st.mtimeMs), offset, prefix, state))
  if pending.length == 100: index.writeInOneTransaction(pending); pending = []
index.writeInOneTransaction(pending)
index.deleteRowsNotListed(listed)                   // listed에 있는 폴더만, 그 폴더 바로 아래의 행 가운데 목록에 없던 파일의 행을 지운다
```

- 새로 고침은 하나씩 돈다. 앞 새로 고침을 기다리는 약속 사슬은 앞 호출의 예외를 삼키고 이어 가므로, 한 번 실패해도 다음 요청이 막히지 않는다(실패한 호출을 부른 쪽은 예외를 그대로 받는다).

- 앞부분의 해시로 「같은 파일」을 판단하는 것은 Claude Code가 세션 파일을 뒤에 덧붙이기만 한다는 가정이다. 앞부분이 그대로인 채 뒤가 바뀌면 이 해시만으로는 알 수 없으므로, 지난번에 읽은 부분의 마지막 4096바이트도 함께 해시한다([R-1 규칙](../../0R-review/R-1-independent-review/business-rules.md) R380). 둘 가운데 하나라도 다르면 처음부터 다시 읽는다. 해시하는 길이를 `min(4096, offset)`으로 두므로, 4096바이트보다 작은 파일도 이미 읽은 부분이 그대로면 이어 읽는다.
- `stat`과 읽기 사이에 파일이 더 자라도 괜찮다. 이어 읽기는 끝난 줄까지만 읽고, 저장하는 `size`가 실제보다 작으므로 다음 목록 때 다시 이어 읽는다.
- `continueSummary`는 R58의 줄 읽기로 `offset`부터 읽어 상태를 이어 가고, 마지막으로 읽은 완전한 줄 뒤의 위치를 돌려준다.

### 2.3 수정 전·뒤 내용 (R70, R71)

```
ops = 이 파일의 수정 작업(결과 ok·missing), (doneAt, seq) 순서   // doneAt = 결과 레코드 시각 ?? 작업 시각. missing이면 작업 시각
v1 = 이 파일의 v1 백업(읽을 수 있는 것)
before =
  v1                       if v1 && no op with result ok has doneAt <= v1.backupTime
  known(ops[0].originalFile) else if ops[0].originalFile is string
  known(null)              else if ops[0] is a Write that created the file
  unknown("no_base")       otherwise

content = before
prev = none
for op in ops:
  start = prev == none ? -∞ : (prev.result == "missing" or prev.resultAt == none) ? op.at : prev.doneAt   // 시각 없는 결과는 구현 중 고침
  b = latest readable backup (any version) with start <= backupTime < op.doneAt
  if b: content = known(b.text)
  if op.originalFile is string: content = known(op.originalFile)
  if op.result == "missing": content = unknown("no_result")
  else: content = apply(op, content)
  prev = op                                // 결과와 관계없이 작업마다 갱신한다
after = content

apply(op, content):
  Write: return known(op.content)
  Edit, MultiEdit: for each e in edits(op):
      if content is unknown: return content             // 모름과 그 이유를 그대로 둔다
      if e.old_string == "":                            // 파일을 새로 만든 수정(구현 중 고침)
        if content.text == null or content.text == "": content = known(e.new_string); continue
        return unknown("old_string_missing")
      if content.text == null: return unknown("no_base")
      if !content.text.includes(e.old_string): return unknown("old_string_missing")
      content = known(e.replace_all ? replaceAll(...) : replaceFirst(...))
    return content
```

- 같은 파일을 병렬로 고친 작업(호출은 먼저, 결과는 나중)은 `doneAt` 순서 때문에 결과가 `missing`인 작업 뒤에 올 수 있다. 그때 창이 그 작업의 호출 시각부터 열려 `missing` 작업 직전의 백업이 들어올 수 있다. 드문 경우라 받아들인다.
- `unknown`이 된 뒤에도 재생을 멈추지 않는다. 뒤에 백업, `originalFile`, `Write`가 오면 다시 알게 된다.
- 백업은 대개 그 작업이 파일을 고치기 직전, 작업의 호출 시각과 결과 시각 사이에 찍힌다(계획 중 실험 8: 본 세션의 첫 수정 1847건 가운데 1838건). 그래서 기준점 창의 끝을 「이 작업의 결과 시각보다 이른」으로 둔다. 결과 시각 뒤에 찍힌 v1(9건)은 그 작업이 들어간 내용이므로, R70대로 `before`로 쓰지 않고 다음 작업의 기준점으로만 쓴다.
- v1보다 앞서 끝난 작업(대개 체크포인트에 남지 않는 서브에이전트의 수정)이 있으면 v1은 그 수정이 들어간 내용이다. 이때 v1은 `before`가 아니라, 재생 중 그 시각의 기준점으로만 쓴다. 그래서 앞선 수정을 v1 위에 두 번 적용하지 않는다.
- `replaceFirst`는 `String.prototype.replace`에 함수를 넘겨 `$` 패턴이 해석되지 않게 한다.
- 마지막 작업 뒤의 백업은 쓰지 않는다. 그 백업에는 세션의 수정 뒤에 셸 명령, git, 사람이 바꾼 것이 섞이고, worktree를 지운 뒤면 「파일 없음」이기 때문이다(계획 중 실험 2).

### 2.4 사용자 지시 판정 (R65)

```
SYSTEM_TAGS = ["<task-notification>", "<bash-input>", "<bash-stdout>", "<bash-stderr>",
               "<local-command-stdout>", "<local-command-stderr>", "<local-command-caveat>", "<system-reminder>"]
user record: !isSidechain && !hasToolResult && !isMeta && !isCompactSummary && (text.trim() || hasImage)
             && !SYSTEM_TAGS.some(t => text.trimStart().startsWith(t))
attachment:  attachment.type == "queued_command" && attachment.commandMode == "prompt" && !attachment.isMeta
             && prompt.trim() && !SYSTEM_TAGS.some(...)
preview:     text가 <command-name>이나 <command-message>로 시작하고 <command-name>…</command-name> 쌍이 있으면 "<command-name> <command-args>"(R65)
             아니면 공백을 한 칸으로 줄여 80자에서 자른다. 글이 없고 이미지만 있으면 "(이미지)"
```

## 3. 상태 전이

2-2에는 상태를 가진 개체가 없다. 세션 색인 행은 캐시이고, 레포와 사본은 찾기마다 통째로 바뀐다.

## 4. 통합 지점

| 지점 | 방향 | 내용 |
|---|---|---|
| SessionStart 훅(2-1) | 서버 → 훅 | `workspaces` 파일(R47, R48) |
| 2-3 분석 실행 | 2-2 → 2-3 | `readSession`, `identifyRepoAt`, 레포·사본 표, `FileEdit.after`와 `shellMentionAfterLastEdit` |
| 2-6 화면 | 2-2 → 2-6 | 작업 폴더·레포·세션 목록 API. 지우기와 기본 사본 바꾸기 API는 2-6이 더한다 |
| Agent SDK | 개발 도구 | 대조 검사(W6) |
