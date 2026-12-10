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
2. 기존 작업 폴더와 겹치는지 본다(R45). 겹치면 409.
3. 트랜잭션 안에서 `workspaces`에 행을 넣고, `workspaces` 파일을 다시 쓴다(R47). 파일 쓰기가 실패하면 트랜잭션을 되돌리고 500.
4. 트랜잭션을 마친 뒤 레포 찾기(W2)를 돌린다. 찾기는 git 실패를 예외 없이 `skipped`로 처리한다. 찾기 결과를 저장하다 예외가 나면 등록은 남기고 500 `internal_error`를 돌려준다. 오너는 `POST /api/workspaces/:id/scan`으로 다시 찾을 수 있다.
5. 201 `{ workspace, scan }`.

### W2. 레포 찾기 (`scanWorkspace`, `scanAndStore`)

1. 같은 작업 폴더의 찾기가 돌고 있으면 그 Promise를 함께 기다린다(R56).
2. 작업 폴더에서 너비 우선으로 폴더를 걷는다(R52). `.git`이 있는 폴더를 레포 후보로 모은다.
3. 후보마다 `rev-parse --show-toplevel`로 최상위를 확인하고(R53), 레포 키(R50, R51), 종류, 브랜치를 얻는다. 일반 체크아웃이면 `worktree list --porcelain`으로 다른 worktree를 사본에 더한다.
4. 사본을 실제 경로로 중복 없이 모으고 키로 묶는다(R54). 레포마다 기본 사본을 고른다(R55). 이때 저장된 `defaultCopyBy: owner` 값을 먼저 읽어 둔다.
5. 한 트랜잭션으로 그 작업 폴더의 `repo_copies`, `repos`를 지우고 새로 넣고, `workspaces.scanned_at`을 고친다.
6. `ScanResult`를 돌려준다.

git 호출 수는 레포 후보마다 4~5번이다(`rev-parse`, `config --get`, `rev-list` 또는 생략, `symbolic-ref`, `worktree list`). 후보끼리는 차례로 부른다(오너의 세션과 git 부하를 겹치지 않게 한다).

### W3. 세션 목록 (`GET /api/workspaces/:id/sessions`)

1. 작업 폴더를 읽는다(없으면 404).
2. `<HOME>/.claude/projects`에서 후보 폴더를 고르고(R57), 그 안의 세션 파일을 모은다.
3. 파일마다 색인을 새로 고친다(R62, 아래 §2.2).
4. 색인의 요약 가운데 작업 폴더에 속하는 것만 고르고(R63) 정렬해 돌려준다(R64).

### W4. 세션 하나 읽기 (`readSession(home, sessionFile)`)

2-2에서는 HTTP 경로를 두지 않고, 2-3이 분석을 시작할 때 서버 안에서 부른다. 테스트와 대조 검사 스크립트도 이 함수를 부른다.

1. 본 세션 파일을 처음부터 줄 단위로 읽는다(R58). 레코드마다 분류하고(R59) 요약 상태를 이어 가고(R61), 사용자 지시(R65), `tool_use` 블록, `tool_result` 블록, 백업 레코드(R69)를 모은다.
2. `<세션 id>/subagents/agent-*.jsonl`을 id 순서로 같은 방식으로 읽는다. 사용자 지시와 백업은 모으지 않는다. 서브에이전트 정보를 읽는다(R67).
3. 작업을 만든다(R66): 모든 `tool_use`를 순서대로 놓고 결과를 붙이고 지시 순번을 붙인다.
4. 파일 수정을 만든다(W5).
5. `SessionRead`를 돌려준다.

메모리에 남기는 것은 작업의 입력과 결과 표시, 지시, 백업 목록(내용은 필요할 때 읽는다)이다. 도구 결과의 글(`tool_result`의 내용)은 `Write`의 생성 판정(R70)에 쓰는 앞 40자만 남긴다.

### W5. 파일 수정 만들기 (`buildFileEdits`)

1. 결과가 `ok`나 `missing`인 `Write`, `Edit`, `MultiEdit` 작업을 파일 경로별로 모은다(R68).
2. 파일마다 백업 버전 목록을 시각 순서로 둔다(R69).
3. `before`(R70), `after`(R71, 아래 §2.3), `shellMentionAfterLastEdit`(R72)를 계산한다.
4. 둘 다 알면 diff(R74)와 수정 뒤 줄 범위(R75)를 만든다. 출처를 정한다(R73).

### W6. 대조 검사 (`pnpm crosscheck`)

`scripts/crosscheck.mjs`는 esbuild로 `scripts/crosscheck/main.ts`를 임시 폴더에 묶어 실행한다(서버 코드를 TypeScript 그대로 가져다 쓰기 위해서다).

- 인자: `--workspace <폴더>`(필수), `--limit <N>`(선택, 기본 20: 최근 세션부터 N개).
- 할 일:
  1. 실제 HOME으로 W3의 목록 논리를 돌린다. 색인은 앱의 `cfv.db`가 아니라 임시 폴더의 DB에 쓴다(오너의 앱 저장소를 건드리지 않는다).
  2. 세션마다 `readSession`을 부르고, SDK로 같은 세션을 읽는다: `getSessionInfo(id, { dir })`, `getSessionMessages(id, { dir })`, `listSubagents(id, { dir })`, `getSubagentMessages(id, agentId, { dir })`. `dir`은 세션의 첫 `cwd`다.
  3. 비교:
     - SDK 메시지의 `uuid` 순서가 우리가 읽은 본 세션 `user`·`assistant` 레코드의 `uuid` 순서의 부분열인가(우리 쪽이 버린 갈래와 압축 이전 레코드까지 더 갖는 것은 정상이다).
     - `listSubagents`의 id 집합과 우리가 찾은 서브에이전트 파일의 id 집합이 같은가.
     - 서브에이전트마다 SDK 메시지 `uuid`가 우리 서브에이전트 파일 레코드의 부분열인가.
     - `customTitle`이 있으면 우리 제목과 같은가. `createdAt`이 우리 `startedAt`과 1초 안인가.
  4. 출력: 세션 수, 지시·작업·파일 수정 수의 합, 파일 수정 가운데 `after`를 아는 수와 모르는 수(이유별), 모르는 레코드 종류별 개수, 위 비교마다 다른 세션 수. 세션 id는 앞 8자만 쓰고, 메시지 내용과 경로는 쓰지 않는다.
- 끝 코드: 비교가 하나라도 다르면 1, 아니면 0.

## 2. 알고리즘

### 2.1 후보 폴더 (R57)

```ts
const enc = (p: string) => p.replace(/[^A-Za-z0-9]/g, "-");
function isCandidate(dirName: string, root: string): boolean {
  const e = enc(root);
  return dirName === e || dirName.startsWith(e + "-") || dirName.length > 200;
}
```

`enc`는 Claude Code의 규칙을 흉내 내는 필요조건일 뿐이다. 후보 폴더의 세션이 정말 작업 폴더의 것인지는 레코드의 `cwd`로 정한다(R63).

### 2.2 색인 새로 고치기 (R62)

```
for file in sessionFiles:
  st = stat(file)                                   // 실패하면 skippedFiles++
  row = index.get(file)
  if row && row.size == st.size && row.mtime_ms == st.mtimeMs: use row.state; continue
  prefix = sha256(read(file, 0, min(4096, st.size)))
  if row && st.size >= row.offset && prefix == row.prefix_sha256:
       state, offset = continueSummary(file, row.offset, row.state)
  else state, offset = continueSummary(file, 0, emptyState())
  index.upsert(file, st.size, st.mtimeMs, offset, prefix, state)
index.deleteMissing(seenFiles)
```

- 앞 4096바이트로 「같은 파일」을 판단하는 것은 Claude Code가 세션 파일을 뒤에 덧붙이기만 한다는 가정이다. 이 가정이 깨지면 처음부터 다시 읽게 되어 결과는 맞고 느려지기만 한다. 파일이 4096바이트보다 작으면 크기가 바뀔 때마다 앞부분 해시도 바뀌므로 처음부터 다시 읽는다(작은 파일이라 비용이 작다).
- `continueSummary`는 R58의 줄 읽기로 `offset`부터 읽어 상태를 이어 가고, 마지막으로 읽은 완전한 줄 뒤의 위치를 돌려준다.

### 2.3 수정 뒤 내용 (R71)

```
content = before                                   // Content
prevDone = -∞
for op in opsOfFile (결과 시각 순서, missing은 맨 뒤 시각으로 본다):
  b = latest backup with version >= 2 and prevDone < backupTime <= op.at   // 읽을 수 있는 것만
  if b: content = known(b.text)
  if op.originalFile is string: content = known(op.originalFile)
  if op.result == "missing": content = unknown("no_result"); break
  switch op.tool:
    Write: content = known(op.content)
    Edit, MultiEdit: for each e in edits(op):
        if content is unknown or content.text == null: content = unknown("no_base"); continue to next op
        if !content.text.includes(e.old_string): content = unknown("old_string_missing"); continue to next op
        content = known(e.replace_all ? replaceAll(...) : replaceFirst(...))
  prevDone = op.doneAt
after = content
```

- `unknown`이 된 뒤에도 재생을 멈추지 않는다. 뒤에 v2 이상 백업, `originalFile`, `Write`가 오면 다시 알게 된다.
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
