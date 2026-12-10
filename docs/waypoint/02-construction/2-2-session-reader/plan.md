# 2-2 Session Reader Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 작업 폴더를 등록하면 레포와 사본이 묶여 저장되고, 그 작업 폴더의 Claude Code 세션 목록과 세션 하나의 지시·작업·파일 수정을 읽을 수 있게 한다.

**Architecture:** 2-1의 Fastify 서버와 `node:sqlite` 저장소 위에 모듈을 더한다. git은 읽기 명령만 인자 배열로 부른다. 세션 기록은 줄 단위로 흘려 읽고, 목록용 요약은 `session_index` 표에 캐시해 늘어난 부분만 이어 읽는다. 파일 수정의 수정 뒤 내용은 수정 도구 입력을 체크포인트 백업·`Write` 내용·`originalFile` 위에 재생해 얻는다.

**Tech Stack:** Node 24, TypeScript 7.0.2(strict, ESM, `moduleResolution: bundler`, 확장자 없는 import), Fastify 5.12.8, Zod 4.6.7, `node:sqlite`, Vitest 5.1.2, esbuild 0.28.2, 새 의존성 `diff` 9.0.0, 개발 의존성 `@anthropic-ai/claude-agent-sdk` 0.3.337.

**Spec:** [index.md](index.md), [domain-entities.md](domain-entities.md), [business-rules.md](business-rules.md), [business-logic-model.md](business-logic-model.md). 규칙 번호(R41~R81)는 business-rules의 것이다.

## Global Constraints

- 사용자에게 보이는 문구는 한국어, 코드 주석과 로그 문자열은 영어다. 로그에는 세션 기록의 내용, 접근 키, 토큰을 쓰지 않는다(R60, 2-1 R23).
- 새 런타임 의존성은 `diff@9.0.0` 하나, 새 개발 의존성은 `@anthropic-ai/claude-agent-sdk@0.3.337` 하나다. 정확한 버전으로 넣고 잠금 파일을 커밋한다.
- `os.homedir()`와 `process.env`는 `src/server/cli/main.ts`만 읽는다(2-1 R1, R43). 다른 모듈은 `home`과 `env`를 인자로 받는다.
- git은 `src/server/git/git.ts`의 `runGit`으로만 부른다(R49). 2-2는 git에 쓰기 명령을 보내지 않는다.
- 테스트는 진짜 HOME과 진짜 `~/.claude`를 읽지 않는다. 하위 프로세스를 띄우거나 HOME이 필요한 테스트는 `makeTestHome()`을, 임시 폴더와 DB는 `scratch()`를 쓴다(2-1 R40, R80). 세션 기록은 `test/helpers/sessionBuilder.ts`로 만든다.
- 이 레포는 공개 레포다. 예제 코드와 테스트 데이터는 지어낸 것(`acme/example-*`, `example.com`)만 쓰고, 실제 세션 기록의 내용을 옮기지 않는다.
- 테스트 이름은 규칙 번호로 시작한다(예: `it("R50: ...")`). 2-1 규칙을 시험하면 `2-1 R10:`처럼 쓴다.
- 커밋 메시지는 conventional-commit 한 줄이고 공동작업 트레일러를 넣지 않는다. 작업마다 `sh scripts/check`가 통과한 뒤 커밋한다.

## Review Focus

1. **쓰는 중인 세션 파일:** 목록을 만드는 사이에 Claude Code가 줄을 덧붙이고 있다. 반쯤 쓴 줄 때문에 지시가 빠지거나 두 번 세지면 안 된다. → 작업 6의 「R62: an appended file continues from offset」.
2. **아주 큰 줄과 큰 파일:** 줄 하나가 수십 MB여도 메모리가 터지지 않고 그 줄만 건너뛴다. 청크 경계에서 UTF-8 글자가 갈라져도 깨지지 않는다. → 작업 5의 「R58: oversized line」, 「R58: multibyte across chunks」.
3. **심볼릭 링크와 끝의 `/`가 붙은 작업 폴더:** macOS의 `/var`↔`/private/var`처럼 같은 폴더를 다른 글자로 등록해도 겹침 검사가 같은 답을 낸다. 심볼릭 링크를 거친 경로에서 시작한 세션은 세션 파일이 후보 폴더 밖에 있어 목록에 나오지 않는다(남는 위험으로 고정한다). → 작업 2의 「R44: realpath」, 「R44: case-only path」, 작업 4의 「R45: overlap through a symlink」, 「R45: case-only overlap」, 작업 6의 「R63: symlinked start path」.
4. **원격 주소에 든 토큰:** `https://user:token@…` 원격을 가진 레포를 등록해도 토큰이 DB, 응답, 로그 어디에도 남지 않는다. → 작업 2의 「R50: credentials」, 작업 4의 「R50: token never stored」.
5. **압축·대기열 지시가 섞인 세션의 지시 순번:** 2-3의 `sessionTaskIndex`가 이 순번을 가리키므로, 압축 요약·작업 알림·대기열 지시가 섞여도 순번이 사람의 지시만 센다. → 작업 7의 「R65: numbering with compaction and queued prompts」.

---

### Task 1: 2-1에서 미룬 항목

**Files:**
- Modify: `src/server/cli/errors.ts`, `src/server/lifecycle/startLock.ts`, `src/server/lifecycle/recovery.ts`, `src/server/inbox.ts`, `src/server/serve.ts`, `src/server/cli/main.ts`, `src/server/cli/open.ts`, `src/server/cli/stop.ts`
- Test: `test/server/cli/errors.test.ts`(새 파일), `test/server/startLock.test.ts`, `test/server/inbox.test.ts`, `test/server/dataDir.test.ts`, `test/server/homedirUse.test.ts`, `test/integration/serve.test.ts`, `test/integration/openStop.test.ts`

**Interfaces:**
- Produces: `class StartLockIoError extends Error`(생성자 `(cause: unknown)`, `this.cause = cause`), `describeError(err: unknown): string`(R41), `ingestInbox(d, db, opts: { now?; log?; reported?: Set<string> })`, `ServeOptions.env: NodeJS.ProcessEnv`(필수), `openCommand(opts & { timeouts?: { stopMs?: number; readyMs?: number } })`(기본 10000, 10000), `stopCommand(opts & { timeoutMs?: number })`(기본 10000).

- [ ] **Step 1: 실패하는 테스트를 쓴다**

```ts
// test/server/cli/errors.test.ts
it("R41: unmapped errors get the generic sentence", () => {
  expect(describeError(Object.assign(new Error("x"), { code: "ENOSPC" }))).toBe("예상하지 못한 오류가 났습니다(ENOSPC).");
  expect(describeError(new TypeError("boom"))).toBe("예상하지 못한 오류가 났습니다(TypeError).");
});
it("R41: start lock IO errors read as a data folder failure", () => {
  const cause = Object.assign(new Error("x"), { code: "EACCES" });
  expect(describeError(new StartLockIoError(cause))).toBe("데이터 폴더를 만들지 못했습니다(EACCES).");
});
it("2-1 R5: the lock timeout sentence", () => {
  // construct StartLockTimeoutError the way startLock.ts does
  expect(describeError(timeoutError)).toBe("다른 열기 명령이 서버를 띄우는 중입니다. 잠시 뒤 다시 실행하세요.");
});
// test/server/startLock.test.ts
it("R41: a lock path under a regular file throws StartLockIoError(ENOTDIR)", async () => {
  // <dir>/file is a regular file; lock path is <dir>/file/sub/start.lock, so creating the parent <dir>/file/sub fails with ENOTDIR
  const err = await withStartLock(lockPath, async () => 1).catch((e) => e);
  expect(err).toBeInstanceOf(StartLockIoError);
  expect((err.cause as NodeJS.ErrnoException).code).toBe("ENOTDIR");
});
// test/server/inbox.test.ts
it("R42: an unprocessable file is logged once until it disappears", () => {
  // inbox/a.json with mode 0o000 so reading it fails with EACCES
  const lines: string[] = []; const reported = new Set<string>();
  ingestInbox(d, db, { log: (l) => lines.push(l), reported });
  ingestInbox(d, db, { log: (l) => lines.push(l), reported });
  expect(lines.filter((l) => l.includes("a.json"))).toHaveLength(1);
  rmSync(file, { force: true });
  ingestInbox(d, db, { log: (l) => lines.push(l), reported });
  expect(reported.has("a.json")).toBe(false);
});
// test/server/dataDir.test.ts
it("2-1 follow-up: ensureDataDir keeps existing workspaces content", () => {
  ensureDataDir(d); writeFileSync(d.workspaces, "/a\n/b\n"); ensureDataDir(d);
  expect(readFileSync(d.workspaces, "utf8")).toBe("/a\n/b\n");
});
// test/server/homedirUse.test.ts
it("R43: only cli/main.ts reads process.env under src/server", () => {
  // same source scan as the existing os.homedir() test, pattern /process\.env/
});
// test/integration/serve.test.ts
it("2-1 R11: stop closes the database (no -wal file left)", async () => {
  const s = await startServer({ ...opts, env: t.env }); await s.stop("test");
  expect(existsSync(d.db + "-wal")).toBe(false);
});
// test/integration/openStop.test.ts
it("2-1 R10: a server that never becomes ready is sent SIGTERM", async () => {
  // serverScript: a node script that writes process.pid to <home>/pid and sleeps 60 s
  const code = await openCommand({ ...opts, serverScript: sleeper, timeouts: { readyMs: 300 } });
  expect(code).toBe(1);
  expect(lines[0]).toMatch(/^code-flow-viewer 오류: 서버가 시작하지 않았습니다\. 로그: /);
  await waitFor(() => !isAlive(Number(readFileSync(pidFile, "utf8"))), 3000);
});
it("2-1 R7: an old server that ignores stop ends open with 「옛 서버가 멈추지 않습니다.」", async () => {
  // fake old server: node:http in the test process on 127.0.0.1:0, /cli/health → { app, version: "0.0.0+old", instanceId, busy: false, … },
  // /cli/stop → 200 but keeps running; server.json written with pid = process.pid and that port and key
  const code = await openCommand({ ...opts, timeouts: { stopMs: 300 } });
  expect(code).toBe(1);
  expect(lines).toContain("code-flow-viewer 오류: 옛 서버가 멈추지 않습니다.");
});
it("2-1 W3: stop reports a server that does not stop in time", async () => {
  const code = await stopCommand({ ...opts, timeoutMs: 300 });   // same fake old server, version equal to ours
  expect(lines).toContain("code-flow-viewer 오류: 서버가 10초 안에 멈추지 않았습니다.");
});
```

- [ ] **Step 2: 테스트를 돌려 실패를 확인한다**

Run: `pnpm vitest run test/server/cli/errors.test.ts test/server/startLock.test.ts test/server/inbox.test.ts test/server/dataDir.test.ts test/server/homedirUse.test.ts`
Expected: R41, R42, R43 테스트가 FAIL(`StartLockIoError`가 없음, 로그 두 번, `serve.ts`의 `process.env`). `dataDir` 테스트는 이미 PASS일 수 있다(2-1이 `wx`로 만든다). 그래도 이 테스트는 남긴다.

- [ ] **Step 3: 구현한다**
  - `withStartLock`: 자기 파일 작업(루프 앞에서 잠금 폴더의 부모를 만드는 `mkdirSync`, 임시 잠금 폴더 `mkdirSync`, `writeFile`, `rename`, `rm`)의 예외 가운데 2-1 R5가 처리하는 것(ENOENT 재시도, EEXIST·ENOTEMPTY 경합)을 뺀 나머지를 `new StartLockIoError(err)`로 바꿔 던진다. `fn`이 던진 예외는 그대로 둔다.
  - `describeError`: `CliError` → 메시지, `StartLockTimeoutError` → R5 문구, `StartLockIoError` → `dataDirFailure(err.cause).message`, 그 밖 → `예상하지 못한 오류가 났습니다(${errorCode(err)}).`
  - `ingestInbox`: `opts.reported`가 있으면 처리 실패 로그를 그 집합에 없는 이름만 남기고 이름을 넣는다. 반복 끝에 이번 목록에 없는 이름을 집합에서 지운다. `serve.ts`는 집합 하나를 만들어 시작할 때와 주기 호출에 같은 것을 넘긴다(`recoverOnStart`도 이 집합을 받게 한다).
  - `ServeOptions.env`를 더하고 `ProbeRunner`에 `allowlistedEnv(opts.env)`를 넘긴다. `main.ts`의 `serve` 분기에서 `env: process.env`를 넘긴다. 기존 테스트의 `startServer` 호출에 `env: t.env`를 더한다.
  - `openCommand`, `stopCommand`에 시간 제한 옵션을 더하고 기본값을 지금 값(10000)으로 둔다.

- [ ] **Step 4: 테스트를 돌려 통과를 확인한다**

Run: `sh scripts/check`
Expected: 모두 통과.

- [ ] **Step 5: 커밋**

```bash
git add src test
git commit -m "fix(cli): 2-1에서 미룬 오류 문구, inbox 로그, 환경 변수 옵션과 미시험 분기"
```

---

### Task 2: 경로, git 호출, 레포 키

**Files:**
- Create: `src/server/paths.ts`, `src/server/git/git.ts`, `src/server/repos/repoKey.ts`, `test/helpers/exampleRepos.ts`
- Test: `test/server/paths.test.ts`, `test/server/git/git.test.ts`, `test/server/repos/repoKey.test.ts`

**Interfaces:**
- Produces:
  - `normalizeRoot(input: string): Promise<{ ok: true; root: string } | { ok: false; error: "invalid_path" | "path_not_found" | "not_a_directory" }>`(R44). 실제 경로는 `fs.promises.realpath`(OS의 `realpath(3)`)로 구한다
  - `realPathOrSelf(path: string): Promise<string>` — 있으면 `fs.promises.realpath`, 없으면 그대로. R68이 쓴다
  - `isInsideOrEqual(child: string, parent: string): boolean`, `pathsOverlap(a: string, b: string): boolean`(R45, R63)
  - `runGit(cwd: string, args: string[], opts: { env: NodeJS.ProcessEnv; timeoutMs?: number }): Promise<{ ok: true; stdout: string } | { ok: false; reason: "exit" | "timeout" | "output_limit" | "spawn"; code: number | null }>`(R49)
  - `remoteKey(url: string): string | null`(R50, null이면 원격 없음)
  - `repoKeyAt(topLevel: string, env): Promise<{ ok: true; key: string; remote: boolean } | { ok: false; reason: "no_commits" | "git_failed" }>`(R50, R51)
  - `identifyRepoAt(path: string, env): Promise<{ ok: true; topLevel: string; key: string } | { ok: false; reason: "not_a_repo" | "no_commits" | "git_failed" }>`(R53)
  - 테스트 도구 `makeGitRepo(dir: string, files: Record<string, string>, opts?: { env?: NodeJS.ProcessEnv; origin?: string }): void` — `git init -b main`, 고정 작성자·날짜(R80), `-c core.hooksPath=/dev/null -c commit.gpgsign=false`로 커밋 하나. 커밋 메시지는 `init <폴더 이름>`이다(작성자·날짜가 고정이라 내용과 메시지가 같으면 루트 커밋이 같아져 서로 다른 레포가 한 키로 묶인다)
  - 테스트는 임시 폴더를 `realpathSync.native`로 바꾼 경로를 쓴다(macOS의 임시 폴더는 `/var` → `/private/var` 심볼릭 링크 아래에 있다). `scratch()`에 `realDir(prefix)`를 더한다

- [ ] **Step 1: 실패하는 테스트를 쓴다**

```ts
// repoKey.test.ts
it.each([
  ["git@github.com:acme/example-api.git", "github.com/acme/example-api"],
  ["git@github.com:acme/example-api", "github.com/acme/example-api"],
  ["https://github.com/acme/example-api", "github.com/acme/example-api"],
  ["https://github.com/acme/example-api/", "github.com/acme/example-api"],
  ["https://user:token@GitHub.com/acme/example-api.git/", "github.com/acme/example-api"],
  ["ssh://git@github.com:22/acme/example-api.git", "github.com/acme/example-api"],
  ["ssh://git@GitHub.com/acme/example-api.git", "github.com/acme/example-api"],
  ["git@GitHub.com:acme/example-api.git", "github.com/acme/example-api"],
  ["git://example.org/team//repo.git", "example.org/team/repo"],
  ["/srv/git/repo.git", null], ["file:///srv/git/repo.git", null], ["../repo", null], ["https://github.com/", null], ["ftp://h/x", null],
])("R50: %s → %s", (url, key) => expect(remoteKey(url)).toBe(key));
it("R50: credentials never appear in the key", () => expect(remoteKey("https://u:s3cret@host.example/a/b.git")).not.toContain("s3cret"));
it("R51: a repo without origin gets root:<smallest root hash>", async () => {
  // makeGitRepo(dir, { "a.txt": "a" }); hash = git rev-list --max-parents=0 HEAD (test runs git directly)
  expect(await repoKeyAt(dir, env)).toEqual({ ok: true, key: `root:${hash}`, remote: false });
});
it("R51: a local clone shares the root key (its origin is a local path)", async () => { /* git clone dir clone2 */ });
it("R51: a repo with no commits is no_commits", async () => { /* git init only: rev-parse --verify --quiet HEAD exits 1 */ });
it("R50/R51: a git failure other than exit 1 is git_failed", async () => {
  // fake git in t.fakeBin that exits 128 for every command → repoKeyAt → { ok: false, reason: "git_failed" }
});
it("R53: identifyRepoAt resolves a nested file to its top level and key", async () => { /* path = <dir>/src/x.ts */ });
it("R53: identifyRepoAt on a plain folder is not_a_repo", async () => {});
// git.test.ts (fake git in t.fakeBin prints "$@" then GIT_OPTIONAL_LOCKS GIT_TERMINAL_PROMPT LC_ALL FOO)
it("R49: args start with --no-optional-locks -C <cwd>, env is allowlisted plus git variables", async () => {
  const r = await runGit(dir, ["status"], { env: { ...t.env, FOO: "leak" } });
  expect(r).toEqual({ ok: true, stdout: `--no-optional-locks -C ${dir} status\n0 0 C \n` });
});
it("R49: a failing command returns ok:false reason exit with its code, without throwing", async () => {
  // fake git exits 3 → { ok: false, reason: "exit", code: 3 }
});
it("R49: a slow command returns reason timeout", async () => { /* fake git sleeps 5 s, timeoutMs 200 */ });
it("R49: more than 1 MiB of output returns reason output_limit", async () => {});
// paths.test.ts
it("R44: relative, '/', NUL, newline, carriage return and over-long paths are invalid_path", async () => {});
it("R44: case-only path — a lower-case spelling of an existing CaseDir normalizes to the on-disk CaseDir", async () => {});
it("R44: a missing path is path_not_found, a file is not_a_directory", async () => {});
it("R44: a trailing slash and a symlinked path normalize to the realpath without a trailing slash", async () => {
  // tmpdir() on macOS is under /var → realpath /private/var
});
it.each([["/a/b", "/a/b", true], ["/a/b/c", "/a/b", true], ["/a/b", "/a/b/c", true], ["/a/bc", "/a/b", false]])(
  "R45: pathsOverlap(%s, %s) = %s", (a, b, want) => expect(pathsOverlap(a, b)).toBe(want));
```

- [ ] **Step 2: 실패 확인** — Run: `pnpm vitest run test/server/paths.test.ts test/server/git test/server/repos/repoKey.test.ts`. Expected: 모듈이 없어 FAIL.

- [ ] **Step 3: 구현한다**
  - `runGit`: `execFile("git", ["--no-optional-locks", "-C", cwd, ...args], { env: { ...allowlistedEnv(opts.env), GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0", LC_ALL: "C" }, timeout: opts.timeoutMs ?? 10000, maxBuffer: 1024 * 1024, killSignal: "SIGKILL" })`를 Promise로 감싼다. 오류 객체의 `killed`/`signal`이면 `timeout`, `code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER"`면 `output_limit`, `code === "ENOENT"`면 `spawn`, 그 밖은 `exit`.
  - `remoteKey`: business-rules §2.1의 표를 그대로 만족하게 한다. URL 모양은 `new URL()`로 나누고, scp 모양은 `/^(?:[^@/]+@)?([^:/]+):(.+)$/`로 나눈다.
  - `repoKeyAt`: `config --get remote.origin.url`(끝 코드 1이면 원격 없음, 그 밖의 실패는 `git_failed`) → `remoteKey` → 원격이 없으면 `rev-parse --verify --quiet HEAD`(끝 코드 1이면 `no_commits`) → `rev-list --max-parents=0 HEAD`의 줄을 정렬한 첫 줄.
  - `remoteKey`: 호스트는 `URL.hostname`이나 scp 모양의 호스트를 `toLowerCase()`로 바꾼다(`ssh`, `git` scheme에서는 `URL`이 바꿔 주지 않는다).
  - `identifyRepoAt`: 경로가 파일이면 그 폴더에서 `rev-parse --show-toplevel`을 부르고, 그 결과로 `repoKeyAt`.

- [ ] **Step 4: 통과 확인** — Run: `sh scripts/check`. Expected: 모두 통과.

- [ ] **Step 5: 커밋** — `git commit -m "feat(repos): 경로 정규화, 읽기 전용 git 호출, 레포 키"`

---

### Task 3: 예제 레포와 레포 찾기

**Files:**
- Create: `examples/shop/example-web/src/pages/checkout.tsx`, `examples/shop/example-web/src/pages/account.tsx`, `examples/shop/example-api/src/app.ts`, `examples/shop/example-api/src/routes/orders.ts`, `examples/shop/example-api/src/routes/subscriptions.ts`, `examples/shop/example-api/src/routes/admin.ts`, `examples/shop/example-api/src/middleware/auth.ts`, `examples/shop/example-api/src/middleware/rateLimit.ts`, `examples/shop/example-api/src/orders/service.ts`, `examples/shop/example-api/src/subscriptions/service.ts`, `examples/shop/example-api/src/queue/messages.ts`, `examples/shop/example-api/src/queue/client.ts`, `examples/shop/example-worker/src/worker.ts`, `examples/shop/example-worker/src/actions/index.ts`, `examples/shop/example-worker/src/actions/payment.ts`, `examples/shop/example-worker/src/gateway.ts`, `examples/shop/example-worker/src/gateway-response.ts`, `examples/shop/example-worker/src/queue/messages.ts`, `examples/shop/README.md`, `src/server/repos/scan.ts`
- Modify: `test/helpers/exampleRepos.ts`
- Test: `test/examples/shop.test.ts`, `test/server/repos/scan.test.ts`

**Interfaces:**
- Consumes: `runGit`, `repoKeyAt`, `remoteKey`, `isInsideOrEqual`(작업 2)
- Produces:
  - `scanWorkspace(root: string, env: NodeJS.ProcessEnv, opts?: { maxDepth?: number; maxDirs?: number; ownerDefaults?: Map<string, string> }): Promise<ScanResult>`(기본 4, 20000)
  - `chooseDefaultCopy(key: string, copies: { path: string }[], ownerPath?: string): { path: string; by: "auto" | "owner" }`(R55). `ScanResult.repos[].defaultCopyBy`에 `by`를 담는다
  - 테스트 도구 `materializeShop(baseDir: string, env?): { web: string; api: string; worker: string }` — `examples/shop/<이름>`을 `baseDir/<이름>`으로 복사하고 `makeGitRepo`로 커밋한다

- [ ] **Step 1: 예제 레포를 쓴다.** 파일마다 10~30줄의 TypeScript다. 실행하지 않고 읽기만 한다. R79의 문장을 글자 그대로 담는다. 특히:
  - `checkout.tsx`: 기본 내보내기 `CheckoutPage`가 버튼에서 `submitPayment(orderId)`를 부르고, `submitPayment`는 `` fetch(`/orders/${id}/pay`, { method: 'POST' }) ``를 부른다. `account.tsx`의 `renewSubscription`은 `fetch('/subscriptions/renew', { method: 'POST' })`를 부른다.
  - `routes/orders.ts`: `router.post('/:id/pay', requireUser, rateLimit, async (req, res) => {` 안에서 `orderService.pay(req.params.id)`를 부르고, 같은 파일에 `router.delete('/:id', requireAdmin, async (req, res) => {`가 있다. `routes/admin.ts`는 `router.use(requireAdmin)`로 시작한다. `app.ts`는 `app.use('/orders', ordersRouter)`, `app.use('/subscriptions', subscriptionsRouter)`, `app.use('/admin', adminRouter)`.
  - `orders/service.ts`의 `OrderService.pay`와 `subscriptions/service.ts`의 `SubscriptionService.renew`가 각각 `queue.send({ action: 'paymentRequested', … })`를 부른다.
  - 두 레포의 `queue/messages.ts`는 글자까지 같은 `QueueMessage` 타입이다(`action: 'paymentRequested' | 'refundRequested'`).
  - 워커 `actions/index.ts`: `export const actions = { paymentRequested: handlePaymentRequested, refundRequested: handleRefundRequested };`. `payment.ts`의 `handlePaymentRequested`가 `new PaymentGateway().charge(…)`를 부르고, `gateway.ts`의 `charge`가 `https://pay.example.com/charge`를 부른 뒤 `parseGatewayResponse`를 부른다.
  - `gateway-response.ts`의 `parseGatewayResponse`에는 고치기 전 버그가 있다: `if (body.status === 'APPROVED')`(게이트웨이는 소문자 `approved`를 보낸다). 세션 읽기 테스트(작업 7, 8)가 이 줄을 `body.status.toLowerCase() === 'approved'`로 고치는 세션을 만든다.
  - `README.md`: 이 폴더가 테스트 전용 예제이고 실행하지 않는다는 것, 세 레포의 흐름(domain-model §12)을 다섯 줄 이내로 적는다.

- [ ] **Step 2: 실패하는 테스트를 쓴다**

```ts
// test/examples/shop.test.ts
it("R79: the shop repos contain every node and link of domain-model §12", () => {
  expect(read("example-api/src/routes/orders.ts")).toContain("router.post('/:id/pay', requireUser, rateLimit, async (req, res) => {");
  expect(read("example-api/src/routes/orders.ts")).toContain("router.delete('/:id', requireAdmin,");
  expect(read("example-api/src/routes/admin.ts")).toContain("router.use(requireAdmin)");
  expect(read("example-api/src/orders/service.ts")).toMatch(/class OrderService[\s\S]*pay\([\s\S]*'paymentRequested'/);
  expect(read("example-api/src/subscriptions/service.ts")).toMatch(/renew\([\s\S]*'paymentRequested'/);
  expect(read("example-api/src/queue/messages.ts")).toBe(read("example-worker/src/queue/messages.ts"));
  expect(read("example-worker/src/actions/index.ts")).toContain("paymentRequested: handlePaymentRequested");
  expect(read("example-worker/src/gateway.ts")).toMatch(/class PaymentGateway[\s\S]*charge\(/);
  expect(read("example-worker/src/gateway-response.ts")).toContain("if (body.status === 'APPROVED')");
  expect(read("example-web/src/pages/checkout.tsx")).toContain("fetch(`/orders/${id}/pay`, { method: 'POST' })");
});
// test/server/repos/scan.test.ts
it("R52/R54: the shop repos are three root-key repos named after their folders", async () => {
  const shop = materializeShop(root, t.env);
  const r = await scanWorkspace(root, t.env);
  expect(r.repos.map((x) => x.displayName).sort()).toEqual(["example-api", "example-web", "example-worker"]);
  expect(r.repos.every((x) => x.key.startsWith("root:"))).toBe(true);
});
it("R53: a linked worktree outside the workspace joins its repo as a worktree copy", async () => {
  // git -C shop.api worktree add <outside>/api-wt -b feature
  // → example-api has copies [{ kind: "checkout", branch: "main" }, { kind: "worktree", branch: "feature", path: realpath(<outside>/api-wt) }]
});
it("R52: dot folders, node_modules, symlinks and repos deeper than 4 are not found", async () => {
  // repos at .hidden/r, node_modules/r, a symlink link → r0, a/b/c/d/r (depth 5); a/b/c/r (depth 4) is found
});
it("R52: maxDirs stops the walk with truncated true", async () => { /* scanWorkspace(root, env, { maxDirs: 3 }) */ });
it("R51: a repo without commits is skipped as no_commits", async () => {});
it("R53: a repo made with --separate-git-dir (.git is a file) is a checkout, not a worktree", async () => {});
it("R55: a folder named like the remote repo wins over a shorter path", async () => {
  // two repos with origin https://github.com/acme/example-api.git at root/example-api-2 and root/x/example-api → default root/x/example-api
});
it("R55: without a name match the shortest path wins, then lexicographic order", async () => {});
it("R55: an owner choice that still exists wins with defaultCopyBy owner; a vanished one falls back to auto", async () => {
  // scanWorkspace(root, env, { ownerDefaults: new Map([[key, secondCopy]]) }) → repo.defaultCopyPath === secondCopy, repo.defaultCopyBy === "owner"
});
```

- [ ] **Step 3: 실패 확인** — Run: `pnpm vitest run test/examples test/server/repos/scan.test.ts`. Expected: `scanWorkspace`와 `materializeShop`이 없어 FAIL.

- [ ] **Step 4: `scanWorkspace`를 구현한다.** business-logic-model W2의 1~4번(저장은 작업 4). 걷기는 `fs.promises.readdir(dir, { withFileTypes: true })`의 너비 우선이고, `.git` 항목(폴더나 파일)이 있는 폴더에서 멈춘다. 종류는 `rev-parse --path-format=absolute --git-dir --git-common-dir`의 두 줄을 비교한다. worktree 목록은 레포 후보마다 부르고, `--porcelain` 출력을 빈 줄로 나눈 덩어리마다 `worktree <경로>`, `branch refs/heads/<이름>`, `detached`, `bare`, `prunable`을 읽는다.

- [ ] **Step 5: 통과 확인** — Run: `sh scripts/check`. Expected: 모두 통과. `examples/`는 `tsconfig.json`의 `include`에 넣지 않는다.

- [ ] **Step 6: 커밋** — `git commit -m "feat(repos): 예제 레포 examples/shop과 레포 찾기"`

---

### Task 4: 작업 폴더 저장과 등록, `workspaces` 파일, API

**Files:**
- Create: `src/server/store/workspaceStore.ts`, `src/server/workspaces/registry.ts`, `src/server/http/workspaceRoutes.ts`
- Modify: `src/server/store/migrations.ts`, `src/server/http/app.ts`, `src/shared/api.ts`, `src/server/serve.ts`
- Create(test): `test/helpers/appSession.ts`(`test/server/http/app.test.ts`의 `login()`을 옮긴다)
- Test: `test/server/store.test.ts`(기존 단언 수정 포함), `test/server/http/app.test.ts`(`login` import로 바꿈), `test/server/workspaces/registry.test.ts`, `test/server/http/workspaceRoutes.test.ts`, `test/integration/serve.test.ts`

**Interfaces:**
- Consumes: `normalizeRoot`, `pathsOverlap`(작업 2), `scanWorkspace`(작업 3)
- Produces:
  - 마이그레이션 2 `workspaces_repos_sessions`(domain-entities §2.5의 SQL 그대로)
  - `workspaceStore`: `insertWorkspace(db, w: { root; name; registeredAt }): number`, `listWorkspaces(db): WorkspaceRow[]`, `getWorkspace(db, id): WorkspaceRow | null`, `ownerDefaults(db, workspaceId): Map<string, string>`, `replaceRepos(db, workspaceId: number, scan: ScanResult, at: string): void`, `listRepos(db, workspaceId): ScanResult["repos"]`, `upsertOutsideCopies(db, workspaceId: number, paths: string[], at: string): void`(없으면 넣고 있으면 `last_seen_at`만 고친다), `listOutsideCopies(db): { workspaceId: number; path: string }[]`. `replaceRepos`는 `outside_copies`를 건드리지 않는다
  - `class WorkspaceRegistry`: `constructor(opts: { db: DatabaseSync; dataDir: DataDir; env: NodeJS.ProcessEnv; now?: () => Date; scan?: typeof scanWorkspace; writeFile?: (path: string, text: string) => void; git?: typeof runGit })`, `register(path: string): Promise<RegisterResult>`, `scan(id: number): Promise<ScanResult | null>`(null이면 없는 작업 폴더), `list(): WorkspaceListItem[]`, `repos(id): ScanResult["repos"] | null`, `owners(): { path: string; workspaceId: number }[]`(R63의 경로 주인 목록. 작업 6과 9가 쓴다), `refreshOutsideCopies(id: number): Promise<void>`(R56. 작업 6의 라우트가 목록 전에 부른다), `writeWorkspacesFile(): void`
  - `RegisterResult = { ok: true; workspace: Workspace; scan: ScanResult } | { ok: false; status: 400 | 404 | 409 | 500; error: string; conflictId?: number }`
  - `registerWorkspaceRoutes(app: FastifyInstance, deps: WorkspaceRouteDeps)`, `WorkspaceRouteDeps = { registry: WorkspaceRegistry; log: (line: string) => void }`. 작업 6이 `sessions` 칸을 더한다.
  - `AppDeps.workspaces?: WorkspaceRouteDeps` — 있으면 `buildApp`이 마지막 `/*` 라우트보다 먼저 `registerWorkspaceRoutes`를 부른다. 없으면(2-1의 테스트) 등록하지 않는다.

- [ ] **Step 1: 실패하는 테스트를 쓴다**

```ts
// store.test.ts
// existing tests change: "applies migrations once" expects 2 and rows [{1, session_start_events}, {2, workspaces_repos_sessions}];
// "rolls back a failing migration" appends { version: 3, name: "broken" } and expects currentSchemaVersion 2
it("migration 2 creates the five tables and cascades repos, copies and outside copies with the workspace", () => {
  expect(migrate(db)).toBe(2);
  // insert workspace, repo, copy, outside copy; DELETE FROM workspaces → repos, repo_copies and outside_copies are empty
});
// registry.test.ts (real scan on materializeShop unless a test injects scan)
it("R44: invalid inputs map to error codes", async () => {
  expect(await reg.register("rel/path")).toMatchObject({ ok: false, status: 400, error: "invalid_path" });
  expect(await reg.register("/")).toMatchObject({ ok: false, status: 400, error: "invalid_path" });
  expect(await reg.register(join(base, "missing"))).toMatchObject({ ok: false, status: 404, error: "path_not_found" });
  expect(await reg.register(fileOnDisk)).toMatchObject({ ok: false, status: 400, error: "not_a_directory" });
});
it("R45: overlap through a symlink, inside, containing and equal roots are 409 with conflictId", async () => {});
it("R45: case-only overlap — registering a lower-case spelling of a registered CaseDir is 409", async () => {});
it("R45: two overlapping registrations started together give one 201-style ok and one 409", async () => {
  // await Promise.all([reg.register(a), reg.register(join(a, "sub"))]) → exactly one ok
});
it("R44: a folder whose name has a newline is invalid_path and the workspaces file is unchanged", async () => {});
it("R63: owners lists each root and each outside copy; a copy inside another registered root is not an outside copy; a shared outside copy goes to the smallest id", async () => {});
it("R56: a worktree added outside the root after registration is added by refreshOutsideCopies; after it is removed and the workspace rescanned it is still an owner", async () => {});
it("R56: refreshOutsideCopies skips a repo whose git fails or times out, stops at the 3 s budget, and does not run again within 10 s", async () => {
  // inject git (fake runGit) and now; count calls
});
it("R47: when COMMIT fails the registration is rolled back before the file is rewritten from the table", async () => {
  // inject a db wrapper whose COMMIT throws once → 500 internal_error; reg.list() is unchanged and the workspaces file has no new root
});
it("R46: the name is the last segment cut to 40 code points", async () => { /* folder of 45 Korean letters */ });
it("R47: the workspaces file lists sorted roots one per line with mode 0600", async () => {
  // register b then a → file === `${a}\n${b}\n`; (statSync(file).mode & 0o777) === 0o600
});
it("R47: a failed file write rolls the row back with workspaces_file_write_failed and leaves no .tmp file", async () => {
  // replace d.workspaces with a directory so rename fails
  expect(await reg.register(dir)).toMatchObject({ ok: false, status: 500, error: "workspaces_file_write_failed" });
  expect(reg.list()).toEqual([]);
  expect(readdirSync(d.root).filter((n) => n.endsWith(".tmp"))).toEqual([]);
});
it("R56: concurrent scans of one workspace share one run", async () => {
  // injected scan returns a deferred promise and counts calls → two reg.scan(id) calls → 1 call, same result object
});
it("R55: an owner default survives a rescan", async () => {
  // UPDATE repos SET default_copy_path = <second copy>, default_copy_by = 'owner' → reg.scan(id)
  // → the scan result and the row both keep <second copy> with defaultCopyBy "owner"
});
it("R50: a token in the remote never reaches the database", async () => {
  // repo with origin https://user:s3cret@github.com/acme/example-api.git → register
  // JSON.stringify of SELECT * FROM repos and repo_copies does not contain "s3cret"
});
// workspaceRoutes.test.ts (buildApp with workspaces deps; login() helper moved to test/helpers/appSession.ts)
it("R77: POST /api/workspaces registers and GET lists it with repoCount", async () => {
  // POST with cookie + Origin → 201 { workspace: { id, root, name, registeredAt, scannedAt }, scan: { repos: [3 items], skipped: [], truncated: false } }
  // GET → { workspaces: [{ …, repoCount: 3 }] }
});
it("2-1 R20: POST /api/workspaces without Origin is 403", async () => {});
it("R77: a bad body is 400 invalid_body; a bad :id is 400 invalid_id; an unknown id is 404 workspace_not_found", async () => {});
it("R77: POST /api/workspaces/:id/scan and GET /api/workspaces/:id/repos", async () => {});
it("R78: an unexpected error is 500 internal_error and the log line has only the path and the code", async () => {
  // registry stub whose list() throws Object.assign(new Error("secret detail"), { code: "EBOOM" })
  // log lines contain "/api/workspaces" and "EBOOM" and not "secret detail"
});
// serve.test.ts
it("R47: server start rewrites the workspaces file from the table", async () => {
  // before start: open db, migrate, insert a workspace row; write "garbage\n" into the file → after start file === `${root}\n`
});
```

- [ ] **Step 2: 실패 확인** — Run: `pnpm vitest run test/server/store.test.ts test/server/workspaces test/server/http/workspaceRoutes.test.ts`. Expected: FAIL.

- [ ] **Step 3: 구현한다**
  - `register`: business-logic-model W1. `normalizeRoot`를 `await`한 뒤로는 `await` 없이 겹침 검사(`listWorkspaces`의 모든 `root`와 `pathsOverlap`), `BEGIN`, 넣기, 파일 쓰기, `COMMIT`을 한다. 파일 쓰기가 실패하면 `ROLLBACK`한다. `COMMIT`이 실패하면 `ROLLBACK`하고(`ROLLBACK`이 실패하면 무시한다) 표에서 파일을 다시 쓰고(실패하면 로그) 500 `internal_error`.
  - `scan(id)`: 작업 폴더별 `Map<number, Promise<ScanResult>>`로 돌고 있는 찾기를 함께 쓴다(R56). 끝나면 지도에서 뺀다. `ownerDefaults`를 넘기고, 결과를 `replaceRepos`로 저장한다.
  - `writeWorkspacesFile`: `${d.workspaces}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`에 `writeFileSync(…, { mode: 0o600 })` 후 `renameSync`. `renameSync`가 실패하면 임시 파일을 지우고 다시 던진다.
  - `refreshOutsideCopies(id)`: 레포마다 `repos.default_copy_path`에서 `runGit(["worktree", "list", "--porcelain"])`을 차례로 부르고, 나온 worktree 가운데 폴더가 있고 `root` 밖인 것을 `upsertOutsideCopies`로 넣는다(`bare`·`prunable` 제외, 실제 경로). 호출마다 `timeoutMs: 2000`, 합쳐 3초를 넘으면 남은 레포는 이번에 건너뛰고, git이 실패한 레포도 건너뛴다. 같은 작업 폴더는 마지막으로 돈 뒤 10초 안에는 바로 돌아온다(`now`로 잰다). `scan`도 끝에 찾은 밖 사본을 같은 방식으로 넣는다. `outside_copies`의 행은 작업 폴더가 지워질 때만 지운다.
  - 라우트: Zod 스키마 `z.object({ path: z.string() }).strict()`, `:id`는 `/^[1-9][0-9]{0,15}$/`. 처리기의 예외는 `log(\`api error ${path} ${errorCodeOf(err)}\`)` 후 500.
  - `serve.ts`: 레지스트리를 만들고 시작할 때 `writeWorkspacesFile()`을 부른다(실패하면 로그 한 줄). `buildApp`에 `workspaces: { registry, log }`를 넘긴다.

- [ ] **Step 4: 통과 확인** — Run: `sh scripts/check`. Expected: 모두 통과.

- [ ] **Step 5: 커밋** — `git commit -m "feat(workspaces): 작업 폴더 등록, workspaces 파일, 레포 저장과 API"`

---

### Task 5: 줄 읽기, 레코드 분류, 세션 요약

**Files:**
- Create: `src/server/sessions/lineReader.ts`, `src/server/sessions/records.ts`, `src/server/sessions/summary.ts`, `test/helpers/sessionBuilder.ts`
- Test: `test/server/sessions/lineReader.test.ts`, `test/server/sessions/records.test.ts`, `test/server/sessions/summary.test.ts`

**Interfaces:**
- Produces:
  - `readJsonLines(file: string, offset: number, opts?: { maxLineBytes?: number; chunkBytes?: number }): AsyncGenerator<{ kind: "record"; value: Record<string, unknown>; endOffset: number; line: number } | { kind: "bad" | "oversized"; endOffset: number; line: number }>` — 기본 64MiB, 64KiB. `endOffset`은 그 줄의 `\n` 다음 바이트 위치다. 끝나지 않은 마지막 조각은 내지 않는다.
  - `classifyRecord(r: Record<string, unknown>): { kind: "consumed"; type: ConsumedType } | { kind: "ignored" } | { kind: "unknown"; name: string }`, `class UnknownCounter { static from(byType: Record<string, number>): UnknownCounter; add(name: string): void; total: number; byType: Record<string, number> }`(R59의 50개 상한. `from`은 이어 읽을 때 저장된 상태에서 되살린다)
  - `instructionOf(r: Record<string, unknown>, lastSeenAt: string | null): { at: string | null; source: "user" | "queued"; text: string; preview: string } | null`(R65). `lastSeenAt`은 파일에서 그 앞의 마지막 `timestamp`이고, 레코드에 시각이 없을 때 쓴다. `continueSummary`는 `state.endedAt`을, `scanSession`은 지금까지 본 마지막 `timestamp`를 넘긴다
  - `emptySummaryState(): SummaryState`, `continueSummary(file: string, offset: number, state: SummaryState, opts?): Promise<{ state: SummaryState; nextOffset: number }>`, `toSummary(id: string, file: string, state: SummaryState, extra: { hasSubagents: boolean; sizeBytes: number }): SessionSummary`
  - `SUMMARY_VERSION: number`(`SummaryState` 형식 버전, 1부터. 형식이나 R59·R61·R65의 규칙을 바꾸면 올린다, R62)
  - 테스트 도구 `SessionBuilder`(아래 Step 1의 사용 모양). 생성자 옵션 `projectDir?`로 프로젝트 폴더를 직접 정할 수 있다(기본은 `enc(cwd)`). 레코드 모양은 계획 중 실험에서 본 칸 이름을 쓴다(`type`, `uuid`, `parentUuid`, `timestamp`, `cwd`, `gitBranch`, `sessionId`, `version`, `isSidechain`, `message: { role, content }`, `toolUseResult`, `attachment`, `snapshot.trackedFileBackups`, `backup`). 파일은 `<home>/.claude/projects/<enc(cwd)>/<sessionId>.jsonl`, 서브에이전트는 `<…>/<sessionId>/subagents/agent-<id>.jsonl`과 `.meta.json`, 백업은 `<home>/.claude/file-history/<sessionId>/<name>`에 쓴다. 시각은 시작 시각에서 줄마다 1초씩 늘린다(직접 줄 수도 있다).

```ts
const s = new SessionBuilder({ home: t.home, cwd: repo, branch: "main", version: "2.1.334" });
s.user("결제가 가끔 실패해요");
s.queued("그리고 로그도 봐 줘");                       // attachment queued_command, commandMode prompt
const id = s.toolUse("Bash", { command: "sed -n '1,40p' src/gateway-response.ts" });   // result ok by default
s.toolUse("Edit", { file_path, old_string, new_string }, { result: "ok", toolUseResult: { originalFile } });
s.customTitle("결제 실패 수정");
s.record({ type: "session-owner", accountUuid: "acct-123", organizationUuid: "org-456" });
s.rawLine("{not json");
const sub = s.subagent("a1", { agentType: "general-purpose", description: "fix parser" });
sub.toolUse("Write", { file_path, content });
s.delta({ path: file_path, version: 1, backupFileName: null });
const { file, sessionId, projectDir } = s.write();
```

- [ ] **Step 1: 실패하는 테스트를 쓴다**

```ts
// lineReader.test.ts
it("R58: a partial last line is not yielded and the last endOffset stops before it", async () => {});
it("R58: reading again from that offset after the line is completed yields it exactly once", async () => {});
it("R58: an oversized line is skipped and reported (maxLineBytes 1024)", async () => {
  // lines: {"a":1}, 'x'.repeat(5000), {"b":2} → kinds ["record", "oversized", "record"]
});
it("R58: a multibyte character split across chunks decodes intact (chunkBytes 7)", async () => {});
it("R58: non-JSON and non-object lines are bad", async () => { /* "{x", "[1]", "3" */ });
// records.test.ts
it("R59: consumed, ignored and unknown record classes", () => {});
it("R59: more than 50 unknown names and malformed names fold into (other)", () => {});
it.each(instructionCases)("R65: %s", (_name, record, want) => expect(instructionOf(record, null)?.preview ?? null).toBe(want));
// instructionCases: plain user text → its preview; isMeta → null; isCompactSummary → null; tool_result → null; isSidechain → null;
// "<task-notification>…" → null; "<bash-input>ls</bash-input>" → null; "<system-reminder>…" → null;
// "<command-name>/foo</command-name><command-args>bar</command-args>" → "/foo bar";
// "<command-message>foo is running…</command-message>\n<command-name>/foo</command-name>\n<command-args>bar</command-args>" → "/foo bar"; image-only content → "(이미지)";
// "<command-name>/foo" with no closing tag → plain preview "<command-name>/foo"; "<command-name>/foo</command-name>" with no args → "/foo";
// queued_command prompt → its preview; queued_command task-notification → null; queued_command isMeta → null;
// whitespace runs collapse and the preview is cut at 80 code points
// summary.test.ts
it("R61: summary fields from a built session", async () => {
  // title from the last custom-title; startedAt/endedAt; cwds, branches, cliVersions; instructionCount; badLines 1; unknownRecords 0
});
it("R61: title falls back to the last summary record, then the first instruction cut at 40, then 「(제목 없음)」", async () => {});
it("R61: cwds and branches stop at 20, cliVersions at 10", async () => {});
it("R61: continuing from every line boundary gives the same state as one full read", async () => {
  // include 55 distinct unknown record types so the restored UnknownCounter keeps the 50-name cap across the split
});
it("R60: the state never holds session-owner or api-request fields", async () => {
  // JSON.stringify(state) contains neither "acct-123" nor "org-456" nor the api-request account value
});
```

- [ ] **Step 2: 실패 확인** — Run: `pnpm vitest run test/server/sessions`. Expected: FAIL.

- [ ] **Step 3: 구현한다.** `readJsonLines`는 `fs.createReadStream(file, { start: offset, highWaterMark: chunkBytes })`의 청크에서 `\n`(0x0A)을 찾는다. 한 줄의 조각은 배열에 모았다가 줄이 끝날 때 `Buffer.concat`을 한 번만 부른 뒤 `toString("utf8")`로 바꾼다(청크 경계의 글자 깨짐 방지, 큰 줄의 반복 복사 방지). 한 줄이 `maxLineBytes`를 넘으면 모으던 조각을 버리고 다음 `\n`까지 건너뛴다. `continueSummary`는 `readJsonLines`의 마지막 `endOffset`(없으면 시작 `offset`)을 `nextOffset`으로 돌려준다.

- [ ] **Step 4: 통과 확인** — Run: `sh scripts/check`. Expected: 모두 통과.

- [ ] **Step 5: 커밋** — `git commit -m "feat(sessions): 줄 읽기, 레코드 분류, 이어 읽는 세션 요약"`

---

### Task 6: 세션 색인과 세션 목록 API

**Files:**
- Create: `src/server/sessions/projects.ts`, `src/server/sessions/sessionIndex.ts`, `src/server/sessions/listSessions.ts`
- Modify: `src/server/http/workspaceRoutes.ts`, `src/server/serve.ts`, `src/shared/api.ts`
- Test: `test/server/sessions/projects.test.ts`, `test/server/sessions/sessionIndex.test.ts`, `test/server/sessions/listSessions.test.ts`, `test/server/http/workspaceRoutes.test.ts`

**Interfaces:**
- Consumes: `continueSummary`, `emptySummaryState`, `toSummary`, `SUMMARY_VERSION`(작업 5), `isInsideOrEqual`(작업 2), `WorkspaceRegistry.owners`, `WorkspaceRegistry.refreshOutsideCopies`(작업 4), `SessionBuilder`
- Produces:
  - `enc(path: string): string`, `projectsRoot(home: string): string`, `candidateProjectDirs(home: string, prefixes: string[]): Promise<string[]>`(R57. `prefixes`는 경로 주인 목록 가운데 이 작업 폴더의 경로), `sessionFilesIn(dir: string): Promise<{ ok: true; files: { id: string; file: string; hasSubagents: boolean }[] } | { ok: false }>`(폴더 목록을 읽지 못하면 `ok: false`. 이 폴더의 행은 지우지 않는다)
  - `type SessionIndexRow`: `session_index` 표의 한 행을 camelCase로 옮긴 것(`state`는 파싱한 `SummaryState`, domain-entities §2.5)
  - `class SessionIndex`: `constructor(db: DatabaseSync, opts?: { summarize?: typeof continueSummary; batchSize?: number; writeBatch?: (db: DatabaseSync, rows: SessionIndexRow[]) => void })`, `refresh(dirs: string[]): Promise<{ summaries: SessionSummary[]; skippedFiles: number }>` — 그 폴더들의 세션 파일을 R62대로 새로 고치고, 그 폴더 바로 아래 파일의 색인 행 가운데 이번에 보지 못한 행을 지운다(폴더 비교는 코드에서 `dirname(row.file) === dir`). `refresh`는 한 번에 하나만 돌고, 겹친 호출은 앞 호출이 끝난 뒤에 돈다(앞 호출이 예외로 끝나도 돈다). 폴더 목록을 읽지 못한 폴더의 행은 지우지 않고, `stat`이 실패한 파일의 행은 남긴다. `summary_version`이 `SUMMARY_VERSION`과 다르거나 `state_json`을 읽지 못한 행은 처음부터 다시 읽는다
  - `listSessions(opts: { home: string; db: DatabaseSync; workspaceId: number; owners: { path: string; workspaceId: number }[]; index?: SessionIndex }): Promise<{ sessions: SessionSummary[]; skippedFiles: number }>`(R63)
  - `ownerOf(path: string, owners: { path: string; workspaceId: number }[]): number | null`(R63, business-logic-model §2.1)
  - `WorkspaceRouteDeps.sessions: (workspace: Workspace) => Promise<{ sessions: SessionSummary[]; skippedFiles: number }>`

- [ ] **Step 1: 실패하는 테스트를 쓴다**

```ts
// projects.test.ts
it("R57: enc replaces every non-alphanumeric character with '-'", () => expect(enc("/a/b.c_d/한")).toBe("-a-b-c-d--"));
it("R57: candidates are the exact name, the name plus '-', and names longer than 200, for the root and each outside copy", async () => {});
it("R57: only UUID-named .jsonl files are sessions; a subagents folder sets hasSubagents", () => {});
// sessionIndex.test.ts (summarize spy counts calls and records offsets)
it("R62: unchanged files are not read again", async () => {});
it("R62: an appended file continues from offset", async () => {
  // a file under 4096 bytes: 2 instructions → refresh → count 2; append half of a third user line → refresh → count 2;
  // append the rest → refresh → count 3, and the spy saw the second-to-last offset, not 0
});
it("R62: a small file whose already-read bytes changed is read from zero", async () => {});
it("R62: two refreshes started together summarize each file once", async () => {});
it("R62: deleting vanished rows leaves a folder whose name matches as a LIKE pattern alone (a_b vs axb)", async () => {});
it("R62: a file whose first 4096 bytes changed is read from zero", async () => {});
it("R62: rows of vanished files are deleted", async () => {});
it("R62: an unreadable file is skipped and counted", async () => { /* chmod 0o000 */ });
// listSessions.test.ts
it("R63: a session belongs when its first cwd is inside the root; a sibling with a longer name does not", async () => {
  // sessions with cwd <root>/api, cwd <root>-x (same encoded prefix), and cwds [<outside>, <root>/web] placed in projects/enc(root)-web
  // → only the first is listed
});
it("R63: with workspaces /x/b and /x/b-c, a session started in /x/b-c that later worked in /x/b is listed only under /x/b-c", async () => {});
it("R63: ownerOf — nested owner paths pick the longest; equal paths pick the smaller workspace id", () => {});
it("R63: symlinked start path — ownerOf(<symlink to root>/api) is null and enc(<symlink>/api) is not a candidate folder (residual risk)", async () => {});
it("R63: a session with no cwd records has no owner and is not listed", async () => {});
it("R62: a refresh whose index write throws rejects, and the next refresh still runs", async () => { /* writeBatch injected to throw once */ });
it("R62: an unreadable project folder keeps its rows; a file whose stat fails keeps its row", async () => {});
it("R62: a row with another summary_version or unparsable state_json is read from zero", async () => {});
it("R63: a session in a worktree copy outside the root belongs to the workspace", async () => {
  // owners include { path: <outside>/api-wt, workspaceId: id }; session cwd <outside>/api-wt in projects/enc(<outside>/api-wt)
});
it("R63: a session started outside the root and its copies is not listed even if it later works inside", async () => {});
it("R63: sorted by endedAt desc then id; a session with no timestamps is left out", async () => {});
// workspaceRoutes.test.ts
it("R64: GET /api/workspaces/:id/sessions returns summaries without file and skippedFiles", async () => {});
it("R56/R63: GET /api/workspaces/:id/sessions lists a session started in a worktree created outside the root after registration", async () => {
  // register materializeShop root; git worktree add <outside>/shop-wt; SessionBuilder({ cwd: <outside>/shop-wt }) in projects/enc(<outside>/shop-wt)
  // → GET lists it (fails if the route does not call refreshOutsideCopies before listSessions)
});
```

- [ ] **Step 2: 실패 확인** — Run: `pnpm vitest run test/server/sessions test/server/http/workspaceRoutes.test.ts`. Expected: FAIL.

- [ ] **Step 3: 구현한다.** business-logic-model §2.1, §2.2. 파일 목록과 `stat`은 `fs.promises`로 한다. `listSessions`는 `candidateProjectDirs`로 고른 폴더만 `refresh`하고, 요약마다 `cwds[0]`의 주인을 `ownerOf`로 찾아(기록된 경로 그대로, `cwds`가 비면 주인 없음) 주인이 `workspaceId`인 것만 남긴다. 행 쓰기는 `batchSize`(기본 100)개마다 `await` 없는 트랜잭션 한 번이다. `mtime_ms`는 `Math.trunc(st.mtimeMs)`로 저장하고 비교한다(STRICT 표의 INTEGER 칸은 소수를 거부한다). `serve.ts`에서 `SessionIndex` 하나를 만들고, 라우트의 `sessions`는 `await registry.refreshOutsideCopies(id)` 뒤에 `registry.owners()`를 넘겨 `listSessions`를 부른다.

- [ ] **Step 4: 통과 확인** — Run: `sh scripts/check`. Expected: 모두 통과.

- [ ] **Step 5: 커밋** — `git commit -m "feat(sessions): 세션 색인과 작업 폴더별 세션 목록 API"`

---

### Task 7: 세션 읽기(사용자 지시, 작업, 서브에이전트)

**Files:**
- Create: `src/server/sessions/activities.ts`, `src/server/sessions/readSession.ts`
- Test: `test/server/sessions/readSession.test.ts`

**Interfaces:**
- Consumes: `readJsonLines`, `classifyRecord`, `UnknownCounter`, `instructionOf`, `continueSummary`, `toSummary`(작업 5), `materializeShop`, `SessionBuilder`
- Produces:
  - `RawToolUse = { id: string; name: string; input: unknown; at: string | null; actor: Actor; fileRank: number; line: number; block: number; cwd: string | null }`
  - `RawToolResult = { toolUseId: string; isError: boolean; at: string | null; textHead: string; toolUseResult: { type?: string; originalFile?: string } | null }` — `textHead`는 결과 글의 앞 40자, `toolUseResult`는 본 세션 파일일 때 `type`과 문자열 `originalFile`만 꺼낸 것
  - `RawBackup = { path: string; version: number; backupFileName: string | null; backupTime: string }`
  - `collectActivities(uses: RawToolUse[], results: Map<string, RawToolResult>, instructions: Instruction[], startedAt: string | null): Activity[]`(R66)
  - `scanSession(home: string, file: string, opts?: { originalFileBudgetBytes?: number }): Promise<{ summary: SessionSummary; instructions: Instruction[]; uses: RawToolUse[]; results: Map<string, RawToolResult>; backups: RawBackup[]; info: ReadInfo }>` — 작업 8이 이 결과로 파일 수정을 만든다. `originalFile`은 합쳐 `originalFileBudgetBytes`(기본 64MiB)까지만 남기고 넘는 것은 `info.droppedOriginalFiles`로 센다(R68)
  - `readSession(opts: { home: string; file: string }): Promise<SessionRead>` — 이 작업에서는 `fileEdits: []`를 돌려주고, 작업 8이 `buildFileEdits`를 끼운다

- [ ] **Step 1: 실패하는 테스트를 쓴다**

```ts
it("R65: numbering with compaction and queued prompts", async () => {
  // user "첫 지시"; system compact_boundary; user isCompactSummary "요약…"; queued task-notification; queued prompt "둘째 지시";
  // user "<task-notification>…"; user "<command-name>/review</command-name><command-args>2-2</command-args>"
  // → instructions.map(i => [i.index, i.source, i.preview]) toEqual [[1,"user","첫 지시"],[2,"queued","둘째 지시"],[3,"user","/review 2-2"]]
});
it("R66: main and subagent activities merge by time; ties go main, then agent id, then line and block order", async () => {});
it("R66: a repeated tool_use id keeps the first; tool_use inside api-request-blob is not an activity", async () => {});
it("R66: result ok, error and missing; resultAt from the result record", async () => {});
it("R66: inputPreview is the input JSON cut at 200 code points; input keeps the whole object", async () => {});
it("R66: instructionIndex is the last instruction at or before the activity, else 0", async () => {});
it("R66: an activity without a timestamp takes the previous activity's time", async () => {});
it("R65/R66: an instruction without a timestamp takes the last earlier timestamp in the file; with none it counts as before every activity", async () => {});
it("R67: subagent meta is read and cut; a missing meta gives nulls; subagent user records are not instructions", async () => {});
it("R59: info counts unknown types and bad lines and lists cliVersions", async () => {});
it("domain-model §12: the worker debugging session reads as one instruction and two activities", async () => {
  // materializeShop; session cwd = shop.worker; user "결제가 가끔 실패해요"; Bash sed -n on src/gateway-response.ts; Edit of parseGatewayResponse
  // → instructions.length 1; activities.map(a => a.toolName) toEqual ["Bash", "Edit"]; activities[0].inputPreview contains "gateway-response.ts"
});
```

- [ ] **Step 2: 실패 확인** — Run: `pnpm vitest run test/server/sessions/readSession.test.ts`. Expected: FAIL.

- [ ] **Step 3: 구현한다.** business-logic-model W4의 1~3번. 본 세션 파일은 `fileRank` 0, 서브에이전트 파일은 id 사전순으로 1부터다. 정렬 키는 `(Date.parse(at) 또는 앞 작업 시각, fileRank, line, block)`이다.

- [ ] **Step 4: 통과 확인** — Run: `sh scripts/check`. Expected: 모두 통과.

- [ ] **Step 5: 커밋** — `git commit -m "feat(sessions): 세션 읽기(사용자 지시, 작업, 서브에이전트)"`

---

### Task 8: 파일 수정(수정 전·뒤 내용, diff)

**Files:**
- Create: `src/server/sessions/fileEdits.ts`, `src/server/sessions/diff.ts`
- Modify: `src/server/sessions/readSession.ts`, `package.json`, `pnpm-lock.yaml`
- Test: `test/server/sessions/fileEdits.test.ts`, `test/server/sessions/diff.test.ts`, `test/server/sessions/readSession.test.ts`

**Interfaces:**
- Consumes: `scanSession`, `RawToolUse`, `RawToolResult`, `RawBackup`, `Activity`(작업 7), `realPathOrSelf`(작업 2)
- Produces:
  - `buildFileEdits(input: { home: string; sessionId: string; uses: RawToolUse[]; results: Map<string, RawToolResult>; backups: RawBackup[]; activities: Activity[]; diffBudgetMs?: number }): Promise<{ fileEdits: FileEdit[]; unusableBackups: number }>`(R68~R76. `diffBudgetMs` 기본 5000. 파일 사이에서 `setImmediate`로 양보한다)
  - `diffContents(before: string | null, after: string | null, opts?: { timeoutMs?: number; context?: number }): { hunks: Hunk[] | null; timedOut: boolean }`(기본 2000, 3)
  - `afterRangesOf(hunks: Hunk[]): LineRange[]`(R75)

- [ ] **Step 1: `pnpm add diff@9.0.0`을 실행하고 `package.json`의 버전이 `9.0.0`인지 확인한다.**

- [ ] **Step 2: 실패하는 테스트를 쓴다**

```ts
// fileEdits.test.ts (SessionBuilder writes backups into the test HOME)
it("R70: before comes from the v1 backup; backupFileName null means the file was absent", async () => {});
it("R70: without a backup, before is the first op's originalFile", async () => {});
it("R70/R71: a subagent Edit that finished before the v1 backup is not applied twice", async () => {
  // subagent Edit a→b at t1 (no backup); v1 backup at t2 holds the text with b; main Edit b→c at t3
  // → before is not v1 (an op finished before it); after is known and contains c exactly once
});
it("R70: a subagent Write whose result starts with 'File created successfully' has before null", async () => {});
it("R70/R71/R73: a subagent Edit with no base is unknown no_base with source none", async () => {});
it("R71: Write then Edit, replace_all and MultiEdit replay to the final text; '$&' in new_string stays literal", async () => {});
it("R71: a v2 backup between two ops re-anchors the replay", async () => {
  // op1 Edit at t1; backup v2 at t2 holds text changed by a shell command; op2 Edit at t3 whose old_string exists only in the v2 text → after known
});
it("R71: a backup after the last op is not used for after", async () => {});
it("R71: a missing old_string makes after unknown old_string_missing; a later Write makes it known again", async () => {});
it("R71: after an op becomes unknown, the backup window still advances (an old v2 backup is not reused for a later op)", async () => {
  // backup v2 at t1 with text X; op1 at t2 fails old_string; op2 at t4 whose old_string exists only in X → after stays unknown
});
it("R70/R71: a first edit with a missing result keeps v1 as before, and after is unknown no_result", async () => {});
it("R71: after a missing edit, a backup taken before the next edit's call is not that edit's anchor; the backup taken for it is", async () => {});
it("R70/R71: a backup whose time equals an edit's doneAt is not before; it is the next edit's anchor", async () => {});
it("R71: equal doneAt replays in seq order; a result without a timestamp uses the edit's time", async () => {});
it("R69: a backupFileName with '/' or '..' is not read and is counted in unusableBackups", async () => {});
it("R68/R69: a file_path through a symlinked folder matches backups keyed by realParentDir", async () => {});
it("R68: error results are skipped; a missing result makes after unknown no_result", async () => {});
it("R76: a file whose only edit has a missing result is listed with after unknown no_result", async () => {});
it("R68: originalFile beyond the budget is dropped and counted", async () => { /* scanSession(..., { originalFileBudgetBytes: 10 }) */ });
it("R68: a relative file_path resolves against the record cwd", async () => {});
it("R72: a later Bash naming the file sets shellMentionAfterLastEdit; an earlier one does not", async () => {});
it("R73: source is checkpoint with a v1 backup and edit_input with originalFile", async () => {});
it("R76: files with an ok or missing edit are listed (error-only files are not), sorted by path", async () => {});
// diff.test.ts
it("R74: one changed line in a 10-line file gives one hunk with 3 context lines and both numberings", () => {
  // before lines "l1".."l10", after with l5 → "L5"
  expect(diffContents(before, after).hunks).toEqual([{ oldStart: 2, oldLines: 7, newStart: 2, newLines: 7,
    lines: [" l2", " l3", " l4", "-l5", "+L5", " l6", " l7", " l8"] }]);
});
it("R74: null before diffs as an empty file", () => {});
it("R74: a diff over the time limit returns hunks null and timedOut true", () => {
  // 20000 distinct lines on each side, timeoutMs 1
});
it("R74: after the session diff budget is spent the remaining files get diffTimedOut", async () => {
  // three large edited files, diffBudgetMs 1 → at least the later files have hunks null and diffTimedOut true
});
it("R75: added runs become ranges, a pure deletion maps to the following line, adjacent ranges merge", () => {});
it("R75: a pure deletion at the end of the file maps to the last line; an empty after gives no range", () => {});
it("R75: without hunks a new_string found once gives its range; a last Write gives the whole file", async () => {});
// readSession.test.ts
it("domain-model §12: the parseGatewayResponse fix has before from the repo, the fixed after, a hunk with the new line, source checkpoint", async () => {});
```

- [ ] **Step 3: 실패 확인** — Run: `pnpm vitest run test/server/sessions/fileEdits.test.ts test/server/sessions/diff.test.ts`. Expected: FAIL.

- [ ] **Step 4: 구현한다.** business-logic-model W5와 §2.3. 파일 키는 R68의 규칙(부모 폴더의 `realPathOrSelf` + 파일 이름)으로 만든다. 백업 이름은 R69의 정규식으로 검사하고, 읽는 경로가 `<HOME>/.claude/file-history/<세션 id>/` 바로 아래인지 확인한다. `diffContents`는 `structuredPatch("a", "b", before ?? "", after ?? "", "", "", { context, timeout })`를 부르고, 결과가 `undefined`면 시간 초과다. hunk의 `lines`에서 `\ No newline at end of file` 줄은 뺀다.

- [ ] **Step 5: 통과 확인** — Run: `sh scripts/check`. Expected: 모두 통과. 빌드된 `plugin/dist/server.mjs`가 `diff`를 묶어 담는다(외부 import 없음).

- [ ] **Step 6: 커밋** — `git commit -m "feat(sessions): 파일 수정의 수정 전·뒤 내용과 diff"`

---

### Task 9: SDK 대조 검사 스크립트

**Files:**
- Create: `scripts/crosscheck.mjs`, `scripts/crosscheck/main.ts`, `scripts/crosscheck/compare.ts`
- Modify: `package.json`(`"crosscheck": "node scripts/crosscheck.mjs"`, 개발 의존성), `pnpm-lock.yaml`, `tsconfig.json`(`include`에 `scripts/crosscheck`)
- Test: `test/scripts/crosscheck.test.ts`

**Interfaces:**
- Consumes: `candidateProjectDirs`, `sessionFilesIn`, `ownerOf`(작업 6), `continueSummary`(작업 5), `WorkspaceRegistry`(작업 4), `readSession`(작업 8), SDK의 `getSessionInfo`, `getSessionMessages`, `listSubagents`, `getSubagentMessages`(0.3.337의 시그니처: `(sessionId, { dir })`, 서브에이전트는 `(sessionId, agentId, { dir })`. 메시지는 `{ type, uuid, … }`)
- Produces:
  - `isSubsequence(sub: string[], seq: string[]): boolean`
  - `compareSession(ours: { userAssistantUuids: string[]; subagents: Map<string, string[]>; title: string; startedAt: string | null; customTitle: string | null }, sdk: { messageUuids: string[]; subagents: Map<string, string[]>; customTitle?: string; createdAt?: number }): Mismatch[]`, `Mismatch = "message_order" | "subagent_ids" | "subagent_order" | "title" | "created_at"`
  - `formatReport(r: CrosscheckReport): string`
  - `readSession`의 결과만으로는 `uuid` 순서가 없으므로, `scanSession`에 선택 옵션 `{ collectUuids: true }`를 더해 본 세션과 서브에이전트의 `user`·`assistant` 레코드 `uuid`를 파일 순서로 모은다(`SessionRead`에는 넣지 않는다)

- [ ] **Step 1: `pnpm add -D @anthropic-ai/claude-agent-sdk@0.3.337`을 실행한다.**

- [ ] **Step 2: 실패하는 테스트를 쓴다**

```ts
it.each([[["a","c"],["a","b","c"],true],[["c","a"],["a","b","c"],false],[[],["a"],true]])("R81: isSubsequence(%j, %j) = %s", (s, q, w) => expect(isSubsequence(s, q)).toBe(w));
it("R81: compareSession reports each mismatch kind", () => {});
it("R81: the report has counts and 8-character id prefixes, never message text or paths", () => {
  // report input carries a message text "SECRET-TEXT" and a path "/Users/someone" → output contains neither; ids appear as 8 characters
});
```

- [ ] **Step 3: 실패 확인** — Run: `pnpm vitest run test/scripts/crosscheck.test.ts`. Expected: FAIL.

- [ ] **Step 4: 구현한다.** business-logic-model W6. `crosscheck.mjs`는 esbuild로 `scripts/crosscheck/main.ts`를 `node_modules/.cache/cfv-crosscheck/main.mjs`에 묶고(SDK는 `external`, 묶음 파일이 레포의 `node_modules` 아래에 있으므로 SDK를 찾는다) 그 파일을 import한다. 임시 데이터 폴더와 임시 DB의 등록부에 `--workspace`를 등록하고 `registry.owners()`와 `candidateProjectDirs`로 세션 파일을 고른다. 파일의 수정 시각(mtime)이 늦은 순서로 `--limit`개만 `continueSummary`로 요약하고(색인은 쓰지 않는다), 주인이 그 작업 폴더인 세션만 비교한다(W6 1번. 비교하는 세션은 N개보다 적을 수 있다). `main.ts`는 인자를 읽고(`--workspace`가 없으면 사용법을 출력하고 끝 코드 2), 임시 DB를 만들어 `migrate`하고 위 순서로 세션을 고른 뒤 세션별 비교를 돌린다. 진짜 HOME은 `main.ts`만 `os.homedir()`로 읽는다(개발 스크립트이므로 2-1 R1의 예외로 적는다).

- [ ] **Step 5: 통과 확인** — Run: `sh scripts/check`, 그리고 `pnpm crosscheck`(인자 없음). Expected: 검사 통과, 사용법 출력과 끝 코드 2. 실제 세션으로 돌리는 것은 오너 단계(Build Spec §5)다. 구현하면서 돌려 봤다면 그 출력을 파일이나 커밋에 남기지 않는다.

- [ ] **Step 6: 커밋** — `git commit -m "feat(scripts): Agent SDK 대조 검사 스크립트"`

---

### Task 10: 전체 검사와 문서 정리

**Files:**
- Modify: `docs/waypoint/02-construction/2-2-session-reader/index.md`(체크리스트, `status: IMPLEMENTED`), `docs/waypoint/02-construction/2-2-session-reader.md`(진행 기록)

- [ ] **Step 1:** Run: `sh scripts/check`. Expected: 모두 통과. 테스트 수를 적어 둔다.
- [ ] **Step 2:** Run: `git log --merges origin/main..HEAD`. Expected: 출력 없음.
- [ ] **Step 3:** Run: `ls "${TMPDIR:-/tmp}" | grep -c '^cfv-' || true`를 검사 전후로 비교한다. Expected: 늘지 않는다(테스트가 임시 폴더를 남기지 않는다).
- [ ] **Step 4:** Build Spec 인덱스 §4의 체크리스트를 표시하고 `status: IMPLEMENTED`로 바꾼다. 구현 중 판정이 있었으면 스테이지 문서에 「구현 중 판정」 표로 옮긴다.
- [ ] **Step 5:** 유출 검사는 컨트롤러(작업을 나눠 맡기는 세션)가 한다. 검사 패턴에 사내 이름이 들어가므로 패턴은 레포에 두지 않고, 컨트롤러가 레포 밖에 가진 패턴으로 `docs CLAUDE.md examples test src scripts`를 검사한다. 구현 서브에이전트는 이 단계를 건너뛰고, 실제 세션 기록에서 옮긴 값을 커밋하지 않는다.
- [ ] **Step 6: 커밋** — `git commit -m "docs(2-2): 구현 체크리스트와 진행 기록"`
