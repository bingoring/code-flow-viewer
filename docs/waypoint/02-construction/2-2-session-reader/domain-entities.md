---
artifact: domain-entities
build-spec: 2-2-session-reader
status: DRAFT
updated: 2026-12-10
---

# Domain & Entities: 2-2 Session Reader

> 2-2가 만드는 표, 파일, 메모리 상태, HTTP 응답의 모양이다. 규칙과 위반 시 동작은 [business-rules.md](business-rules.md), 실행 순서는 [business-logic-model.md](business-logic-model.md)에 있다.
>
> 열거형 값은 DB CHECK가 아니라 코드의 허용 집합(Zod enum)으로 둔다(2-1과 같다). 시각은 모두 ISO 8601 UTC 문자열이다.

## 1. 개체 개요

| 개체 | 설명 | 영속성 | SoT |
|---|---|---|---|
| `Workspace` | 오너가 등록한 작업 폴더 | `workspaces` 표, `workspaces` 파일(사본) | domain-model §3, architecture §3.1 |
| `Repo` | 작업 폴더 안에서 레포 키로 묶은 레포 | `repos` 표 | domain-model §3 |
| `RepoCopy` | 레포의 사본 하나(일반 체크아웃, worktree) | `repo_copies` 표 | domain-model §3 |
| `OutsideCopy` | 한 번이라도 본 작업 폴더 밖의 사본 경로(R56, R63) | `outside_copies` 표 | domain-model §3, 2-2 계약 확장(Build Spec §7) |
| `ScanResult` | 레포 찾기 한 번의 결과 | HTTP, 메모리 | |
| `SessionSummary` | 세션 목록의 한 줄 | `session_index` 표(캐시) | domain-model §7.1 |
| `SessionRead` | 세션 하나를 읽은 결과(지시, 작업, 파일 수정, 읽기 정보) | 메모리 | domain-model §7.1~7.4, architecture §5 |
| `Instruction` | 사용자 지시 하나 | 메모리 | domain-model §6.1(사용자 지시의 순번) |
| `Activity` | 작업 하나(도구 호출 하나) | 메모리 | domain-model §7.2 |
| `FileEdit` | 수정 도구로 고친 파일 하나의 수정 | 메모리 | domain-model §7.4 |
| `ReadInfo` | 읽은 Claude Code 버전, 모르는 레코드 수, 읽지 못한 줄 수 | 메모리 | architecture §5 |

`SessionRead` 안의 값은 2-2에서 저장하지 않는다. 2-3이 분석을 시작할 때 필요한 칸을 앱 저장소에 복사한다(domain-model §1의 4번).

## 2. 개체 상세

### 2.1 `Workspace`

| 필드 | 타입 | 필수 | 제약 |
|---|---|---|---|
| id | integer | ✅ | `INTEGER PRIMARY KEY` |
| root | string | ✅ | 실제 경로(realpath), 끝에 `/` 없음, UNIQUE. R44, R45 |
| name | string | ✅ | `root`의 마지막 이름을 40자(코드 포인트)에서 자른 것. R46 |
| registeredAt | string | ✅ | |
| scannedAt | string \| null | | 마지막 레포 찾기 시각 |

### 2.2 `Repo`

| 필드 | 타입 | 필수 | 제약 |
|---|---|---|---|
| workspaceId | integer | ✅ | `workspaces.id`, 지우면 함께 지운다 |
| key | string | ✅ | 레포 키. 원격 키(`github.com/acme/example-api`) 또는 `root:<40자리 16진수>`. R50, R51. (workspaceId, key)가 기본 키 |
| displayName | string | ✅ | 40자 이하. R54 |
| defaultCopyPath | string | ✅ | 이 레포의 사본 가운데 하나. R55 |
| defaultCopyBy | `"auto"` \| `"owner"` | ✅ | 오너가 고른 기본 사본이면 `owner`. 고르는 API는 2-6에서 만든다 |

### 2.3 `RepoCopy`

| 필드 | 타입 | 필수 | 제약 |
|---|---|---|---|
| workspaceId | integer | ✅ | |
| path | string | ✅ | 사본의 실제 경로. (workspaceId, path)가 기본 키. 작업 폴더 밖일 수 있다(다른 곳에 만든 worktree, R53) |
| key | string | ✅ | (workspaceId, key)는 `repos`를 가리킨다 |
| kind | `"checkout"` \| `"worktree"` | ✅ | `--git-dir`와 `--git-common-dir`이 같으면 `checkout`, 다르면 `worktree`. R53 |
| branch | string \| null | | 지금 브랜치. HEAD가 브랜치를 가리키지 않으면 null |
| scannedAt | string | ✅ | |

### 2.4 `ScanResult`

```ts
type ScanResult = {
  repos: {
    key: string;
    displayName: string;
    defaultCopyPath: string;
    defaultCopyBy: "auto" | "owner";   // R55. 오너가 고른 사본이 남아 있으면 owner
    copies: { path: string; kind: "checkout" | "worktree"; branch: string | null }[];
  }[];
  skipped: { path: string; reason: "no_commits" | "not_toplevel" | "git_failed" | "unreadable" }[]; // unreadable: R-1 R378
  truncated: boolean;          // R52의 폴더 수 상한에 걸렸다
};
```

### 2.5 마이그레이션 2 (`src/server/store/migrations.ts`)

```sql
CREATE TABLE workspaces (
  id            INTEGER PRIMARY KEY,
  root          TEXT NOT NULL UNIQUE,
  name          TEXT NOT NULL,
  registered_at TEXT NOT NULL,
  scanned_at    TEXT
) STRICT;
CREATE TABLE repos (
  workspace_id      INTEGER NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  key               TEXT NOT NULL,
  display_name      TEXT NOT NULL,
  default_copy_path TEXT NOT NULL,
  default_copy_by   TEXT NOT NULL,
  PRIMARY KEY (workspace_id, key)
) STRICT;
CREATE TABLE repo_copies (
  workspace_id INTEGER NOT NULL,
  path         TEXT NOT NULL,
  key          TEXT NOT NULL,
  kind         TEXT NOT NULL,
  branch       TEXT,
  scanned_at   TEXT NOT NULL,
  PRIMARY KEY (workspace_id, path),
  FOREIGN KEY (workspace_id, key) REFERENCES repos(workspace_id, key) ON DELETE CASCADE
) STRICT;
CREATE TABLE outside_copies (       -- 한 번이라도 본 작업 폴더 밖의 사본(R56, R63). 다시 찾기로 지우지 않는다
  workspace_id  INTEGER NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  path          TEXT NOT NULL,
  first_seen_at TEXT NOT NULL,
  last_seen_at  TEXT NOT NULL,
  PRIMARY KEY (workspace_id, path)
) STRICT;
CREATE TABLE session_index (
  file          TEXT PRIMARY KEY,
  size          INTEGER NOT NULL,
  mtime_ms      INTEGER NOT NULL,   -- Math.trunc(stat.mtimeMs). STRICT라 소수는 넣을 수 없다
  offset        INTEGER NOT NULL,
  prefix_sha256 TEXT NOT NULL,
  summary_version INTEGER NOT NULL,   -- SummaryState 형식 버전. 다르면 처음부터 다시 읽는다(R62)
  state_json    TEXT NOT NULL,
  scanned_at    TEXT NOT NULL
) STRICT;
```

- 마이그레이션 2는 이름 `workspaces_repos_sessions`로 한 번에 적용한다(2-1의 `migrate()`가 트랜잭션으로 감싼다).
- `session_index.state_json`은 `SummaryState`(§2.6)를 JSON으로 쓴 것이다. 캐시이므로 표를 비워도 다시 만들어진다. 여기에 든 세션 기록의 내용(제목, 첫 지시, 폴더·브랜치 목록)은 R60의 예외다.
- `session_index.prefix_sha256`은 파일의 앞 `min(4096, offset)`바이트의 SHA-256이다(R62).

### 2.6 `SessionSummary`와 `SummaryState`

```ts
type SessionSummary = {
  id: string;                    // 파일 이름에서 `.jsonl`을 뗀 것(UUID 모양, R57)
  file: string;                  // 세션 파일의 절대 경로
  title: string;                 // 40자 이하. R61
  firstPrompt: string;           // 80자 이하. 지시가 없으면 ""
  startedAt: string | null;      // 첫 레코드 시각
  endedAt: string | null;        // 마지막 레코드 시각
  cwds: string[];                // 처음 본 순서, 20개까지
  branches: string[];            // 처음 본 순서, 20개까지
  cliVersions: string[];         // 처음 본 순서, 10개까지
  instructionCount: number;
  hasSubagents: boolean;         // `<세션 id>/subagents/`에 agent-*.jsonl이 있다
  sizeBytes: number;
  unknownRecords: number;
  badLines: number;
};
type SummaryState = Omit<SessionSummary, "id" | "file" | "hasSubagents" | "sizeBytes"> & {
  customTitle: string | null;    // 마지막 custom-title
  summaryTitle: string | null;   // 마지막 summary 레코드의 summary
  oversizedLines: number;
  unknownTypes: Record<string, number>;
};
```

`SummaryState`는 앞에서부터 읽은 상태를 담고, 늘어난 부분을 이어 읽어 같은 상태를 이어 갈 수 있다(R61, R62). `title`과 `firstPrompt`는 상태에서 계산한다.

### 2.7 `SessionRead`

```ts
type SessionRead = {
  summary: SessionSummary;
  instructions: Instruction[];
  activities: Activity[];
  fileEdits: FileEdit[];
  info: ReadInfo;
};
type Instruction = {
  index: number;                 // 1부터. domain-model §9의 sessionTaskIndex가 가리키는 값
  at: string | null;             // R65. 레코드에 시각이 없으면 파일에서 그 앞의 마지막 시각, 그것도 없으면 null
  source: "user" | "queued";     // user 레코드 / attachment(queued_command). R65
  text: string;                  // 원문 전체
  preview: string;               // 80자. 슬래시 명령은 「/이름 인자」로 줄인다
};
type Actor = { kind: "main" } | { kind: "subagent"; agentId: string; agentType: string | null; description: string | null };
type Activity = {
  seq: number;                   // 1부터. R66의 순서
  at: string;
  actor: Actor;
  toolUseId: string;
  toolName: string;
  input: unknown;                // 원래 입력 전체(domain-model §7.3의 대응 판정이 쓴다)
  inputPreview: string;          // JSON 문자열을 200자에서 자른 것
  result: "ok" | "error" | "missing";
  resultAt: string | null;
  instructionIndex: number;      // 이 작업 앞의 마지막 사용자 지시. 없으면 0
};
type Content = { state: "known"; text: string | null } | { state: "unknown"; reason: UnknownReason };
// text가 null이면 그 시점에 파일이 없었다
type UnknownReason = "no_base" | "old_string_missing" | "no_result";
type Hunk = { oldStart: number; oldLines: number; newStart: number; newLines: number; lines: string[] };  // lines는 " ", "-", "+"로 시작한다
type LineRange = { start: number; end: number };   // 1부터, 양 끝 포함
type FileEdit = {
  path: string;                  // 절대 경로
  activitySeqs: number[];        // 이 파일을 고친 수정 작업(결과 ok·missing, R76)
  before: Content;               // 세션의 첫 수정 직전. R70
  after: Content;                // 세션의 마지막 수정 직후. R71
  source: "checkpoint" | "edit_input" | "none";   // R73
  hunks: Hunk[] | null;          // R74. before나 after를 모르거나 diff가 시간을 넘기면 null
  afterRanges: LineRange[] | null;  // R75
  shellMentionAfterLastEdit: boolean;  // R72
  diffTimedOut: boolean;
};
type ReadInfo = {
  cliVersions: string[];
  unknownRecords: number;
  unknownTypes: Record<string, number>;   // 종류 이름 → 개수. R59
  badLines: number;
  oversizedLines: number;
  subagentFiles: number;
  unusableBackups: number;        // R69. 이름이 틀렸거나 읽지 못한 백업
  droppedOriginalFiles: number;   // R68. 64MiB 예산을 넘어 버린 originalFile
};
```

레포 키는 `FileEdit`에 넣지 않는다. 파일 경로에서 레포 키를 찾는 일(`identifyRepoAt`, R53)은 2-3이 사본을 정하면서 함께 한다.

### 2.8 HTTP 응답 (`src/shared/api.ts`)

| 경로 | 응답 본문 |
|---|---|
| `GET /api/workspaces` | `{ workspaces: { id, root, name, registeredAt, scannedAt, repoCount }[] }` |
| `POST /api/workspaces` | 201 `{ workspace: Workspace, scan: ScanResult }` |
| `POST /api/workspaces/:id/scan` | 200 `{ scan: ScanResult }` |
| `GET /api/workspaces/:id/repos` | `{ repos: ScanResult["repos"] }` |
| `GET /api/workspaces/:id/sessions` | `{ sessions: Omit<SessionSummary, "file">[], skippedFiles: number }` (R64) |
| 오류 | `{ error: <코드>, conflictId?: number }`. 코드는 R44, R45, R47, R77 |

## 3. 관계

```
Workspace 1 ─< Repo 1 ─< RepoCopy
SessionSummary ─(시작 폴더 cwds[0]의 주인, R63)─ Workspace   (저장된 관계가 아니라 목록을 만들 때 계산한다)
SessionRead ─ Instruction*, Activity*, FileEdit*
FileEdit.activitySeqs → Activity.seq
```

## 4. 파일

| 파일 | 형식 | 쓰는 쪽 | 읽는 쪽 |
|---|---|---|---|
| `~/.code-flow-viewer/workspaces` | 실제 경로 한 줄에 하나, 정렬, 줄마다 `\n`. 0600 | 서버(R47) | SessionStart 훅(2-1 R36) |
| `~/.claude/projects/<인코딩한 폴더>/<세션 id>.jsonl` | Claude Code의 세션 기록 | Claude Code | 서버(읽기만) |
| `~/.claude/projects/<인코딩한 폴더>/<세션 id>/subagents/agent-<id>.jsonl`, `.meta.json` | 서브에이전트 기록과 정보(`agentType`, `description`) | Claude Code | 서버(읽기만) |
| `~/.claude/file-history/<세션 id>/<해시>@v<번호>` | 체크포인트 백업 | Claude Code | 서버(읽기만) |
