---
artifact: domain-entities
build-spec: 2-1-walking-skeleton
status: DRAFT
updated: 2026-12-10
---

# Domain & Entities: 2-1 Walking Skeleton

> 2-1이 만드는 파일, 표, 메모리 상태, HTTP 응답의 모양이다. 규칙과 위반 시 동작은 [business-rules.md](business-rules.md), 실행 순서는 [business-logic-model.md](business-logic-model.md)에 있다.
>
> 열거형 값은 DB CHECK가 아니라 코드의 허용 집합(Zod enum)으로 둔다.

## 1. 개체 개요

| 개체 | 설명 | 영속성 | SoT |
|---|---|---|---|
| `DataDir` | 데이터 폴더의 경로 묶음 | 파일 시스템 | architecture §3.1 |
| `ServerInfo` | 돌고 있는 서버의 주소와 접근 키 | `server.json` | architecture §3.1, §3.2 |
| `HealthResponse` 외 CLI 응답 | CLI 경로의 응답 | HTTP | architecture §8 |
| `StatusResponse`, `ProbeResult` | 화면이 읽는 서버 상태와 분석기 점검 결과 | HTTP, 메모리 | prd §6.4(설정 화면의 서버 상태) |
| `FailureCode` | 분석기 호출의 실패 이유 | 코드 | architecture §4.5 |
| `AnalyzerCall`, `AnalyzerOutcome` | 분석기 한 번 호출의 입력과 결과 | 메모리 | architecture §4.1 |
| `SessionStartEventFile` | 훅이 inbox에 남기는 파일 | `inbox/*.json` | architecture §9 |
| `session_start_events` | 받은 세션 시작 기록 | `cfv.db` | domain-model §7.1 |
| `schema_migrations` | 적용한 마이그레이션 | `cfv.db` | architecture §6 |
| `OpenToken`, `WebSession` | 열기 토큰과 화면 세션 | 서버 메모리 | architecture §8 |

## 2. 개체 상세

### `DataDir` (`src/server/dataDir.ts`)

`dataDirPaths(home)`가 만든다. `home`은 호출하는 쪽이 넘긴다(business-rules R1).

| 필드 | 경로 | 종류 |
|---|---|---|
| `root` | `<home>/.code-flow-viewer` | 폴더, 0700 |
| `db` | `<root>/cfv.db` | 파일, 0600 |
| `serverJson` | `<root>/server.json` | 파일, 0600 |
| `startLock` | `<root>/start.lock` | 폴더(잠금). 안에 `owner` 파일 |
| `inbox` | `<root>/inbox` | 폴더, 0700 |
| `inboxRejected` | `<root>/inbox/rejected` | 폴더, 0700 |
| `workspaces` | `<root>/workspaces` | 파일, 0600. 한 줄에 절대 경로 하나. 2-1에서는 빈 파일로 만들기만 한다 |
| `runs` | `<root>/runs` | 폴더, 0700 |
| `worktrees` | `<root>/worktrees` | 폴더, 0700. 2-1에서는 만들기만 한다 |
| `logs` | `<root>/logs` | 폴더, 0700 |
| `serverLog` | `<root>/logs/server.log` | 파일. 서버의 표준 출력과 표준 오류 |

### `ServerInfo` (`server.json`, `src/server/lifecycle/serverInfo.ts`)

| 필드 | 타입 | 제약 | 설명 |
|---|---|---|---|
| `app` | `"code-flow-viewer"` | 고정값 | 다른 프로그램의 파일과 구별한다 |
| `version` | string | `<패키지 버전>+<빌드 id>` (R12) | 서버의 버전 |
| `instanceId` | string | `crypto.randomUUID()`로 만든다. 읽을 때는 비어 있지 않은 문자열인지만 본다 | 서버가 뜰 때마다 새로 만든다 |
| `pid` | integer | | 서버 프로세스 id |
| `port` | integer | 1~65535 | 실제로 잡은 포트 |
| `key` | string | 32바이트 난수의 base64url(43자) | 접근 키. CLI 경로의 헤더에 쓴다 |
| `startedAt` | string | ISO 8601(UTC) | |

- Zod 스키마 `ServerInfoSchema`로 읽는다. 파일이 없거나, JSON이 아니거나, 스키마에 맞지 않으면 「서버 정보 없음」(`null`)이다.

### CLI 경로의 응답 (`src/shared/api.ts`)

| 개체 | 라우트 | 모양 |
|---|---|---|
| `HealthResponse` | `GET /cli/health` | `{ app: "code-flow-viewer", version, instanceId, pid, port, startedAt, busy: boolean }`. `busy`는 분석기 호출이 돌고 있는지다(2-1에서는 점검 호출) |
| `OpenTokenResponse` | `POST /cli/open-token` | `{ url: "http://127.0.0.1:<port>/open?token=<열기 토큰>" }` |
| `StopResponse` | `POST /cli/stop` | `{ stopping: true }` |

### 화면 API의 응답 (`src/shared/api.ts`)

`StatusResponse` (`GET /api/status`)

| 필드 | 타입 | 설명 |
|---|---|---|
| `app`, `version`, `instanceId`, `startedAt` | string | `ServerInfo`와 같다 |
| `dataDir` | string | 데이터 폴더의 절대 경로 |
| `schemaVersion` | integer | 적용한 마이그레이션의 가장 큰 번호 |
| `sessionStartEvents` | integer | `session_start_events`의 행 수 |
| `probeRunning` | boolean | 점검 호출이 돌고 있는지 |
| `lastProbe` | `ProbeResult` 또는 `null` | 서버가 뜬 뒤 마지막 점검 결과 |

`ProbeResult` (`POST /api/analyzer/probe`의 응답이자 `lastProbe`)

| 필드 | 타입 | 설명 |
|---|---|---|
| `startedAt`, `finishedAt` | string | ISO 8601(UTC) |
| `claudePath` | string 또는 `null` | 찾은 `claude` 실행 파일의 경로 |
| `claudeVersion` | string 또는 `null` | `x.y.z` |
| `outcome` | `"ok"` 또는 `FailureCode` | |
| `detail` | string 또는 `null` | 실패 설명. 500자에서 자른다 |
| `durationMs` | integer | |
| `toolCalls` | integer | 분석기가 부른 도구 수 |

### `FailureCode` (`src/shared/api.ts`)

architecture §4.5의 이유 코드를 그대로 허용 집합으로 둔다. 2-1의 실행 모듈이 내는 값은 표시한 다섯 개다.

| 값 | 뜻 | 2-1에서 냄 |
|---|---|---|
| `auth_failed` | 인증 실패 | 아니오(2-3) |
| `usage_limit` | 사용량 한도 | 아니오(2-3) |
| `timeout` | 시간 초과 | 예 |
| `schema_mismatch` | 결과가 없거나 스키마에 맞지 않음 | 예 |
| `incomplete_output` | 합치기 검사 실패 | 아니오(2-3) |
| `process_exit` | 결과 없이 프로세스가 끝남 | 예 |
| `start_check_failed` | 시작 점검 실패(도구·MCP 목록, `claude` 없음, 낮은 버전) | 예 |
| `cancelled` | 취소 | 예 |
| `server_restart` | 서버 재시작으로 끊김 | 아니오(2-3) |

### `AnalyzerCall`, `AnalyzerOutcome` (`src/server/analyzer/runClaude.ts`)

| `AnalyzerCall` 필드 | 타입 | 필수 | 설명 |
|---|---|---|---|
| `prompt` | string | 예 | 표준 입력으로 넘긴다 |
| `jsonSchema` | object | 예 | `--json-schema`의 값 |
| `cwd` | string | 예 | 분석기의 작업 폴더 |
| `addDirs` | string[] | 아니오 | `--add-dir` 값들 |
| `model` | string | 아니오 | `--model`의 값 |
| `maxTurns` | integer | 아니오 | `--max-turns`의 값 |
| `timeoutMs` | integer | 예 | |
| `signal` | AbortSignal | 아니오 | 취소 |
| `onProgress` | `(p: { toolCalls: number }) => void` | 아니오 | 도구 호출을 셀 때마다 부른다 |
| `onSpawn` | `(pid: number) => void` | 아니오 | 프로세스를 띄운 직후 부른다. pid는 프로세스 그룹 id와 같다(R27). 2-3이 분석 실행 표에 저장한다 |

`AnalyzerOutcome`은 둘 중 하나다.

- 성공: `{ ok: true, structuredOutput: unknown, numTurns: number | null, durationMs, toolCalls }`
- 실패: `{ ok: false, failure: FailureCode, detail: string, durationMs, toolCalls }`

### `SessionStartEventFile` (`inbox/session-start-<초>-<pid>.json`, `src/server/inbox.ts`)

훅이 쓰고 서버가 읽는다. 서버는 Zod 스키마 `SessionStartEventFileSchema`로 검증한다.

```json
{
  "v": 1,
  "type": "session-start",
  "at": "2026-12-10T01:02:03Z",
  "workspace": "/Users/me/work",
  "cwd": "/Users/me/work/api",
  "hookInput": { "session_id": "…", "source": "startup" },
  "repos": [
    { "path": "/Users/me/work/api", "head": "<40자리 16진수>", "branch": "main" }
  ]
}
```

| 필드 | 타입 | 제약 |
|---|---|---|
| `v` | `1` | 형식 버전 |
| `type` | `"session-start"` | |
| `at` | string | 훅이 실행된 UTC 시각(`date -u +%Y-%m-%dT%H:%M:%SZ`) |
| `workspace` | string | 일치한 등록 작업 폴더 |
| `cwd` | string | 세션의 작업 폴더 |
| `hookInput` | object | 훅이 표준 입력으로 받은 JSON 그대로. `session_id`(비어 있지 않은 string)만 필수이고 나머지 칸은 통과시킨다 |
| `repos` | 배열 | `path`(string), `head`(`^[0-9a-f]{40}$`, SHA-256 저장소는 64자까지 허용), `branch`(string, 분리된 HEAD면 빈 문자열) |

### `session_start_events` 표 (마이그레이션 1)

```sql
CREATE TABLE session_start_events (
  session_id  TEXT PRIMARY KEY,
  workspace   TEXT NOT NULL,
  cwd         TEXT NOT NULL,
  occurred_at TEXT NOT NULL,
  received_at TEXT NOT NULL,
  repos_json  TEXT NOT NULL
) STRICT;
```

- `repos_json`은 `repos` 배열의 JSON이다. 레포 키(domain-model §3)로 바꾸는 일은 레포 식별이 생기는 2-2 이후에 한다. 2-1은 경로 그대로 둔다.
- 쓰임은 v2다(architecture §9). 첫 버전은 모아 두기만 한다.

### `schema_migrations` 표

마이그레이션 실행기가 다른 마이그레이션보다 먼저 만든다.

```sql
CREATE TABLE IF NOT EXISTS schema_migrations (
  version    INTEGER PRIMARY KEY,
  name       TEXT NOT NULL,
  applied_at TEXT NOT NULL
) STRICT;
```

마이그레이션은 `src/server/store/migrations.ts`의 배열 `MIGRATIONS: { version: number; name: string; sql: string }[]`에 둔다. 2-1의 목록은 `{ version: 1, name: "session_start_events", sql: <위 CREATE TABLE> }` 하나다. SQL을 TypeScript 문자열로 두는 이유는, 서버를 파일 하나(`server.mjs`)로 묶을 때 별도 파일을 읽지 않게 하기 위해서다.

### `OpenToken`, `WebSession` (서버 메모리, `src/server/http/openTokens.ts`)

| 개체 | 값 | 수명 |
|---|---|---|
| `OpenToken` | 32바이트 난수의 base64url, 만든 시각 | 10분, 한 번 쓰면 없어진다. 살아 있는 토큰은 20개까지 |
| `WebSession` | 32바이트 난수의 base64url | 서버가 멈출 때까지. 쿠키 `cfv_session`의 값 |

## 3. 관계

| 좌 | 카디널리티 | 우 | 비고 |
|---|---|---|---|
| 데이터 폴더 | 1─0..1 | `ServerInfo` | 서버가 꺼져 있으면 없거나 낡았다 |
| `SessionStartEventFile` | *─0..1 | `session_start_events` 행 | 같은 `session_id`면 처음 파일만 행이 된다 |
| 서버 | 1─0..1 | 돌고 있는 점검 호출 | 한 번에 하나 |

## 4. 열거형과 허용 집합

| 이름 | 값 | 확장 규칙 |
|---|---|---|
| `FailureCode` | 위 표의 아홉 개 | architecture §4.5가 바뀔 때만 더한다 |
| `ProbeResult.outcome` | `"ok"`와 `FailureCode` | |
| 분석기 허용 도구 | `Read`, `Grep`, `Glob`, `StructuredOutput` | 바꾸려면 architecture §4.1을 먼저 고친다 |
| 서버 환경 변수 허용 목록 | `HOME`, `USER`, `LOGNAME`, `PATH`, `LANG`, `TMPDIR`, `SHELL` | 같다 |
| 런처 하위 명령 | `serve`, `open`, `stop`, `status` | |

## 5. SoT 매핑

| SoT 요소 | 개체.필드 | 비고 |
|---|---|---|
| architecture §3.1 데이터 폴더 표 | `DataDir` | `inbox/rejected`, `start.lock`, `logs/server.log`를 더했다 |
| architecture §3.1 `server.json`(포트, 프로세스 id, 버전, 인스턴스 id, 접근 키) | `ServerInfo` | `app`, `startedAt`을 더했다 |
| architecture §3.2 1번(응답에 버전과 인스턴스 id) | `HealthResponse` | `busy`는 3번(분석 중이면 옛 서버를 쓴다)의 판단에 쓴다 |
| architecture §4.5 실패 이유 | `FailureCode` | |
| architecture §9 SessionStart 훅의 이벤트 | `SessionStartEventFile` | |
| domain-model §7.1 세션 시작 커밋 | `session_start_events` | 레포 키 대신 경로로 둔다(2-2 이후 변환) |
| architecture §6 마이그레이션 | `schema_migrations`, `MIGRATIONS` | |
| architecture §8 열기 토큰과 쿠키 | `OpenToken`, `WebSession` | |
