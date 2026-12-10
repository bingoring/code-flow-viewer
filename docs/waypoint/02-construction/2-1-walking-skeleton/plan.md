# 2-1 Walking Skeleton Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 열기 명령 → 상주 로컬 서버 → `node:sqlite` 저장소 → HTTP 보안 → 자리표시 화면 → 분석기 점검 호출까지 한 줄로 동작하는 골격을 만든다.

**Architecture:** Node 24 서버 하나를 esbuild로 `plugin/dist/server.mjs` 한 파일로 묶고, 그 파일이 `serve`, `open`, `stop`, `status` 하위 명령을 모두 맡는다. 플러그인의 sh 런처는 Node를 찾아 이 파일을 부르고, `open`은 시작 잠금 안에서 서버를 확인하거나 세션과 떼어 띄운다. 화면은 Vite로 `plugin/dist/web/`에 빌드하고, 서버가 시작할 때 메모리에 읽어 쿠키 인증 뒤에 낸다.

**Tech Stack:** Node 24, TypeScript 7.0.2, pnpm 12.28.0, Fastify 5.12.8, Zod 4.6.7, `node:sqlite`, React 19.3.1, Vite 8.4.2, esbuild 0.28.2, Vitest 5.1.2.

**Spec:** [index.md](index.md)(Build Spec 인덱스)와 [domain-entities.md](domain-entities.md), [business-rules.md](business-rules.md), [business-logic-model.md](business-logic-model.md). 규칙 번호 `R<n>`은 business-rules의 번호다. 상위 설계는 [architecture.md](../../architecture.md).

## Global Constraints

- 런타임은 Node 24 이상이다. 네이티브 애드온을 쓰지 않는다(architecture §2).
- `package.json`의 의존성은 Build Spec 인덱스 「의존성 버전」 표의 버전을 범위 없이 정확히 적는다. 표에 없는 패키지를 더하지 않는다.
- 서버는 127.0.0.1에만 연다. 응답마다 `Content-Security-Policy: default-src 'self'`를 붙인다(R14~R23).
- 떼어 띄운 서버와 분석기의 환경 변수는 `HOME`, `USER`, `LOGNAME`, `PATH`, `LANG`, `TMPDIR`, `SHELL`만이다(R4).
- 분석기 인자는 R26의 목록과 순서 그대로다. `--bare`를 쓰지 않는다.
- 데이터 폴더는 `<HOME>/.code-flow-viewer`이고, `os.homedir()`는 `src/server/cli/main.ts`만 읽는다(R1).
- 하위 프로세스를 띄우는 테스트는 모두 `makeTestHome()`의 환경으로 돈다. 진짜 HOME과 진짜 `claude`를 건드리지 않는다(R40).
- 공개 레포다. 회사 내부 정보를 쓰지 않고, 테스트의 stream-json은 손으로 쓴다(R40).
- 사용자에게 보이는 문구는 한국어로, 코드 주석과 로그 문자열은 영어로 쓴다. 문구는 Build Spec에 적힌 그대로 쓴다.
- 커밋 메시지는 `feat(<범위>): <한국어 설명>` 같은 conventional-commit 한 줄이고, `Co-Authored-By`나 `Generated with` 같은 트레일러를 넣지 않는다. 커밋 직후 push한다.

## Review Focus

- **낡은 `server.json`:** Mac을 다시 시작한 뒤 그 포트에서 다른 프로그램이 응답해도, 열기 명령은 새 서버를 띄운다. 테스트: 작업 8의 `replaces a stale server.json whose port answers with another program`.
- **동시 열기:** 두 세션이 거의 같은 때 열기를 부르면 서버는 하나만 뜨고 둘 다 같은 서버의 주소를 받는다. 테스트: 작업 8의 `two concurrent opens start exactly one server`.
- **다시 빌드한 뒤 열기:** 버전이 다르면 서버를 바꾸고, 점검 호출이 돌고 있으면 옛 서버를 그대로 쓰며 안내한다. 테스트: 작업 8의 `replaces an idle server of another version`, `keeps a busy server of another version`.
- **훅의 이상한 작업 폴더:** git이 아닌 폴더, 커밋 없는 레포, 공백이 든 경로가 섞여도 훅은 끝 코드 0이고 유효한 JSON 하나를 남긴다. 테스트: 작업 10의 `writes one event for the matching workspace, skipping non-git folders and empty repos`, `escapes quotes and backslashes, and skips paths with control characters`, `handles a workspace path with spaces`.
- **로그의 비밀 값:** 열기 토큰, 접근 키, 쿠키 값이 서버 로그에 남지 않는다. 테스트: 작업 5의 `R23 never logs secrets`, 작업 8의 `server log has no key, token or cookie`.

---

### Task 1: 레포 골격과 도구

**Files:**
- Create: `package.json`, `.gitignore`, `tsconfig.json`, `vitest.config.ts`, `scripts/check`, `src/shared/version.ts`, `test/helpers/testHome.ts`, `test/helpers/proc.ts`, `test/helpers/wait.ts`
- Create(생기면): `pnpm-workspace.yaml`(`pnpm approve-builds`가 빌드 승인을 적는 파일)
- Test: `test/shared/version.test.ts`, `test/helpers/testHome.test.ts`

**Interfaces:**
- Produces:
  - `APP_NAME: "code-flow-viewer"`, `appVersion(): string` (`src/shared/version.ts`). `<package.json의 version>+<빌드 id>`이고, 빌드 상수 `__CFV_BUILD_ID__`가 없으면 빌드 id는 `dev`다(R12).
  - `interface TestHome { home: string; fakeBin: string; env: NodeJS.ProcessEnv; cleanup(): void }`, `makeTestHome(): TestHome` (`test/helpers/testHome.ts`)
  - `runProcess(cmd: string, args: string[], opts: { env: NodeJS.ProcessEnv; cwd?: string; input?: string; timeoutMs?: number }): Promise<{ code: number | null; stdout: string; stderr: string }>`, `isAlive(pid: number): boolean`, `killAll(opts: { pattern?: string; pids?: number[] }): Promise<void>` (`test/helpers/proc.ts`)
  - `waitFor(pred: () => boolean | Promise<boolean>, timeoutMs: number, intervalMs?: number): Promise<boolean>` (`test/helpers/wait.ts`)

- [ ] **Step 1: 패키지 파일을 만들고 의존성을 설치한다**

`package.json`:

```json
{
  "name": "code-flow-viewer",
  "version": "0.1.0",
  "private": true,
  "type": "module",
  "engines": { "node": ">=24" },
  "packageManager": "pnpm@12.28.0",
  "scripts": {
    "typecheck": "tsc -p tsconfig.json",
    "test": "vitest run",
    "check": "sh scripts/check"
  }
}
```

Run: `pnpm add -E fastify@5.12.8 zod@4.6.7 react@19.3.1 react-dom@19.3.1` 그리고 `pnpm add -D -E typescript@7.0.2 vitest@5.1.2 vite@8.4.2 @vitejs/plugin-react@6.3.1 esbuild@0.28.2 @types/node@24.19.4 @types/react@19.3.3 @types/react-dom@19.3.0`
Expected: `pnpm-lock.yaml`이 생기고 `pnpm exec esbuild --version`이 `0.28.2`, `pnpm exec tsc --version`이 `7.0.2`를 출력한다. esbuild가 빌드 스크립트 승인 때문에 실행되지 않으면 `pnpm approve-builds`로 esbuild만 허용하고 다시 확인한다. 이때 생기거나 바뀐 설정 파일(`pnpm-workspace.yaml` 등)도 커밋한다.

`.gitignore`는 `node_modules/`, `plugin/dist/`, `*.log` 세 줄이다.

- [ ] **Step 2: 설정 파일을 쓴다**

`tsconfig.json`: `target`과 `lib`는 `es2024`, `module: "preserve"`, `moduleResolution: "bundler"`, `resolveJsonModule`, `strict`, `noUncheckedIndexedAccess`, `verbatimModuleSyntax`, `noEmit`, `skipLibCheck`, `types: ["node"]`, `include: ["src/shared", "src/server", "test", "vitest.config.ts"]`.
`vitest.config.ts`: `test.include: ["test/**/*.test.ts"]`, `test.testTimeout: 30000`, `test.hookTimeout: 60000`.
`scripts/check`(실행 권한): `set -eu`, 레포 루트로 이동, `== typecheck` → `pnpm -s typecheck`, `== test` → `pnpm -s test`. 이후 작업이 단계를 덧붙인다.

- [ ] **Step 3: 실패하는 테스트를 쓴다**

```ts
// test/shared/version.test.ts
import { describe, it, expect } from "vitest";
import { APP_NAME, appVersion } from "../../src/shared/version";

describe("version", () => {
  it("is <package version>+dev when not built (R12)", () => {
    expect(APP_NAME).toBe("code-flow-viewer");
    expect(appVersion()).toBe("0.1.0+dev");
  });
});
```

```ts
// test/helpers/testHome.test.ts
import { describe, it, expect } from "vitest";
import { existsSync, realpathSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { makeTestHome } from "./testHome";

describe("makeTestHome (R40)", () => {
  it("isolates HOME and PATH", () => {
    const t = makeTestHome();
    try {
      expect(t.home.startsWith(realpathSync(tmpdir()))).toBe(true);
      expect(Object.keys(t.env).sort()).toEqual(["HOME", "LANG", "LOGNAME", "PATH", "SHELL", "TMPDIR", "USER"]);
      const dirs = t.env.PATH!.split(":");
      expect(dirs).toEqual([t.fakeBin, join(t.home, "node-bin"), "/usr/bin", "/bin"]);
      expect(realpathSync(join(t.home, "node-bin", "node"))).toBe(realpathSync(process.execPath));
      for (const d of dirs) expect(d.startsWith(homedir() + "/")).toBe(false);
      for (const d of dirs.slice(1)) expect(existsSync(join(d, "claude"))).toBe(false);
    } finally {
      t.cleanup();
    }
    expect(existsSync(t.home)).toBe(false);
  });
});
```

- [ ] **Step 4: 테스트가 실패하는지 확인한다**

Run: `pnpm vitest run test/shared/version.test.ts test/helpers/testHome.test.ts`
Expected: FAIL, 모듈을 찾지 못한다.

- [ ] **Step 5: `appVersion()`과 테스트 도우미를 구현한다**

- `appVersion()`: 패키지 버전은 `import pkg from "../../package.json" with { type: "json" }`로 읽는다(esbuild가 묶음에 넣는다). 빌드 id는 `declare const __CFV_BUILD_ID__: string`을 `typeof`로 확인하고, 없으면 `dev`다(R12).
- `makeTestHome()`: `mkdtempSync(join(realpathSync(tmpdir()), "cfv-test-"))`로 HOME을 만들고 `fakeBin = <home>/fake-bin`과 `<home>/node-bin/node`(`process.execPath`로 가는 심볼릭 링크)를 만든다. `env`는 `HOME`, `USER`(없으면 `"test"`), `LOGNAME`(`USER`와 같다), `PATH = <fakeBin>:<home>/node-bin:/usr/bin:/bin`, `LANG = "en_US.UTF-8"`, `TMPDIR = tmpdir()`, `SHELL = "/bin/sh"`다. 만든 뒤 R40의 세 가지(HOME이 임시 폴더 아래, PATH의 어느 폴더도 `os.homedir()` 아래가 아님, `fakeBin` 밖 PATH 폴더에 `claude` 없음)를 검사하고 어기면 예외를 던진다. `cleanup()`은 `rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })`다.
- `runProcess`: `spawn`으로 실행해 표준 출력과 표준 오류를 모으고, `timeoutMs`(기본 30000)가 지나면 SIGKILL을 보낸다.
- `isAlive(pid)`: `process.kill(pid, 0)`이 던지지 않거나 `EPERM`이면 참.
- `killAll({ pattern, pids })`: `pattern`이 있으면 `pgrep -f <pattern>`의 pid를 더하고(자기 pid는 뺀다), 살아 있는 것에 SIGKILL을 보낸 뒤 모두 끝날 때까지 5초까지 기다린다. 통합 테스트의 `afterEach`가 묶음 경로를 `pattern`으로 넘겨, 테스트가 띄운 서버가 남지 않게 한다.
- `waitFor`: `intervalMs`(기본 100)마다 조건을 보고, 참이 되면 `true`, 시간이 지나면 `false`를 돌려준다.

- [ ] **Step 6: 테스트와 타입 검사가 통과하는지 확인한다**

Run: `pnpm vitest run test/shared/version.test.ts test/helpers/testHome.test.ts && pnpm typecheck`
Expected: PASS, 타입 오류 0.

- [ ] **Step 7: 커밋한다**

```bash
git add package.json pnpm-lock.yaml .gitignore tsconfig.json vitest.config.ts scripts/check src/shared/version.ts test/
git add pnpm-workspace.yaml 2>/dev/null || true
git commit -m "chore: 레포 골격, 의존성, 테스트 도우미"
git push
```

---

### Task 2: 데이터 폴더와 저장소

**Files:**
- Create: `src/server/dataDir.ts`, `src/server/env.ts`, `src/server/store/db.ts`, `src/server/store/migrations.ts`, `src/server/store/sessionStartEvents.ts`
- Test: `test/server/dataDir.test.ts`, `test/server/env.test.ts`, `test/server/store.test.ts`

**Interfaces:**
- Produces:
  - `interface DataDir { root; db; serverJson; startLock; inbox; inboxRejected; workspaces; runs; worktrees; logs; serverLog }`(모두 string), `dataDirPaths(home: string): DataDir`, `ensureDataDir(d: DataDir): void` (`src/server/dataDir.ts`)
  - `ENV_ALLOWLIST: readonly ["HOME","USER","LOGNAME","PATH","LANG","TMPDIR","SHELL"]`, `allowlistedEnv(src: NodeJS.ProcessEnv): Record<string, string>` (`src/server/env.ts`)
  - `openDatabase(file: string): DatabaseSync`, `migrate(db: DatabaseSync, migrations?: Migration[]): number`, `currentSchemaVersion(db: DatabaseSync): number` (`src/server/store/db.ts`)
  - `interface Migration { version: number; name: string; sql: string }`, `MIGRATIONS: Migration[]` (`src/server/store/migrations.ts`)
  - `interface RepoHead { path: string; head: string; branch: string }`, `interface SessionStartEventRow { sessionId: string; workspace: string; cwd: string; occurredAt: string; receivedAt: string; repos: RepoHead[] }`, `insertSessionStartEvent(db, row): boolean`, `countSessionStartEvents(db): number` (`src/server/store/sessionStartEvents.ts`)

- [ ] **Step 1: 실패하는 테스트를 쓴다**

```ts
// test/server/dataDir.test.ts
import { describe, it, expect } from "vitest";
import { chmodSync, mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dataDirPaths, ensureDataDir } from "../../src/server/dataDir";

const mode = (p: string) => statSync(p).mode & 0o777;

describe("dataDir", () => {
  it("lays out paths under <home>/.code-flow-viewer (R1)", () => {
    const d = dataDirPaths("/h");
    expect(d.root).toBe("/h/.code-flow-viewer");
    expect(d.serverJson).toBe("/h/.code-flow-viewer/server.json");
    expect(d.inboxRejected).toBe("/h/.code-flow-viewer/inbox/rejected");
    expect(d.serverLog).toBe("/h/.code-flow-viewer/logs/server.log");
  });

  it("creates folders 0700 and workspaces 0600, and repairs root mode (R2)", () => {
    const d = dataDirPaths(mkdtempSync(join(tmpdir(), "cfv-dd-")));
    ensureDataDir(d);
    for (const p of [d.root, d.inbox, d.inboxRejected, d.runs, d.worktrees, d.logs]) expect(mode(p)).toBe(0o700);
    expect(mode(d.workspaces)).toBe(0o600);
    expect(readFileSync(d.workspaces, "utf8")).toBe("");
    chmodSync(d.root, 0o755);
    ensureDataDir(d);
    expect(mode(d.root)).toBe(0o700);
  });
});
```

```ts
// test/server/env.test.ts
import { it, expect } from "vitest";
import { allowlistedEnv } from "../../src/server/env";

it("keeps only the seven allowlisted variables (R4)", () => {
  expect(allowlistedEnv({ HOME: "/h", PATH: "/p", FOO: "x", CLAUDECODE: "1", LANG: "C" })).toEqual({ HOME: "/h", PATH: "/p", LANG: "C" });
});
```

```ts
// test/server/store.test.ts
import { describe, it, expect } from "vitest";
import { mkdtempSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase, migrate, currentSchemaVersion } from "../../src/server/store/db";
import { MIGRATIONS } from "../../src/server/store/migrations";
import { insertSessionStartEvent, countSessionStartEvents } from "../../src/server/store/sessionStartEvents";

const fresh = () => openDatabase(join(mkdtempSync(join(tmpdir(), "cfv-db-")), "cfv.db"));
const row = (workspace: string) => ({ sessionId: "s1", workspace, cwd: "/w/a", occurredAt: "2026-12-10T00:00:00Z", receivedAt: "2026-12-10T00:00:01Z", repos: [{ path: "/w/a", head: "a".repeat(40), branch: "main" }] });

describe("store", () => {
  it("opens in WAL mode with file mode 0600", () => {
    const dir = mkdtempSync(join(tmpdir(), "cfv-db-"));
    const db = openDatabase(join(dir, "cfv.db"));
    expect((db.prepare("PRAGMA journal_mode").get() as { journal_mode: string }).journal_mode).toBe("wal");
    expect(statSync(join(dir, "cfv.db")).mode & 0o777).toBe(0o600);
  });

  it("applies migrations once and records them", () => {
    const db = fresh();
    expect(migrate(db)).toBe(1);
    expect(migrate(db)).toBe(1);
    expect(db.prepare("SELECT version, name FROM schema_migrations").all()).toEqual([{ version: 1, name: "session_start_events" }]);
    expect(currentSchemaVersion(db)).toBe(1);
  });

  it("rolls back a failing migration", () => {
    const db = fresh();
    expect(() => migrate(db, [...MIGRATIONS, { version: 2, name: "broken", sql: "CREATE TABLE x (; " }])).toThrow();
    expect(currentSchemaVersion(db)).toBe(1);
  });

  it("keeps the first session start event per session", () => {
    const db = fresh();
    migrate(db);
    expect(insertSessionStartEvent(db, row("/first"))).toBe(true);
    expect(insertSessionStartEvent(db, row("/second"))).toBe(false);
    expect(countSessionStartEvents(db)).toBe(1);
    expect(db.prepare("SELECT workspace FROM session_start_events").get()).toEqual({ workspace: "/first" });
  });
});
```

- [ ] **Step 2: 테스트가 실패하는지 확인한다**

Run: `pnpm vitest run test/server/dataDir.test.ts test/server/env.test.ts test/server/store.test.ts`
Expected: FAIL, 모듈을 찾지 못한다.

- [ ] **Step 3: 모듈을 구현한다**

- `ensureDataDir`: `mkdirSync(..., { recursive: true, mode: 0o700 })` 뒤에 루트 권한을 확인해 0700이 아니면 `chmodSync`한다. `workspaces`는 `writeFileSync(..., "", { flag: "wx", mode: 0o600 })`로 만들고 `EEXIST`는 무시한다(두 열기 명령이 함께 만들 수 있다).
- `openDatabase`: 파일을 0600으로 만든 뒤(없으면 `openSync(file, "a", 0o600)`) `new DatabaseSync(file)`로 열고 `PRAGMA journal_mode=WAL`, `PRAGMA foreign_keys=ON`, `PRAGMA busy_timeout=5000`을 실행한다.
- `migrate`: `schema_migrations`를 `CREATE TABLE IF NOT EXISTS`로 만들고(domain-entities), 적용하지 않은 마이그레이션을 번호 순서로 하나씩 `BEGIN`/`COMMIT`으로 감싸 적용한다. 실패하면 `ROLLBACK`하고 다시 던진다. 끝나면 `currentSchemaVersion`을 돌려준다.
- `MIGRATIONS`: domain-entities의 `session_start_events` SQL을 담은 1번 하나.
- `insertSessionStartEvent`: `INSERT OR IGNORE`, `repos`는 `JSON.stringify`, 바뀐 행 수가 1이면 `true`.

- [ ] **Step 4: 테스트가 통과하는지 확인한다**

Run: `pnpm vitest run test/server && pnpm typecheck`
Expected: PASS.

- [ ] **Step 5: 커밋한다**

```bash
git add src/server test/server
git commit -m "feat(server): 데이터 폴더, 환경 변수 허용 목록, node:sqlite 저장소"
git push
```

---

### Task 3: 서버 정보와 시작 잠금

**Files:**
- Create: `src/server/lifecycle/serverInfo.ts`, `src/server/lifecycle/startLock.ts`
- Test: `test/server/serverInfo.test.ts`, `test/server/startLock.test.ts`

**Interfaces:**
- Produces:
  - `ServerInfoSchema`(Zod), `type ServerInfo`, `readServerInfo(file: string): ServerInfo | null`, `writeServerInfo(file: string, info: ServerInfo): void`, `removeServerInfoIfOwned(file: string, instanceId: string): boolean`
  - `withStartLock<T>(lockDir: string, fn: () => Promise<T>, opts?: { waitMs?: number; staleMs?: number; orphanMs?: number; pollMs?: number }): Promise<T>`(기본 15000, 30000, 5000, 100), `class StartLockTimeoutError extends Error`

- [ ] **Step 1: 실패하는 테스트를 쓴다**

```ts
// test/server/serverInfo.test.ts
import { describe, it, expect } from "vitest";
import { existsSync, mkdtempSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readServerInfo, writeServerInfo, removeServerInfoIfOwned, type ServerInfo } from "../../src/server/lifecycle/serverInfo";

const info: ServerInfo = { app: "code-flow-viewer", version: "0.1.0+1", instanceId: "i-1", pid: 123, port: 47310, key: "k".repeat(43), startedAt: "2026-12-10T00:00:00.000Z" };
const dir = () => mkdtempSync(join(tmpdir(), "cfv-si-"));

describe("serverInfo (R9)", () => {
  it("writes atomically with mode 0600 and reads back", () => {
    const d = dir(); const f = join(d, "server.json");
    writeServerInfo(f, info);
    expect(readServerInfo(f)).toEqual(info);
    expect(statSync(f).mode & 0o777).toBe(0o600);
    expect(readdirSync(d)).toEqual(["server.json"]);
  });

  it("reads missing, broken or foreign files as null", () => {
    const d = dir(); const f = join(d, "server.json");
    expect(readServerInfo(f)).toBeNull();
    writeFileSync(f, "{not json");
    expect(readServerInfo(f)).toBeNull();
    writeFileSync(f, JSON.stringify({ ...info, app: "other" }));
    expect(readServerInfo(f)).toBeNull();
  });

  it("removes the file only for its own instance (R11)", () => {
    const f = join(dir(), "server.json");
    writeServerInfo(f, info);
    expect(removeServerInfoIfOwned(f, "i-2")).toBe(false);
    expect(existsSync(f)).toBe(true);
    expect(removeServerInfoIfOwned(f, "i-1")).toBe(true);
    expect(existsSync(f)).toBe(false);
  });
});
```

```ts
// test/server/startLock.test.ts
import { describe, it, expect } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { withStartLock, StartLockTimeoutError } from "../../src/server/lifecycle/startLock";

const lockDir = () => join(mkdtempSync(join(tmpdir(), "cfv-lock-")), "start.lock");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("startLock (R5)", () => {
  it("serializes concurrent holders and releases after fn, even on throw", async () => {
    const l = lockDir(); const spans: Array<[number, number]> = [];
    const body = async () => { const s = Date.now(); await sleep(150); spans.push([s, Date.now()]); };
    await Promise.all([withStartLock(l, body), withStartLock(l, body)]);
    const [a, b] = spans.sort((x, y) => x[0] - y[0]);
    expect(b![0]).toBeGreaterThanOrEqual(a![1]);
    await expect(withStartLock(l, async () => { throw new Error("x"); })).rejects.toThrow("x");
    expect(existsSync(l)).toBe(false);
    expect(readdirSync(dirname(l))).toEqual([]);   // 임시 폴더와 stale 폴더가 남지 않는다
  });

  it("does not take over a fresh lock folder without owner", async () => {
    const l = lockDir(); mkdirSync(l);
    await expect(withStartLock(l, async () => "x", { waitMs: 300 })).rejects.toBeInstanceOf(StartLockTimeoutError);
  });

  it("takes over a lock folder without owner older than orphanMs", async () => {
    const l = lockDir(); mkdirSync(l); const old = new Date(Date.now() - 10_000); utimesSync(l, old, old);
    await expect(withStartLock(l, async () => "ok", { waitMs: 500 })).resolves.toBe("ok");
  });

  it("takes over a lock whose owner process is dead", async () => {
    const l = lockDir(); mkdirSync(l); writeFileSync(join(l, "owner"), `999999 ${Date.now()}`);
    await expect(withStartLock(l, async () => "ok", { waitMs: 500 })).resolves.toBe("ok");
  });

  it("takes over a lock older than staleMs", async () => {
    const l = lockDir(); mkdirSync(l); writeFileSync(join(l, "owner"), `${process.pid} ${Date.now() - 60_000}`);
    await expect(withStartLock(l, async () => "ok", { waitMs: 500 })).resolves.toBe("ok");
  });

  it("times out while a live holder keeps the lock", async () => {
    const l = lockDir(); let release!: () => void;
    const held = withStartLock(l, () => new Promise<void>((r) => (release = r)));
    await sleep(50);
    await expect(withStartLock(l, async () => "late", { waitMs: 300 })).rejects.toBeInstanceOf(StartLockTimeoutError);
    release(); await held;
  });
});
```

- [ ] **Step 2: 테스트가 실패하는지 확인한다**

Run: `pnpm vitest run test/server/serverInfo.test.ts test/server/startLock.test.ts`
Expected: FAIL, 모듈을 찾지 못한다.

- [ ] **Step 3: 모듈을 구현한다**

- `ServerInfoSchema`: domain-entities의 칸 그대로이되, `instanceId`는 `z.string().min(1)`로만 검사한다(UUID 형식은 보지 않는다).
- `writeServerInfo`: `<file>.<process.pid>.tmp`에 `{ mode: 0o600 }`로 쓰고 `renameSync`한다.
- `withStartLock`: business-logic-model §2 「시작 잠금」의 의사 코드대로 구현한다(임시 폴더에 `owner`를 쓴 뒤 `renameSync`로 잡고, 낡은 잠금은 이름을 바꾼 뒤 `owner`를 다시 확인하고 지운다). 프로세스가 살아 있는지는 `process.kill(pid, 0)`로 보고, `EPERM`은 살아 있는 것으로 본다. 풀 때는 `owner`의 난수가 자기 것일 때만 지운다.

- [ ] **Step 4: 테스트가 통과하는지 확인한다**

Run: `pnpm vitest run test/server && pnpm typecheck`
Expected: PASS.

- [ ] **Step 5: 커밋한다**

```bash
git add src/server/lifecycle test/server
git commit -m "feat(server): server.json 원자적 쓰기와 시작 잠금"
git push
```

---

### Task 4: 분석기 실행 모듈

**Files:**
- Create: `src/shared/api.ts`, `src/server/analyzer/claudeBinary.ts`, `src/server/analyzer/streamJson.ts`, `src/server/analyzer/runClaude.ts`, `src/server/analyzer/probe.ts`, `test/fixtures/fake-claude/claude`(실행 권한), `test/helpers/fakeClaude.ts`
- Test: `test/server/analyzer/claudeBinary.test.ts`, `test/server/analyzer/streamJson.test.ts`, `test/server/analyzer/runClaude.test.ts`, `test/server/analyzer/probe.test.ts`

**Interfaces:**
- Consumes: `allowlistedEnv(src): Record<string, string>`, `ENV_ALLOWLIST`(작업 2), `makeTestHome(): TestHome`, `isAlive(pid): boolean`(작업 1), `waitFor(pred, timeoutMs, intervalMs?): Promise<boolean>`(작업 1)
- Produces:
  - `src/shared/api.ts`: `FailureCodeSchema = z.enum([...아홉 개])`, `type FailureCode`, `type ProbeResult`(domain-entities의 칸)
  - `claudeBinary.ts`: `MIN_CLAUDE_VERSION = "2.1.248"`, `DEFAULT_CLAUDE_FALLBACKS = ["/opt/homebrew/bin/claude", "/usr/local/bin/claude"]`, `findClaude(env: { PATH?: string; HOME?: string }, fallbacks?: string[]): string | null`(PATH, `<HOME>/.local/bin/claude` 다음에 `fallbacks`를 본다. 넘기면 기본 목록을 대체한다), `claudeVersion(path: string, env: Record<string, string>): Promise<string | null>`, `isVersionAtLeast(v: string, min: string): boolean`
  - `streamJson.ts`: `ALLOWED_TOOLS = ["Read", "Grep", "Glob", "StructuredOutput"]`, `parseStreamLine(line: string): StreamMessage | null`, `checkInit(msg: StreamMessage): { ok: true } | { ok: false; detail: string }`, `countToolUses(msg: StreamMessage): number`
  - `runClaude.ts`: `interface AnalyzerCall`(domain-entities, `onSpawn` 포함), `type AnalyzerOutcome`(domain-entities), `buildClaudeArgs(call: AnalyzerCall): string[]`, `runClaude(call: AnalyzerCall, deps: { claudePath: string; env: NodeJS.ProcessEnv }): Promise<AnalyzerOutcome>`
  - `probe.ts`의 상수: `PROBE_PROMPT`, `PROBE_SCHEMA`(R32의 값 그대로)
  - `probe.ts`: `class ProbeBusyError extends Error`, `class ProbeRunner { constructor(deps: { runsDir: string; env: NodeJS.ProcessEnv; claudeFallbacks?: string[]; timeoutMs?: number }); readonly running: boolean; readonly last: ProbeResult | null; run(): Promise<ProbeResult>; cancel(): void }`
  - 테스트 도우미 `test/helpers/fakeClaude.ts`: `type FakeScenario = { name: "success" | "bad-init" | "no-init" | "hang" | "stubborn" | "exit1" | "no-structured" | "error-result"; version?: string }`, `installFakeClaude(t: TestHome, scenario?: FakeScenario): string`(경로 반환, 기본 `success`), `setFakeScenario(t: TestHome, scenario: FakeScenario): void`, `readFakeClaudeLast(t: TestHome): { argv: string[]; envKeys: string[]; stdin: string; cwd: string; pid: number; childPid?: number } | null`

- [ ] **Step 1: 가짜 `claude`를 쓴다**

`test/fixtures/fake-claude/claude`는 `#!/usr/bin/env node` ESM 스크립트다. 시나리오는 `$HOME/.fake-claude.json`에서 읽는다(서버의 환경 변수 허용 목록을 통과하는 값이 HOME뿐이기 때문이다). 출력은 모두 손으로 쓴 최소 칸만 담는다(R40).

- `--version`: `<version ?? "2.1.330"> (Claude Code)`를 출력하고 끝 코드 0.
- 그 밖: 표준 입력을 끝까지 읽고 `$HOME/.fake-claude-last.json`에 `{ argv, envKeys: Object.keys(process.env).sort(), stdin, cwd: process.cwd(), pid: process.pid }`를 쓴 뒤 시나리오대로 한다. `INIT_OK = {"type":"system","subtype":"init","tools":["Read","Grep","Glob","StructuredOutput"],"mcp_servers":[]}`.
  - `success`: 표준 오류에 `warning: fake`를 쓰고, 표준 출력에 `INIT_OK`, `not json`, `{"type":"rate_limit_event"}`, `{"type":"assistant","message":{"content":[{"type":"tool_use","id":"t1","name":"Glob","input":{}}]}}`, `{"type":"user","message":{"content":[]}}`, `{"type":"assistant","message":{"content":[{"type":"tool_use","id":"t2","name":"StructuredOutput","input":{"ok":true}}]}}`, `{"type":"result","subtype":"success","is_error":false,"num_turns":2,"structured_output":{"ok":true}}`를 한 줄씩 쓰고 끝 코드 0.
  - `bad-init`: `{"type":"system","subtype":"init","tools":["Read","Grep","Glob","StructuredOutput","Bash"],"mcp_servers":[{"name":"x"}]}`를 쓰고 60초 잔다.
  - `no-init`: `{"type":"result","subtype":"success","is_error":false,"num_turns":1,"structured_output":{"ok":true}}`만 쓰고 끝 코드 0.
  - `hang`: `INIT_OK`를 쓰고 60초 잔다.
  - `stubborn`: SIGTERM을 무시하도록(`process.on("SIGTERM", () => {})`) 하고, 자식 `sleep 60`을 같은 프로세스 그룹에 띄워 그 pid를 last 파일의 `childPid`에 덧붙여 쓴 뒤 `INIT_OK`를 쓰고 60초 잔다.
  - `exit1`: 표준 오류에 `boom`을 쓰고 끝 코드 1.
  - `no-structured`: `INIT_OK`, `{"type":"result","subtype":"success","is_error":false,"num_turns":1}`, 끝 코드 0.
  - `error-result`: `INIT_OK`, `{"type":"result","subtype":"error_max_turns","is_error":true,"result":"max turns reached"}`, 끝 코드 1.

`installFakeClaude`는 이 파일을 `t.fakeBin/claude`로 복사해 0755로 두고 시나리오 파일을 쓴다.

- [ ] **Step 2: 실패하는 테스트를 쓴다**

```ts
// test/server/analyzer/claudeBinary.test.ts
import { describe, it, expect, afterEach } from "vitest";
import { copyFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { makeTestHome, type TestHome } from "../../helpers/testHome";
import { installFakeClaude } from "../../helpers/fakeClaude";
import { findClaude, claudeVersion, isVersionAtLeast, DEFAULT_CLAUDE_FALLBACKS } from "../../../src/server/analyzer/claudeBinary";

let t: TestHome; afterEach(() => t?.cleanup());

describe("claudeBinary", () => {
  it("finds claude on PATH first, then <HOME>/.local/bin (R24)", () => {
    t = makeTestHome(); const fake = installFakeClaude(t);
    expect(findClaude({ PATH: t.env.PATH, HOME: t.home }, [])).toBe(fake);
    expect(findClaude({ PATH: "/usr/bin:/bin", HOME: t.home }, [])).toBeNull();
    mkdirSync(join(t.home, ".local/bin"), { recursive: true });
    copyFileSync(fake, join(t.home, ".local/bin/claude"));
    expect(findClaude({ PATH: "/usr/bin:/bin", HOME: t.home }, [])).toBe(join(t.home, ".local/bin/claude"));
    expect(DEFAULT_CLAUDE_FALLBACKS).toEqual(["/opt/homebrew/bin/claude", "/usr/local/bin/claude"]);
  });

  it("reads the version and compares it (R25)", async () => {
    t = makeTestHome(); const fake = installFakeClaude(t, { name: "success", version: "2.1.100" });
    expect(await claudeVersion(fake, t.env as Record<string, string>)).toBe("2.1.100");
    expect(isVersionAtLeast("2.1.248", "2.1.248")).toBe(true);
    expect(isVersionAtLeast("2.1.247", "2.1.248")).toBe(false);
    expect(isVersionAtLeast("2.2.0", "2.1.248")).toBe(true);
    expect(isVersionAtLeast("10.0.0", "2.1.248")).toBe(true);
  });
});
```

```ts
// test/server/analyzer/streamJson.test.ts
import { it, expect } from "vitest";
import { parseStreamLine, checkInit } from "../../../src/server/analyzer/streamJson";

it("skips non-JSON lines and keeps unknown types (R29)", () => {
  expect(parseStreamLine("not json")).toBeNull();
  expect(parseStreamLine('{"type":"rate_limit_event"}')).toEqual({ type: "rate_limit_event" });
});

it("compares tools as a set and requires no MCP servers (R28)", () => {
  const init = (tools: string[], mcp: unknown[] = []) => ({ type: "system", subtype: "init", tools, mcp_servers: mcp });
  expect(checkInit(init(["Glob", "StructuredOutput", "Read", "Grep"]))).toEqual({ ok: true });
  const missing = checkInit(init(["Read", "Grep", "Glob"]));
  expect(missing.ok).toBe(false);
  expect(!missing.ok && missing.detail).toContain("StructuredOutput");
  const extra = checkInit(init(["Read", "Grep", "Glob", "StructuredOutput", "Bash"], [{ name: "x" }]));
  expect(!extra.ok && extra.detail).toContain("Bash");
  expect(!extra.ok && extra.detail).toContain("MCP 1");
});
```

```ts
// test/server/analyzer/runClaude.test.ts
import { describe, it, expect, afterEach } from "vitest";
import { makeTestHome, type TestHome } from "../../helpers/testHome";
import { installFakeClaude, readFakeClaudeLast } from "../../helpers/fakeClaude";
import { waitFor } from "../../helpers/wait";
import { isAlive } from "../../helpers/proc";
import { ENV_ALLOWLIST } from "../../../src/server/env";
import { buildClaudeArgs, runClaude, type AnalyzerCall } from "../../../src/server/analyzer/runClaude";

const SCHEMA = { type: "object", properties: { ok: { type: "boolean" } }, required: ["ok"] };
let t: TestHome; afterEach(() => t?.cleanup());
const call = (over: Partial<AnalyzerCall> = {}): AnalyzerCall => ({ prompt: "hello", jsonSchema: SCHEMA, cwd: t.home, timeoutMs: 10_000, ...over });
const fakeGone = () => { const l = readFakeClaudeLast(t); return l !== null && !isAlive(l.pid); };

describe("runClaude", () => {
  it("builds the fixed argument list (R26)", () => {
    t = makeTestHome();
    expect(buildClaudeArgs(call({ addDirs: ["/a", "/b"], model: "m", maxTurns: 3 }))).toEqual([
      "-p", "--restricted", "--safe-mode", "--strict-mcp-config", "--tools", "Read,Grep,Glob",
      "--no-session-persistence", "--output-format", "stream-json", "--verbose",
      "--json-schema", JSON.stringify(SCHEMA), "--add-dir", "/a", "--add-dir", "/b", "--model", "m", "--max-turns", "3",
    ]);
  });

  it("returns structured output, counts tools, filters env, tolerates stderr (R4, R29, R30)", async () => {
    t = makeTestHome(); const fake = installFakeClaude(t); const spawned: number[] = [];
    const out = await runClaude(call({ onSpawn: (pid) => spawned.push(pid) }), { claudePath: fake, env: { ...t.env, CFV_SENTINEL: "1", CLAUDECODE: "1" } });
    expect(out).toMatchObject({ ok: true, structuredOutput: { ok: true }, numTurns: 2, toolCalls: 2 });
    const last = readFakeClaudeLast(t)!;
    expect(spawned).toEqual([last.pid]);
    expect(last.stdin).toBe("hello");
    for (const k of last.envKeys) expect(ENV_ALLOWLIST as readonly string[]).toContain(k);
  });

  it("fails the start check and kills the process group (R28, R31)", async () => {
    t = makeTestHome(); const fake = installFakeClaude(t, { name: "bad-init" });
    const out = await runClaude(call(), { claudePath: fake, env: t.env });
    expect(out).toMatchObject({ ok: false, failure: "start_check_failed" });
    expect(await waitFor(fakeGone, 5000)).toBe(true);
  });

  it("rejects a result that came without system/init (R28)", async () => {
    t = makeTestHome(); const fake = installFakeClaude(t, { name: "no-init" });
    const out = await runClaude(call(), { claudePath: fake, env: t.env });
    expect(out).toMatchObject({ ok: false, failure: "start_check_failed" });
    expect(!out.ok && out.detail).toContain("system/init");
  });

  it("times out and cancels (R30, R31)", async () => {
    t = makeTestHome(); const fake = installFakeClaude(t, { name: "hang" });
    expect(await runClaude(call({ timeoutMs: 2000 }), { claudePath: fake, env: t.env })).toMatchObject({ ok: false, failure: "timeout" });
    expect(await waitFor(fakeGone, 5000)).toBe(true);
    const ac = new AbortController(); setTimeout(() => ac.abort(), 1000);
    expect(await runClaude(call({ signal: ac.signal }), { claudePath: fake, env: t.env })).toMatchObject({ ok: false, failure: "cancelled" });
  });

  it("kills the whole process group and escalates to SIGKILL (R27, R31)", async () => {
    t = makeTestHome(); const fake = installFakeClaude(t, { name: "stubborn" });
    expect(await runClaude(call({ timeoutMs: 2000 }), { claudePath: fake, env: t.env })).toMatchObject({ ok: false, failure: "timeout" });
    const last = readFakeClaudeLast(t)!;
    expect(await waitFor(() => !isAlive(last.pid) && !isAlive(last.childPid!), 6000)).toBe(true);
  });

  it("does not spawn when already aborted, and reports spawn errors (R30)", async () => {
    t = makeTestHome(); const fake = installFakeClaude(t);
    const ac = new AbortController(); ac.abort();
    expect(await runClaude(call({ signal: ac.signal }), { claudePath: fake, env: t.env })).toMatchObject({ ok: false, failure: "cancelled" });
    expect(readFakeClaudeLast(t)).toBeNull();
    const missing = await runClaude(call(), { claudePath: `${t.home}/no-such-claude`, env: t.env });
    expect(missing).toMatchObject({ ok: false, failure: "process_exit" });
    expect(!missing.ok && missing.detail).toContain("ENOENT");
  });

  it("separates process exit from schema mismatch (R30)", async () => {
    t = makeTestHome(); const fake = installFakeClaude(t, { name: "exit1" });
    const exit = await runClaude(call(), { claudePath: fake, env: t.env });
    expect(exit).toMatchObject({ ok: false, failure: "process_exit" });
    expect(!exit.ok && exit.detail).toContain("boom");
    installFakeClaude(t, { name: "no-structured" });
    expect(await runClaude(call(), { claudePath: fake, env: t.env })).toMatchObject({ ok: false, failure: "schema_mismatch" });
    installFakeClaude(t, { name: "error-result" });
    const err = await runClaude(call(), { claudePath: fake, env: t.env });
    expect(!err.ok && err.detail).toContain("error_max_turns");
  });
});
```

```ts
// test/server/analyzer/probe.test.ts
import { describe, it, expect, afterEach } from "vitest";
import { mkdirSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { makeTestHome, type TestHome } from "../../helpers/testHome";
import { installFakeClaude, readFakeClaudeLast } from "../../helpers/fakeClaude";
import { ProbeRunner, ProbeBusyError, PROBE_PROMPT, PROBE_SCHEMA } from "../../../src/server/analyzer/probe";

let t: TestHome; afterEach(() => t?.cleanup());
const runner = (env = t.env) => { const runsDir = join(t.home, "runs"); mkdirSync(runsDir, { recursive: true }); return { runsDir, p: new ProbeRunner({ runsDir, env, claudeFallbacks: [] }) }; };

describe("ProbeRunner (R32)", () => {
  it("runs one probe in runs/probe-<uuid>, records the result and cleans up", async () => {
    t = makeTestHome(); const fake = installFakeClaude(t); const { runsDir, p } = runner();
    const r = await p.run();
    expect(r).toMatchObject({ outcome: "ok", claudePath: fake, claudeVersion: "2.1.330", toolCalls: 2, detail: null });
    expect(p.last).toEqual(r);
    expect(readdirSync(runsDir)).toEqual([]);
    const last = readFakeClaudeLast(t)!;
    expect(last.cwd.startsWith(join(runsDir, "probe-"))).toBe(true);
    expect(last.argv.slice(-2)).toEqual(["--max-turns", "3"]);
    expect(PROBE_PROMPT).toBe("Reply via StructuredOutput with ok=true. Do not use any other tool.");
    expect(PROBE_SCHEMA).toEqual({ type: "object", properties: { ok: { type: "boolean" } }, required: ["ok"] });
    expect(last.stdin).toBe(PROBE_PROMPT);
    expect(last.argv[last.argv.indexOf("--json-schema") + 1]).toBe(JSON.stringify(PROBE_SCHEMA));
  });

  it("rejects a second probe while one is running, and cancels", async () => {
    t = makeTestHome(); installFakeClaude(t, { name: "hang" }); const { p } = runner();
    const first = p.run();
    await expect(p.run()).rejects.toBeInstanceOf(ProbeBusyError);
    expect(p.running).toBe(true);
    p.cancel();
    expect((await first).outcome).toBe("cancelled");
  });

  it("reports a missing or too old claude as start_check_failed (R24, R25)", async () => {
    t = makeTestHome(); installFakeClaude(t, { name: "success", version: "2.1.100" });
    const old = await runner().p.run();
    expect(old.outcome).toBe("start_check_failed");
    expect(old.detail).toContain("2.1.248");
    const none = await runner({ ...t.env, PATH: "/usr/bin:/bin" }).p.run();
    expect(none).toMatchObject({ outcome: "start_check_failed", claudePath: null });
    expect(none.detail).toContain("찾지 못했습니다");
  });
});
```

- [ ] **Step 3: 테스트가 실패하는지 확인한다**

Run: `pnpm vitest run test/server/analyzer`
Expected: FAIL, 모듈을 찾지 못한다.

- [ ] **Step 4: 모듈을 구현한다**

- `findClaude`: R24의 순서. 실행 가능 여부는 `accessSync(p, constants.X_OK)`로 본다.
- `claudeVersion`: `execFile(path, ["--version"], { env, timeout: 10000 })`의 출력에서 `^(\d+\.\d+\.\d+)`를 읽는다.
- `runClaude`: business-logic-model §2 「분석기 호출」의 의사 코드대로 구현한다. 이미 중단된 `signal`, spawn과 표준 입력의 `error` 이벤트, init 없이 온 `result`를 의사 코드대로 다룬다. 줄 나누기는 `node:readline`의 `createInterface({ input: child.stdout })`를 쓴다. 실패 설명의 길이는 R30을 따르고, 프로세스 그룹 끝내기는 R31(`process.kill(-pid, "SIGTERM")`, 3초 뒤 `SIGKILL`)이다. `env`에는 `allowlistedEnv`를 건다.
- `ProbeRunner.run()`: 돌고 있으면 `ProbeBusyError`를 던진다. `running`과 AbortController는 첫 `await`보다 먼저 만들어서, 바로 뒤에 온 두 번째 호출도 거절되고 `claudeVersion`을 기다리는 동안 온 `cancel()`도 놓치지 않게 한다(business-logic-model §2의 마지막 문단). `findClaude(env, claudeFallbacks)`, `claudeVersion`, 버전 비교(R24, R25) 뒤 `runs/probe-<randomUUID()>/`를 만들고 R32의 프롬프트, 스키마, `maxTurns: 3`, `timeoutMs`(기본 120000)로 `runClaude`를 부른다. `finally`에서 폴더를 지운다. `detail`은 500자에서 자른다. 시각은 `new Date().toISOString()`이다.

- [ ] **Step 5: 테스트가 통과하는지 확인한다**

Run: `pnpm vitest run test/server/analyzer && pnpm typecheck`
Expected: PASS.

- [ ] **Step 6: 커밋한다**

```bash
git add src/shared/api.ts src/server/analyzer test/fixtures test/helpers/fakeClaude.ts test/server/analyzer
git commit -m "feat(analyzer): claude -p 실행 모듈, 시작 점검, 점검 호출"
git push
```

---

### Task 5: HTTP 앱과 보안

**Files:**
- Create: `src/server/http/security.ts`, `src/server/http/openTokens.ts`, `src/server/http/webAssets.ts`, `src/server/http/app.ts`
- Modify: `src/shared/api.ts`(응답 타입 더하기)
- Test: `test/server/http/security.test.ts`, `test/server/http/openTokens.test.ts`, `test/server/http/webAssets.test.ts`, `test/server/http/app.test.ts`

**Interfaces:**
- Consumes: `type ProbeResult`(작업 4, `src/shared/api.ts`), `class ProbeBusyError`(작업 4, `src/server/analyzer/probe.ts`)
- Produces:
  - `src/shared/api.ts`: `type HealthResponse`, `type OpenTokenResponse`, `type StopResponse`, `type StatusResponse`(domain-entities)
  - `security.ts`: `isAllowedHost(host: string | undefined, port: number): boolean`, `isAllowedOrigin(origin: string | undefined, port: number): boolean`, `keysEqual(given: string | undefined, key: string): boolean`, `readCookie(header: string | undefined, name: string): string | null`, `SECURITY_HEADERS: Record<string, string>`
  - `openTokens.ts`: `class OpenTokens { constructor(opts?: { ttlMs?: number; max?: number; now?: () => number }); issue(): string; consume(token: string | undefined): boolean }`(기본 600000, 20), `class WebSessions { create(): string; has(id: string | null): boolean }`
  - `webAssets.ts`: `type WebAsset = { body: Buffer; contentType: string }`, `loadWebAssets(dir: string): Map<string, WebAsset>`(키는 `/index.html`, `/assets/x.js` 같은 URL 경로, 폴더가 없으면 빈 Map), `contentTypeFor(path: string): string`
  - `app.ts`: `interface AppDeps { key: string; port: () => number; health: () => HealthResponse; status: () => StatusResponse; tokens: OpenTokens; sessions: WebSessions; assets: Map<string, WebAsset>; probe: { run(): Promise<ProbeResult> }; onStopRequested: () => void; log: (line: string) => void }`, `buildApp(deps: AppDeps): FastifyInstance`

- [ ] **Step 1: 실패하는 테스트를 쓴다**

```ts
// test/server/http/security.test.ts
import { it, expect } from "vitest";
import { isAllowedHost, isAllowedOrigin, keysEqual, readCookie } from "../../../src/server/http/security";

it("allows only loopback Host on the real port (R14)", () => {
  expect(isAllowedHost("127.0.0.1:47310", 47310)).toBe(true);
  expect(isAllowedHost("localhost:47310", 47310)).toBe(true);
  for (const h of ["127.0.0.1", "127.0.0.1:47311", "evil.test:47310", undefined]) expect(isAllowedHost(h, 47310)).toBe(false);
});

it("allows only the server's own Origin (R20)", () => {
  expect(isAllowedOrigin("http://127.0.0.1:47310", 47310)).toBe(true);
  expect(isAllowedOrigin("http://localhost:47310", 47310)).toBe(true);
  for (const o of ["https://127.0.0.1:47310", "http://127.0.0.1:9999", "null", undefined]) expect(isAllowedOrigin(o, 47310)).toBe(false);
});

it("compares keys and reads the session cookie (R15, R16)", () => {
  expect(keysEqual("abc", "abc")).toBe(true);
  expect(keysEqual("abd", "abc")).toBe(false);
  expect(keysEqual("ab", "abc")).toBe(false);
  expect(keysEqual(undefined, "abc")).toBe(false);
  expect(readCookie("a=1; cfv_session=xyz; b=2", "cfv_session")).toBe("xyz");
  expect(readCookie("a=1", "cfv_session")).toBeNull();
  expect(readCookie("cfv_session=", "cfv_session")).toBeNull();
});
```

```ts
// test/server/http/openTokens.test.ts
import { it, expect } from "vitest";
import { OpenTokens } from "../../../src/server/http/openTokens";

it("issues single-use tokens that expire and are capped (R17)", () => {
  let now = 0; const tokens = new OpenTokens({ now: () => now });
  const a = tokens.issue();
  expect(a).toMatch(/^[A-Za-z0-9_-]{43}$/);
  expect(tokens.consume(a)).toBe(true);
  expect(tokens.consume(a)).toBe(false);
  const b = tokens.issue(); now += 600_001;
  expect(tokens.consume(b)).toBe(false);
  const first = tokens.issue();
  for (let i = 0; i < 20; i++) tokens.issue();
  expect(tokens.consume(first)).toBe(false);
  expect(tokens.consume(undefined)).toBe(false);
});
```

```ts
// test/server/http/webAssets.test.ts
import { it, expect } from "vitest";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadWebAssets, contentTypeFor } from "../../../src/server/http/webAssets";

it("loads nested files by URL path, and an empty Map when the folder is missing (R33)", () => {
  const dir = mkdtempSync(join(tmpdir(), "cfv-wa-"));
  mkdirSync(join(dir, "assets")); writeFileSync(join(dir, "index.html"), "<p>x</p>"); writeFileSync(join(dir, "assets", "a.js"), "1");
  const m = loadWebAssets(dir);
  expect([...m.keys()].sort()).toEqual(["/assets/a.js", "/index.html"]);
  expect(m.get("/assets/a.js")).toEqual({ body: Buffer.from("1"), contentType: "text/javascript; charset=utf-8" });
  expect(loadWebAssets(join(dir, "missing")).size).toBe(0);
});

it("maps extensions to content types (R34)", () => {
  expect(["a.html", "a.js", "a.css", "a.svg", "a.json", "a.png", "a.ico", "a.woff2", "a.map"].map(contentTypeFor)).toEqual([
    "text/html; charset=utf-8", "text/javascript; charset=utf-8", "text/css; charset=utf-8", "image/svg+xml",
    "application/json", "image/png", "image/x-icon", "font/woff2", "application/octet-stream",
  ]);
});
```

```ts
// test/server/http/app.test.ts
import { describe, it, expect, beforeEach, vi } from "vitest";
import { buildApp, type AppDeps } from "../../../src/server/http/app";
import { OpenTokens, WebSessions } from "../../../src/server/http/openTokens";
import { ProbeBusyError } from "../../../src/server/analyzer/probe";

const PORT = 47310; const KEY = "k".repeat(43); const HOST = { host: `127.0.0.1:${PORT}` };
const ORIGIN = `http://127.0.0.1:${PORT}`;
const probeResult = { startedAt: "s", finishedAt: "f", claudePath: "/c", claudeVersion: "2.1.330", outcome: "ok" as const, detail: null, durationMs: 1, toolCalls: 2 };
let deps: AppDeps; let logs: string[];

beforeEach(() => {
  logs = [];
  deps = {
    key: KEY, port: () => PORT, tokens: new OpenTokens(), sessions: new WebSessions(),
    health: () => ({ app: "code-flow-viewer", version: "v", instanceId: "i", pid: 1, port: PORT, startedAt: "s", busy: false }),
    status: () => ({ app: "code-flow-viewer", version: "v", instanceId: "i", startedAt: "s", dataDir: "/d", schemaVersion: 1, sessionStartEvents: 0, probeRunning: false, lastProbe: null }),
    assets: new Map([["/index.html", { body: Buffer.from("<!doctype html><title>x</title>"), contentType: "text/html; charset=utf-8" }], ["/assets/app.js", { body: Buffer.from("1"), contentType: "text/javascript; charset=utf-8" }]]),
    probe: { run: vi.fn(async () => probeResult) }, onStopRequested: vi.fn(), log: (l) => logs.push(l),
  };
});

async function login(app: ReturnType<typeof buildApp>) {
  const url = new URL((await app.inject({ method: "POST", url: "/cli/open-token", headers: { ...HOST, "x-cfv-key": KEY } })).json().url);
  const res = await app.inject({ method: "GET", url: `/open${url.search}`, headers: HOST });
  return { res, token: url.searchParams.get("token")!, cookie: String(res.headers["set-cookie"]).split(";")[0]! };
}

describe("buildApp", () => {
  it("R14 rejects foreign Host on every route", async () => {
    const app = buildApp(deps);
    const foreign = await app.inject({ url: "/cli/health", headers: { host: `evil.test:${PORT}`, "x-cfv-key": KEY } });
    expect([foreign.statusCode, foreign.json()]).toEqual([403, { error: "host_not_allowed" }]);
    expect((await app.inject({ url: "/cli/health", headers: { host: `localhost:${PORT}`, "x-cfv-key": KEY } })).statusCode).toBe(200);
  });

  it("R15 guards the CLI routes with the key and refuses Origin", async () => {
    const app = buildApp(deps);
    const noKey = await app.inject({ url: "/cli/health", headers: HOST });
    expect([noKey.statusCode, noKey.json()]).toEqual([401, { error: "bad_key" }]);
    expect((await app.inject({ url: "/cli/health", headers: { ...HOST, "x-cfv-key": "x".repeat(43) } })).statusCode).toBe(401);
    const withOrigin = await app.inject({ url: "/cli/health", headers: { ...HOST, "x-cfv-key": KEY, origin: ORIGIN } });
    expect([withOrigin.statusCode, withOrigin.json()]).toEqual([403, { error: "origin_not_allowed" }]);
    const ok = await app.inject({ url: "/cli/health", headers: { ...HOST, "x-cfv-key": KEY } });
    expect(ok.json()).toEqual(deps.health());
    const tok = await app.inject({ method: "POST", url: "/cli/open-token", headers: { ...HOST, "x-cfv-key": KEY } });
    expect(tok.json().url).toMatch(/^http:\/\/127\.0\.0\.1:47310\/open\?token=[A-Za-z0-9_-]{43}$/);
    const stop = await app.inject({ method: "POST", url: "/cli/stop", headers: { ...HOST, "x-cfv-key": KEY } });
    expect(stop.json()).toEqual({ stopping: true });
    await new Promise((r) => setImmediate(r));
    expect(deps.onStopRequested).toHaveBeenCalledTimes(1);
  });

  it("R16 R18 exchanges a token for a cookie once", async () => {
    const app = buildApp(deps);
    const { res, token } = await login(app);
    expect(res.statusCode).toBe(303);
    expect(res.headers.location).toBe("/");
    expect(res.headers["cache-control"]).toBe("no-store");
    expect(String(res.headers["set-cookie"])).toMatch(/^cfv_session=[A-Za-z0-9_-]{43}; HttpOnly; SameSite=Strict; Path=\/$/);
    const again = await app.inject({ url: `/open?token=${token}`, headers: HOST });
    expect(again.statusCode).toBe(401);
    expect(again.body).toContain("/code-flow-viewer:open");
  });

  it("R19 requires the cookie elsewhere", async () => {
    const app = buildApp(deps);
    expect((await app.inject({ url: "/", headers: HOST })).statusCode).toBe(401);
    expect((await app.inject({ url: "/api/status", headers: HOST })).json()).toEqual({ error: "no_session" });
    const { cookie } = await login(app);
    expect((await app.inject({ url: "/api/status", headers: { ...HOST, cookie } })).json()).toEqual(deps.status());
    const page = await app.inject({ url: "/", headers: { ...HOST, cookie } });
    expect(page.headers["content-type"]).toBe("text/html; charset=utf-8");
    expect((await app.inject({ url: "/assets/app.js", headers: { ...HOST, cookie } })).headers["content-type"]).toBe("text/javascript; charset=utf-8");
  });

  it("R20 checks Origin on state-changing requests and maps busy to 409", async () => {
    const app = buildApp(deps); const { cookie } = await login(app);
    const post = (origin?: string) => app.inject({ method: "POST", url: "/api/analyzer/probe", headers: { ...HOST, cookie, ...(origin ? { origin } : {}) } });
    expect((await post()).statusCode).toBe(403);
    expect((await post("http://127.0.0.1:9999")).statusCode).toBe(403);
    expect((await post(ORIGIN)).json()).toEqual(probeResult);
    const busyApp = buildApp({ ...deps, probe: { run: async () => { throw new ProbeBusyError(); } } });
    const busyLogin = await login(busyApp);
    const busy = await busyApp.inject({ method: "POST", url: "/api/analyzer/probe", headers: { ...HOST, cookie: busyLogin.cookie, origin: ORIGIN } });
    expect(busy.statusCode).toBe(409);
    expect(busy.json()).toEqual({ error: "probe_running" });
  });

  it("R21 R22 adds security headers everywhere and no CORS", async () => {
    const app = buildApp(deps); const { cookie } = await login(app);
    for (const r of [
      await app.inject({ url: "/nope", headers: { ...HOST, cookie } }),
      await app.inject({ url: "/cli/health", headers: { ...HOST, "x-cfv-key": KEY } }),
      await app.inject({ url: "/api/status", headers: HOST }),
      await app.inject({ method: "OPTIONS", url: "/api/status", headers: { ...HOST, cookie, origin: "http://evil.test" } }),
    ]) {
      expect(r.headers["content-security-policy"]).toBe("default-src 'self'");
      expect(r.headers["x-content-type-options"]).toBe("nosniff");
      expect(r.headers["referrer-policy"]).toBe("no-referrer");
      expect(r.headers["access-control-allow-origin"]).toBeUndefined();
    }
    expect((await app.inject({ url: "/api/status", headers: { ...HOST, cookie } })).headers["cache-control"]).toBe("no-store");
    expect((await app.inject({ url: "/cli/health", headers: { ...HOST, "x-cfv-key": KEY } })).headers["cache-control"]).toBe("no-store");
    expect((await app.inject({ method: "OPTIONS", url: "/api/status", headers: { ...HOST, cookie, origin: ORIGIN } })).statusCode).toBe(404);
  });

  it("R23 never logs secrets", async () => {
    const app = buildApp(deps); const { token, cookie } = await login(app);
    await app.inject({ url: "/api/status", headers: { ...HOST, cookie } });
    const all = logs.join("\n");
    for (const secret of [KEY, token, cookie.split("=")[1]!]) expect(all).not.toContain(secret);
    for (const l of logs) expect(l).toMatch(/^(GET|POST|OPTIONS) \/\S* \d{3} \d+ms$/);
  });

  it("R33 answers 503 when web assets are missing", async () => {
    const app = buildApp({ ...deps, assets: new Map() }); const { cookie } = await login(app);
    const res = await app.inject({ url: "/", headers: { ...HOST, cookie } });
    expect(res.statusCode).toBe(503);
    expect(res.body).toContain("pnpm build");
  });
});
```

- [ ] **Step 2: 테스트가 실패하는지 확인한다**

Run: `pnpm vitest run test/server/http`
Expected: FAIL, 모듈을 찾지 못한다.

- [ ] **Step 3: 모듈을 구현한다**

- Fastify는 `Fastify({ logger: false })`로 만든다.
- 순서: `onRequest`에서 Host(R14) → 경로가 `/cli/`로 시작하면 `Origin` 거부와 키 검사(R15) → `/open`이 아니면 쿠키 검사(R19) → GET, HEAD가 아니면 `Origin` 검사(R20). 거부 응답의 본문은 business-rules의 값 그대로다.
- `onSend`에서 `SECURITY_HEADERS`와, `/cli/`, `/open`, `/api/`이면 `Cache-Control: no-store`를 붙인다(R21). `onResponse`에서 쿼리를 뺀 경로로 로그 한 줄을 쓴다(R23). 걸린 시간은 `Math.round(reply.elapsedTime)`의 정수 ms다.
- `/cli/stop`은 `{ stopping: true }`를 보낸 뒤 `setImmediate(deps.onStopRequested)`를 부른다.
- `POST /api/analyzer/probe`는 `ProbeBusyError`를 409 `{"error":"probe_running"}`로 바꾼다.
- 화면 라우트는 `GET /*` 하나로 두고, `/`를 `/index.html`로 바꿔 `assets`에서 찾는다(R33, R34). 없으면 404, `assets`가 비었으면 503.
- 401·503 HTML의 문구는 business-rules R18, R19, R33 그대로다.

- [ ] **Step 4: 테스트가 통과하는지 확인한다**

Run: `pnpm vitest run test/server/http && pnpm typecheck`
Expected: PASS.

- [ ] **Step 5: 커밋한다**

```bash
git add src/shared/api.ts src/server/http test/server/http
git commit -m "feat(http): Host·키·쿠키·Origin 검사, 열기 토큰, 보안 헤더, 화면 파일"
git push
```

---

### Task 6: inbox와 시작 복구

**Files:**
- Create: `src/server/inbox.ts`, `src/server/lifecycle/recovery.ts`
- Test: `test/server/inbox.test.ts`, `test/server/recovery.test.ts`

**Interfaces:**
- Consumes: `DataDir`, `dataDirPaths(home): DataDir`, `ensureDataDir(d): void`, `openDatabase(file): DatabaseSync`, `migrate(db): number`, `insertSessionStartEvent(db, row): boolean`(작업 2)
- Produces:
  - `SessionStartEventFileSchema`(Zod, domain-entities), `interface IngestResult { inserted: number; duplicates: number; rejected: number }`, `ingestInbox(d: DataDir, db: DatabaseSync, opts?: { now?: () => Date; log?: (line: string) => void }): IngestResult`
  - `recoverOnStart(d: DataDir, db: DatabaseSync, log: (line: string) => void): { clearedRuns: number; inbox: IngestResult }`

- [ ] **Step 1: 실패하는 테스트를 쓴다**

```ts
// test/server/inbox.test.ts
import { describe, it, expect } from "vitest";
import { existsSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dataDirPaths, ensureDataDir } from "../../src/server/dataDir";
import { openDatabase, migrate } from "../../src/server/store/db";
import { ingestInbox } from "../../src/server/inbox";

const setup = () => { const d = dataDirPaths(mkdtempSync(join(tmpdir(), "cfv-in-"))); ensureDataDir(d); const db = openDatabase(d.db); migrate(db); return { d, db }; };
const event = (workspace: string, head = "a".repeat(40)) => JSON.stringify({ v: 1, type: "session-start", at: "2026-12-10T00:00:00Z", workspace, cwd: `${workspace}/api`, hookInput: { session_id: "s1", source: "startup" }, repos: [{ path: `${workspace}/api`, head, branch: "main" }] });

describe("ingestInbox (R35)", () => {
  it("stores the first event per session in name order and deletes the files", () => {
    const { d, db } = setup();
    writeFileSync(join(d.inbox, "session-start-200-1.json"), event("/second"));
    writeFileSync(join(d.inbox, "session-start-100-1.json"), event("/first"));
    expect(ingestInbox(d, db)).toEqual({ inserted: 1, duplicates: 1, rejected: 0 });
    expect(db.prepare("SELECT workspace FROM session_start_events").get()).toEqual({ workspace: "/first" });
    expect(readdirSync(d.inbox).filter((n) => n.endsWith(".json"))).toEqual([]);
  });

  it("moves broken files to rejected/ and ignores temp files", () => {
    const { d, db } = setup();
    writeFileSync(join(d.inbox, "session-start-1-1.json"), "{broken");
    writeFileSync(join(d.inbox, "session-start-2-1.json"), event("/w", "xyz"));
    writeFileSync(join(d.inbox, ".session-start-3-1.tmp"), event("/w"));
    expect(ingestInbox(d, db)).toEqual({ inserted: 0, duplicates: 0, rejected: 2 });
    expect(readdirSync(d.inboxRejected).sort()).toEqual(["session-start-1-1.json", "session-start-2-1.json"]);
    expect(existsSync(join(d.inbox, ".session-start-3-1.tmp"))).toBe(true);
  });
});
```

```ts
// test/server/recovery.test.ts
import { it, expect } from "vitest";
import { mkdirSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dataDirPaths, ensureDataDir } from "../../src/server/dataDir";
import { openDatabase, migrate } from "../../src/server/store/db";
import { recoverOnStart } from "../../src/server/lifecycle/recovery";

it("empties runs/ and ingests the inbox (R13)", () => {
  const d = dataDirPaths(mkdtempSync(join(tmpdir(), "cfv-rc-"))); ensureDataDir(d);
  const db = openDatabase(d.db); migrate(db);
  mkdirSync(join(d.runs, "old-run")); writeFileSync(join(d.runs, "old-run", "x"), "1"); writeFileSync(join(d.runs, "stray"), "1");
  const r = recoverOnStart(d, db, () => {});
  expect(r.clearedRuns).toBe(2);
  expect(readdirSync(d.runs)).toEqual([]);
  expect(r.inbox).toEqual({ inserted: 0, duplicates: 0, rejected: 0 });
});
```

- [ ] **Step 2: 테스트가 실패하는지 확인한다**

Run: `pnpm vitest run test/server/inbox.test.ts test/server/recovery.test.ts`
Expected: FAIL.

- [ ] **Step 3: 모듈을 구현한다**

`ingestInbox`는 business-logic-model §2 「inbox 읽기」 그대로다. `head`는 `/^[0-9a-f]{40}([0-9a-f]{24})?$/`로 검사한다. `recoverOnStart`는 `runs/` 안 항목 수를 세어 `rmSync(..., { recursive: true, force: true })`로 지우고, 실패한 항목은 로그 한 줄을 남기고 계속한다(R13).

- [ ] **Step 4: 테스트가 통과하는지 확인한다**

Run: `pnpm vitest run test/server && pnpm typecheck`
Expected: PASS.

- [ ] **Step 5: 커밋한다**

```bash
git add src/server/inbox.ts src/server/lifecycle/recovery.ts test/server
git commit -m "feat(server): inbox 읽기와 시작 복구"
git push
```

---

### Task 7: 서버 본체와 서버 빌드

**Files:**
- Create: `src/server/serve.ts`, `src/server/cli/main.ts`, `scripts/build.mjs`, `scripts/build.d.mts`, `test/helpers/bundle.ts`
- Modify: `package.json`(`"build": "node scripts/build.mjs"`), `scripts/check`(`== build` 단계)
- Test: `test/integration/serve.test.ts`, `test/scripts/build.test.ts`

**Interfaces:**
- Consumes: `appVersion()`(작업 1), `dataDirPaths`, `ensureDataDir`, `allowlistedEnv`, `openDatabase`, `migrate`, `currentSchemaVersion`, `countSessionStartEvents`(작업 2), `type ServerInfo`, `writeServerInfo`, `readServerInfo`, `removeServerInfoIfOwned`(작업 3), `ProbeRunner`(작업 4), `buildApp`, `type AppDeps`, `OpenTokens`, `WebSessions`, `loadWebAssets`(작업 5), `ingestInbox`, `recoverOnStart`(작업 6). 테스트: `makeTestHome`, `killAll`, `waitFor`(작업 1), `installFakeClaude`(작업 4)
- Produces:
  - `serve.ts`: `interface ServeOptions { home: string; version: string; webDir: string; preferredPort?: number; inboxIntervalMs?: number; log?: (line: string) => void }`(기본 47310, 5000), `interface RunningServer { info: ServerInfo; stop(reason: string): Promise<void>; done: Promise<void> }`, `startServer(opts: ServeOptions): Promise<RunningServer>`
  - `main.ts`: `main(argv: string[]): Promise<number>`. 2-1의 하위 명령은 `serve`이고, 작업 8이 `open`, `stop`, `status`를 더한다. 모르는 하위 명령은 `code-flow-viewer 오류: 알 수 없는 명령입니다: <이름>`, 끝 코드 1.
  - `scripts/build.mjs`: `export function makeBuildId(date: Date): string`(UTC `YYYYMMDDHHmmss`), `export async function buildServer({ outfile, buildId })`. CLI로 실행하면 `makeBuildId(new Date())`로 `plugin/dist/server.mjs`를 만든다.
  - `scripts/build.d.mts`: 위 두 함수의 타입 선언(TypeScript 테스트가 `.mjs`를 가져오려면 필요하다). 작업 9가 `buildWeb` 선언을 더한다.
  - `test/helpers/bundle.ts`: `buildServerBundle(dir: string, buildId: string, opts?: { web?: boolean }): Promise<string>`(`<dir>/server.mjs` 경로를 돌려주고, `web`이면 `<dir>/web/index.html`에 `<!doctype html><title>fixture</title>`를 쓴다)

- [ ] **Step 1: 실패하는 테스트를 쓴다**

```ts
// test/integration/serve.test.ts
import { describe, it, expect, beforeAll, afterEach } from "vitest";
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { createServer, type AddressInfo } from "node:net";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { makeTestHome, type TestHome } from "../helpers/testHome";
import { buildServerBundle } from "../helpers/bundle";
import { waitFor } from "../helpers/wait";
import { killAll } from "../helpers/proc";
import { installFakeClaude } from "../helpers/fakeClaude";
import { dataDirPaths, type DataDir } from "../../src/server/dataDir";
import { readServerInfo, writeServerInfo } from "../../src/server/lifecycle/serverInfo";
import { startServer } from "../../src/server/serve";

let bundle: string; let t: TestHome; let d: DataDir; let child: ChildProcess | undefined; let stdout = "";
beforeAll(async () => { bundle = await buildServerBundle(mkdtempSync(join(tmpdir(), "cfv-b1-")), "20261210000001", { web: true }); });
afterEach(async () => { child?.kill("SIGKILL"); await killAll({ pattern: bundle }); t?.cleanup(); });
const sessionStart = (id: string) => JSON.stringify({ v: 1, type: "session-start", at: "2026-12-10T00:00:00Z", workspace: "/w", cwd: "/w", hookInput: { session_id: id }, repos: [] });

async function start(existing?: TestHome) {
  t = existing ?? makeTestHome(); installFakeClaude(t); d = dataDirPaths(t.home); stdout = "";
  child = spawn(process.execPath, [bundle, "serve"], { env: t.env, cwd: t.home });
  child.stdout!.on("data", (b) => (stdout += b));
  expect(await waitFor(() => readServerInfo(d.serverJson) !== null, 10_000)).toBe(true);
  return readServerInfo(d.serverJson)!;
}

describe("serve", () => {
  it("writes server.json 0600 with the build version and answers health (R8, R9, R12)", async () => {
    const info = await start();
    expect(info.version).toBe("0.1.0+20261210000001");
    expect(statSync(d.serverJson).mode & 0o777).toBe(0o600);
    const res = await fetch(`http://127.0.0.1:${info.port}/cli/health`, { headers: { "x-cfv-key": info.key } });
    expect(await res.json()).toMatchObject({ instanceId: info.instanceId, busy: false });
    expect(stdout).not.toContain(info.key);
  });

  it("falls back to a free port when the preferred port is taken (R8)", async () => {
    t = makeTestHome();
    const blocker = createServer().listen(0, "127.0.0.1"); await once(blocker, "listening");
    const taken = (blocker.address() as AddressInfo).port;
    const s = await startServer({ home: t.home, version: "test", webDir: join(t.home, "no-web"), preferredPort: taken, log: () => {} });
    try {
      expect(s.info.port).not.toBe(taken);
      expect(readServerInfo(dataDirPaths(t.home).serverJson)!.port).toBe(s.info.port);
    } finally { await s.stop("test"); blocker.close(); }
  });

  it("reads the inbox every few seconds while running (R35)", async () => {
    await start();
    const f = join(d.inbox, "session-start-9-9.json"); writeFileSync(f, sessionStart("s9"));
    expect(await waitFor(() => !existsSync(f), 8000)).toBe(true);
  });

  it("recovers runs/ and inbox on start (R13)", async () => {
    t = makeTestHome(); d = dataDirPaths(t.home);
    mkdirSync(join(d.runs, "old"), { recursive: true }); mkdirSync(d.inbox, { recursive: true });
    writeFileSync(join(d.inbox, "session-start-1-1.json"), sessionStart("s"));
    await start(t);
    expect(readdirSync(d.runs)).toEqual([]);
    expect(readdirSync(d.inbox).filter((n) => n.endsWith(".json"))).toEqual([]);
  });

  it("stops on SIGTERM and removes only its own server.json (R11)", async () => {
    await start();
    const exited = new Promise<number | null>((r) => child!.on("exit", r));
    child!.kill("SIGTERM");
    expect(await exited).toBe(0);
    expect(existsSync(d.serverJson)).toBe(false);
    const info = await start();
    writeServerInfo(d.serverJson, { ...info, instanceId: "someone-else" });
    const exited2 = new Promise<number | null>((r) => child!.on("exit", r));
    child!.kill("SIGTERM");
    expect(await exited2).toBe(0);
    expect(readFileSync(d.serverJson, "utf8")).toContain("someone-else");
  });
});
```

```ts
// test/scripts/build.test.ts
import { it, expect } from "vitest";
import { makeBuildId } from "../../scripts/build.mjs";

it("makes the build id from the UTC time (R12)", () => {
  expect(makeBuildId(new Date("2026-12-10T01:02:03Z"))).toBe("20261210010203");
});
```

- [ ] **Step 2: 테스트가 실패하는지 확인한다**

Run: `pnpm vitest run test/integration/serve.test.ts test/scripts/build.test.ts`
Expected: FAIL, `scripts/build.mjs`나 `serve.ts`가 없다.

- [ ] **Step 3: 빌드 스크립트와 서버 본체를 구현한다**

- `buildServer`: esbuild `build({ entryPoints: ["src/server/cli/main.ts"], outfile, bundle: true, platform: "node", format: "esm", target: "node24", define: { __CFV_BUILD_ID__: JSON.stringify(buildId) }, banner: { js: "import { createRequire as __cfvCreateRequire } from 'node:module'; const require = __cfvCreateRequire(import.meta.url);" } })`. 끝에서 `main(process.argv.slice(2))`의 끝 코드로 `process.exitCode`를 정하는 코드는 `main.ts` 맨 아래에 둔다.
- `startServer`: business-logic-model W2의 순서대로 조립한다. 접근 키는 `randomBytes(32).toString("base64url")`, `instanceId`는 `randomUUID()`다. 포트는 `preferredPort`로 `listen`을 시도하고 `EADDRINUSE`면 0으로 다시 연다(R8). 열린 포트는 `app.server.address().port`로 읽는다. `health().busy`와 `status().probeRunning`은 `ProbeRunner.running`이다. `ProbeRunner`의 `env`는 `allowlistedEnv(process.env)`이다. `stop(reason)`은 R11의 순서(점검 호출 취소가 `app.close()`보다 먼저)이고 두 번 불러도 한 번만 돈다. `process.exit`를 부르지 않는다(끝 코드는 `main`이 정한다). `log` 기본값은 `<ISO 시각> <줄>`을 표준 출력에 쓰는 함수다.
- `main.ts`의 `serve`: `startServer({ home: os.homedir(), version: appVersion(), webDir: join(dirname(fileURLToPath(import.meta.url)), "web") })`를 부르고, SIGTERM과 SIGINT에서 `stop`을 부른 뒤 `done`을 기다리고 0을 돌려준다.

- [ ] **Step 4: 테스트가 통과하는지 확인한다**

Run: `pnpm vitest run test/integration/serve.test.ts test/scripts/build.test.ts && pnpm typecheck && pnpm build && ls plugin/dist/server.mjs`
Expected: PASS, `plugin/dist/server.mjs`가 있다.

- [ ] **Step 5: 커밋한다**

```bash
git add src/server/serve.ts src/server/cli/main.ts scripts/build.mjs scripts/build.d.mts scripts/check package.json test/helpers/bundle.ts test/integration test/scripts
git commit -m "feat(server): 서버 본체 조립과 esbuild 묶음"
git push
```

---

### Task 8: 런처 명령 (열기, 멈춤, 상태)

**Files:**
- Create: `src/server/cli/client.ts`, `src/server/cli/spawnServer.ts`, `src/server/cli/open.ts`, `src/server/cli/stop.ts`, `src/server/cli/status.ts`
- Modify: `src/server/cli/main.ts`(`open`, `stop [--force]`, `status` 더하기)
- Test: `test/integration/openStop.test.ts`, `test/server/homedirUse.test.ts`

**Interfaces:**
- Consumes:
  - 작업 1: `appVersion(): string`, `makeTestHome(): TestHome`, `runProcess(cmd, args, opts)`, `isAlive(pid)`, `killAll({ pattern?, pids? })`, `waitFor(pred, timeoutMs, intervalMs?)`
  - 작업 2: `type DataDir`, `dataDirPaths(home): DataDir`, `ensureDataDir(d): void`, `allowlistedEnv(src)`, `ENV_ALLOWLIST`
  - 작업 3: `type ServerInfo`, `readServerInfo(file)`, `writeServerInfo(file, info)`, `withStartLock(lockDir, fn, opts?)`, `StartLockTimeoutError`
  - 작업 4: `installFakeClaude(t, scenario?)`, `readFakeClaudeLast(t)`
  - 작업 5: `type HealthResponse`, `type OpenTokenResponse`, `type StopResponse`
  - 작업 7: `buildServerBundle(dir, buildId, opts?)`, `main(argv)`
- Produces:
  - `client.ts`: `health(info: ServerInfo, timeoutMs?: number): Promise<HealthResponse | null>`(R6, 기본 1000), `requestOpenToken(info: ServerInfo): Promise<string>`, `requestStop(info: ServerInfo): Promise<void>`, `waitUntilDown(info: ServerInfo, timeoutMs: number): Promise<boolean>`(health가 실패하고 `info.pid`가 끝나야 참, R7)
  - `spawnServer.ts`: `spawnDetachedServer(opts: { serverScript: string; d: DataDir; env: NodeJS.ProcessEnv }): number`(자식 pid), `waitForReady(d: DataDir, pid: number, timeoutMs?: number): Promise<ServerInfo | null>`(기본 10000, 자식이 먼저 끝나면 바로 `null`)
  - `open.ts`: `openCommand(opts: { d: DataDir; version: string; serverScript: string; env: NodeJS.ProcessEnv; out: (line: string) => void }): Promise<number>`
  - `stop.ts`: `stopCommand(opts: { d: DataDir; force: boolean; launcherPath: string; out: (line: string) => void }): Promise<number>`
  - `status.ts`: `statusCommand(opts: { d: DataDir; out: (line: string) => void }): Promise<number>`(서버가 있으면 `HealthResponse` JSON 한 줄, 없으면 「서버가 꺼져 있습니다.」, 둘 다 끝 코드 0)

- [ ] **Step 1: 실패하는 테스트를 쓴다**

테스트는 `beforeAll`에서 작업 7의 `buildServerBundle`로 빌드 id가 다른 묶음 두 개(`b1`은 `20261210000001`, `b2`는 `20261210000002`, 둘 다 `{ web: true }`)를 만들고, `runProcess(process.execPath, [bundle, "open"], { env })`로 런처 대신 묶음을 직접 부른다. `beforeEach`는 `t = makeTestHome()`, `installFakeClaude(t)`, `d = dataDirPaths(t.home)`, `ensureDataDir(d)`이다. `afterEach`는 `killAll({ pattern: b1 })`, `killAll({ pattern: b2 })`로 테스트가 띄운 서버와 분석기를 모두 끝낸 뒤 `t.cleanup()`한다.

```ts
// test/integration/openStop.test.ts (요지)
const URL_LINE = /^code-flow-viewer 화면: (http:\/\/127\.0\.0\.1:\d+\/open\?token=[A-Za-z0-9_-]{43})$/m;

it("opens from cold and the URL logs in once (R7, R10, R18, R38)", async () => {
  const r = await runProcess(process.execPath, [b1, "open"], { env: t.env });
  expect(r.code).toBe(0);
  const url = r.stdout.split("\n")[0]!.match(URL_LINE)![1]!;
  const firstInstanceId = readServerInfo(d.serverJson)!.instanceId;
  const res = await fetch(url, { redirect: "manual" });
  expect(res.status).toBe(303);
  const cookie = String(res.headers.get("set-cookie")).split(";")[0]!;
  expect(await (await fetch(new URL("/", url), { headers: { cookie } })).text()).toContain("<title>fixture</title>");
  const again = await runProcess(process.execPath, [b1, "open"], { env: t.env });
  expect(readServerInfo(d.serverJson)!.instanceId).toBe(firstInstanceId);
  expect(again.stdout).toMatch(URL_LINE);
});

it("two concurrent opens start exactly one server (R5)", async () => {
  const [a, b] = await Promise.all([runProcess(process.execPath, [b1, "open"], { env: t.env }), runProcess(process.execPath, [b1, "open"], { env: t.env })]);
  expect([a.code, b.code]).toEqual([0, 0]);
  expect(new URL(a.stdout.match(URL_LINE)![1]!).port).toBe(new URL(b.stdout.match(URL_LINE)![1]!).port);
  const ps = await runProcess("/bin/ps", ["-axo", "command="], { env: t.env });
  expect(ps.stdout.split("\n").filter((l) => l.includes(`${b1} serve`))).toHaveLength(1);
});

it("replaces an idle server of another version (R7)", async () => {
  await runProcess(process.execPath, [b1, "open"], { env: t.env });
  const old = readServerInfo(d.serverJson)!;
  expect((await runProcess(process.execPath, [b2, "open"], { env: t.env })).code).toBe(0);
  const now = readServerInfo(d.serverJson)!;
  expect(now.instanceId).not.toBe(old.instanceId);
  expect(now.version.endsWith("+20261210000002")).toBe(true);
  expect(isAlive(old.pid)).toBe(false);
});

it("keeps a busy server of another version and stop needs --force (R7, R11, R38)", async () => {
  installFakeClaude(t, { name: "hang" });
  const cookie = await openAndLogin(b1);               // open → fetch(url) → Set-Cookie
  const info = readServerInfo(d.serverJson)!;
  void fetch(`http://127.0.0.1:${info.port}/api/analyzer/probe`, { method: "POST", headers: { cookie, origin: `http://127.0.0.1:${info.port}` } }).catch(() => {});
  expect(await waitFor(async () => (await health(info))?.busy === true, 5000)).toBe(true);
  const r = await runProcess(process.execPath, [b2, "open"], { env: t.env });
  expect(r.stdout).toContain("분석 중이라 그대로 씁니다");
  expect(readServerInfo(d.serverJson)!.instanceId).toBe(info.instanceId);
  const stop = await runProcess(process.execPath, [b1, "stop"], { env: t.env });
  expect(stop.code).toBe(3);
  expect(stop.stdout).toContain("stop --force");
  const forced = await runProcess(process.execPath, [b1, "stop", "--force"], { env: t.env });
  expect(forced.stdout).toContain("서버를 멈췄습니다.");
  expect(await waitFor(() => !isAlive(readFakeClaudeLast(t)!.pid), 5000)).toBe(true);
});

it("passes only allowlisted env to the analyzer through a real server (R4)", async () => {
  const cookie = await openAndLogin(b1, { CFV_SENTINEL: "1", CLAUDECODE: "1" });
  await postProbe(cookie);                              // 200, outcome ok
  for (const k of readFakeClaudeLast(t)!.envKeys) expect(ENV_ALLOWLIST as readonly string[]).toContain(k);
});

it("spawns the server with only allowlisted env (R4)", async () => {
  const dump = join(t.home, "envdump.mjs"); const out = join(t.home, "server-env.json");
  writeFileSync(dump, `import { writeFileSync } from "node:fs"; writeFileSync(${JSON.stringify(out)}, JSON.stringify(Object.keys(process.env))); process.exit(1);`);
  await openCommand({ d, version: "x", serverScript: dump, env: { ...t.env, CFV_SENTINEL: "1", CLAUDECODE: "1" }, out: () => {} });
  for (const k of JSON.parse(readFileSync(out, "utf8")) as string[]) expect(ENV_ALLOWLIST as readonly string[]).toContain(k);
});

it("replaces a stale server.json whose port answers with another program (R6)", async () => {
  const other = http.createServer((_q, s) => { s.writeHead(404); s.end(); }).listen(0, "127.0.0.1");
  await once(other, "listening");
  ensureDataDir(d);
  writeServerInfo(d.serverJson, { app: "code-flow-viewer", version: "0.1.0+1", instanceId: "gone", pid: 999999, port: (other.address() as AddressInfo).port, key: "k".repeat(43), startedAt: "2026-01-01T00:00:00Z" });
  expect((await runProcess(process.execPath, [b1, "open"], { env: t.env })).code).toBe(0);
  expect(readServerInfo(d.serverJson)!.instanceId).not.toBe("gone");
  other.close();
});

it("fails fast when the server exits before it is ready (R10)", async () => {
  // serverScript를 바로 끝나는 스크립트로 바꿀 수 없으므로 openCommand를 직접 부른다
  const dead = join(t.home, "dead.mjs"); writeFileSync(dead, "process.exit(1)");
  const lines: string[] = [];
  const code = await openCommand({ d, version: "x", serverScript: dead, env: t.env, out: (l) => lines.push(l) });
  expect(code).toBe(1);
  expect(lines.join("\n")).toContain("서버가 시작하지 않았습니다");
});

it("stop with no server says so (R38)", async () => {
  const r = await runProcess(process.execPath, [b1, "stop"], { env: t.env });
  expect([r.code, r.stdout.trim()]).toEqual([0, "서버가 꺼져 있습니다."]);
});

it("server log has no key, token or cookie (R23)", async () => {
  const cookie = await openAndLogin(b1);
  const info = readServerInfo(d.serverJson)!;
  await runProcess(process.execPath, [b1, "stop"], { env: t.env });
  const log = readFileSync(d.serverLog, "utf8");
  for (const s of [info.key, cookie.split("=")[1]!, lastIssuedToken]) expect(log).not.toContain(s);
});
```

위 블록은 요지다. 파일을 쓸 때 `openAndLogin(bundle, extraEnv?)`(open을 실행하고 주소의 토큰을 `lastIssuedToken`에 담은 뒤 `fetch(url, { redirect: "manual" })`의 쿠키를 돌려준다), `postProbe(cookie)`를 같은 파일 안의 도우미로 정의하고, import는 Consumes에 적은 모듈과 도우미에서 가져온다.

```ts
// test/server/homedirUse.test.ts
import { it, expect } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

it("only src/server/cli/main.ts reads the home directory (R1)", () => {
  const files = readdirSync("src", { recursive: true, encoding: "utf8" }).filter((f) => /\.tsx?$/.test(f));
  expect(files.filter((f) => /\bhomedir\s*\(/.test(readFileSync(join("src", f), "utf8")))).toEqual([join("server", "cli", "main.ts")]);
});
```

- [ ] **Step 2: 테스트가 실패하는지 확인한다**

Run: `pnpm vitest run test/integration/openStop.test.ts test/server/homedirUse.test.ts`
Expected: FAIL, 하위 명령 `open`을 모른다.

- [ ] **Step 3: 런처 명령을 구현한다**

- `openCommand`: business-logic-model §2 「열기 판단」 그대로다. `StartLockTimeoutError`는 R5의 문구로 바꾼다. 모든 출력은 R38의 형식이다.
- `spawnDetachedServer`: `openSync(d.serverLog, "a", 0o600)`로 로그 파일을 열고 `spawn(process.execPath, [serverScript, "serve"], { detached: true, stdio: ["ignore", fd, fd], env: allowlistedEnv(env), cwd: d.root })` 뒤 `unref()`한다(R4).
- `stopCommand`: business-logic-model W3 그대로다. 멈춤 요청 뒤 `waitUntilDown(info, 10000)`이 거짓이면 W3 5번의 오류 문구로 끝 코드 1이다. `launcherPath`는 `main.ts`가 `join(dirname(dirname(serverScript)), "bin", "cfv")`로 넘긴다.
- `main.ts`: `serverScript = fileURLToPath(import.meta.url)`, `d = dataDirPaths(os.homedir())`, `ensureDataDir(d)` 뒤 하위 명령으로 나눈다.

- [ ] **Step 4: 테스트가 통과하는지 확인한다**

Run: `pnpm vitest run test/integration && pnpm typecheck`
Expected: PASS.

- [ ] **Step 5: 커밋한다**

```bash
git add src/server/cli test/integration test/server/homedirUse.test.ts
git commit -m "feat(cli): 열기·멈춤·상태 명령, 떼어 띄우기, 버전 교체"
git push
```

---

### Task 9: 자리표시 화면과 화면 빌드

**Files:**
- Create: `src/web/index.html`, `src/web/main.tsx`, `src/web/App.tsx`, `src/web/api.ts`, `src/web/format.ts`, `src/web/app.css`, `src/web/tsconfig.json`, `vite.config.ts`
- Modify: `scripts/build.mjs`(`buildWeb` 더하기), `scripts/build.d.mts`(`buildWeb` 선언), `package.json`(`typecheck`에 `&& tsc -p src/web/tsconfig.json`), `tsconfig.json`(`include`에 `vite.config.ts`)
- Test: `test/web/format.test.ts`, `test/web/build.test.ts`

**Interfaces:**
- Consumes: `StatusResponse`, `ProbeResult`, `FailureCode`(작업 4, 5. `import type`만 쓴다)
- Produces:
  - `src/web/format.ts`: `describeProbe(r: ProbeResult): string`, `probeRequestErrorText(status: number | null): string | null`(business-logic-model §6 「점검 요청이 실패했을 때」. 401은 `null`을 돌려주고 화면이 「세션 없음」 상태로 바뀐다. `status`가 `null`이면 연결 오류다)
  - `src/web/api.ts`: `fetchStatus(): Promise<{ kind: "ok"; status: StatusResponse } | { kind: "no_session" } | { kind: "error" }>`, `runProbe(): Promise<ProbeResult | { error: string }>`
  - `scripts/build.mjs`: `export async function buildWeb({ outDir })`. CLI 실행은 서버와 화면을 모두 빌드한다.

- [ ] **Step 1: 실패하는 테스트를 쓴다**

```ts
// test/web/format.test.ts
import { it, expect } from "vitest";
import { describeProbe, probeRequestErrorText } from "../../src/web/format";

const base = { startedAt: "s", finishedAt: "f", claudePath: "/c", claudeVersion: "2.1.330", durationMs: 1, toolCalls: 2 };
it("describes probe results in the copy from the Build Spec", () => {
  expect(describeProbe({ ...base, outcome: "ok", detail: null })).toBe("성공: 분석기가 오너의 로그인으로 실행되었습니다.");
  expect(describeProbe({ ...base, outcome: "timeout", detail: "120초" })).toBe("실패(timeout): 120초");
  expect(probeRequestErrorText(409)).toBe("이미 분석기를 점검하는 중입니다.");
  expect(probeRequestErrorText(401)).toBeNull();
  expect(probeRequestErrorText(500)).toBe("분석기 점검을 요청하지 못했습니다. 잠시 뒤 다시 누르세요.");
  expect(probeRequestErrorText(null)).toBe("분석기 점검을 요청하지 못했습니다. 잠시 뒤 다시 누르세요.");
});
```

```ts
// test/web/build.test.ts
import { it, expect } from "vitest";
import { mkdtempSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildWeb } from "../../scripts/build.mjs";

it("builds a page with no inline scripts and no external resources (R21, R34)", async () => {
  const out = mkdtempSync(join(tmpdir(), "cfv-web-"));
  await buildWeb({ outDir: out });
  const html = readFileSync(join(out, "index.html"), "utf8");
  expect(html).toMatch(/<script type="module"[^>]* src="\/assets\/[^"]+\.js"><\/script>/);
  expect(html).not.toMatch(/<script(?![^>]*\bsrc=)[^>]*>/);
  const files = [html, ...readdirSync(join(out, "assets")).map((f) => readFileSync(join(out, "assets", f), "utf8"))];
  for (const f of files) expect(f).not.toMatch(/(src|href)=["']https?:|url\(["']?(https?:|data:)/);
});
```

작업 7이 만든 `scripts/build.d.mts`에 `export function buildWeb(o: { outDir: string }): Promise<void>;`를 더한다.

- [ ] **Step 2: 테스트가 실패하는지 확인한다**

Run: `pnpm vitest run test/web`
Expected: FAIL.

- [ ] **Step 3: 화면과 화면 빌드를 구현한다**

- `vite.config.ts`: `root: "src/web"`, `base: "/"`, `plugins: [react()]`, `build: { outDir: "../../plugin/dist/web", emptyOutDir: true, modulePreload: { polyfill: false }, assetsInlineLimit: 0 }`. `buildWeb`은 vite의 `build({ configFile: <이 파일>, build: { outDir } })`로 부른다.
- `src/web/tsconfig.json`: 루트 설정을 상속하고 `lib: ["es2024", "dom", "dom.iterable"]`, `jsx: "react-jsx"`, `types: []`, `include: ["."]`.
- 화면은 business-logic-model §6의 구성, 상태, 문구 그대로다. 요청은 `fetch(…, { credentials: "same-origin" })`이고, 점검은 `POST /api/analyzer/probe`다.
- `better-layout`과 `better-writing` 스킬로 화면을 점검하고, 지적 가운데 Build Spec 문구를 바꾸지 않는 것만 고친다.

- [ ] **Step 4: 테스트와 빌드를 확인한다**

Run: `pnpm vitest run test/web && pnpm typecheck && pnpm build && ls plugin/dist/web/index.html`
Expected: PASS, 화면 파일이 있다.

- [ ] **Step 5: 커밋한다**

```bash
git add src/web vite.config.ts scripts/build.mjs scripts/build.d.mts package.json tsconfig.json test/web
git commit -m "feat(web): 서버 상태 자리표시 화면과 화면 빌드"
git push
```

---

### Task 10: 플러그인 파일과 마켓플레이스

**Files:**
- Create: `plugin/.claude-plugin/plugin.json`, `plugin/bin/cfv`(실행 권한), `plugin/hooks/hooks.json`, `plugin/hooks/session-start.sh`(실행 권한), `plugin/skills/open/SKILL.md`, `plugin/skills/stop/SKILL.md`, `.claude-plugin/marketplace.json`
- Modify: `scripts/check`(`== plugin validate` 단계: `claude`가 PATH에 있으면 `claude plugin validate ./plugin`)
- Test: `test/plugin/manifest.test.ts`, `test/plugin/sessionStartHook.test.ts`, `test/plugin/launcher.test.ts`

**Interfaces:**
- Consumes: `SessionStartEventFileSchema`(작업 6), `makeTestHome`, `runProcess`(작업 1)
- Produces: 플러그인 파일. 서버 묶음과의 계약은 `plugin/dist/server.mjs`의 하위 명령(`open`, `stop`, `stop --force`, `status`)이다.

- [ ] **Step 1: 매니페스트와 스킬을 쓴다**

`plugin/.claude-plugin/plugin.json`: `{ "name": "code-flow-viewer", "version": "0.1.0", "description": "기능의 실행 흐름과 Claude Code의 디버깅 과정을 함께 보여 주는 로컬 화면", "author": { "name": "bingoring" }, "repository": "https://github.com/bingoring/code-flow-viewer" }`

`.claude-plugin/marketplace.json`: `{ "name": "code-flow-viewer", "owner": { "name": "bingoring" }, "plugins": [ { "name": "code-flow-viewer", "source": "./plugin", "description": "<plugin.json과 같은 설명>" } ] }`

`plugin/hooks/hooks.json`: `{ "hooks": { "SessionStart": [ { "matcher": "startup", "hooks": [ { "type": "command", "command": "\"${CLAUDE_PLUGIN_ROOT}/hooks/session-start.sh\"", "async": true, "timeout": 30 } ] } ] } }`

`plugin/skills/open/SKILL.md`:

```markdown
---
name: open
description: code-flow-viewer 화면을 연다. 로컬 서버가 꺼져 있으면 띄운다.
disable-model-invocation: true
allowed-tools: Bash(${CLAUDE_PLUGIN_ROOT}/bin/cfv:*)
---

!`"${CLAUDE_PLUGIN_ROOT}/bin/cfv" open`

위 출력이 `code-flow-viewer 화면:`으로 시작하면 그 주소를 사용자에게 링크로 보여 주고, 링크는 10분 동안 한 번만 열 수 있다고 덧붙인다. 그 아래 줄에 안내가 있으면 그대로 전한다. 출력이 `code-flow-viewer 오류:`로 시작하거나 다른 내용이면 출력을 그대로 전한다. 다른 명령은 실행하지 않는다.
```

`plugin/skills/stop/SKILL.md`: 같은 frontmatter(`name: stop`, `description: code-flow-viewer 로컬 서버를 멈춘다.`), 셸 실행 줄은 `` !`"${CLAUDE_PLUGIN_ROOT}/bin/cfv" stop` ``. 본문: 출력을 그대로 전한다. 출력에 `stop --force` 명령이 있으면 분석이 진행 중이라는 것을 알리고, 사용자가 그래도 멈추라고 하면 그 명령을 Bash로 한 번 실행하고 결과를 전한다.

- [ ] **Step 2: 실패하는 테스트를 쓴다**

```ts
// test/plugin/manifest.test.ts
import { it, expect } from "vitest";
import { readFileSync, statSync } from "node:fs";

const json = (p: string) => JSON.parse(readFileSync(p, "utf8"));
it("keeps plugin files consistent (R36, R39)", () => {
  expect(json("plugin/.claude-plugin/plugin.json")).toMatchObject({ name: "code-flow-viewer", version: json("package.json").version });
  expect(json(".claude-plugin/marketplace.json").plugins[0]).toMatchObject({ name: "code-flow-viewer", source: "./plugin" });
  const hook = json("plugin/hooks/hooks.json").hooks.SessionStart[0];
  expect(hook.matcher).toBe("startup");
  expect(hook.hooks[0]).toMatchObject({ type: "command", async: true, command: '"${CLAUDE_PLUGIN_ROOT}/hooks/session-start.sh"' });
  for (const cmd of ["open", "stop"]) {
    const md = readFileSync(`plugin/skills/${cmd}/SKILL.md`, "utf8");
    expect(md).toContain("disable-model-invocation: true");
    expect(md).toContain("allowed-tools: Bash(${CLAUDE_PLUGIN_ROOT}/bin/cfv:*)");
    expect(md).toMatch(new RegExp(`^!\`"\\$\\{CLAUDE_PLUGIN_ROOT\\}/bin/cfv" ${cmd}\`$`, "m"));
  }
  for (const f of ["plugin/bin/cfv", "plugin/hooks/session-start.sh"]) expect(statSync(f).mode & 0o111).not.toBe(0);
});
```

```ts
// test/plugin/sessionStartHook.test.ts (요지)
// beforeEach(테스트마다 새로 만든다): t = makeTestHome(); ws = <t.home>/ws.
//   git은 runProcess("git", [...], { env: { ...t.env, GIT_CONFIG_NOSYSTEM: "1" } })로 부르고 -c user.name=t -c user.email=t@example.com을 붙인다
//   (HOME이 임시 폴더라 진짜 ~/.gitconfig를 읽지 않는다).
//   ws/api(init -b main, 커밋 1), ws/web(init -b feature/x, 커밋 1), ws/empty(init만), ws/.hidden(커밋 1),
//   ws/"my notes"(git 아님)를 만든다. dataRoot = <t.home>/.code-flow-viewer, inbox = <dataRoot>/inbox를 만들고 workspaces에 ws를 쓴다.
// hook(projectDir?, cwd?) = runProcess("/bin/sh", ["plugin/hooks/session-start.sh"],
//   { env: projectDir ? { ...t.env, CLAUDE_PROJECT_DIR: projectDir } : t.env, cwd, input: '{"session_id":"s1","source":"startup"}' })
// onlyEvent() = inbox의 *.json이 정확히 하나인지 확인하고 SessionStartEventFileSchema.parse한 값을 돌려준다.

it("writes one event for the matching workspace, skipping non-git folders and empty repos (R36)", async () => {
  const r = await hook(`${ws}/api`);
  expect([r.code, r.stdout, r.stderr]).toEqual([0, "", ""]);
  expect(readdirSync(inbox)[0]).toMatch(/^session-start-\d+-\d+\.json$/);
  const ev = onlyEvent();
  expect(ev).toMatchObject({ workspace: ws, cwd: `${ws}/api`, hookInput: { session_id: "s1" } });
  expect(ev.repos.map((r) => [r.path, r.branch]).sort()).toEqual([[`${ws}/api`, "main"], [`${ws}/web`, "feature/x"]]);
  expect(ev.repos.every((r) => /^[0-9a-f]{40}$/.test(r.head))).toBe(true);
});

it("uses PWD when CLAUDE_PROJECT_DIR is missing", async () => {
  expect((await hook(undefined, `${ws}/web`)).code).toBe(0);
  expect(onlyEvent().cwd).toBe(`${ws}/web`);
});

it("escapes quotes and backslashes, and skips paths with control characters", async () => {
  // ws/a"b, ws/c\d, ws/"bad<개행>name"을 각각 커밋 1개짜리 레포로 더 만든다
  expect((await hook(`${ws}/api`)).code).toBe(0);
  const paths = onlyEvent().repos.map((r) => r.path);
  expect(paths).toEqual(expect.arrayContaining([`${ws}/a"b`, `${ws}/c\\d`]));
  expect(paths.some((p) => p.includes("\n"))).toBe(false);
});

it("handles a workspace path with spaces", async () => {
  // workspaces를 "<t.home>/my ws" 한 줄로 바꾸고 그 안에 레포 a(커밋 1)를 만든다
  expect((await hook(`${t.home}/my ws/a`)).code).toBe(0);
  expect(onlyEvent()).toMatchObject({ workspace: `${t.home}/my ws`, repos: [{ path: `${t.home}/my ws/a` }] });
});

it("writes nothing outside workspaces, for prefix look-alikes, or without a data folder", async () => {
  expect((await hook("/tmp/elsewhere")).code).toBe(0);
  expect((await hook(`${ws}2/api`)).code).toBe(0);     // ws의 접두어만 같은 폴더
  expect(readdirSync(inbox)).toEqual([]);
  rmSync(dataRoot, { recursive: true });
  expect((await hook(`${ws}/api`)).code).toBe(0);
  expect(existsSync(dataRoot)).toBe(false);
});
```

```ts
// test/plugin/launcher.test.ts (요지)
// 임시 플러그인 루트를 만들고 plugin/bin/cfv를 <root>/bin/cfv로 복사한다.
it("explains a missing build (R37)", async () => {
  const r = await runProcess("/bin/sh", [`${root}/bin/cfv`, "status"], { env: t.env });
  expect(r.code).toBe(1);
  expect(r.stdout).toContain("pnpm install && pnpm build");
});
it("passes arguments to dist/server.mjs with a Node 24+ found on PATH", async () => {
  // <root>/dist/server.mjs = 'console.log(process.argv.slice(2).join(" "))'
  expect((await runProcess("/bin/sh", [`${root}/bin/cfv`, "open", "x"], { env: t.env })).stdout.trim()).toBe("open x");
});
it("skips an old node on PATH and picks the highest nvm version", async () => {
  // fakeNode(dir, major, label)은 <dir>/node(0755)를 쓴다:
  //   '#!/bin/sh\nif [ "$1" = "-p" ]; then echo <major>; else echo "<label> $*"; fi'
  // fakeNode(<t.home>/old, 22, "old"), fakeNode(<t.home>/.nvm/versions/node/v24.9.0/bin, 24, "v24.9.0"),
  // fakeNode(<t.home>/.nvm/versions/node/v24.20.0/bin, 24, "v24.20.0"), <root>/dist/server.mjs는 빈 파일
  const r = await runProcess("/bin/sh", [`${root}/bin/cfv`, "open"], { env: { ...t.env, PATH: `${t.home}/old:/usr/bin:/bin` } });
  expect(r.stdout.trim()).toBe(`v24.20.0 ${root}/dist/server.mjs open`);
});
// Homebrew나 /usr/local에 node가 있는 Mac(오너의 Mac 포함)에서는 이 테스트를 건너뛴다. 그래서 「Node 없음」 문구는 이 Mac의 테스트로 확인되지 않는다.
it.skipIf(existsSync("/opt/homebrew/bin/node") || existsSync("/usr/local/bin/node"))("explains a missing Node (R37)", async () => {
  const r = await runProcess("/bin/sh", [`${root}/bin/cfv`, "open"], { env: { ...t.env, PATH: "/usr/bin:/bin" } });
  expect(r.code).toBe(1);
  expect(r.stdout).toContain("Node.js 24 이상이 필요합니다");
});
```

훅과 런처 테스트의 요지 블록은 파일을 쓸 때 주석에 적은 준비 코드와 도우미(`hook`, `onlyEvent`, `fakeNode`)를 같은 파일 안에 완성한다. 준비는 `beforeEach`에 두어 테스트끼리 기대지 않게 한다. 단언은 위에 적은 것을 그대로 쓴다.

- [ ] **Step 3: 테스트가 실패하는지 확인한다**

Run: `pnpm vitest run test/plugin`
Expected: FAIL, 스크립트가 없다.

- [ ] **Step 4: 런처와 훅을 구현한다**

- `plugin/bin/cfv`: POSIX sh. 플러그인 루트는 `$(cd "$(dirname "$0")/.." && pwd)`다. R37의 순서로 후보를 보고, 후보마다 `"$cand" -p 'process.versions.node.split(".")[0]'`의 값이 24 이상이면 쓴다. nvm 후보는 `ls -d "$HOME"/.nvm/versions/node/v*/bin/node 2>/dev/null | sort -V -r`로 높은 버전부터 본다(macOS의 `sort`는 `-V`를 지원한다). 메시지와 끝 코드는 R37 그대로다.
- `plugin/hooks/session-start.sh`: POSIX sh. 맨 앞에서 `exec >/dev/null 2>&1`로 출력을 모두 버리고, 마지막은 `exit 0`이다. 나머지는 R36 그대로다. JSON 문자열 이스케이프는 `sed 's/\\/\\\\/g; s/"/\\"/g'`이고, 제어 문자 검사는 `printf '%s' "$p" | LC_ALL=C grep -q '[[:cntrl:]]'`다.

- [ ] **Step 5: 테스트와 플러그인 검증을 확인한다**

Run: `pnpm vitest run test/plugin && claude plugin validate ./plugin`
Expected: PASS, 검증 오류 0.

- [ ] **Step 6: 커밋한다**

```bash
git add plugin .claude-plugin scripts/check test/plugin
git commit -m "feat(plugin): 열기·멈춤 스킬, SessionStart 훅, 런처, 로컬 마켓플레이스"
git push
```

---

### Task 11: 전체 검사와 문서 정리

**Files:**
- Modify: `docs/waypoint/02-construction/2-1-walking-skeleton/index.md`(§4 체크, `status`), `docs/waypoint/02-construction/2-1-walking-skeleton.md`(체크리스트, 진행 기록)

- [ ] **Step 1: 전체 검사를 돌린다**

Run: `sh scripts/check`
Expected: `== typecheck`, `== test`, `== build`, `== plugin validate`가 모두 통과한다.

- [ ] **Step 2: 브랜치에 merge 커밋이 없는지 확인한다**

Run: `git fetch origin && git log --merges origin/main..HEAD`
Expected: 출력 없음. 있으면 `waypoint:git`의 「브랜치 규칙」대로 rebase한다.

- [ ] **Step 3: 진짜 HOME에 테스트 흔적이 없는지 확인한다**

Run: `ls -la ~/.code-flow-viewer 2>&1; pgrep -fl "server.mjs serve"`
Expected: 이 스테이지의 테스트가 만든 폴더나 서버 프로세스가 없다. 오너가 따로 띄운 것이 아니라면 둘 다 없어야 한다(R40).

- [ ] **Step 4: 문서를 정리하고 커밋한다**

Build Spec 인덱스 §4의 작업 1~11을 체크하고 `status: IMPLEMENTED`로 바꾼다. 구현 중에 오너가 승인한 편차가 있으면 §7에 덧붙인다. 스테이지 문서의 체크리스트와 진행 기록을 고친다.

```bash
git add docs/waypoint/02-construction
git commit -m "docs(2-1): 구현 체크리스트와 진행 기록"
git push
```

결과 검토 요청(독립 코드 리뷰, 오너 단계 안내)은 이 계획 밖에서 `waypoint:review-gate`와 `waypoint:stage`를 따른다.
